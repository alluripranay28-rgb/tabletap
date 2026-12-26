/** Small, bounded JSON requests: prevent large or malformed bodies from reaching
 * the privileged guest RPCs. Never log the body or a device credential. */
const MAX_BYTES = 4096;
const qrPattern = /^[A-Za-z0-9_-]{8,32}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validSessionToken = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);

export type SessionRequest =
  | { kind: 'scan'; code: string; guestCount: number | null }
  | { kind: 'renew'; sessionId: string; legacyToken: string | null };
export type SessionRequestError = { error: string; status: number };

export function parseSessionRequest(body: unknown): SessionRequest | SessionRequestError {
  const invalid = { error: 'invalid_body', status: 400 };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid;
  const b = body as Record<string, unknown>;
  if (b.public_code !== undefined) {
    if (typeof b.public_code !== 'string' || !qrPattern.test(b.public_code) ||
        b.session_id !== undefined || b.session_token !== undefined) return invalid;
    const count = b.guest_count;
    if (count != null && (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 60)) return invalid;
    return { kind: 'scan', code: b.public_code, guestCount: (count as number | null | undefined) ?? null };
  }
  if (typeof b.session_id === 'string' && uuidPattern.test(b.session_id)) {
    if (b.guest_count !== undefined) return invalid;
    if (b.session_token != null && !validSessionToken(b.session_token))
      return { error: 'invalid_session_token', status: 401 };
    return { kind: 'renew', sessionId: b.session_id.toLowerCase(), legacyToken: (b.session_token as string | null | undefined) ?? null };
  }
  return { error: 'public_code_or_session_token_required', status: 400 };
}

export async function readSessionRequest(request: Request): Promise<SessionRequest | SessionRequestError> {
  // Same-origin browser requests and non-browser JSON clients remain supported.
  // Cross-site browser writes are unnecessary for QR access.
  if (request.headers.get('sec-fetch-site') === 'cross-site') return { error: 'cross_site_request', status: 403 };
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return { error: 'unsupported_media_type', status: 415 };
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES))
    return { error: 'body_too_large', status: 413 };
  if (!request.body) return { error: 'invalid_body', status: 400 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return { error: 'body_too_large', status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return parseSessionRequest(JSON.parse(text));
  } catch { return { error: 'invalid_body', status: 400 }; }
  finally { reader.releaseLock(); }
}
