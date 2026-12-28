// Bounded request intake and process-local throttles. Never log bodies, keys,
// email addresses or passwords. Native print agents may omit browser headers.
import { createHmac, randomBytes } from 'node:crypto';

type Failure = { error: string; status: number };
type Success<T> = { value: T };
type Parsed<T> = Failure | Success<T>;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function apiReply(value: unknown, status = 200, retryAfter = 0) {
  return Response.json(value, { status, headers: {
    'Cache-Control': 'private, no-store',
    ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
  } });
}
export const limited = (retry: number) => apiReply({ error: 'Please try again shortly.' }, 429, retry);
export function isCrossOrigin(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  // Same origin from the actual request or the configured public origin
  // (reverse proxies may expose an internal request URL).
  try {
    const app = process.env.NEXT_PUBLIC_APP_URL;
    return origin !== new URL(request.url).origin && (!app || origin !== new URL(app).origin);
  } catch { return true; }
}
export async function readBoundedBytes(request: Request, max: number): Promise<Parsed<Uint8Array<ArrayBuffer>>> {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > max))
    return { error: 'Request too large.', status: 413 };
  if (!request.body) return { value: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        void reader.cancel().catch(() => {});
        return { error: 'Request too large.', status: 413 };
      }
      chunks.push(value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return { value: result };
  } catch { return { error: 'Malformed request.', status: 400 }; }
  finally { reader.releaseLock(); }
}
export async function readJson(request: Request, max = 4096, allowEmpty = false): Promise<Parsed<Record<string, unknown>>> {
  if (isCrossOrigin(request)) return { error: 'Cross-origin request refused.', status: 403 };
  const bytes = await readBoundedBytes(request, max);
  if ('error' in bytes) return bytes;
  if (!bytes.value.length && allowEmpty) return { value: {} };
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return { error: 'Expected JSON.', status: 415 };
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.value));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return { value: value as Record<string, unknown> };
  } catch { return { error: 'Malformed request.', status: 400 }; }
}
export async function readMultipart(request: Request, max: number): Promise<Parsed<FormData>> {
  if (isCrossOrigin(request)) return { error: 'Cross-origin request refused.', status: 403 };
  const type = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(type)) return { error: 'Invalid upload.', status: 415 };
  const bytes = await readBoundedBytes(request, max);
  if ('error' in bytes) return bytes;
  try { return { value: await new Response(bytes.value, { headers: { 'Content-Type': type } }).formData() }; }
  catch { return { error: 'Invalid upload.', status: 400 }; }
}

export function createAbuseLimiter(now = Date.now, maxKeys = 8192) {
  const buckets = new Map<string, { count: number; until: number }>();
  let sweepAt = 0;
  return (key: string, limit: number, windowMs = 60_000) => {
    const t = now();
    if (t >= sweepAt || buckets.size >= maxKeys) {
      for (const [k, v] of buckets) if (v.until <= t) buckets.delete(k);
      sweepAt = t + 60_000;
    }
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= t) {
      if (!bucket && buckets.size >= maxKeys) return Math.ceil(windowMs / 1000);
      bucket = { count: 0, until: t + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= limit) return Math.max(1, Math.ceil((bucket.until - t) / 1000));
    bucket.count++;
    return 0;
  };
}
const take = createAbuseLimiter();
const secret = randomBytes(32);
export const accountKey = (email: string) => createHmac('sha256', secret).update(email.trim().toLowerCase()).digest('hex');
export const apiLimit = (scope: string, key: string, limit: number, windowMs = 60_000) =>
  take(scope + ':' + key, limit, windowMs);
export function parseLogin(value: Record<string, unknown>) {
  if (typeof value.email !== 'string' || typeof value.password !== 'string' ||
      value.email.length > 320 || value.password.length > 1024 || !value.password ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email.trim())) return null;
  return { email: value.email.trim(), password: value.password };
}
