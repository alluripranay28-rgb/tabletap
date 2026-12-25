/**
 * Fixed-window invalidation batching. A mutation can request an immediate
 * refresh and await the snapshot taken AFTER it. In-flight reads are never
 * overlapped; requests that arrive during a read share one trailing read.
 */
export function createRefreshQueue(read: () => Promise<void>, delayMs = 120) {
  type Waiter = { resolve: () => void; reject: (cause: unknown) => void };
  let pending: Waiter[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let urgent = false;

  function arm() {
    if (running || timer || !pending.length) return;
    if (urgent) {
      void drain();
    } else {
      timer = setTimeout(() => {
        timer = null;
        void drain();
      }, delayMs);
    }
  }

  async function drain() {
    if (running || !pending.length) return;
    running = true;
    urgent = false;
    const batch = pending;
    pending = [];
    try {
      await read();
      for (const waiter of batch) waiter.resolve();
    } catch (cause) {
      for (const waiter of batch) waiter.reject(cause);
    } finally {
      running = false;
      arm();
    }
  }

  function request(immediate = false): Promise<void> {
    const result = new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    if (immediate) {
      urgent = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
    arm();
    return result;
  }

  return {
    flush: () => request(true),
    invalidate: () => {
      void request().catch((cause: unknown) => console.warn('Realtime refresh failed', cause));
    },
    cancelPending: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      urgent = false;
      const batch = pending;
      pending = [];
      for (const waiter of batch) waiter.resolve();
    },
  };
}
