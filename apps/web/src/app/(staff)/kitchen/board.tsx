'use client';

import { useCallback, useMemo, useOptimistic, useState, useTransition } from 'react';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { adjustOrderEta, updateKitchenItemStatus } from '@/lib/rpc';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { useVoiceAnnouncer } from '@/lib/voice';
import { ConnectionBadge } from '@/components/connection-badge';
import { EmptyState, Pill } from '@/components/ui';

export type QueueRow = {
  order_item_id: string;
  order_id: string;
  estimated_ready_at: string | null;
  order_number: number;
  table_label: string;
  station_id: string | null;
  station_name: string | null;
  item_name_snapshot: string;
  variant_name_snapshot: string | null;
  quantity: number;
  cooking_instructions: string | null;
  addons: string | null;
  status: string;
  age_minutes: number;
  minutes_overdue: number;
  is_priority: boolean;
  is_additional_order: boolean;
  is_complimentary: boolean;
};

/**
 * Accepting is starting. A cook reads a ticket, decides it can be made and
 * puts a pan on; those are one motion, so the board asks for one tap, not
 * two. `accepted` stays in the ladder for rows that are already sitting in
 * it — they still offer "Start cooking" — but nothing new lands there.
 */
const NEXT_STATUS: Record<string, 'accepted' | 'preparing' | 'ready' | null> = {
  pending: 'preparing',
  accepted: 'preparing',
  preparing: 'ready',
  ready: null,
};

const ACTION_LABEL: Record<string, string> = {
  pending: 'Accept',
  accepted: 'Start cooking',
  preparing: 'Mark ready',
};

/**
 * The board's three lanes.
 *
 * An item has four statuses and the board has three columns, because
 * `accepted` and `preparing` are not two places an item sits — they are the
 * same place, with and without a pan on the heat. A cook scanning the board
 * wants to know what has not been looked at, what is in hand, and what is
 * waiting to be carried out; splitting the middle into two would put the
 * same dish in two columns over its life for no decision anyone makes.
 *
 * Since accepting puts the dish straight on the heat, a new ticket enters
 * this lane already cooking. The older `accepted` state is still drawn
 * where it is found — "not started", with its own "Start cooking" — so a
 * row left over from the previous way of working can still be moved on.
 */
const LANES = [
  {
    key: 'to_accept',
    title: 'To accept',
    blurb: 'Nobody has looked at these yet',
    statuses: ['pending'],
    tone: 'border-warn-soft',
  },
  {
    key: 'preparing',
    title: 'Preparing',
    blurb: 'Taken on, in hand',
    statuses: ['accepted', 'preparing'],
    tone: 'border-sky-300',
  },
  {
    key: 'ready',
    title: 'Ready',
    blurb: 'Waiting to be carried out',
    statuses: ['ready'],
    tone: 'border-ok-soft',
  },
] as const;

export function KitchenBoard({
  initialQueue,
  stations,
  branchId,
  soundEnabled,
  soundLanguage,
}: {
  initialQueue: QueueRow[];
  stations: Array<{ id: string; name: string }>;
  branchId: string;
  soundEnabled: boolean;
  soundLanguage: string;
}) {
  // A cook's hands are in a pan. The board is the record; this is what
  // reaches them without one.
  const announce = useVoiceAnnouncer({ enabled: soundEnabled, language: soundLanguage });
  const [queue, setQueue] = useState(initialQueue);
  const [station, setStation] = useState<string | 'all'>('all');
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [etaEdit, setEtaEdit] = useState<{ orderId: string; minutes: string } | null>(null);
  const [etaBusy, setEtaBusy] = useState(false);

  // Optimistic status so a tap on a wall tablet feels immediate; the realtime
  // event that follows reconciles it.
  const [optimistic, applyOptimistic] = useOptimistic(
    queue,
    (rows: QueueRow[], change: { id: string; status: string }) =>
      rows.map((r) => (r.order_item_id === change.id ? { ...r, status: change.status } : r)),
  );

  const readSnapshot = useCallback(async () => {
    const { data } = await createClient()
      .from('v_kitchen_queue')
      .select('*')
      .order('is_priority', { ascending: false })
      .order('placed_at', { ascending: true });
    if (data) setQueue(data as QueueRow[]);
  }, []);

  const refresh = useRefreshQueue(readSnapshot);

  const onEvent = useCallback(
    (event: RealtimeEvent, replayed?: boolean) => {
      // Anything that changes what the kitchen must cook: a new order, a
      // modification, a cancellation, or another station moving an item.
      if (!replayed && (event.event_key.startsWith('order.') || event.event_key.startsWith('item.'))) {
        void refresh();
      }
      void announce(event);
    },
    [refresh, announce],
  );

  const { state } = useRealtimeFeed({ scope: 'branch', scopeId: branchId, onEvent, onRecover: refresh, enabled: !!branchId });

  const visible = useMemo(
    () => (station === 'all' ? optimistic : optimistic.filter((r) => r.station_id === station)),
    [optimistic, station],
  );

  /**
   * The three lanes, each still grouped by table and order inside.
   *
   * An order's items can sit at different statuses — the naan is ready while
   * the curry is still on — so one table appears in more than one lane,
   * carrying only the items that lane is about. That is the point of the
   * board rather than a flaw in it: the question a cook asks is "what is
   * waiting on me", not "what did table four order".
   */
  const lanes = useMemo(
    () =>
      LANES.map((lane) => {
        const groups = new Map<string, QueueRow[]>();
        let items = 0;
        for (const row of visible) {
          if (!(lane.statuses as readonly string[]).includes(row.status)) continue;
          items += 1;
          const key = `${row.table_label}#${row.order_number}`;
          const existing = groups.get(key);
          if (existing) existing.push(row);
          else groups.set(key, [row]);
        }
        return { lane, groups: [...groups.entries()], items };
      }),
    [visible],
  );

  const total = lanes.reduce((n, l) => n + l.items, 0);

  /**
   * Accept a whole ticket at once.
   *
   * Accepting is not a per-dish judgement the way "ready" is: a cook reads
   * the ticket, sees it can be made, and says so. Asking them to tap the
   * same answer four times for one order is four chances to accept three
   * of them and leave the fourth sitting in the lane, which then reads as
   * an order the kitchen has not seen. Ready stays per dish, because a
   * naan and a curry genuinely do finish at different times.
   *
   * Every item moves optimistically first so the ticket leaves the lane on
   * the tap, then one refresh at the end rather than one per item: four
   * refreshes would redraw the board four times under the cook's hand.
   */
  function acceptOrder(rows: QueueRow[]) {
    const pending = rows.filter((r) => r.status === 'pending');
    if (!pending.length) return;
    setError(null);
    startTransition(async () => {
      for (const row of pending) applyOptimistic({ id: row.order_item_id, status: 'preparing' });
      try {
        const client = createClient();
        await Promise.all(
          pending.map((row) => updateKitchenItemStatus(client, row.order_item_id, 'preparing')),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not accept the order');
      }
      await refresh();
    });
  }

  async function saveEta(orderId: string, minutes: string) {
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 1 || value > 360 || etaBusy) return;
    setEtaBusy(true);
    setError(null);
    try {
      await adjustOrderEta(createClient(), orderId, value);
      setEtaEdit(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not adjust the estimate');
    } finally { setEtaBusy(false); }
  }

  function advance(row: QueueRow) {
    const next = NEXT_STATUS[row.status];
    if (!next) return;
    setError(null);
    startTransition(async () => {
      applyOptimistic({ id: row.order_item_id, status: next });
      try {
        await updateKitchenItemStatus(createClient(), row.order_item_id, next);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update the item');
        await refresh();
      }
    });
  }

  return (
    <div className="no-select">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-[22px] font-bold text-ink-900">Kitchen</h1>
        <ConnectionBadge state={state} />
        <div className="ml-auto flex gap-1 overflow-x-auto">
          <StationTab active={station === 'all'} onClick={() => setStation('all')}>
            All ({optimistic.length})
          </StationTab>
          {stations.map((s) => (
            <StationTab key={s.id} active={station === s.id} onClick={() => setStation(s.id)}>
              {s.name} ({optimistic.filter((r) => r.station_id === s.id).length})
            </StationTab>
          ))}
        </div>
      </div>

      {error && (
        <p className="mb-4 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">{error}</p>
      )}

      {total === 0 ? (
        <EmptyState title="Nothing to cook" body="New orders appear here the moment they are placed." />
      ) : (
        /* Three lanes side by side on anything tablet-width and up, which is
           what a kitchen screen is. Narrower than that they stack, because
           three columns on a phone gives three unreadable ones. Each lane
           scrolls on its own so a long Preparing list cannot push Ready off
           the screen — the one column a waiter glances at from the pass. */
        <div className="grid gap-4 md:grid-cols-3">
          {lanes.map(({ lane, groups, items }) => (
            <section key={lane.key} className="flex min-w-0 flex-col">
              <header className={`flex items-baseline gap-2 border-t-4 ${lane.tone} surface rounded-t-lg px-3 py-2`}>
                <h2 className="text-sm font-semibold text-ink-900">{lane.title}</h2>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs font-semibold tabular text-ink-700">
                  {items}
                </span>
                <span className="ml-auto truncate text-xs text-ink-500">{lane.blurb}</span>
              </header>

              {groups.length === 0 ? (
                <p className="rounded-b-lg border border-t-0 border-dashed border-ink-200 px-3 py-6 text-center text-xs text-ink-400">
                  Nothing here
                </p>
              ) : (
                <ul className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto py-3">
                  {groups.map(([key, rows]) => {
                    const first = rows[0]!;
                    const overdue = Math.max(...rows.map((r) => r.minutes_overdue));
                    return (
                      <li key={key}>
                        <article
                          className={`animate-rise liftable rounded-xl border surface shadow-sm ${
                            overdue > 0 ? 'border-err-soft ring-1 ring-err-soft' : 'border-ink-200'
                          }`}
                        >
                          <header className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5">
                            <span className="text-base font-semibold text-ink-900">Table {first.table_label}</span>
                            <span className="text-xs text-ink-500">#{first.order_number}</span>
                            {first.is_additional_order && <Pill tone="info">Additional</Pill>}
                            {first.is_priority && <Pill tone="warn">Priority</Pill>}
                            <span className="ml-auto text-xs tabular text-ink-500">{first.age_minutes}m</span>
                            {overdue > 0 && <Pill tone="danger">{overdue}m late</Pill>}
                          </header>

                          {lane.key !== 'ready' && (
                            <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2 text-xs">
                              {first.estimated_ready_at && (
                                <span className="text-ink-600">ETA {new Date(first.estimated_ready_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                              )}
                              {etaEdit?.orderId === first.order_id ? (
                                <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void saveEta(first.order_id, etaEdit.minutes); }}>
                                  <label className="flex items-center gap-1 text-ink-600">
                                    Minutes left
                                    <input type="number" min={1} max={360} required value={etaEdit.minutes}
                                      onChange={(e) => setEtaEdit({ orderId: first.order_id, minutes: e.target.value })}
                                      className="w-20 rounded-lg border border-ink-300 surface px-2 py-1 text-ink-900" />
                                  </label>
                                  <button type="submit" disabled={etaBusy} className="btn-s bg-[var(--action)] text-[var(--on-action)]">Save</button>
                                  <button type="button" disabled={etaBusy} onClick={() => setEtaEdit(null)} className="btn-s border border-ink-300 text-ink-700">Cancel</button>
                                </form>
                              ) : (
                                <button type="button" className="btn-s ml-auto border border-ink-300 text-ink-700" onClick={() => setEtaEdit({ orderId: first.order_id, minutes: String(Math.max(1, Math.min(360, first.estimated_ready_at ? Math.ceil((Date.parse(first.estimated_ready_at) - Date.now()) / 60_000) : 15))) })}>Adjust ETA</button>
                              )}
                            </div>
                          )}
                          <ul className="divide-y divide-ink-100">
                            {rows.map((row) => (
                              <li key={row.order_item_id} className="flex items-start gap-3 px-4 py-3">
                                <span className="mt-0.5 min-w-7 rounded bg-ink-100 px-1.5 py-0.5 text-center text-sm font-semibold tabular text-ink-800">
                                  {row.quantity}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-medium text-ink-900">
                                    {row.item_name_snapshot}
                                    {row.variant_name_snapshot && (
                                      <span className="font-normal text-ink-500"> · {row.variant_name_snapshot}</span>
                                    )}
                                  </p>
                                  {row.addons && <p className="text-xs text-ink-500">+ {row.addons}</p>}
                                  {/* Only on a row from before accepting meant
                                      starting; new tickets never sit here. */}
                                  {row.status === 'accepted' && (
                                    <p className="text-xs text-ink-500">not started</p>
                                  )}
                                  {row.cooking_instructions && (
                                    <p className="mt-1 rounded bg-warn-tint px-2 py-1 text-xs text-warn ring-1 ring-warn-soft">
                                      {row.cooking_instructions}
                                    </p>
                                  )}
                                  {row.is_complimentary && (
                                    <p className="mt-1 text-xs text-ink-500">
                                      Complimentary — still cook and plate as normal
                                    </p>
                                  )}
                                </div>
                                {/* Accept is the ticket's, not the dish's, so
                                    a pending row carries no button of its
                                    own; the footer below answers for all of
                                    them at once. */}
                                {row.status === 'pending' ? null : NEXT_STATUS[row.status] ? (
                                  <button
                                    type="button"
                                    onClick={() => advance(row)}
                                    className="pressable shrink-0 rounded-lg bg-[var(--action)] px-3 py-1.5 text-xs font-semibold text-[var(--on-action)]"
                                  >
                                    {ACTION_LABEL[row.status]}
                                  </button>
                                ) : (
                                  <span className="shrink-0 rounded-lg bg-ok-tint px-3 py-1.5 text-xs font-semibold text-ok ring-1 ring-ok-soft">
                                    Ready
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>

                          {rows.some((r) => r.status === 'pending') && (
                            <div className="border-t border-ink-100 p-3">
                              <button
                                type="button"
                                onClick={() => acceptOrder(rows)}
                                className="pressable w-full rounded-lg bg-[var(--action)] text-sm font-semibold text-[var(--on-action)]"
                              >
                                Accept order · {rows.filter((r) => r.status === 'pending').length}{' '}
                                {rows.filter((r) => r.status === 'pending').length === 1 ? 'item' : 'items'}
                              </button>
                            </div>
                          )}
                        </article>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function StationTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${
        active
          ? 'bg-[var(--action)] text-[var(--on-action)]'
          : 'surface text-ink-600 ring-1 ring-ink-200 hover:bg-ink-100'
      }`}
    >
      {children}
    </button>
  );
}
