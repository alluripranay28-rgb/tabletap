'use client';

import { useCallback, useMemo, useOptimistic, useState, useTransition } from 'react';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { updateKitchenItemStatus } from '@/lib/rpc';
import { useRealtimeFeed } from '@/lib/realtime';
import { useVoiceAnnouncer } from '@/lib/voice';
import { ConnectionBadge } from '@/components/connection-badge';
import { EmptyState, Pill } from '@/components/ui';

export type QueueRow = {
  order_item_id: string;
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

const NEXT_STATUS: Record<string, 'accepted' | 'preparing' | 'ready' | null> = {
  pending: 'accepted',
  accepted: 'preparing',
  preparing: 'ready',
  ready: null,
};

const ACTION_LABEL: Record<string, string> = {
  pending: 'Accept',
  accepted: 'Start cooking',
  preparing: 'Mark ready',
};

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

  // Optimistic status so a tap on a wall tablet feels immediate; the realtime
  // event that follows reconciles it.
  const [optimistic, applyOptimistic] = useOptimistic(
    queue,
    (rows: QueueRow[], change: { id: string; status: string }) =>
      rows.map((r) => (r.order_item_id === change.id ? { ...r, status: change.status } : r)),
  );

  const refresh = useCallback(async () => {
    const { data } = await createClient()
      .from('v_kitchen_queue')
      .select('*')
      .order('is_priority', { ascending: false })
      .order('placed_at', { ascending: true });
    if (data) setQueue(data as QueueRow[]);
  }, []);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      // Anything that changes what the kitchen must cook: a new order, a
      // modification, a cancellation, or another station moving an item.
      if (event.event_key.startsWith('order.') || event.event_key.startsWith('item.')) {
        void refresh();
      }
      void announce(event);
    },
    [refresh, announce],
  );

  const { state } = useRealtimeFeed({ scope: 'branch', scopeId: branchId, onEvent, enabled: !!branchId });

  const visible = useMemo(
    () => (station === 'all' ? optimistic : optimistic.filter((r) => r.station_id === station)),
    [optimistic, station],
  );

  const byTable = useMemo(() => {
    const groups = new Map<string, QueueRow[]>();
    for (const row of visible) {
      const key = `${row.table_label}#${row.order_number}`;
      const existing = groups.get(key);
      if (existing) existing.push(row);
      else groups.set(key, [row]);
    }
    return [...groups.entries()];
  }, [visible]);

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
        <h1 className="text-lg font-semibold text-ink-900">Kitchen</h1>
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
        <p className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">{error}</p>
      )}

      {byTable.length === 0 ? (
        <EmptyState title="Nothing to cook" body="New orders appear here the moment they are placed." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {byTable.map(([key, rows]) => {
            const first = rows[0]!;
            const overdue = Math.max(...rows.map((r) => r.minutes_overdue));
            return (
              <article
                key={key}
                className={`animate-rise rounded-xl border surface shadow-sm transition-shadow hover:shadow-md ${
                  overdue > 0 ? 'border-rose-300 ring-1 ring-rose-200' : 'border-ink-200'
                }`}
              >
                <header className="flex items-center gap-2 border-b border-ink-100 px-4 py-2.5">
                  <span className="text-base font-semibold text-ink-900">Table {first.table_label}</span>
                  <span className="text-xs text-ink-500">#{first.order_number}</span>
                  {first.is_additional_order && <Pill tone="info">Additional</Pill>}
                  {first.is_priority && <Pill tone="warn">Priority</Pill>}
                  <span className="ml-auto text-xs tabular text-ink-500">{first.age_minutes}m</span>
                  {overdue > 0 && <Pill tone="danger">{overdue}m late</Pill>}
                </header>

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
                        {row.cooking_instructions && (
                          <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-amber-200">
                            {row.cooking_instructions}
                          </p>
                        )}
                        {row.is_complimentary && (
                          <p className="mt-1 text-xs text-ink-500">Complimentary — still cook and plate as normal</p>
                        )}
                      </div>
                      {NEXT_STATUS[row.status] ? (
                        <button
                          type="button"
                          onClick={() => advance(row)}
                          className="pressable shrink-0 rounded-lg bg-[var(--action)] px-3 py-1.5 text-xs font-semibold text-[var(--on-action)] transition hover:bg-ink-700 active:scale-95"
                        >
                          {ACTION_LABEL[row.status]}
                        </button>
                      ) : (
                        <span className="shrink-0 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
                          Ready
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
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
        active ? 'bg-ink-900 text-white' : 'surface text-ink-600 ring-1 ring-ink-200 hover:bg-ink-100'
      }`}
    >
      {children}
    </button>
  );
}
