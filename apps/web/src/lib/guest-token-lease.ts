export type GuestToken = { session_id: string; access_token: string; expires_at: number };
export class GuestRenewalDenied extends Error {}

/**
 * Stable per-session token provider shared by HTTP and Realtime. One
 * concurrent renewal, a random early-renewal window, and temporary failure
 * backoff. Never re-open a table as a side effect of a renewal.
 */
export function createGuestTokenLease(
  initial: GuestToken,
  renew: (sessionId: string) => Promise<GuestToken>,
  now = () => Date.now(),
  random = Math.random,
) {
  let current = initial;
  let pending: Promise<string> | null = null;
  let retryAt = 0;
  let failures = 0;
  let denied = false;
  const earlyMs = 180_000 + Math.floor(random() * 120_000);
  async function getToken(): Promise<string> {
    const time = now();
    if (current.expires_at * 1000 - time > earlyMs) return current.access_token;
    if (pending) return pending;
    if (denied || time < retryAt) {
      if (current.expires_at * 1000 > time) return current.access_token;
      throw new Error('Guest session needs renewal');
    }
    pending = Promise.resolve().then(async () => {
      try {
        const next = await renew(initial.session_id);
        if (next.session_id !== initial.session_id || !next.access_token || !Number.isFinite(next.expires_at) || next.expires_at * 1000 <= now()) {
          throw new GuestRenewalDenied('Invalid session renewal');
        }
        current = next;
        failures = 0;
        retryAt = 0;
        return current.access_token;
      } catch (error) {
        denied = error instanceof GuestRenewalDenied;
        failures += 1;
        retryAt = now() + Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5)) * (0.5 + random() * 0.5);
        if (current.expires_at * 1000 > now()) return current.access_token;
        throw error;
      } finally { pending = null; }
    });
    return pending;
  }
  return { getToken, isDenied: () => denied };
}
