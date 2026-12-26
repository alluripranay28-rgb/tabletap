/**
 * At most one read in flight per screen. Calls in the same burst share a
 * promise; anything arriving DURING a read schedules a trailing read so a
 * mutation committed after that read began cannot be lost.
 */
export function createRefreshQueue(work: () => Promise<void>, delayMs = 40) {
  let pending = false;
  let running: Promise<void> | null = null;

  return function refresh(): Promise<void> {
    pending = true;
    if (!running) {
      running = (async () => {
        // Yield even at zero delay; this also makes promise assignment safe.
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        try {
          while (pending) {
            pending = false;
            await work();
          }
        } finally {
          running = null;
        }
      })();
    }
    return running;
  };
}
