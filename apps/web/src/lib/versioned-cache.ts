/** Process-local, bounded public-content cache. Version is checked by the
 * caller against the authoritative database on every scan. Never use for
 * authenticated/operational reads. Errors and stale-version results aren't
 * reused for a newer version; concurrent misses share the same load. */
export function createVersionedCache<T>(maxEntries = 128, ttlMs = 300_000) {
  const entries = new Map<string, { version: string; expires: number; value: Promise<T> }>();
  return async (key: string, version: string, load: () => Promise<T>): Promise<T> => {
    const current = entries.get(key);
    if (current?.version === version && current.expires > Date.now()) {
      // Most recently accessed restaurants stay resident; older revisions
      // no longer consume a separate cache slot.
      entries.delete(key);
      entries.set(key, current);
      return current.value;
    }
    entries.delete(key);
    const value = Promise.resolve().then(load);
    const entry = { version, expires: Date.now() + ttlMs, value };
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    try {
      return await value;
    } catch (error) {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    }
  };
}
