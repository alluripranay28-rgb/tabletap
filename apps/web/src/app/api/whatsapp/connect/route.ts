import { NextResponse } from 'next/server';
import { sealToken, tokenSealingAvailable } from '@tabletap/shared';
import { getStaffIdentity } from '@/lib/auth';
import { createServiceClient } from '@/lib/supabase/service';

/**
 * A restaurant connecting its own WhatsApp Business account.
 *
 * WhatsApp is optional and stays optional. A restaurant that never opens
 * this screen loses nothing: orders, the kitchen display, billing and
 * payments do not touch it, and whatsapp_settings.automation_enabled is off
 * until someone turns it on. This exists for the restaurants that do want
 * it, and it is theirs — their Meta app, their number, their message
 * allowance, their bill from Meta.
 *
 * WHY A SERVER ROUTE AND NOT A TABLE WRITE
 *
 * Three reasons, and 0025 wrote the first one down before this file existed:
 *
 *   1. whatsapp_connections is revoked from `authenticated` outright,
 *      because the row holds credentials. Staff read its state through
 *      v_whatsapp_status, which omits the ciphertext columns. So the write
 *      has to happen somewhere the service role lives.
 *   2. The token has to be sealed before it is stored, and the key belongs
 *      in the server processes, not in a browser.
 *   3. Credentials that are merely saved are a trap: the restaurant thinks
 *      it is connected and finds out at the first order that it is not. So
 *      this asks Meta whether the credentials actually work, and stores the
 *      number and business name Meta reports rather than what was typed.
 *
 * The RLS policy whatsapp_connections_staff_write already allows a staff
 * member with config.whatsapp to own this row. The permission check below
 * is the same rule, applied where the service role has bypassed it.
 */

const GRAPH = process.env.WHATSAPP_API_BASE ?? 'https://graph.facebook.com/v21.0';

type Body = {
  branchId?: string | null;
  wabaId?: string;
  phoneNumberId?: string;
  accessToken?: string;
  appSecret?: string;
  webhookVerifyToken?: string;
};

export async function POST(request: Request) {
  const identity = await getStaffIdentity();
  if (!identity) return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  if (identity.role !== 'owner' && !identity.permissions.has('config.whatsapp')) {
    return NextResponse.json({ error: 'You cannot change the WhatsApp connection.' }, { status: 403 });
  }
  if (!tokenSealingAvailable()) {
    return NextResponse.json(
      { error: 'This server cannot store credentials safely yet (WHATSAPP_TOKEN_KEY is unset). Tell your administrator.' },
      { status: 503 },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Malformed request.' }, { status: 400 });
  }

  const wabaId = body.wabaId?.trim();
  const phoneNumberId = body.phoneNumberId?.trim();
  const accessToken = body.accessToken?.trim();

  if (!wabaId || !phoneNumberId || !accessToken) {
    return NextResponse.json(
      { error: 'The business account id, phone number id and access token are all needed.' },
      { status: 400 },
    );
  }

  // An owner is branchless and may name any of their branches; anyone else
  // is pinned to their own, whatever they send.
  const branchId = identity.branchId ?? body.branchId ?? null;
  if (identity.branchId && body.branchId && body.branchId !== identity.branchId) {
    return NextResponse.json({ error: 'You can only configure your own branch.' }, { status: 403 });
  }

  // --- does Meta agree? ------------------------------------------------
  //
  // Asked before anything is written. A failure here is the restaurant's
  // own credentials being wrong, so the message from Meta is passed back
  // rather than replaced with something vaguer.
  let displayPhoneNumber: string | null = null;
  let businessName: string | null = null;

  try {
    const probe = await fetch(
      `${GRAPH}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
      { headers: { authorization: `Bearer ${accessToken}` }, cache: 'no-store' },
    );
    const reported = (await probe.json()) as {
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
      error?: { message?: string; code?: number };
    };

    if (!probe.ok) {
      const why = reported.error?.message ?? `Meta refused the credentials (HTTP ${probe.status}).`;
      await recordFailure(identity.restaurantId, branchId, String(reported.error?.code ?? probe.status), why);
      return NextResponse.json({ error: why }, { status: 400 });
    }

    displayPhoneNumber = reported.display_phone_number ?? null;
    businessName = reported.verified_name ?? null;
  } catch (e) {
    return NextResponse.json(
      { error: `Could not reach Meta to check the credentials: ${e instanceof Error ? e.message : 'network error'}` },
      { status: 502 },
    );
  }

  // --- store, sealed ---------------------------------------------------
  const sealedToken = sealToken(accessToken);
  const sealedSecret = body.appSecret?.trim() ? sealToken(body.appSecret.trim()) : null;

  const service = createServiceClient();
  const { error: saveFailed } = await service.from('whatsapp_connections').upsert(
    {
      restaurant_id: identity.restaurantId,
      branch_id: branchId,
      provider: 'meta_cloud',
      waba_id: wabaId,
      phone_number_id: phoneNumberId,
      display_phone_number: displayPhoneNumber,
      business_name: businessName,
      access_token_ciphertext: `\\x${sealedToken.ciphertext.toString('hex')}`,
      access_token_key_id: sealedToken.keyId,
      app_secret_ciphertext: sealedSecret ? `\\x${sealedSecret.ciphertext.toString('hex')}` : null,
      webhook_verify_token: body.webhookVerifyToken?.trim() || null,
      connection_status: 'connected',
      last_verified_at: new Date().toISOString(),
      last_error_code: null,
      last_error_detail: null,
      connected_by: identity.staffId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'restaurant_id,branch_id' },
  );

  if (saveFailed) {
    return NextResponse.json({ error: saveFailed.message }, { status: 500 });
  }

  await service.from('audit_logs').insert({
    restaurant_id: identity.restaurantId,
    branch_id: branchId,
    actor_kind: 'staff',
    actor_staff_id: identity.staffId,
    actor_label: identity.fullName,
    action: 'whatsapp.connected',
    entity_table: 'whatsapp_connections',
    reason: `${identity.fullName} connected WhatsApp on ${displayPhoneNumber ?? phoneNumberId}`,
  });

  return NextResponse.json({
    connected: true,
    displayPhoneNumber,
    businessName,
    note: 'Messages still only go out when you switch them on below.',
  });
}

/** Disconnecting: the credentials go, the message history stays. */
export async function DELETE() {
  const identity = await getStaffIdentity();
  if (!identity) return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  if (identity.role !== 'owner' && !identity.permissions.has('config.whatsapp')) {
    return NextResponse.json({ error: 'You cannot change the WhatsApp connection.' }, { status: 403 });
  }

  const service = createServiceClient();
  let query = service
    .from('whatsapp_connections')
    .update({
      access_token_ciphertext: null,
      access_token_key_id: null,
      app_secret_ciphertext: null,
      webhook_verify_token: null,
      connection_status: 'disconnected',
      last_error_code: null,
      last_error_detail: null,
      updated_at: new Date().toISOString(),
    })
    .eq('restaurant_id', identity.restaurantId);

  query = identity.branchId ? query.eq('branch_id', identity.branchId) : query;

  const { error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await service.from('audit_logs').insert({
    restaurant_id: identity.restaurantId,
    branch_id: identity.branchId,
    actor_kind: 'staff',
    actor_staff_id: identity.staffId,
    actor_label: identity.fullName,
    action: 'whatsapp.disconnected',
    entity_table: 'whatsapp_connections',
    reason: `${identity.fullName} disconnected WhatsApp`,
  });

  return NextResponse.json({ connected: false });
}

async function recordFailure(
  restaurantId: string,
  branchId: string | null,
  code: string,
  detail: string,
): Promise<void> {
  // Best effort: the caller is already being told what went wrong, and a
  // failure to write the breadcrumb must not replace Meta's message with a
  // database error.
  const service = createServiceClient();
  const base = service
    .from('whatsapp_connections')
    .update({ connection_status: 'error', last_error_code: code, last_error_detail: detail })
    .eq('restaurant_id', restaurantId);

  // `.eq('branch_id', '')` would be an empty string against a uuid column,
  // which is an error, not a match on null. A branchless owner means every
  // branch of theirs.
  await (branchId ? base.eq('branch_id', branchId) : base);
}
