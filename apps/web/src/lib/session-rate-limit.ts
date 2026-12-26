/** Process-local abuse guard for the existing single web container. Bounded
 * memory; never key on credentials or caller-supplied proxy/IP headers.
 * One-minute windows, separate scan/renew budgets, no additional DB round trip.
 * A distributed deployment needs a shared limiter or trusted ingress policy. */
export function createSessionRateLimiter(now = Date.now, windowMs = 60_000, maxKeys = 8192) {
  const buckets = new Map<string, { count: number; until: number }>();
  let sweepAt = 0;
  function take(key: string, limit: number): number {
    const time = now();
    if (time >= sweepAt || buckets.size >= maxKeys) {
      for (const [k, v] of buckets) if (v.until <= time) buckets.delete(k);
      sweepAt = time + windowMs;
    }
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= time) {
      if (!bucket && buckets.size >= maxKeys) return Math.ceil(windowMs / 1000);
      bucket = { count: 0, until: time + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= limit) return Math.max(1, Math.ceil((bucket.until - time) / 1000));
    bucket.count++;
    return 0;
  }
  return {
    // Count all attempts, including malformed and unknown QR requests.
    incoming: () => take('incoming', 3600),
    scan: (code: string) => take('scan:all', 1200) || take('scan:' + code, 60),
    renew: (sessionId: string) => take('renew:all', 2400) || take('renew:' + sessionId, 120),
  };
}
export const sessionRateLimiter = createSessionRateLimiter();
