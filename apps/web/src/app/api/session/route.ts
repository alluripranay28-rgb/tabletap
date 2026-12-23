import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import { GUEST_COOKIE, mintGuestJwt } from '@/lib/session-token';

/**
 * POST /api/session
 *
 * Exchanges a QR scan for a scoped guest JWT.
 *
 * Body: { public_code } to open or join a session, or
 *       { session_id, session_token } to refresh an existing one.
 *
 * This is the only place the service role is used on the guest path, and the
 * only thing it does with it is resolve a QR code and verify a token hash —
 * both before any principal exists. The JWT it returns carries a single
 * dining_session_id claim, which is what confines the guest to their own
 * table for every subsequent request.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const { public_code: publicCode, session_id: sessionId, session_token: sessionToken, guest_count: guestCount } =
    (body ?? {}) as Record<string, unknown>;

  const service = createServiceClient();

  let session: { id: string; restaurant_id: string; branch_id: string; table_id: string };
  let token: string;
  let payload: unknown = null;

  if (typeof publicCode === 'string' && publicCode.length > 0) {
    const { data, error } = await service.rpc('open_table_session', {
      p_public_code: publicCode,
      p_guest_count: typeof guestCount === 'number' ? guestCount : null,
    });
    if (error) {
      // The hint names the rule ('qr_inactive', 'restaurant_inactive'); the
      // message is safe to surface because these functions do not leak
      // anything a person standing at the table cannot already see.
      return NextResponse.json({ error: error.hint ?? 'open_failed', message: error.message }, { status: 400 });
    }
    const result = data as {
      session_id: string;
      session_token: string;
      restaurant: { id: string };
      branch: { id: string };
      table: { id: string };
    };
    session = {
      id: result.session_id,
      restaurant_id: result.restaurant.id,
      branch_id: result.branch.id,
      table_id: result.table.id,
    };
    token = result.session_token;
    payload = result;
  } else if (typeof sessionId === 'string' && typeof sessionToken === 'string') {
    const { data: ok } = await service.rpc('verify_session_token', {
      p_session_id: sessionId,
      p_token: sessionToken,
    });
    if (ok !== true) {
      return NextResponse.json({ error: 'invalid_session_token' }, { status: 401 });
    }
    const { data } = await service
      .from('dining_sessions')
      .select('id, restaurant_id, branch_id, table_id')
      .eq('id', sessionId)
      .single();
    if (!data) return NextResponse.json({ error: 'session_not_found' }, { status: 404 });
    session = data;
    token = sessionToken;
  } else {
    return NextResponse.json({ error: 'public_code_or_session_token_required' }, { status: 400 });
  }

  const { token: jwt, expiresAt } = await mintGuestJwt({
    dining_session_id: session.id,
    restaurant_id: session.restaurant_id,
    branch_id: session.branch_id,
    table_id: session.table_id,
  });

  const response = NextResponse.json({
    session_id: session.id,
    access_token: jwt,
    expires_at: expiresAt,
    session: payload,
  });

  // The long-lived session token stays in an httpOnly cookie so a refresh can
  // mint a new JWT without rescanning. The JWT itself goes to the client,
  // which needs it for Realtime.
  response.cookies.set(GUEST_COOKIE, `${session.id}.${token}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 6,
  });

  return response;
}
