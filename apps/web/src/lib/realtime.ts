'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

/**
 * =====================================================================
 * How many sockets this opens, and why there is a registry in the way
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
 * THE BUG THIS REGISTRY FIXES
 *
 * `supabase.channel(topic)` does NOT create a new channel when one with that
 * topic already exists — it returns the existing one. The manager screen
 * mounts three components (floor plan, bills, complaints) that each call this
 * hook with the same `branch:<id>` scope, so all three were handed the SAME
 * RealtimeChannel. Two things then went wrong:
 *
 *   1. Cleanup was shared. The first of the three to unmount called
 *      `removeChannel()`, which unsubscribes the channel out from under the
 *      two still mounted. Close the complaints panel and the floor plan
 *      silently stops updating — no error, just a board that quietly goes
 *      stale while saying it is live.
 *
 *   2. Only the first subscriber was ever told it was live. The body of
 *      `subscribe()` is wrapped in `if (channelAdapter.isClosed())`, so for
 *      the second and third calls the whole block — every status callback
 *      inside it — is skipped. Their `onStatus` never fired, which meant
 *      `catchUp()` never ran for them: those panels never backfilled what
 *      they missed while the tab was asleep.
 *
 * The fix is to stop handing a raw shared channel to independent callers.
 * One channel per topic is still created, which keeps the socket and the
 * message count where they were, but this module owns it: it fans events out
 * to every listener locally, tells a late joiner the current status itself,
 * and removes the channel only when the last listener has gone.
 */

type Listener = {
  onEvent: (event: RealtimeEvent) => void;
  onStatus: (state: ConnectionState) => void;
};

type Entry = {
  channel: RealtimeChannel;
  listeners: Set<Listener>;
  status: ConnectionState;
};

// Keyed by client first: the staff singleton and a guest's own token-bearing
// client must never share an entry, even for the same topic.
const registries = new WeakMap<SupabaseClient, Map<string, Entry>>();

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
    const created: Entry = {
      channel: null as unknown as RealtimeChannel,
      listeners: new Set(),
      status: 'connecting',
    };
    created.channel = client
      .channel(topic)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'realtime_events',
          filter: `scope_id=eq.${scopeId}`,
        },
        (payload) => {
          for (const l of [...created.listeners]) l.onEvent(payload.new as RealtimeEvent);
        },
      )
      .subscribe((status) => {
        const next: ConnectionState =
          status === 'SUBSCRIBED'
            ? 'live'
            : status === 'CHANNEL_ERROR' || status === 'TIMED_OUT'
              ? 'reconnecting'
              : status === 'CLOSED'
                ? 'offline'
                : 'connecting';
        created.status = next;
        for (const l of [...created.listeners]) l.onStatus(next);
      });
    entry = created;
    byTopic.set(topic, entry);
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
    if (held.listeners.size === 0) {
      byTopic.delete(topic);
      void client.removeChannel(held.channel);
    }
  };
}

/**
 * Subscribes to a branch or session channel and keeps a cursor, so a tab that
 * was asleep or offline catches up deterministically instead of silently
 * missing a food-ready alert.
 *
 * Module 7 asks for automatic reconnection, missed-event recovery and
 * duplicate prevention. Supabase Realtime gives the first; the other two are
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
  onEvent: (event: RealtimeEvent) => void;
  enabled?: boolean;
  client?: SupabaseClient | null;
}) {
  const { scope, scopeId, onEvent, enabled = true, client = null } = opts;
  const [state, setState] = useState<ConnectionState>('connecting');
  const cursor = useRef<number>(0);
  const seen = useRef<Set<string>>(new Set());
  const handler = useRef(onEvent);
  // Kept in a ref so a caller passing a fresh closure each render does not
  // tear down and rebuild the channel. Assigned in an effect, not during
  // render: React may render without committing, and a ref written on a
  // discarded render would point at a handler that never mounted.
  useEffect(() => {
    handler.current = onEvent;
  });

  const dispatch = useCallback((event: RealtimeEvent) => {
    if (seen.current.has(event.event_uid)) return;
    seen.current.add(event.event_uid);
    // Bound the de-duplication set; a long dinner service can produce
    // thousands of events and this runs in a tab left open all day.
    if (seen.current.size > 2000) {
      seen.current = new Set(Array.from(seen.current).slice(-1000));
    }
    if (event.id > cursor.current) cursor.current = event.id;
    handler.current(event);
  }, []);

  useEffect(() => {
    if (!enabled || !scopeId) return;
    const supabase = client ?? createClient();
    let cancelled = false;

    async function catchUp() {
      const { data, error } = await supabase
        .from('realtime_events')
        .select('*')
        .eq('scope', scope)
        .eq('scope_id', scopeId)
        .gt('id', cursor.current)
        .order('id', { ascending: true })
        .limit(500);
      if (cancelled || error || !data) return;
      for (const row of data) dispatch(row as RealtimeEvent);
    }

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

    // A phone that was locked fires neither a reconnect nor a push.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void catchUp();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      leave();
    };
  }, [scope, scopeId, enabled, client, dispatch]);

  return { state, cursor };
}
