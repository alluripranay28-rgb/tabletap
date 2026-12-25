/** Process-local, bounded public-content cache. Version is checked by the
 * caller against the authoritative database on every scan. Never use for
 * authenticated/operational reads. Errors and stale-version results aren't
 * reused for a newer version; concurrent misses share the same load. */
export function createVersionedCache<T>(maxEntries = 128, ttlMs = 300_000) {
  const entries = new Map<string, { expires: number; value: Promise<T> }>();
  return async (key: string, version: string, load: () => Promise<T>): Promise<T> => {
    const cacheKey = JSON.stringify([key, version]);
    const current = entries.get(cacheKey);
    if (current && current.expires > Date.now()) return current.value;
    entries.delete(cacheKey);
    const value = Promise.resolve().then(load);
    const entry = { expires: Date.now() + ttlMs, value };
    entries.set(cacheKey, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    try {
      return await value;
    } catch (error) {
      if (entries.get(cacheKey) === entry) entries.delete(cacheKey);
      throw error;
    }
  };
}
