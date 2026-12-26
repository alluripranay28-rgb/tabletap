import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';
import { GUEST_COOKIE, mintGuestJwt } from '@/lib/session-token';

import { readSessionRequest, validSessionToken } from '@/lib/session-request';
import { sessionRateLimiter } from '@/lib/session-rate-limit';
const cookieName = (id: string) => `${GUEST_COOKIE}_${id.toLowerCase()}`;
type Session = { id: string; restaurant_id: string; branch_id: string; table_id: string };

// Never cache authentication material or send it through a shared CDN cache.
function reply(payload: unknown, status = 200, retryAfter = 0) {
  return NextResponse.json(payload, { status, headers: {
    'Cache-Control': 'no-store, private',
    ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
  } });
}
function limited(seconds: number) {
  return reply({ error: 'rate_limited', message: 'Please try again shortly.' }, 429, seconds);
}

/** QR scan issues a device credential; renewal uses the HttpOnly cookie
 * for that session. New scans never invalidate another device's credential.
 * A legacy explicit session_token can still renew through the old verifier. */
export async function POST(request: NextRequest) {
  const incoming = sessionRateLimiter.incoming();
  if (incoming) return limited(incoming);
  const body = await readSessionRequest(request);
  if ('error' in body) return reply({ error: body.error }, body.status);
  const retry = body.kind === 'scan' ? sessionRateLimiter.scan(body.code) : sessionRateLimiter.renew(body.sessionId);
  if (retry) return limited(retry);
  const service = createServiceClient();

  let session: Session;
  let deviceToken: string | null = null;
  let payload: unknown = null;

  if (body.kind === 'scan') {
    const { data, error } = await service.rpc('open_guest_device', {
      p_public_code: body.code,
      p_guest_count: body.guestCount,
    });
    if (error) {
      if (error.hint === 'qr_inactive') return reply({ error: 'qr_inactive', message: 'This QR code is not active.' }, 400);
      if (error.hint === 'restaurant_inactive') return reply({ error: 'restaurant_inactive', message: 'This restaurant is not currently active.' }, 400);
      return reply({ error: 'open_failed' }, 503);
    }
    const result = data as {
      session_id: string;
      session_token: string;
      restaurant: { id: string };
      branch: { id: string };
      table: { id: string };
    };
    session = {
      id: result.session_id, restaurant_id: result.restaurant.id,
      branch_id: result.branch.id, table_id: result.table.id,
    };
    // Do not return the refresh secret to JavaScript. It lives only in this
    // session's cookie; access JWTs are still returned for PostgREST.
    const { session_token, ...safePayload } = result;
    deviceToken = session_token;
    payload = safePayload;
  } else {
    const { sessionId, legacyToken } = body;
    const cookie = request.cookies.get(cookieName(sessionId))?.value;
    const token = cookie ?? legacyToken;
    if (!validSessionToken(token)) return reply({ error: 'invalid_session_token' }, 401);
    const { data, error } = await service.rpc('renew_guest_device', {
      p_session_id: sessionId, p_token: token,
    });
    if (error) return reply({ error: 'renewal_unavailable' }, 503);
    if (data) session = data as Session;
    else if (cookie === undefined && legacyToken !== null) {
      // Phase-1 explicit API clients can still use the pre-migration verifier.
      // Never fall back for an expired or revoked new cookie.
      const { data: ok, error: verifyError } = await service.rpc('verify_session_token', {
        p_session_id: sessionId, p_token: legacyToken,
      });
      if (verifyError) return reply({ error: 'renewal_unavailable' }, 503);
      if (ok !== true) return reply({ error: 'invalid_session_token' }, 401);
      const { data: legacy, error: lookupError } = await service.from('dining_sessions')
        .select('id, restaurant_id, branch_id, table_id').eq('id', sessionId).single();
      if (lookupError || !legacy) return reply({ error: 'session_not_found' }, 401);
      session = legacy;
    } else return reply({ error: 'invalid_session_token' }, 401);
  }

  const { token: jwt, expiresAt } = await mintGuestJwt({
    dining_session_id: session.id,
    restaurant_id: session.restaurant_id,
    branch_id: session.branch_id,
    table_id: session.table_id,
  });
  const response = reply({ session_id: session.id, access_token: jwt, expires_at: expiresAt, session: payload });
  // Fixed six-hour maximum device lifetime. Renewals do not slide it.
  if (deviceToken) response.cookies.set(cookieName(session.id), deviceToken, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    path: '/api/session', maxAge: 60 * 60 * 6,
  });
  return response;
}
