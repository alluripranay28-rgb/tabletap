import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { env } from './env.ts';
import { log } from './log.ts';

/**
 * The worker's live ear.
 *
 * Until 0096 a push went out when a clock came round: a sweep every twenty
 * seconds turned notifications into queued deliveries, and a drain every
 * ten sent them. Thirty seconds at worst, fifteen on average, and neither
 * clock had any idea an event had happened — each only found out by
 * looking.
 *
 * Now the notification's own INSERT queues the delivery and says so on a
 * private topic, and this sits on that topic. Nothing is polled. The
 * worker is already connected when the event happens, so the work starts
 * on the message rather than on the next tick.
 *
 * WHAT THIS IS CAREFUL ABOUT
 *
 * - The connection. A channel that dies must come back, or the product
 *   silently returns to the one-minute net and nobody notices until a
 *   waiter complains. Every failure state resubscribes with backoff, and
 *   the state is logged both ways so a quiet worker can be told apart
 *   from a working one.
 * - A burst. Ten notifications in one order is ten messages, and ten
 *   overlapping sends would claim each other's rows and waste the
 *   batching the claim was written for. They are coalesced into one run.
 * - Overlap. A run already in flight sets a flag rather than starting a
 *   second; the flag makes it run once more when the first finishes, so
 *   nothing that arrived mid-run waits for the net.
 */

const TOPIC = 'worker:push';

/** 250 ms, then 500, 1s, 2s … capped at 10s, with jitter. */
function backoffMs(attempt: number): number {
  const base = Math.min(250 * 2 ** attempt, 10_000);
  return base / 2 + Math.random() * (base / 2);
}

export function listenForPush(
  client: SupabaseClient,
  drain: () => Promise<void>,
): () => void {
  let channel: RealtimeChannel | null = null;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let coalesce: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  let stopped = false;
  let live = false;
  /**
   * Which attempt a callback belongs to. removeChannel below makes the channel
   * it removes report CLOSED, shortly before the replacement reports
   * SUBSCRIBED; without this the worker hears its own teardown, retries
   * against the healthy channel, and churns from then on. The browser client
   * had the same bug — see apps/web/src/lib/realtime.ts.
   */
  let gen = 0;

  async function run(): Promise<void> {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        await drain();
      } while (again && !stopped);
    } catch (cause) {
      log.error('push drain failed', {
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      running = false;
    }
  }

  /** A burst of notifications is one order; send them in one batch. */
  function nudge(): void {
    if (stopped || coalesce) return;
    coalesce = setTimeout(() => {
      coalesce = null;
      void run();
    }, 40);
  }

  function retry(): void {
    if (stopped || timer) return;
    const wait = backoffMs(attempt);
    attempt += 1;
    timer = setTimeout(() => { timer = null; void connect(); }, wait);
  }

  async function connect(): Promise<void> {
    if (stopped) return;
    if (timer) { clearTimeout(timer); timer = null; }
    const mine = ++gen;

    const previous = channel;
    channel = null;
    if (previous) {
      try { await client.removeChannel(previous); } catch { /* already gone */ }
    }
    if (stopped || mine !== gen) return;

    // The service role key is itself a JWT, and this is a private topic:
    // without this the socket connects as nobody and the subscription is
    // refused. There is no auth session on a worker to read it from.
    try {
      await client.realtime.setAuth(env.serviceRoleKey);
    } catch {
      // Offline. Subscribing will fail too, and that failure schedules
      // the retry — there is nothing better to do from here.
    }
    if (stopped || mine !== gen) return;

    channel = client
      .channel(TOPIC, { config: { private: true } })
      .on('broadcast', { event: 'send' }, () => {
        if (stopped || mine !== gen) return;
        nudge();
      })
      .subscribe((status) => {
        if (stopped || mine !== gen) return;
        if (status === 'SUBSCRIBED') {
          attempt = 0;
          if (!live) { live = true; log.info('listening for push', { topic: TOPIC }); }
          // Anything queued while we were away is already sitting there.
          nudge();
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          if (live) { live = false; log.warn('push listener dropped', { status, topic: TOPIC }); }
          retry();
        }
      });
  }

  void connect();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (coalesce) clearTimeout(coalesce);
    if (channel) void client.removeChannel(channel);
  };
}
