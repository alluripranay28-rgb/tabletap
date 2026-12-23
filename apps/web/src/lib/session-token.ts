import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '@/lib/env';

/**
 * Guest tokens.
 *
 * A dining guest is not an auth.users row — module 2 forbids making them
 * register. Instead the QR scan returns an opaque session token (whose hash
 * alone is stored), and this module exchanges that token for a short-lived
 * JWT carrying a `dining_session_id` claim.
 *
 * That claim is what app.current_dining_session_id() reads, and therefore the
 * entire basis on which a guest can see their own table and nothing else. It
 * is signed with the project's JWT secret so PostgREST and Realtime both
 * accept it, which is what lets the guest's own browser subscribe to their
 * table's channel without a server relay.
 *
 * The token deliberately carries no personal data, and expires in an hour —
 * long enough for a meal, short enough that a forgotten tab goes stale.
 */

const ISSUER = 'tabletap';
const TTL_SECONDS = 60 * 60;

/**
 * A guest arrives as `anon`, not `authenticated`.
 *
 * Migration 0025 grants anon SELECT and nothing else, on the reasoning that
 * every change a guest makes — placing an order, requesting the bill,
 * claiming a payment — goes through a SECURITY DEFINER function, so there is
 * no reason to hand them DML at all. Minting `authenticated` would hand them
 * table-level INSERT, UPDATE and DELETE and leave RLS as the only thing
 * standing in the way; `anon` means the privilege is not there to abuse.
 *
 * It is also what the test suite exercises: every guest assertion in
 * scripts/test-flow.mjs runs as anon.
 */
const GUEST_ROLE = 'anon';

export type GuestClaims = {
  dining_session_id: string;
  restaurant_id: string;
  branch_id: string;
  table_id: string;
};

function secret() {
  return new TextEncoder().encode(env.jwtSecret());
}

export async function mintGuestJwt(claims: GuestClaims): Promise<{ token: string; expiresAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + TTL_SECONDS;

  const token = await new SignJWT({
    // `role` is what PostgREST and Realtime use to pick the database role.
    // No `sub`, because there is no user: this is a table, for an hour.
    role: GUEST_ROLE,
    ...claims,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt(now)
    .setExpirationTime(expiresAt)
    .setIssuer(ISSUER)
    .setAudience(GUEST_ROLE)
    .sign(secret());

  return { token, expiresAt };
}

export async function readGuestJwt(token: string): Promise<GuestClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secret(), {
      issuer: ISSUER,
      audience: GUEST_ROLE,
    });
    if (typeof payload.dining_session_id !== 'string') return null;
    return {
      dining_session_id: payload.dining_session_id,
      restaurant_id: String(payload.restaurant_id),
      branch_id: String(payload.branch_id),
      table_id: String(payload.table_id),
    };
  } catch {
    return null;
  }
}

export const GUEST_COOKIE = 'tt_guest';
