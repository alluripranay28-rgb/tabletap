'use client';
import { openPrintDocument } from '@/lib/native-printer';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';
import './kitchen-board.css';

import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from 'react';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { adjustOrderEta, rejectKitchenOrder, updateKitchenItemStatus } from '@/lib/rpc';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { ConnectionBadge } from '@/components/connection-badge';
import { TakeawayTickets } from '../cashier/takeaway-pos';
import { EmptyState, Pill } from '@/components/ui';
import { acquireKitchenItems, ageMinutes, groupKitchenItems, nextKitchenStatus, overdueMinutes, runKitchenBatch, type KitchenStatus } from './workflow';

export type QueueRow = {
  order_item_id: string;
  order_id: string;
  estimated_ready_at: string | null;
  placed_at?: string | null;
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
type QueueFilter = 'all' | 'to_accept' | 'preparing' | 'ready' | 'overdue';
type HistoryRow = { id: string; order_id: string; item_name_snapshot: string; quantity: number; served_at: string | null };
const ACTION_LABEL: Record<string, string> = {
  accepted: 'Start Preparing',
  preparing: 'Mark Ready',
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
    title: 'New Orders',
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
}: {
  initialQueue: QueueRow[];
  stations: Array<{ id: string; name: string }>;
  branchId: string;
}) {
  // A cook's hands are in a pan. The board is the record; this is what
  // reaches them without one.
  const [queue, setQueue] = useState(initialQueue);
  const [takeawayRefresh,setTakeawayRefresh]=useState(0);
  const [kitchenView,setKitchenView]=useState<'dine-in'|'takeaway'>('dine-in');
  const [takeawayCount,setTakeawayCount]=useState<number|null>(null);
  const [station, setStation] = useState<string | 'all'>('all');
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [etaEdit, setEtaEdit] = useState<{ orderId: string; minutes: string } | null>(null);
  const [rejectEdit, setRejectEdit] = useState<{ orderId: string; reason: string } | null>(null);
  const [rejectBusy, setRejectBusy] = useState(false);
  const [etaBusy, setEtaBusy] = useState(false);
  const etaLock = useRef(false);
  const locks = useRef(new Set<string>());
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [clock, setClock] = useState<number | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printerOpen, setPrinterOpen] = useState(false);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function tick() { const now = Date.now(); setClock(now); setSnapshotAt(previous => previous ?? now); }
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 15000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    function changed() { setFullscreen(document.fullscreenElement === boardRef.current); }
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === boardRef.current) await document.exitFullscreen();
      else if (boardRef.current?.requestFullscreen) await boardRef.current.requestFullscreen();
      else setError('Fullscreen is not supported on this device.');
    } catch { setError('Could not enter fullscreen on this device.'); }
  }

  const isBusy = (rows: QueueRow[]) => rows.some(row => busyIds.has(row.order_item_id));
  const age = (row: QueueRow) => clock === null || snapshotAt === null ? row.age_minutes : ageMinutes(row, clock, snapshotAt);
  const late = useCallback((row: QueueRow) => row.status === 'ready' ? 0 :
    clock === null || snapshotAt === null ? Math.max(0, row.minutes_overdue) : overdueMinutes(row, clock, snapshotAt),
    [clock, snapshotAt]);


  // Optimistic status so a tap on a wall tablet feels immediate; the realtime
  // event that follows reconciles it.
  const [optimistic, applyOptimistic] = useOptimistic(
    queue,
    (rows: QueueRow[], change: { id: string; status: string }) =>
      rows.map((r) => (r.order_item_id === change.id ? { ...r, status: change.status } : r)),
  );

  const readSnapshot = useCallback(async () => {
    setTakeawayRefresh(n=>n+1);
    const { data, error: readError } = await createClient()
      .from('v_kitchen_queue')
      .select('*')
      .order('is_priority', { ascending: false })
      .order('placed_at', { ascending: true });
    if (readError) { setError(previous => previous ?? 'Could not refresh the kitchen queue. Tap Refresh to retry.'); return; }
    if (data) { setQueue(data as QueueRow[]); const now = Date.now(); setSnapshotAt(now); setClock(now); }
  }, []);

  const refresh = useRefreshQueue(readSnapshot);

  const onEvent = useCallback(
    (event: RealtimeEvent, replayed?: boolean) => {
      // Anything that changes what the kitchen must cook: a new order, a
      // modification, a cancellation, or another station moving an item.
      if (!replayed && (event.event_key.startsWith('order.') || event.event_key.startsWith('item.') || event.event_key==='payment.takeaway_verified')) {
        void refresh().catch(() => setError(previous => previous ?? "Could not refresh the kitchen queue. Tap Refresh to retry."));
      }
    },
    [refresh],
  );

  const { state } = useRealtimeFeed({ scope: 'branch', scopeId: branchId, onEvent, onRecover: refresh, enabled: !!branchId });

  const visible = useMemo(
    () => (station === 'all' ? optimistic : optimistic.filter((r) => r.station_id === station)),
    [optimistic, station],
  );

  // Counts and filters are station-specific, never an extra database request.
  const summary = useMemo(() => ({
    to_accept: visible.filter(r => r.status === 'pending').length,
    preparing: visible.filter(r => r.status === 'accepted' || r.status === 'preparing').length,
    ready: visible.filter(r => r.status === 'ready').length,
    overdue: visible.filter(r => late(r) > 0).length,
  }), [visible, late]);
  const lanes = useMemo(() => LANES
    .filter(lane => filter === 'all' || filter === 'overdue' || lane.key === filter)
    .map(lane => {
      const rows = visible.filter(row => (lane.statuses as readonly string[]).includes(row.status)
        && (filter !== 'overdue' || late(row) > 0));
      return { lane, groups: groupKitchenItems(rows), items: rows.length };
    }), [visible, filter, late]);
  const total = lanes.reduce((n, l) => n + l.items, 0);

  // Request exactly the chosen item IDs. A synchronous lock closes the gap before
  // React renders disabled buttons. Every RPC settles before the final refresh.
  function moveItems(rows: QueueRow[], next: KitchenStatus) {
    const eligible = rows.filter(row => nextKitchenStatus(row.status) === next);
    const ids = eligible.map(row => row.order_item_id);
    if (!acquireKitchenItems(locks.current, ids)) return;
    setBusyIds(new Set(locks.current));
    setError(null);
    startTransition(async () => {
      try {
        for (const id of ids) applyOptimistic({ id, status: next });
        const client = createClient();
        const results = await runKitchenBatch(eligible, row => updateKitchenItemStatus(client, row.order_item_id, next));
        const successes = new Set(results.filter(result => result.ok).map(result => result.row.order_item_id));
        setQueue(previous => previous.map(row => successes.has(row.order_item_id) && nextKitchenStatus(row.status) === next
          ? { ...row, status: next } : row));
        const failures = results.filter(result => !result.ok);
        if (failures.length) {
          const first = failures[0];
          const message = first && !first.ok && first.error instanceof Error ? first.error.message : 'Please try again.';
          setError(`${failures.length} of ${eligible.length} items could not be updated. ${message}`);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not update the ticket');
      } finally {
        try { await refresh(); }
        catch { setError(previous => previous ?? 'Could not refresh the kitchen queue. Please retry.'); }
        finally {
          for (const id of ids) locks.current.delete(id);
          setBusyIds(new Set(locks.current));
        }
      }
    });
  }

  async function rejectOrder(orderId: string, reason: string) {
    const rows = queue.filter(row => row.order_id === orderId);
    const ids = rows.map(row => row.order_item_id);
    const cleanReason = reason.trim();
    if (station !== 'all' || !rows.length || rows.some(row => row.status !== 'pending')
      || cleanReason.length < 3 || cleanReason.length > 250 || !acquireKitchenItems(locks.current, ids)) return;
    setRejectBusy(true);
    setBusyIds(new Set(locks.current));
    setError(null);
    try {
      await rejectKitchenOrder(createClient(), orderId, cleanReason);
      setQueue(previous => previous.filter(row => row.order_id !== orderId));
      setRejectEdit(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reject this order. Please retry.');
      try { await refresh(); } catch { /* Keep the original error. */ }
    } finally {
      for (const id of ids) locks.current.delete(id);
      setBusyIds(new Set(locks.current));
      setRejectBusy(false);
    }
  }

  async function loadHistory() {
    if (historyBusy || !branchId) return;
    setHistoryOpen(true);
    setHistoryBusy(true);
    setHistoryError(null);
    try {
      // Branch-scoped, recent completed dishes only; no billing or guest data.
      const { data, error: readError } = await createClient().from('order_items')
        .select('id,order_id,item_name_snapshot,quantity,served_at')
        .eq('branch_id', branchId).eq('status', 'served')
        .not('served_at', 'is', null).order('served_at', { ascending: false }).limit(50);
      if (readError) throw readError;
      setHistory((data ?? []) as HistoryRow[]);
    } catch { setHistoryError('Could not load served items. Your kitchen queue is unaffected.'); }
    finally { setHistoryBusy(false); }
  }

  function printTicket(orderId: string) {
    // The active station's whole remaining ticket, not just one status lane.
    const rows = visible.filter(row => row.order_id === orderId);
    const first = rows[0];
    if (!first) return;
    try {
    const {doc,finish}=openPrintDocument('kitchen',`KOT #${first.order_number}`);
    const content = doc.createElement('pre');
    content.style.cssText = 'font: 14px monospace; white-space: pre-wrap; max-width: 76mm; margin: 8px;';
    content.textContent = [
      'KITCHEN ORDER TICKET — ACTIVE ITEMS', `Order #${first.order_number}`, `Table ${first.table_label}`,
      station === 'all' ? 'All stations' : (stations.find(s => s.id === station)?.name ?? 'Station'),
      new Date().toLocaleString(), '--------------------------------',
      ...rows.flatMap(row => [
        `${row.quantity}x ${row.item_name_snapshot}${row.variant_name_snapshot ? ' · '+row.variant_name_snapshot : ''}`,
        ...(row.addons ? ['+ '+row.addons] : []),
        ...(row.cooking_instructions ? ['NOTE: '+row.cooking_instructions] : []),
        `[${row.status.toUpperCase()}]`,
      ]), '--------------------------------',
    ].join('\n');
    doc.body.append(content);
    void finish().catch(e=>setError(e instanceof Error?e.message:'Print failed'));
    }catch(e){setError(e instanceof Error?e.message:'Print failed');}
  }

  async function saveEta(orderId: string, minutes: string) {
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 1 || value > 360 || etaLock.current) return;
    etaLock.current = true;
    setEtaBusy(true);
    setError(null);
    try {
      await adjustOrderEta(createClient(), orderId, value);
      setEtaEdit(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not adjust the estimate');
    } finally { etaLock.current = false; setEtaBusy(false); }
  }

  return (
    <div ref={boardRef} className="staff-kitchen no-select surface kds-board fullscreen:overflow-y-auto fullscreen:p-4">
      <header className="kds-toolbar">
        <div className="kds-title-row">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="text-[24px] font-bold tracking-tight text-ink-900">Kitchen</h1>
            <ConnectionBadge state={state} />
          </div>
          <div className="kds-tools">
            <button type="button" onClick={() => { setError(null); void refresh().catch(() => setError("Could not refresh the kitchen queue.")); }} className="btn-s border border-ink-300 text-ink-700">Refresh</button>
            <button type="button" onClick={() => void loadHistory()} className="btn-s border border-ink-300 text-ink-700">History</button>
            <button type="button" onClick={() => void toggleFullscreen()} className="btn-s border border-ink-300 text-ink-700">{fullscreen ? 'Exit Full Screen' : 'Full Screen'}</button>
            <button type="button" aria-expanded={printerOpen} aria-controls="kds-printer-panel"
              onClick={() => setPrinterOpen(open => !open)} className="btn-s border border-ink-300 text-ink-700">{printerOpen ? 'Close Printer' : 'Printer'}</button>
          </div>
        </div>
        {printerOpen && (
          <section id="kds-printer-panel" className="kds-printer-body surface rounded-xl border border-ink-200 p-3">
            <AndroidPrinterSetup kind="kitchen"/>
            <p className="text-xs text-ink-500">Android printer setup is available in the printer-enabled app. Other devices use browser printing.</p>
          </section>
        )}
        <div className="kds-view-tabs" aria-label="Kitchen order type">
          <button type="button" aria-pressed={kitchenView==='dine-in'} onClick={()=>{setPrinterOpen(false);setKitchenView('dine-in');}}>
            <span>Dine-in</span><strong>{optimistic.length}</strong><span className="kds-tab-unit">items</span>
          </button>
          <button type="button" aria-pressed={kitchenView==='takeaway'} onClick={()=>{setPrinterOpen(false);setKitchenView('takeaway');}}>
            <span>Takeaway</span><strong>{takeawayCount===null?'—':takeawayCount}</strong><span className="kds-tab-unit">tickets</span>
          </button>
        </div>
      </header>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">{error}</p>
      )}
      {historyOpen && <section className="mb-4 rounded-xl border border-ink-200 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">Recent served dishes · this branch</h2>
          <button type="button" disabled={historyBusy} onClick={() => void loadHistory()} className="btn-s ml-auto border border-ink-300">Refresh</button>
          <button type="button" onClick={() => setHistoryOpen(false)} className="btn-s border border-ink-300">Close</button>
        </div>
        {historyBusy ? <p role="status" className="mt-3 text-sm text-ink-500">Loading…</p>
          : historyError ? <p role="alert" className="mt-3 text-sm text-err">{historyError}</p>
          : history.length === 0 ? <p className="mt-3 text-sm text-ink-500">No served dishes found.</p>
          : <ul className="mt-2 max-h-64 divide-y divide-ink-100 overflow-y-auto">{history.map(row => <li key={row.id} className="flex gap-2 py-2 text-sm">
            <span className="font-semibold">{row.quantity}×</span><span className="flex-1">{row.item_name_snapshot}</span>
            <span className="text-xs text-ink-500">{row.served_at ? new Date(row.served_at).toLocaleString() : ''}</span>
          </li>)}</ul>}
      </section>}

      {/* Keep takeaway data and counts live, but do not retain a hidden interactive DOM. */}
      <TakeawayTickets mode="kitchen" visible={kitchenView==='takeaway'} branchId={branchId} refreshKey={takeawayRefresh} onDone={()=>void refresh()} onActiveCount={setTakeawayCount}/>
      {kitchenView==='dine-in' && <div>
      <div className="kds-station-row">
        <span className="shrink-0 text-xs font-semibold text-ink-600">Station</span>
        <div className="kds-stations flex min-w-0 gap-1 overflow-x-auto">
          <StationTab active={station === 'all'} onClick={() => { setPrinterOpen(false); setStation('all'); }}>
            All ({optimistic.length})
          </StationTab>
          {stations.map((s) => (
            <StationTab key={s.id} active={station === s.id} onClick={() => { setPrinterOpen(false); setStation(s.id); }}>
              {s.name} ({optimistic.filter((r) => r.station_id === s.id).length})
            </StationTab>
          ))}
        </div>
      </div>
      <div className="kds-status-grid" aria-label="Filter kitchen items">
        {([
          ['all', 'All active', visible.length, 'text-ink-900'],
          ['to_accept', 'New', summary.to_accept, 'text-warn'],
          ['preparing', 'Preparing', summary.preparing, 'text-sky-600'],
          ['ready', 'Ready', summary.ready, 'text-ok'],
          ['overdue', 'Overdue', summary.overdue, 'text-err'],
        ] as const).map(([key, label, count, tone]) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setPrinterOpen(false); setFilter(key); }}
            className="kds-status-button" data-tone={key}>
            <span className="text-xs font-semibold text-ink-600">{label}</span>
            <span className={`block text-2xl font-bold tabular ${tone}`}>{count}</span>
          </button>
        ))}
      </div>
      {total === 0 ? (
        <EmptyState title={filter === 'all' ? "Nothing to cook" : "No matching items"} body={filter === 'all' ? "New orders appear here the moment they are placed." : "Select another filter to see active items."} />
      ) : (
        /* Three lanes side by side on anything tablet-width and up, which is
           what a kitchen screen is. Narrower than that they stack, because
           three columns on a phone gives three unreadable ones. Each lane
           scrolls on its own so a long Preparing list cannot push Ready off
           the screen — the one column a waiter glances at from the pass. */
        <div className={`kds-lanes grid gap-3 ${lanes.length > 1 ? 'lg:grid-cols-3' : 'kds-single-lane'}`}>
          {lanes.map(({ lane, groups, items }) => (
            <section key={lane.key} className="kds-lane flex min-w-0 flex-col" data-status={lane.key}>
              <header className={`kds-lane-heading flex items-center gap-2 border-t-4 ${lane.tone} surface rounded-t-lg px-3 py-2`}>
                <h2 className="text-sm font-semibold text-ink-900">{lane.title}</h2>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs font-semibold tabular text-ink-700">
                  {items}
                </span>
                <span className="ml-auto hidden truncate text-xs text-ink-500 xl:block">{lane.blurb}</span>
              </header>

              {groups.length === 0 ? (
                <p className="rounded-b-lg border border-t-0 border-dashed border-ink-200 px-3 py-6 text-center text-xs text-ink-400">
                  Nothing here
                </p>
              ) : (
                <ul className="staff-kitchen-lane kds-ticket-list">
                  {groups.map(([key, rows]) => {
                    const first = rows[0]!;
                    const overdue = Math.max(...rows.map(late));
                    return (
                      <li key={key}>
                        <article
                          className={`kds-ticket animate-rise liftable rounded-xl border surface shadow-sm ${
                            overdue > 0 ? 'border-err-soft ring-1 ring-err-soft' : 'border-ink-200'
                          }`}
                        >
                          <header className="kds-ticket-header">
                            <div className="min-w-0 flex-1">
                              <span className="block break-words text-lg font-bold leading-tight text-ink-900">Table {first.table_label}</span>
                              <span className="block text-xs font-medium text-ink-500">Order #{first.order_number}</span>
                            </div>
                            {first.is_additional_order && <Pill tone="info">Additional</Pill>}
                            {first.is_priority && <Pill tone="warn">Priority</Pill>}
                            <span className="shrink-0 rounded-lg bg-ink-100 px-2 py-1 text-xs font-bold tabular text-ink-700">{age(first)}m</span>
                            {overdue > 0 && <Pill tone="danger">{overdue}m late</Pill>}
                          </header>

                          {lane.key !== 'ready' && (
                            <div className="kds-eta-row flex flex-wrap items-center gap-2 border-b border-ink-100 px-3 py-2 text-xs">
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
                                <button type="button" className="btn-s ml-auto border border-ink-300 text-ink-700" onClick={() => setEtaEdit({ orderId: first.order_id, minutes: String(Math.max(1, Math.min(360, first.estimated_ready_at ? Math.ceil((Date.parse(first.estimated_ready_at) - Date.now()) / 60_000) : 15))) })}>Add Delay / ETA</button>
                              )}
                            </div>
                          )}
                          <ul className="divide-y divide-ink-100">
                            {rows.map((row) => (
                              <li key={row.order_item_id} className="staff-kitchen-item flex items-start gap-3 px-4 py-3">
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
                                {row.status === 'pending' ? null : nextKitchenStatus(row.status) ? (
                                  <button
                                    type="button"
                                    disabled={busyIds.has(row.order_item_id)}
                                    onClick={() => { const next = nextKitchenStatus(row.status); if (next) moveItems([row], next); }}
                                    className="pressable shrink-0 rounded-lg bg-[var(--action)] px-3 py-1.5 text-xs font-semibold text-[var(--on-action)]"
                                  >
                                    {busyIds.has(row.order_item_id) ? 'Saving…' : ACTION_LABEL[row.status]}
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
                                disabled={isBusy(rows) || rejectEdit?.orderId === first.order_id}
                                onClick={() => moveItems(rows, 'preparing')}
                                className="pressable w-full rounded-lg bg-[var(--action)] text-sm font-semibold text-[var(--on-action)]"
                              >
                                {isBusy(rows) ? 'Saving…' : 'Start Preparing'} · {rows.filter((r) => r.status === 'pending').length}{' '}
                                {rows.filter((r) => r.status === 'pending').length === 1 ? 'item' : 'items'}
                              </button>
                            </div>
                          )}
                          {lane.key === 'to_accept' && station === 'all' &&
                            optimistic.filter(r => r.order_id === first.order_id).every(r => r.status === 'pending') && (
                            <div className="px-3 pb-3">
                              {rejectEdit?.orderId === first.order_id ? (
                                <form className="space-y-2 rounded-lg border border-err-soft bg-err-tint p-3"
                                  onSubmit={e => { e.preventDefault(); void rejectOrder(first.order_id, rejectEdit.reason); }}>
                                  <p className="text-sm font-semibold text-err">Reject the entire order?</p>
                                  <p className="text-xs text-ink-700">All dishes will be cancelled and removed from the running bill. The reason will be recorded and staff notified.</p>
                                  <label className="block text-xs font-medium text-ink-700">Rejection reason
                                    <textarea required minLength={3} maxLength={250} rows={2} value={rejectEdit.reason}
                                      disabled={rejectBusy} onChange={e => setRejectEdit({ orderId: first.order_id, reason: e.target.value })}
                                      className="mt-1 w-full rounded-lg border border-ink-300 surface p-2 text-sm text-ink-900"
                                      placeholder="e.g. Ingredients unavailable" />
                                  </label>
                                  <div className="flex gap-2">
                                    <button type="button" disabled={rejectBusy} onClick={() => setRejectEdit(null)}
                                      className="btn-s flex-1 border border-ink-300 text-ink-700">Cancel</button>
                                    <button type="submit" disabled={rejectBusy || isBusy(rows) || rejectEdit.reason.trim().length < 3}
                                      className="btn-s flex-1 bg-err-tint font-semibold text-err ring-1 ring-err-soft">{rejectBusy ? 'Rejecting…' : 'Confirm Rejection'}</button>
                                  </div>
                                </form>
                              ) : (
                                <button type="button" disabled={isBusy(rows) || rejectBusy}
                                  onClick={() => setRejectEdit({ orderId: first.order_id, reason: '' })}
                                  className="pressable w-full rounded-lg border border-err-soft text-sm font-semibold text-err">Reject Order</button>
                              )}
                            </div>
                          )}
                          {rows.some(r => r.status === 'preparing') && (
                            <div className="border-t border-ink-100 p-3">
                              <button type="button" disabled={isBusy(rows)}
                                onClick={() => moveItems(rows, 'ready')}
                                className="pressable w-full rounded-lg bg-ok-tint text-sm font-semibold text-ok ring-1 ring-ok-soft">
                                {isBusy(rows) ? 'Saving…' : 'Mark All Ready'} · {rows.filter(r => r.status === 'preparing').length} {rows.filter(r => r.status === 'preparing').length === 1 ? 'item' : 'items'}
                              </button>
                            </div>
                          )}
                          <div className="kds-print-row border-t border-ink-100 px-3 py-2">
                            <button type="button" className="btn-s w-full border border-ink-300 text-ink-700" onClick={() => printTicket(first.order_id)}>Print KOT</button>
                          </div>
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
      </div>}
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
      aria-pressed={active}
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
