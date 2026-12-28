'use client';

import { useCallback, useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import {
  markItemServed,
  resolveServiceRequest,
  completeTableCleaning,
  confirmCashCollection,
  requestBill,
  RpcError,
} from '@/lib/rpc';
import { ConnectionBadge } from '@/components/connection-badge';
import { Card, EmptyState, Pill } from '@/components/ui';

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
  session_id: string | null;
  bill_requested_at: string | null;
  items_total: number | null;
  ordering_disabled: boolean;
  running_total_paise: number | null;
  items_outstanding: number | null;
  occupied_minutes: number | null;
  waiter_id: string | null;
};

type Filter = 'all' | Task['task_kind'];
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'food_ready', label: 'Food ready' },
  { id: 'service_request', label: 'Requests' },
  { id: 'cash_collection', label: 'Cash' },
  { id: 'table_cleaning', label: 'Cleaning' },
];
const taskKey = (task: Task) => `${task.task_kind}:${task.task_id}`;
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
  initialAcknowledged = [],
  initialReadFailed = false,
  canManageRequests = false,
  staffName = '',
}: {
  staffId: string;
  branchId: string;
  initialTasks: Task[];
  initialTables: FloorTable[];
  canCollectCash: boolean;
  initialAcknowledged?: string[];
  initialReadFailed?: boolean;
  canManageRequests?: boolean;
  staffName?: string;
}) {
  // Lazy state rather than useRef(...).current: a ref read during render
  // is what the rule objects to, and useState's initialiser is the form
  // React actually guarantees runs once.
  const [supabase] = useState(createClient);
  // Carrying three plates, not reading a tablet.

  const [tasks, setTasks] = useState(initialTasks);
  const [tables, setTables] = useState(initialTables);
  const [wholeFloor, setWholeFloor] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [floorFilter, setFloorFilter] = useState<'all' | 'billing'>('all');
  const floorRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const locks = useRef(new Set<string>());
  const [acknowledged, setAcknowledged] = useState<Set<string>>(() => new Set(initialAcknowledged));
  const [refreshing, setRefreshing] = useState(false);
  const [readFailed, setReadFailed] = useState(initialReadFailed);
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
    (rows: Task[], doneKey: string) => rows.filter((r) => taskKey(r) !== doneKey),
  );

  const [, startTransition] = useTransition();

  const seq = useRef(0);
  const readSnapshot = useCallback(async () => {
    const mine = ++seq.current;
    setRefreshing(true);
    try {
      let requests = supabase.from('service_requests').select('id').eq('status', 'acknowledged');
      if (branchId) requests = requests.eq('branch_id', branchId);
      const [work, floor, ack] = await Promise.all([
        supabase.from('v_waiter_worklist').select('*')
          .order('priority', { ascending: true }).order('since', { ascending: true }),
        supabase.from('v_floor_plan')
          .select('table_id, label, state, session_status, session_id, bill_requested_at, items_total, ordering_disabled, running_total_paise, items_outstanding, occupied_minutes, waiter_id')
          .order('label'),
        requests,
      ]);
      if (mine !== seq.current) return;
      if (work.data) setTasks(work.data as Task[]);
      if (floor.data) setTables(floor.data as FloorTable[]);
      if (ack.data) setAcknowledged(new Set(ack.data.map((row) => row.id)));
      setReadFailed(Boolean(work.error || floor.error || ack.error));
    } catch {
      if (mine === seq.current) setReadFailed(true);
    } finally {
      if (mine === seq.current) setRefreshing(false);
    }
  }, [supabase, branchId]);

  const refresh = useRefreshQueue(readSnapshot);

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    enabled: Boolean(branchId),
    onRecover: refresh,
    onEvent: (event, replayed) => {
      if (replayed) return;
      const key = event.event_key;
      if (
        key.startsWith('item.') ||
        key.startsWith('order.') ||
        key.startsWith('service.') ||
        key.startsWith('table.') ||
        key.startsWith('payment.') ||
        key.startsWith('bill.') ||
        key.startsWith('staff.') ||
        key.startsWith('duty.')
      ) {
        void refresh();
      }
    },
  });

  // Per-task locks are synchronous; simultaneous taps on different tasks do
  // not clear each other's busy state. Acknowledgement is not completion.
  function run(key: string, work: () => Promise<unknown>, acknowledgeId?: string) {
    if (locks.current.has(key)) return;
    locks.current.add(key);
    setBusyKeys((old) => new Set(old).add(key));
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });
    startTransition(async () => {
      if (!acknowledgeId) applyOptimistic(key);
      try {
        await work();
        if (acknowledgeId) {
          setAcknowledged((old) => new Set(old).add(acknowledgeId));
        } else {
          setTasks((old) => old.filter((task) => taskKey(task) !== key));
        }
        await refresh();
      } catch (error) {
        const message = error instanceof RpcError ? error.message : 'Could not confirm the change. Check the task before retrying.';
        setErrors((e) => ({ ...e, [key]: message }));
        await refresh();
      } finally {
        locks.current.delete(key);
        setBusyKeys((old) => {
          const next = new Set(old);
          next.delete(key);
          return next;
        });
      }
    });
  }

  const mine = optimistic.filter((t) => t.waiter_id === staffId || t.waiter_id === null);
  const others = optimistic.filter((t) => t.waiter_id !== staffId && t.waiter_id !== null);
  const scoped = wholeFloor ? optimistic : mine;
  const term = search.trim().toLowerCase();
  const shown = scoped.filter((t) =>
    (filter === 'all' || t.task_kind === filter) &&
    (!term || t.table_label.toLowerCase().includes(term) || t.summary.toLowerCase().includes(term))
  ).sort((a, b) => a.priority - b.priority || Date.parse(a.since) - Date.parse(b.since));
  const myTables = tables.filter((t) => t.waiter_id === staffId);
  const activeTables = tables.filter((t) => t.waiter_id === staffId || (t.waiter_id === null && t.session_status !== null));
  const awaitingBill = (t: FloorTable) => t.session_status === 'billing' || t.state === 'billing_pending';
  const visibleTables = (wholeFloor ? tables : activeTables)
    .filter((t) => (!term || t.label.toLowerCase().includes(term)) && (floorFilter === 'all' || awaitingBill(t)));
  const tableTone = (t: FloorTable) => t.state === 'available' ? 'bg-ok-tint' :
    awaitingBill(t) ? 'bg-bill-tint' : t.state === 'cleaning_required' ? 'bg-ink-100' :
    scoped.some((task) => task.task_kind === 'food_ready' && task.session_id === t.session_id) ? 'bg-seated-tint' :
    t.state === 'occupied' ? 'bg-warn-tint' : 'surface';
  const scrollFloor = (billing: boolean) => {
    setFloorFilter(billing ? 'billing' : 'all');
    floorRef.current?.scrollIntoView({ block: 'start' });
  };
  const oldest = mine.length ? Math.max(...mine.map((t) => minutesSince(t.since))) : 0;
  const count = (kind: Filter) => kind === 'all' ? scoped.length : scoped.filter((t) => t.task_kind === kind).length;

  return (
    <div className="staff-dashboard space-y-6">
      <div className="staff-page-heading flex items-center justify-between">
        <div>
          <h1 className="text-[25px] font-bold tracking-tight text-ink-900">{staffName ? `Hello, ${staffName.split(' ')[0]}` : 'Service dashboard'}</h1>
          <p className="text-xs text-ink-500">Your service dashboard</p>
        </div>
        <div className="staff-heading-actions flex items-center gap-3">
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
        <span className="text-sm font-semibold">+ Take new order</span>
        <span className="text-xs opacity-80">menu · one tap to add</span>
      </Link>

      {readFailed && (
        <div role="alert" className="rounded-lg border border-err bg-err-tint px-3 py-2 text-sm text-err">
          Some data could not be refreshed. Showing the last available information.
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button type="button" onClick={() => setFilter('food_ready')} className="min-h-[94px] rounded-xl border border-ink-200 bg-ok-tint p-3 text-left">
          <span className="block text-[28px] font-bold tabular text-ok">{mine.filter((t) => t.task_kind === 'food_ready').length}</span>
          <span className="text-sm font-semibold text-ink-800">Food ready</span>
        </button>
        <button type="button" onClick={() => setFilter('service_request')} className="min-h-[94px] rounded-xl border border-ink-200 bg-warn-tint p-3 text-left">
          <span className="block text-[28px] font-bold tabular text-warn">{mine.filter((t) => t.task_kind === 'service_request').length}</span>
          <span className="text-sm font-semibold text-ink-800">Guest requests</span>
        </button>
        <button type="button" onClick={() => scrollFloor(false)} className="min-h-[94px] rounded-xl border border-ink-200 bg-seated-tint p-3 text-left">
          <span className="block text-[28px] font-bold tabular text-ink-900">{myTables.length}</span>
          <span className="text-sm font-semibold text-ink-800">My tables</span>
        </button>
        <button type="button" onClick={() => scrollFloor(true)} className="min-h-[94px] rounded-xl border border-ink-200 bg-bill-tint p-3 text-left">
          <span className="block text-[28px] font-bold tabular text-ink-900">{activeTables.filter(awaitingBill).length}</span>
          <span className="text-sm font-semibold text-ink-800">Bill requests</span>
        </button>
      </div>
      <p className="text-xs text-ink-600" aria-live="polite">{mine.length} tasks waiting · Longest wait: {oldest}m</p>

      {/* Two columns from `lg` up, as the prototype has it: the floor and
          the work beside each other rather than the floor buried under a
          long task list. A waiter on a tablet at the pass sees both at
          once; on a phone it stacks, because two columns of this on a
          phone is two unreadable ones.

          The prototype gives its wider column to the tables. Ours goes to
          the work, because our task rows carry what its rows do not — the
          cash amount a waiter types in, and the buttons that settle a task
          — and those need the width more than a grid of tiles does. */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="waiter-search">Search tables or tasks</label>
          <input
            id="waiter-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search table or task"
            className="min-w-0 flex-1 rounded-lg border border-ink-300 px-3 py-3 text-sm"
          />
          {search && <button type="button" onClick={() => setSearch('')} className="rounded-lg border border-ink-300 px-3 py-3 text-sm">Clear</button>}
          <button type="button" disabled={refreshing} onClick={() => void refresh()} className="rounded-lg border border-ink-300 px-3 py-3 text-sm font-semibold disabled:opacity-50">
            {refreshing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
        <div aria-label="Filter tasks" role="group" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {FILTERS.map((tab) => (
            <button key={tab.id} type="button" aria-pressed={filter === tab.id} onClick={() => setFilter(tab.id)}
              className={`min-h-[44px] rounded-lg border px-3 py-2 text-sm font-semibold ${filter === tab.id ? 'border-ink-900 bg-ink-900 text-ink-50' : 'border-ink-200 surface text-ink-700'}`}>
              {tab.label} <span className="ml-1 tabular">{count(tab.id)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
      <Card
        title={wholeFloor ? `All open tasks (${shown.length})` : `Your worklist (${shown.length})`}
        action={!wholeFloor && others.length > 0 ? <Pill tone="neutral">{others.length} with others</Pill> : undefined}
      >
        {!shown.length ? (
          <EmptyState
            title={scoped.length ? 'No matching tasks' : 'Nothing waiting'}
            body={scoped.length ? 'Change the filter or clear the search to see other tasks.' : 'Food ready for collection, guest requests, cash and tables to clear all arrive here.'}
          />
        ) : (
          <ul className="space-y-2">
            {shown.map((task) => {
              const key = taskKey(task);
              const busy = busyKeys.has(key);
              const isAcknowledged = task.task_kind === 'service_request' && acknowledged.has(task.task_id);
              const kind = KIND[task.task_kind];
              const waited = minutesSince(task.since);
              const isMine = task.waiter_id === staffId || task.waiter_id === null;
              const canAct = isMine && (task.task_kind !== 'service_request' || task.waiter_id !== null || canManageRequests);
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
                <li key={key} className={`animate-rise rounded-xl border border-l-4 border-ink-200 px-3 py-3 ${task.task_kind === 'food_ready' ? 'border-l-ok' : task.task_kind === 'service_request' ? 'border-l-warn' : 'border-l-ink-400'} ${waited >= 10 ? 'bg-err-tint/40' : 'surface'}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Pill tone={kind.tone}>{kind.label}</Pill>
                    <span className="text-sm font-semibold text-ink-900">Table {task.table_label}</span>
                    <span className="min-w-0 truncate text-sm text-ink-700">
                      {task.summary}
                      {task.amount_paise !== null && (
                        <span className="ml-1 font-semibold tabular">{formatPaise(task.amount_paise)}</span>
                      )}
                    </span>
                    {task.waiter_id === null && <Pill tone="neutral">Unassigned</Pill>}
                    {isAcknowledged && <Pill tone="info">On the way</Pill>}
                    <span className={`text-xs tabular ${waited >= 10 ? 'font-semibold text-err' : waited >= 5 ? 'font-semibold text-warn' : 'text-ink-500'}`}>
                      {waited}m {waited >= 10 ? '· overdue' : waited >= 5 ? '· waiting' : ''}
                    </span>

                    <div className="staff-task-actions ml-auto flex items-center gap-2">
                      {!canAct ? (
                        <span className="text-xs text-ink-500">{isMine ? 'Awaiting assignment' : 'Another waiter’s task'}</span>
                      ) : task.task_kind === 'food_ready' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void run(key, () => markItemServed(supabase, task.task_id))}
                          className="pressable min-h-[44px] rounded-lg bg-ok px-4 py-1.5 text-sm font-semibold text-ink-50 disabled:opacity-40"
                        >
                          {busy ? 'Serving…' : 'Mark served'}
                        </button>
                      ) : task.task_kind === 'service_request' ? (
                        <>
                          <button
                            type="button"
                            disabled={busy || isAcknowledged}
                            onClick={() =>
                              void run(key, () => resolveServiceRequest(supabase, task.task_id, 'acknowledge'), task.task_id)
                            }
                            className="min-h-[44px] rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                          >
                            {isAcknowledged ? 'Acknowledged' : 'On my way'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void run(key, () => resolveServiceRequest(supabase, task.task_id, 'complete'))
                            }
                            className="pressable min-h-[44px] rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                          >
                            {busy ? 'Closing…' : 'Done'}
                          </button>
                        </>
                      ) : task.task_kind === 'table_cleaning' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void run(key, () => completeTableCleaning(supabase, task.task_id))}
                          className="pressable min-h-[44px] rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                        >
                          {busy ? 'Clearing…' : 'Cleaned'}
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
                            className="min-h-[44px] w-28 rounded-lg border border-ink-300 px-3 py-1.5 text-sm tabular outline-none focus:border-ink-500"
                          />
                          <button
                            type="button"
                            disabled={busy || receivedPaise === null || short}
                            onClick={() =>
                              void run(key, async () => {
                                await confirmCashCollection(supabase, task.task_id, receivedPaise!);
                                setReceived((r) => ({ ...r, [task.task_id]: '' }));
                              })
                            }
                            className="pressable min-h-[44px] rounded-lg bg-ok px-4 py-1.5 text-sm font-semibold text-ink-50 disabled:opacity-40"
                          >
                            {busy ? 'Recording…' : 'Collected'}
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

      <div ref={floorRef} className="scroll-mt-28">
      <Card title={`${wholeFloor ? 'Whole floor' : 'Your & unassigned tables'} (${visibleTables.length})`}>
        <div className="mb-3 flex flex-wrap gap-2" aria-label="Filter tables" role="group">
          <button type="button" aria-pressed={floorFilter === 'all'} onClick={() => setFloorFilter('all')} className={`min-h-[44px] rounded-lg border border-ink-300 px-3 text-sm ${floorFilter === 'all' ? 'bg-ink-900 text-ink-50' : 'surface'}`}>All tables</button>
          <button type="button" aria-pressed={floorFilter === 'billing'} onClick={() => setFloorFilter('billing')} className={`min-h-[44px] rounded-lg border border-ink-300 px-3 text-sm ${floorFilter === 'billing' ? 'bg-ink-900 text-ink-50' : 'surface'}`}>Billing</button>
        </div>
        {!visibleTables.length ? (
          <EmptyState title={term || floorFilter === 'billing' ? 'No matching tables' : 'No tables assigned'} body={term ? 'Clear the search to see more tables.' : floorFilter === 'billing' ? 'Bill requests appear here automatically.' : 'Serving an unassigned table makes it yours.'} />
        ) : (
          <div className="staff-table-grid grid gap-3 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
            {visibleTables.map((t) => {
              const mineHere = t.waiter_id === staffId || t.waiter_id === null;
              const billKey = `bill:${t.table_id}`;
              const canRequestBill = Boolean(t.session_id && t.session_status === 'open' && !t.bill_requested_at && (t.items_total ?? 0) > 0 && t.items_outstanding === 0);
              const foodReady = scoped.some((task) => task.task_kind === 'food_ready' && task.session_id === t.session_id);
              return (
                <div key={t.table_id} className={`min-w-0 rounded-xl border border-ink-200 p-3 ${tableTone(t)}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-1">
                    <span className="text-base font-bold text-ink-900">Table {t.label}</span>
                    <span className="text-xs capitalize text-ink-600">{foodReady && !awaitingBill(t) ? 'Food ready' : t.state.replaceAll('_', ' ')}</span>
                  </div>
                  {t.session_status && (
                    <p className="mt-1 text-xs text-ink-600">
                      {t.items_outstanding ?? 0} to serve · {t.occupied_minutes ?? 0}m
                      {t.running_total_paise !== null && ` · ${formatPaise(t.running_total_paise)}`}
                    </p>
                  )}
                  {t.waiter_id === null && t.session_status && <span className="mt-1 block text-xs text-ink-500">Unassigned</span>}
                  {awaitingBill(t) && <p className="mt-2 text-xs font-semibold text-ink-700">Bill requested · awaiting payment</p>}
                  {mineHere && t.session_status === 'open' && !t.ordering_disabled && (
                    <Link href={`/waiter/order?table=${encodeURIComponent(t.table_id)}`} className="mt-2 flex min-h-[44px] items-center justify-center rounded-lg border border-ink-300 px-3 py-2 text-center text-sm font-semibold surface">Take order</Link>
                  )}
                  {t.waiter_id === staffId && t.session_status === 'open' && t.session_id && (
                    <button type="button" disabled={!canRequestBill || busyKeys.has(billKey)}
                      onClick={() => void run(billKey, async () => {
                        await requestBill(supabase, t.session_id!);
                        setTables((old) => old.map((row) => row.table_id === t.table_id ? { ...row, state: 'billing_pending', session_status: 'billing' } : row));
                      })}
                      className="mt-2 min-h-[44px] w-full rounded-lg border border-ink-300 px-3 py-2 text-center text-xs font-semibold surface disabled:opacity-40">
                      {busyKeys.has(billKey) ? 'Requesting…' : 'Request bill'}
                    </button>
                  )}
                  {errors[billKey] && <p role="alert" className="mt-2 text-xs text-err">{errors[billKey]}</p>}
                </div>
              );
            })}
          </div>
        )}
      </Card>
      </div>
      </div>
    </div>
  );
}
