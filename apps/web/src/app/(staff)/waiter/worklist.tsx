'use client';

import { useCallback, useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { useVoiceAnnouncer } from '@/lib/voice';
import {
  markItemServed,
  resolveServiceRequest,
  completeTableCleaning,
  confirmCashCollection,
  RpcError,
} from '@/lib/rpc';
import { ConnectionBadge } from '@/components/connection-badge';
import { Card, EmptyState, Pill, Stat } from '@/components/ui';

export type Task = {
  task_kind: 'food_ready' | 'service_request' | 'cash_collection' | 'table_cleaning';
  task_id: string;
  session_id: string;
  table_label: string;
  summary: string;
  amount_paise: number | null;
  priority: number;
  since: string;
  waiter_id: string | null;
};

export type FloorTable = {
  table_id: string;
  label: string;
  state: string;
  session_status: string | null;
  running_total_paise: number | null;
  items_outstanding: number | null;
  occupied_minutes: number | null;
  waiter_id: string | null;
};

const KIND: Record<Task['task_kind'], { label: string; tone: 'info' | 'warn' | 'success' | 'danger' }> = {
  food_ready: { label: 'Collect from kitchen', tone: 'success' },
  service_request: { label: 'Service request', tone: 'warn' },
  cash_collection: { label: 'Collect cash', tone: 'danger' },
  table_cleaning: { label: 'Clean table', tone: 'info' },
};

function minutesSince(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
}

/**
 * The waiter's worklist (requirements 10, 13, 16).
 *
 * Four kinds of task in one list, ordered by priority then by how long they
 * have waited, because a waiter does not think in tables — they think in
 * what is going cold.
 *
 * Unassigned tasks are shown alongside the waiter's own. A table with no
 * waiter yet still has food going cold on the pass, and `mark_item_served`
 * makes whoever serves it the responsible waiter from then on, so hiding
 * those rows would leave real work visible to nobody.
 *
 * Another waiter's service requests are listed only when the whole floor is
 * shown, and then without an action: `resolve_service_request` refuses them
 * (requirement 13), so offering a button that cannot work would be a lie.
 */
export function Worklist({
  staffId,
  branchId,
  initialTasks,
  initialTables,
  canCollectCash,
  soundEnabled,
  soundLanguage,
}: {
  staffId: string;
  branchId: string;
  initialTasks: Task[];
  initialTables: FloorTable[];
  canCollectCash: boolean;
  soundEnabled: boolean;
  soundLanguage: string;
}) {
  // Lazy state rather than useRef(...).current: a ref read during render
  // is what the rule objects to, and useState's initialiser is the form
  // React actually guarantees runs once.
  const [supabase] = useState(createClient);
  // Carrying three plates, not reading a tablet.
  const announce = useVoiceAnnouncer({ enabled: soundEnabled, language: soundLanguage, client: supabase });

  const [tasks, setTasks] = useState(initialTasks);
  const [tables, setTables] = useState(initialTables);
  const [wholeFloor, setWholeFloor] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [received, setReceived] = useState<Record<string, string>>({});
  // Re-render once a minute so the waiting times stay honest on a screen
  // nobody has touched.
  const [, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  /**
   * The row leaves on the tap, not on the round trip.
   *
   * Marking an item served is the heaviest RPC on the staff side: it takes
   * two row locks, consumes stock against the recipe — one stock_movements
   * row per ingredient — rolls the parent order up and re-checks whether
   * the session can be billed. Then the screen was refetching two views,
   * one a four-branch UNION and the other three lateral joins per table.
   * Then the branch channel echoed item.served back and refetched both
   * again. The waiter stood at the table holding a plate watching a
   * disabled button, and every other button on the screen was disabled
   * too, so they could not even get on with the next one.
   *
   * None of that work got faster here. What changed is that the waiter
   * stopped waiting to see it: the task is removed from the list in the
   * same render as the tap, and the server catches up underneath. If it
   * fails, the refresh in the error path puts the row back and the message
   * says so — which is the honest order of events, because the row really
   * is gone from this waiter's work either way.
   *
   * The kitchen has done this since it was written; the waiter screen was
   * simply never given the same treatment.
   */
  const [optimistic, applyOptimistic] = useOptimistic(
    tasks,
    (rows: Task[], doneKey: string) => rows.filter((r) => r.task_id !== doneKey),
  );

  const [, startTransition] = useTransition();

  const seq = useRef(0);
  const readSnapshot = useCallback(async () => {
    const mine = ++seq.current;
    const [work, floor] = await Promise.all([
      supabase
        .from('v_waiter_worklist')
        .select('*')
        .order('priority', { ascending: true })
        .order('since', { ascending: true }),
      supabase
        .from('v_floor_plan')
        .select(
          'table_id, label, state, session_status, running_total_paise, items_outstanding, occupied_minutes, waiter_id',
        )
        .order('label'),
    ]);
    if (mine !== seq.current) return;
    if (work.data) setTasks(work.data as Task[]);
    if (floor.data) setTables(floor.data as FloorTable[]);
  }, [supabase]);

  const refresh = useRefreshQueue(readSnapshot);

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    enabled: Boolean(branchId),
    onRecover: refresh,
    onEvent: (event, replayed) => {
      void announce(event);
      if (replayed) return;
      const key = event.event_key;
      if (
        key.startsWith('item.') ||
        key.startsWith('order.') ||
        key.startsWith('service.') ||
        key.startsWith('table.') ||
        key.startsWith('payment.') ||
        key.startsWith('bill.')
      ) {
        void refresh();
      }
    },
  });

  function run(key: string, work: () => Promise<unknown>) {
    if (busyId === key) return;
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });
    setBusyId(key);
    startTransition(async () => {
      applyOptimistic(key);
      try {
        await work();
        await refresh();
      } catch (error) {
        const message = error instanceof RpcError ? error.message : 'That did not go through. Nothing was changed.';
        setErrors((e) => ({ ...e, [key]: message }));
        // Put it back: the optimistic removal was a guess, and it was wrong.
        await refresh();
      } finally {
        setBusyId(null);
      }
    });
  }

  const mine = optimistic.filter((t) => t.waiter_id === staffId || t.waiter_id === null);
  const others = optimistic.filter((t) => t.waiter_id !== staffId && t.waiter_id !== null);
  const shown = wholeFloor ? [...mine, ...others] : mine;

  const myTables = tables.filter((t) => t.waiter_id === staffId);
  const oldest = mine.length ? Math.max(...mine.map((t) => minutesSince(t.since))) : 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-[22px] font-bold text-ink-900">Your service list</h1>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setWholeFloor((w) => !w)}
            aria-pressed={wholeFloor}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 transition ${
              wholeFloor ? 'bg-ink-900 text-ink-50 ring-ink-900' : 'surface text-ink-700 ring-ink-300'
            }`}
          >
            Whole floor
          </button>
          <ConnectionBadge state={state} />
        </div>
      </div>

      {/* Taking an order is the one thing on this screen that is not a
          reaction to something already waiting, so it sits above the list
          rather than inside it: a waiter walking to a table opens it on the
          way, not after reading their tasks. */}
      <Link
        href="/waiter/order"
        className="pressable flex items-center justify-between gap-3 rounded-xl bg-[var(--action)] px-5 py-3 text-[var(--on-action)]"
      >
        <span className="text-sm font-semibold">Take an order</span>
        <span className="text-xs opacity-80">menu · one tap to add</span>
      </Link>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Waiting on you" value={mine.length} />
        <Stat label="Your tables" value={myTables.length} />
        <Stat
          label="Longest wait"
          value={oldest ? `${oldest}m` : '—'}
          hint={oldest >= 5 ? 'Someone has been waiting' : undefined}
        />
      </div>

      {/* Two columns from `lg` up, as the prototype has it: the floor and
          the work beside each other rather than the floor buried under a
          long task list. A waiter on a tablet at the pass sees both at
          once; on a phone it stacks, because two columns of this on a
          phone is two unreadable ones.

          The prototype gives its wider column to the tables. Ours goes to
          the work, because our task rows carry what its rows do not — the
          cash amount a waiter types in, and the buttons that settle a task
          — and those need the width more than a grid of tiles does. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
      <Card
        title={wholeFloor ? `All open tasks (${shown.length})` : `Waiting on you (${shown.length})`}
        action={!wholeFloor && others.length > 0 ? <Pill tone="neutral">{others.length} with others</Pill> : undefined}
      >
        {!shown.length ? (
          <EmptyState
            title="Nothing waiting"
            body="Food ready for collection, guest requests, cash and tables to clear all arrive here."
          />
        ) : (
          <ul className="divide-y divide-ink-100">
            {shown.map((task) => {
              const key = `${task.task_kind}:${task.task_id}`;
              const kind = KIND[task.task_kind];
              const waited = minutesSince(task.since);
              const isMine = task.waiter_id === staffId || task.waiter_id === null;
              const typed = received[task.task_id] ?? '';

              let receivedPaise: number | null = null;
              if (task.task_kind === 'cash_collection' && typed.trim()) {
                try {
                  receivedPaise = parseRupeesToPaise(typed);
                } catch {
                  receivedPaise = null;
                }
              }
              const short = receivedPaise !== null && receivedPaise < (task.amount_paise ?? 0);

              return (
                // animate-rise so a task that arrives mid-service is seen
                // to arrive, rather than appearing to have been there all
                // along. It is 220ms and it is not repeated on re-render.
                <li key={key} className={`animate-rise py-3 ${waited >= 10 ? 'bg-err-tint/40' : ''}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Pill tone={kind.tone}>{kind.label}</Pill>
                    <span className="text-sm font-semibold text-ink-900">Table {task.table_label}</span>
                    <span className="min-w-0 truncate text-sm text-ink-700">
                      {task.summary}
                      {task.amount_paise !== null && (
                        <span className="ml-1 font-semibold tabular">{formatPaise(task.amount_paise)}</span>
                      )}
                    </span>
                    {task.waiter_id === null && <Pill tone="neutral">unassigned</Pill>}
                    <span className={`text-xs tabular ${waited >= 10 ? 'font-semibold text-err' : 'text-ink-500'}`}>
                      {waited}m
                    </span>

                    <div className="ml-auto flex items-center gap-2">
                      {!isMine ? (
                        <span className="text-xs text-ink-500">another waiter&rsquo;s</span>
                      ) : task.task_kind === 'food_ready' ? (
                        <button
                          type="button"
                          disabled={busyId === key}
                          onClick={() => void run(key, () => markItemServed(supabase, task.task_id))}
                          className="pressable rounded-lg bg-ok px-4 py-1.5 text-sm font-semibold text-ink-50 disabled:opacity-40"
                        >
                          {busyId === key ? 'Serving…' : 'Served'}
                        </button>
                      ) : task.task_kind === 'service_request' ? (
                        <>
                          <button
                            type="button"
                            disabled={busyId === key}
                            onClick={() =>
                              void run(key, () => resolveServiceRequest(supabase, task.task_id, 'acknowledge'))
                            }
                            className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                          >
                            On my way
                          </button>
                          <button
                            type="button"
                            disabled={busyId === key}
                            onClick={() =>
                              void run(key, () => resolveServiceRequest(supabase, task.task_id, 'complete'))
                            }
                            className="pressable rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                          >
                            {busyId === key ? 'Closing…' : 'Done'}
                          </button>
                        </>
                      ) : task.task_kind === 'table_cleaning' ? (
                        <button
                          type="button"
                          disabled={busyId === key}
                          onClick={() => void run(key, () => completeTableCleaning(supabase, task.task_id))}
                          className="pressable rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                        >
                          {busyId === key ? 'Clearing…' : 'Cleaned'}
                        </button>
                      ) : canCollectCash ? (
                        <>
                          <label htmlFor={`recv-${task.task_id}`} className="sr-only">
                            Amount received
                          </label>
                          <input
                            id={`recv-${task.task_id}`}
                            value={typed}
                            inputMode="decimal"
                            onChange={(e) => setReceived((r) => ({ ...r, [task.task_id]: e.target.value }))}
                            placeholder="Received ₹"
                            className="w-28 rounded-lg border border-ink-300 px-3 py-1.5 text-sm tabular outline-none focus:border-ink-500"
                          />
                          <button
                            type="button"
                            disabled={busyId !== null || receivedPaise === null || short}
                            onClick={() =>
                              void run(key, async () => {
                                await confirmCashCollection(supabase, task.task_id, receivedPaise!);
                                setReceived((r) => ({ ...r, [task.task_id]: '' }));
                              })
                            }
                            className="pressable rounded-lg bg-ok px-4 py-1.5 text-sm font-semibold text-ink-50 disabled:opacity-40"
                          >
                            {busyId === key ? 'Recording…' : 'Collected'}
                          </button>
                        </>
                      ) : (
                        <span className="text-xs text-ink-500">the counter will collect</span>
                      )}
                    </div>
                  </div>

                  {task.task_kind === 'cash_collection' && short && (
                    <p className="mt-1 text-xs text-err">
                      Less than the {formatPaise(task.amount_paise ?? 0)} due. Take the rest, or ask a manager to
                      discount the bill.
                    </p>
                  )}
                  {task.task_kind === 'cash_collection' &&
                    !short &&
                    receivedPaise !== null &&
                    receivedPaise > (task.amount_paise ?? 0) && (
                      <p className="mt-1 text-xs text-ink-600">
                        Change to give: {formatPaise(receivedPaise - (task.amount_paise ?? 0))}
                      </p>
                    )}
                  {errors[key] && (
                    <p role="alert" className="mt-2 text-sm text-err">
                      {errors[key]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title={`Your tables (${myTables.length})`}>
        {!myTables.length ? (
          <EmptyState title="No tables assigned" body="Serving an unassigned table makes it yours." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
            {myTables.map((t) => (
              <div key={t.table_id} className="rounded-lg border border-ink-200 px-3 py-2">
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-semibold text-ink-900">Table {t.label}</span>
                  <span className="text-xs capitalize text-ink-500">{t.state.replace('_', ' ')}</span>
                </div>
                {t.session_status && (
                  <p className="mt-1 text-xs text-ink-500">
                    {t.items_outstanding ?? 0} to serve · {t.occupied_minutes ?? 0}m
                    {t.running_total_paise !== null && ` · ${formatPaise(t.running_total_paise)}`}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
      </div>
    </div>
  );
}
