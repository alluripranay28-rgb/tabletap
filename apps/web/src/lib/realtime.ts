'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { replayPages } from './replay-pages';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

/**
 * =====================================================================
 * How an event reaches a screen, and what used to go wrong on the way
 * =====================================================================
 *
 * One browser tab holds ONE WebSocket, and every subscription in it is a
 * channel multiplexed over that socket. Two things make that true:
 *
 *   - `createBrowserClient` from @supabase/ssr memoises in the browser, so
 *     every `createClient()` call across every staff screen hands back the
 *     same client, and therefore the same RealtimeClient and socket.
 *   - a waiter watching five tables subscribes to `branch:<id>` once, not
 *     per table. Only a guest's own phone opens a `session:<id>` channel,
 *     and that one has to be separate: it carries the guest's scoped JWT
 *     rather than a staff cookie, so it cannot share the staff client.
 *
 * So the connection count Supabase bills for is devices, not tables.
 *
 * WHY BROADCAST AND NOT postgres_changes
 *
 * Measured against this project, from one client:
 *
 *   plain HTTP round trip          ~170 ms
 *   postgres_changes                median 648 ms, worst 4478 ms
 *   broadcast on the same topic     median 156 ms, worst 488 ms
 *
 * 156 ms is the round trip; the broadcast path adds nothing measurable.
 * postgres_changes spent the difference decoding the write-ahead log and
 * running the row-level security policy once per subscriber — work that
 * the row had already had done to it when it was written. Migration 0095
 * puts a trigger on realtime_events that hands each row straight to the
 * broadcast system, and this listens for that.
 *
 * The TABLE IS STILL THE AUTHORITY. A broadcast is fire-and-forget: if it
 * is dropped, nothing retries it. The row is committed regardless, and
 * `catchUp` below reads everything after the cursor on every connect and
 * every wake. A missed broadcast costs latency, never an event.
 *
 * THREE BUGS THIS FILE HAS HAD
 *
 * 1. `supabase.channel(topic)` returns an EXISTING channel rather than a
 *    new one. Three panels on the manager screen shared one channel, so
 *    the first to unmount unsubscribed it out from under the other two,
 *    and only the first was ever told it was live. Fixed by the registry:
 *    one channel per topic, owned here, fanned out locally, removed only
 *    when the last listener goes.
 *
 * 2. A channel that died stayed dead. `subscribe()` was called once, and
 *    CHANNEL_ERROR, TIMED_OUT and CLOSED were reported to the screen and
 *    otherwise ignored — the dead channel stayed in the registry, so every
 *    later mount was handed the corpse and every screen sat on "offline"
 *    until the tab was reloaded. That is what a staff phone experiences as
 *    the connection dropping and never coming back. Fixed by reconnecting
 *    with backoff, and by reviving on wake.
 *
 * 3. Nothing refreshed the socket's token. A tab asleep past the access
 *    token's expiry woke with a socket the server would no longer talk to.
 *    `setAuth()` is now called before every (re)subscribe.
 *
 * WHAT THIS CANNOT DO
 *
 * Keep a socket open on a locked phone. The browser throttles the
 * heartbeat, the server stops hearing it, and the socket closes — no
 * client code changes that. Web push (module 62) is the path to a device
 * that is not awake, and 0095 cut the queue sweep from twenty seconds to
 * five. This file's job is to be instant while the screen is in front of
 * somebody, and to come back correct the moment it is again.
 */

type Listener = {
  onEvent: (event: RealtimeEvent) => void;
  onStatus: (state: ConnectionState) => void;
};

type Entry = {
  client: SupabaseClient;
  topic: string;
  channel: RealtimeChannel | null;
  listeners: Set<Listener>;
  status: ConnectionState;
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
  torn: boolean;
  /**
   * Which attempt a callback belongs to. Removing a channel makes IT report
   * CLOSED, so without this a reconnect hears its own teardown and queues a
   * retry against the healthy channel that just replaced it — see connect().
   */
  gen: number;
  connecting: boolean;
};

// Keyed by client first: the staff singleton and a guest's own token-bearing
// client must never share an entry, even for the same topic.
const registries = new WeakMap<SupabaseClient, Map<string, Entry>>();

// A WeakMap cannot be walked, and waking every subscription needs a walk.
const living = new Set<Entry>();
// A quick disable/re-enable must not get the channel being removed.
const removals = new WeakMap<SupabaseClient, Map<string, Promise<unknown>>>();
function removeTracked(entry: Entry, channel: RealtimeChannel) {
  let slots = removals.get(entry.client);
  if (!slots) { slots = new Map(); removals.set(entry.client, slots); }
  const held = slots;
  const pending = Promise.resolve(entry.client.removeChannel(channel)).catch(() => undefined);
  held.set(entry.topic, pending);
  void pending.finally(() => { if (held.get(entry.topic) === pending) held.delete(entry.topic); });
  return pending;
}

function announce(entry: Entry, next: ConnectionState) {
  entry.status = next;
  for (const l of [...entry.listeners]) l.onStatus(next);
}

/** 250 ms, then 500, 1s, 2s, 4s, capped at 10s, with jitter so a restarted
 *  realtime server is not hit by every tablet in the restaurant at once. */
function backoffMs(attempt: number): number {
  const base = Math.min(250 * 2 ** attempt, 10_000);
  return base / 2 + Math.random() * (base / 2);
}

function scheduleRetry(entry: Entry) {
  if (entry.torn || entry.timer) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) { announce(entry, 'offline'); return; }
  const wait = backoffMs(entry.attempt);
  entry.attempt += 1;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void connect(entry);
  }, wait);
}

async function connect(entry: Entry) {
  if (entry.torn || entry.connecting) return;
  entry.connecting = true;
  try {
    await removals.get(entry.client)?.get(entry.topic);
    await connectChannel(entry);
  } finally {
    entry.connecting = false;
  }
}

async function connectChannel(entry: Entry) {
  if (entry.torn) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) { announce(entry, 'offline'); return; }
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  // Every attempt is numbered, and a callback that is not from the current
  // one is ignored. This is not tidiness: removeChannel below makes the
  // channel it removes report CLOSED, about a tenth of a second before the
  // replacement reports SUBSCRIBED. Measured against this project, on a
  // reconnect:
  //
  //   +3038 ms  connect -> generation 2
  //   +3040 ms    gen 1 -> CLOSED        <- our own teardown
  //   +3167 ms    gen 2 -> SUBSCRIBED
  //
  // Without the number, that CLOSED looks like the server dropping us, so a
  // retry is queued; it fires after the backoff, tears down the healthy
  // channel, and the new teardown queues another. One dropped socket and the
  // connection never settles again — it churns, with a gap on every cycle.
  // That is what "it goes slow every now and then" was.
  const mine = ++entry.gen;

  // Drop the previous channel before making another, or the client keeps a
  // dead one under the same topic and hands it back instead of the new one.
  const previous = entry.channel;
  entry.channel = null;
  if (previous) {
    try {
      await removeTracked(entry, previous);
    } catch {
      // Already gone, or the socket is down. Either way there is nothing to
      // remove and nothing to report: the point was to stop reusing it.
    }
  }
  if (entry.torn || mine !== entry.gen) return;

  // A token that expired while the tab was asleep is the usual reason a
  // wake does not reconnect. Refresh before subscribing, not after.
  try {
    await entry.client.realtime.setAuth();
  } catch {
    // Offline, most likely. Subscribing will fail too, and that failure is
    // what schedules the retry — there is no better answer here than to go
    // on and let the status callback decide.
  }
  if (entry.torn || mine !== entry.gen) return;

  if (entry.status !== 'live') announce(entry, entry.attempt === 0 ? 'connecting' : 'reconnecting');

  const channel = entry.client
    .channel(entry.topic, { config: { private: true } })
    .on('broadcast', { event: 'event' }, (message) => {
      if (entry.torn || mine !== entry.gen) return;
      const row = (message as { payload?: unknown }).payload;
      if (!row) return;
      for (const l of [...entry.listeners]) l.onEvent(row as RealtimeEvent);
    })
    .subscribe((status) => {
      if (entry.torn || mine !== entry.gen) return;
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0;
        announce(entry, 'live');
        return;
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        announce(entry, 'reconnecting');
        scheduleRetry(entry);
        return;
      }
      if (status === 'CLOSED') {
        // CLOSED arrives both when the server drops us and when we remove the
        // channel ourselves. The generation check above is what tells those
        // apart; `torn` alone does not, because a reconnect is not a teardown.
        announce(entry, 'reconnecting');
        scheduleRetry(entry);
      }
    });

  entry.channel = channel;
}

/** Called when the device wakes or the network returns: anything not live
 *  tries again at once rather than waiting out its backoff. */
function reviveAll() {
  for (const entry of living) {
    if (entry.torn || entry.status === 'live') continue;
    entry.attempt = 0;
    scheduleRetry(entry);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reviveAll();
  });
  window.addEventListener('online', reviveAll);
  window.addEventListener('offline', () => {
    for (const entry of living) {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      announce(entry, 'offline');
    }
  });
  // A socket the browser closed while the page was in the back/forward
  // cache reports neither of the above on the way back in.
  window.addEventListener('pageshow', reviveAll);
}

function subscribeShared(
  client: SupabaseClient,
  scope: 'branch' | 'session',
  scopeId: string,
  listener: Listener,
): () => void {
  let byTopic = registries.get(client);
  if (!byTopic) {
    byTopic = new Map();
    registries.set(client, byTopic);
  }

  const topic = `${scope}:${scopeId}`;
  let entry = byTopic.get(topic);

  if (!entry) {
    entry = {
      client, topic,
      channel: null,
      listeners: new Set(),
      status: 'connecting',
      attempt: 0,
      timer: null,
      torn: false,
      gen: 0,
      connecting: false,
    };
    byTopic.set(topic, entry);
    living.add(entry);
    void connect(entry);
  }

  const held = entry;
  held.listeners.add(listener);

  // A listener that arrives after the channel went live has already missed
  // the subscribe callback, so tell it where things stand. Without this it
  // would wait forever for a status it can no longer be sent — and never
  // run its catch-up.
  if (held.status === 'live') listener.onStatus('live');

  return () => {
    held.listeners.delete(listener);
    if (held.listeners.size > 0) return;
    held.torn = true;
    if (held.timer) {
      clearTimeout(held.timer);
      held.timer = null;
    }
    living.delete(held);
    byTopic.delete(topic);
    if (held.channel) void removeTracked(held, held.channel);
  };
}

/**
 * Subscribes to a branch or session channel and keeps a cursor, so a tab that
 * was asleep or offline catches up deterministically instead of silently
 * missing a food-ready alert.
 *
 * Module 7 asks for automatic reconnection, missed-event recovery and
 * duplicate prevention. The registry above gives the first; the other two are
 * this hook's job:
 *   - recovery: on (re)connect, read realtime_events after the last id seen
 *   - de-duplication: ignore any event_uid already processed
 *
 * The cursor is the authority. A live push that arrives twice, or a replayed
 * row that was also pushed, is dropped on event_uid.
 *
 * Staff screens get the cookie-authenticated client by default. A guest has
 * no cookie session, so the guest app passes its own client carrying the
 * scoped session JWT; the channel is then authorised by that claim and the
 * catch-up query runs under the same guest policies.
 */
export function useRealtimeFeed(opts: {
  scope: 'branch' | 'session';
  scopeId: string;
  onEvent: (event: RealtimeEvent, replayed?: boolean) => void;
  onRecover?: () => void | Promise<void>;
  /** Snapshot-only consumers do not need historical notification rows. */
  snapshotOnly?: boolean;
  enabled?: boolean;
  client?: SupabaseClient | null;
}) {
  const { scope, scopeId, onEvent, onRecover, snapshotOnly = false, enabled = true, client = null } = opts;
  const [state, setState] = useState<ConnectionState>('connecting');
  const cursor = useRef<number>(0);
  const seen = useRef<Map<string, number>>(new Map());
  const baseline = useRef<number | null>(null);
  const handler = useRef(onEvent);
  const recovery = useRef(onRecover);
  const identity = useRef<{ scope: string; scopeId: string; client: SupabaseClient | null } | null>(null);
  // Kept in a ref so a caller passing a fresh closure each render does not
  // tear down and rebuild the channel. Assigned in an effect, not during
  // render: React may render without committing, and a ref written on a
  // discarded render would point at a handler that never mounted.
  useEffect(() => {
    handler.current = onEvent;
    recovery.current = onRecover;
  });

  const dispatch = useCallback((event: RealtimeEvent, replayed = false) => {
    if (seen.current.has(event.event_uid)) return;
    seen.current.set(event.event_uid, event.id);
    // Snapshot-only consumers have no historical alert replay to protect.
    if (snapshotOnly && seen.current.size > 2000) {
      seen.current = new Map(Array.from(seen.current).slice(-1000));
    }
    // Live broadcasts must not move the replay checkpoint ahead of gaps.
    handler.current(event, replayed);
  }, [snapshotOnly]);

  useEffect(() => {
    if (!enabled || !scopeId) return;
    const supabase = client ?? createClient();
    let cancelled = false;
    if (identity.current?.scope !== scope || identity.current.scopeId !== scopeId || identity.current.client !== client) {
      cursor.current = 0;
      seen.current.clear();
      baseline.current = null;
      identity.current = { scope, scopeId, client };
    }
    let replaying = false;
    let pending = false;
    let continuation: ReturnType<typeof setTimeout> | undefined;
    let periodic: ReturnType<typeof setTimeout> | undefined;

    async function catchUp() {
      pending = true;
      if (replaying || cancelled) return;
      replaying = true;
      try {
        pending = false;
        // The authoritative screen snapshot covers state before the first
        // subscription. Do not play yesterday's kitchen voice alerts on
        // initial entry; checkpoint the existing ledger head instead.
        if (!snapshotOnly && baseline.current === null && recovery.current) {
          const { data, error } = await supabase.from('realtime_events')
            .select('id').eq('scope', scope).eq('scope_id', scopeId)
            .order('id', { ascending: false }).limit(1);
          if (cancelled) return;
          if (!error && data) {
            baseline.current = Number(data[0]?.id ?? 0);
            cursor.current = baseline.current;
          }
        }

        if (!snapshotOnly && (!recovery.current || baseline.current !== null)) {
          // An overlap catches lower IDs committed after a higher sequence
          // number, while the snapshot remains the correctness fallback.
          const checkpoint = { current: Math.max(baseline.current ?? 0, cursor.current - 1000) };
          const complete = await replayPages<RealtimeEvent>(
            checkpoint,
            async (after) => {
              const { data, error } = await supabase.from('realtime_events')
                .select('*').eq('scope', scope).eq('scope_id', scopeId)
                .gt('id', after).order('id', { ascending: true }).limit(500);
              return error || !data ? null : data as RealtimeEvent[];
            },
            (event) => dispatch(event, true),
            () => cancelled,
            500,
            4,
          );
          if (!cancelled) {
            cursor.current = Math.max(cursor.current, checkpoint.current);
            // Only evict events older than the next replay overlap. Live
            // broadcasts beyond the checkpoint must stay deduplicated.
            for (const [uid, id] of seen.current) {
              if (id <= Math.max(baseline.current ?? 0, cursor.current - 1000)) seen.current.delete(uid);
            }
            if (complete === 'more') pending = true;
          }
        }
        if (!cancelled) await recovery.current?.();
      } catch {
        // A network failure must not leave an unhandled rejection or a
        // permanently locked recovery. The periodic/wake path retries.
      } finally {
        replaying = false;
        if (pending && !cancelled) {
          clearTimeout(continuation);
          continuation = setTimeout(() => void catchUp(), 100);
        }
      }
    }

    // Visible staff reconcile periodically even if a broadcast disappears
    // without a channel disconnect. Guest version reconciliation is cheaper
    // and already handled in the guest screen.
    function scheduleReconcile() {
      if (cancelled || scope !== 'branch') return;
      periodic = setTimeout(async () => {
        if (document.visibilityState === 'visible' && navigator.onLine) await catchUp();
        scheduleReconcile();
      }, 45_000 + Math.random() * 15_000);
    }
    scheduleReconcile();

    const leave = subscribeShared(supabase, scope, scopeId, {
      onEvent: (event) => {
        if (!cancelled) dispatch(event);
      },
      onStatus: (next) => {
        if (cancelled) return;
        setState(next);
        // Always catch up *after* subscribing, never before: the other order
        // leaves a gap between the query and the subscription.
        if (next === 'live') void catchUp();
      },
    });

    // A phone that was locked fires neither a reconnect nor a push. The
    // registry wakes the socket; this reads whatever was missed while it
    // was down, which is the half the socket cannot do for itself.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void catchUp();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    window.addEventListener('pageshow', onVisible);

    return () => {
      cancelled = true;
      clearTimeout(continuation);
      clearTimeout(periodic);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      window.removeEventListener('pageshow', onVisible);
      leave();
    };
  }, [scope, scopeId, enabled, client, dispatch, snapshotOnly]);

  return { state, cursor };
}
