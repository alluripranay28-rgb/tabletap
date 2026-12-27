/** Healthy realtime still gets a periodic durable catch-up in case a broadcast
 * was lost. Keep it comfortably inside the existing two-minute freshness window. */
export const VOICE_HEALTHY_POLL_MS = 60_000;
export const VOICE_DEGRADED_POLL_MS = 20_000;
export const VOICE_MAX_ATTEMPTS = 4;
export function voiceRetryDelay(attempt: number) {
  return Math.min(10_000, 2_000 * 2 ** Math.max(0, attempt - 1));
}
export function notificationId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('id' in payload)) return null;
  const id = payload.id;
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
