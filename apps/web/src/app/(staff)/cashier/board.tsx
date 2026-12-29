'use client';

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { DeskFloor } from './desk-floor';
import { buildDeskTiles, filterSession, cashierEventTargets } from './desk-data';
import { readDesk } from './desk-read';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import {
  issueInvoice,
  setCashierBillHold,
  createUpiPaymentRequest,
  verifyPayment,
  requestCashPayment,
  confirmCashCollection,
  RpcError,
  type UpiPaymentRequest,
} from '@/lib/rpc';
import { ConnectionBadge } from '@/components/connection-badge';
import { SplitPanel } from './split-panel';
import { Card, EmptyState, Money, Pill, Stat } from '@/components/ui';
import { UpiQr } from './qr';
import { VerifyForm } from './verify-form';
import type { AwaitingRow, CashRow, PaymentRow, QueueRow } from './types';
import { BillActions, type BillPermissions, type BillMode } from './bill-actions';
import { CounterTools } from './counter-tools';
import { TakeawayPos } from './takeaway-pos';
import { Sheet } from '@/components/sheet';

/**
 * The billing screen (requirements 22, 24, 25, 26, 45).
 *
 * Four states of one thing, in the order money moves through them: a table
 * has asked for its bill, an invoice exists, a payment has been claimed, cash
 * is waiting to be counted. Each panel is empty most of the time, which is
 * the point — a cashier should be able to see at a glance whether anything
 * needs them.
 *
 * Nothing here computes money. Totals come from the invoice, the gate comes
 * from the view, and every state change goes through one of five functions
 * that re-derive the figures themselves.
 */
export function CashierBoard({
  branchId,
  initialQueue,
  initialAwaiting,
  initialPayments,
  initialCash,
  initialDesk,
  restaurantName,
  branchName,
  canOverride,
  permissions,
}: {
  branchId: string;
  initialQueue: QueueRow[];
  initialAwaiting: AwaitingRow[];
  initialPayments: PaymentRow[];
  initialCash: CashRow[];
  initialDesk: Awaited<ReturnType<typeof readDesk>>;
  restaurantName: string;
  branchName: string | null;
  canOverride: boolean;
  permissions: BillPermissions;
}) {
  const supabase = useRef(createClient()).current;

  const [queue, setQueue] = useState(initialQueue);
  const [awaiting, setAwaiting] = useState(initialAwaiting);
  const [payments, setPayments] = useState(initialPayments);
  const [cash, setCash] = useState(initialCash);
  const [desk,setDesk] = useState(initialDesk);
  const [selectedKey,setSelectedKey] = useState<string|null>(()=>buildDeskTiles(initialDesk.floor??[],initialQueue,initialAwaiting,initialPayments,initialCash).find(t=>t.status==='due')?.key??null);
  const [snapshotError,setSnapshotError] = useState(false);

  const [section,setSection]=useState<'billing'|'floor'|'history'|'takeaway'>('billing');
  const [filter,setFilter]=useState<'all'|'requested'|'upi'|'open'|'cash'|'held'>('all');
  const [detailId,setDetailId]=useState<string|null>(null);
  const [detailMode,setDetailMode]=useState<BillMode>('review');
  const busyLock=useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [qr, setQr] = useState<UpiPaymentRequest | null>(null);
  // Which bill's split panel is open. One at a time: four sets of shares on
  // screen at once is how a cashier takes money against the wrong table.
  const [splitFor, setSplitFor] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Takeaway tickets have their own read path; do not wait for billing totals.
  const [takeawayRefreshKey, setTakeawayRefreshKey] = useState(0);
  const refreshTakeaway = useCallback(() => setTakeawayRefreshKey(k => k + 1), []);
  const [overrideFor, setOverrideFor] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [received, setReceived] = useState<Record<string, string>>({});

  const setError = useCallback((key: string, message: string | null) => {
    setErrors((e) => {
      const next = { ...e };
      if (message === null) delete next[key];
      else next[key] = message;
      return next;
    });
  }, []);

  /**
   * One read of everything, sequenced so a slow earlier response cannot
   * overwrite a newer one. Billing state is cross-cutting: verifying a
   * payment changes the queue, the payment list and possibly the cash list
   * in the same transaction, so they are never refreshed independently.
   */
  const seq = useRef(0);
  const readSnapshot = useCallback(async () => {
    const mine = ++seq.current;
    const deskRead = readDesk(supabase, branchId).catch(() => null);
    const [q, a, p, c] = await Promise.all([
      supabase.from('v_cashier_queue').select('*').order('bill_requested_at', { ascending: true }),
      supabase
        .from('v_session_bill_preview')
        .select(
          'session_id, table_label, bill_requested_at, total_items, served_items, outstanding_items, billing_eligible, estimated_total_paise',
        )
        .not('bill_requested_at', 'is', null)
        .is('invoice_id', null)
        .order('bill_requested_at', { ascending: true }),
      supabase
        .from('payments')
        .select('*')
        .eq('status', 'awaiting_verification')
        .order('created_at', { ascending: true }),
      supabase
        .from('cash_collections')
        .select('id, invoice_id, session_id, amount_due_paise, requested_at, status')
        .eq('status', 'requested')
        .order('requested_at', { ascending: true }),
    ]);
    if (mine !== seq.current) return;
    // Bumped on every committed refresh so an open split panel re-reads with
    // the rest of the screen. Without it, confirming a split's cash in the
    // collection section below left the panel still showing that share as
    // unpaid, with a live Cash button on it — an invitation to take the
    // same money twice.
    setRefreshKey((k) => k + 1);
    setSnapshotError(Boolean(q.error || a.error || p.error || c.error));
    if (q.data) setQueue(q.data as QueueRow[]);
    if (a.data) setAwaiting(a.data as AwaitingRow[]);
    if (p.data) setPayments(p.data as PaymentRow[]);
    if (c.data) setCash(c.data as CashRow[]);
    const d = await deskRead;
    if (d && mine === seq.current) setDesk(previous=>({...d, floor:d.floor??previous.floor, branches:d.branches??previous.branches, totals:d.totals??previous.totals}));
  }, [supabase, branchId]);

  const refresh = useRefreshQueue(readSnapshot);

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    enabled: Boolean(branchId),
    onRecover: () => { refreshTakeaway(); return refresh(); },
    snapshotOnly: true,
    onEvent: (event, replayed) => {
      if (replayed) return;
      const targets = cashierEventTargets(event.event_key);
      if (targets.tickets) refreshTakeaway();
      if (targets.billing) void refresh();
    },
  });

  async function run(key: string, work: () => Promise<void>) {
    if (busyLock.current) return;
    busyLock.current=true;
    setError(key, null);
    setBusyId(key);
    try {
      await work();
      await refresh();
    } catch (error) {
      setError(key, error instanceof RpcError ? error.message : 'Action could not be confirmed. Recheck billing state before retrying.');
    } finally {
      busyLock.current=false;
      setBusyId(null);
    }
  }

  const claimed = payments.filter((p) => p.status === 'awaiting_verification');
  const outstanding = queue.reduce((sum, row) => sum + Number(row.balance_paise ?? 0), 0);

  const detail=queue.find(row=>row.invoice_id===detailId);
  const held=queue.filter(row=>row.cashier_held_at);
  const tiles=buildDeskTiles(desk.floor??[],queue,awaiting,payments,cash);
  const selectedTile=tiles.find(t=>t.key===selectedKey)??null;
  const visibleAwaiting=filterSession(awaiting,selectedTile);
  const visibleClaimed=filterSession(claimed,selectedTile);
  const visibleCash=filterSession(cash,selectedTile);
  const visibleQueue=filterSession(filter==='held'?held:queue,selectedTile);
  const show=(name:typeof filter)=>filter==='all'||filter===name;
  function openBill(id:string, mode:BillMode='review') {
    if(busyLock.current)return;
    setDetailMode(mode);setDetailId(id);
  }
  function choose(key:string|null) {
    if(busyLock.current)return;
    setSelectedKey(key);setFilter('all');setSplitFor(null);setDetailId(null);setOverrideFor(null);
  }
  return (
    <div className="staff-dashboard cashier-desk space-y-4">
      <div className="cashier-desk-heading">
        <div><h1>Billing desk</h1><p className="text-sm text-ink-500">{restaurantName}{branchName?' · '+branchName:''}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {branchId?<ConnectionBadge state={state}/>:<Pill tone="neutral">All accessible branches</Pill>}
          <button type="button" className="cashier-desk-button" onClick={()=>{refreshTakeaway();void refresh();}}>Refresh</button>
          <button type="button" className="rounded-lg bg-[var(--action)] text-[var(--on-action)] px-4 py-2 font-semibold" onClick={()=>setSection('takeaway')}>+ Takeaway order</button>
        </div>
      </div>
      <div className="cashier-desk-layout">
      <nav aria-label="Cashier workspace" className="cashier-desk-nav">
        {([['billing','Billing'],['floor','Active tables'],['takeaway','Takeaway POS'],['history','Transactions']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={section===value} onClick={()=>setSection(value)}>{label}</button>)}
        <button type="button" onClick={()=>{setSection('billing');choose(null);setFilter('upi');}}>UPI verification · {claimed.length}</button>
        <button type="button" onClick={()=>{setSection('billing');choose(null);setFilter('cash');}}>Cash requests · {cash.length}</button>
        {permissions.shift&&<Link href="/closing">Day closing / Shift</Link>}
      </nav>
      <div className="cashier-desk-content">
      <div className="cashier-desk-stats staff-stats">
        <Stat label="Today's collection" value={desk.totalsError?'—':<Money paise={desk.totals?.collectedPaise}/>} hint={desk.totalsError?'Collection summary unavailable':'Verified payments'}/>
        <Stat label="Pending bills" value={awaiting.length+queue.length} hint={formatPaise(outstanding)+' outstanding'}/>
        <Stat label="UPI verification" value={claimed.length} hint="Check bank credit first"/>
        <Stat label="Paid invoices today" value={desk.totalsError?'—':desk.totals?.paidInvoices??0} hint="Invoices issued today"/>
      </div>
      {snapshotError&&<p role="alert" className="rounded-lg border border-ink-200 p-3 text-sm text-err">Some billing data could not refresh. Last successful rows retained; recheck before collecting payment.</p>}
      {(section==='floor'||section==='history')&&<CounterTools mode={section} branchId={branchId} permissions={permissions} refreshKey={refreshKey} onDone={()=>void refresh()}/>}
      {section==='takeaway'&&<TakeawayPos branchId={branchId} refreshKey={takeawayRefreshKey} onDone={()=>{refreshTakeaway();void refresh();}}/>}
      {section==='billing'&&<>
      <div className="staff-billing-filters flex flex-wrap gap-2">
        {([['all','All',awaiting.length+queue.length+claimed.length+cash.length],['requested','Bill requests',awaiting.length],['upi','UPI verification',claimed.length],['open','Open bills',queue.length],['cash','Cash requests',cash.length],['held','Held bills',held.length]] as const).map(([value,label,count])=><button key={value} type="button" aria-pressed={filter===value} onClick={()=>{choose(null);setFilter(value);}} className={`rounded-full border px-3 py-2 text-xs font-semibold ${filter===value?'bg-[var(--action)] text-[var(--on-action)]':'border-ink-300 text-ink-700'}`}>{label}{value!=='all'?' · '+count:''}</button>)}
      </div>
      <div className="cashier-desk-workspace">
        <DeskFloor tiles={tiles} branches={desk.branches??[]} selected={selectedTile?.key??null} onSelect={choose} error={desk.floorError}/>
        <div className="cashier-desk-detail">
        {selectedTile&&<Card title={selectedTile.label} action={<button type="button" className="cashier-desk-button" onClick={()=>choose(null)}>All bills</button>}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Pill tone={selectedTile.status==='due'?'warn':selectedTile.status==='free'?'success':'neutral'}>{selectedTile.stateLabel}</Pill>
            {selectedTile.sessionId&&<Money paise={selectedTile.amount} className="font-bold"/>}
          </div>
          {!visibleAwaiting.length&&!visibleQueue.length&&!visibleClaimed.length&&!visibleCash.length&&<div className="mt-3 text-sm text-ink-600">
            {selectedTile.floor?.session_id ? <><p>No bill requested for this table.</p><button type="button" className="cashier-desk-button mt-2" onClick={()=>setSection('floor')}>Manage active table / generate bill</button></> : <p>No active bill at this table.</p>}
          </div>}
        </Card>}

      {/* 1 — asked for the bill, no invoice yet */}
      {show('requested')&&(!selectedTile||visibleAwaiting.length>0)&&<Card title="Asked for the bill">
        {!visibleAwaiting.length ? (
          <EmptyState title="No tables waiting for a bill" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {visibleAwaiting.map((row) => {
              const key = `issue:${row.session_id}`;
              const blocked = !row.billing_eligible;
              return (
                <li key={row.session_id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold text-ink-900">Table {row.table_label}</span>
                    <Money paise={row.estimated_total_paise} className="text-sm tabular" />
                    {blocked && (
                      <Pill tone="warn">
                        {row.outstanding_items} of {row.total_items} unserved
                      </Pill>
                    )}
                    {row.bill_requested_at && (
                      <span className="text-xs text-ink-500">
                        asked{' '}
                        {new Date(row.bill_requested_at).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                    )}

                    <div className="staff-task-actions ml-auto flex items-center gap-2">
                      {blocked && canOverride && overrideFor !== row.session_id && (
                        <button
                          type="button"
                          onClick={() => {
                            setOverrideReason('');
                            setOverrideFor(row.session_id);
                          }}
                          className="rounded-lg px-3 py-1.5 text-sm font-medium text-warn"
                        >
                          Bill anyway
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId !== null || blocked}
                        onClick={() => void run(key, async () => void (await issueInvoice(supabase, row.session_id)))}
                        className="pressable rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                      >
                        {busyId === key ? 'Issuing…' : 'Generate Bill'}
                      </button>
                    </div>
                  </div>

                  {blocked && !canOverride && (
                    <p className="mt-1 text-xs text-ink-500">
                      A manager with <span className="font-mono">bill.override_eligibility</span> can bill before
                      everything is served.
                    </p>
                  )}

                  {overrideFor === row.session_id && (
                    <div className="mt-2 rounded-lg bg-warn-tint p-3 ring-1 ring-warn-soft">
                      <label htmlFor={`ovr-${row.session_id}`} className="text-xs font-medium text-warn">
                        Reason for billing before everything is served (recorded against your name)
                      </label>
                      <input
                        id={`ovr-${row.session_id}`}
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="Guest leaving for a train; remaining items cancelled"
                        className="mt-1 w-full rounded-lg border border-warn-soft px-3 py-2 text-sm outline-none focus:border-warn"
                      />
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          disabled={busyId !== null || overrideReason.trim().length < 5}
                          onClick={() =>
                            void run(key, async () => {
                              await issueInvoice(supabase, row.session_id, overrideReason);
                              setOverrideFor(null);
                            })
                          }
                          className="rounded-lg bg-warn px-4 py-2 text-sm font-semibold text-ink-50 disabled:opacity-50"
                        >
                          Issue with override
                        </button>
                        <button
                          type="button"
                          onClick={() => setOverrideFor(null)}
                          className="rounded-lg px-3 py-2 text-sm font-medium text-ink-600"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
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
      </Card>}

      {/* 2 — claimed, awaiting a human */}
      {show('upi')&&(!selectedTile||visibleClaimed.length>0)&&<Card title="UPI payments awaiting verification" action={<Pill tone="warn">A claim is not a payment</Pill>}>
        {!visibleClaimed.length ? (
          <EmptyState title="Nothing to verify" body="A guest's “I have paid” lands here, not in the bill." />
        ) : (
          <ul className="space-y-3">
            {visibleClaimed.map((payment) => (
              <li key={payment.id}>
                <VerifyForm
                  payment={payment}
                  busy={busyId === `verify:${payment.id}`}
                  error={errors[`verify:${payment.id}`] ?? null}
                  onApprove={(bankReference, note) =>
                    void run(`verify:${payment.id}`, async () => {
                      await verifyPayment(supabase, payment.id, true, bankReference, note || undefined);
                    })
                  }
                  onReject={(reason) =>
                    void run(`verify:${payment.id}`, async () => {
                      await verifyPayment(supabase, payment.id, false, undefined, reason);
                    })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Card>}

      {/* 3 — open invoices and how to take money for them */}
      {(show('open')||filter==='held')&&(!selectedTile||visibleQueue.length>0)&&<Card title={filter==='held'?'Held bills':'Open bills'}>
        {!visibleQueue.length ? (
          <EmptyState title="No open bills" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {visibleQueue.map((row) => {
              const upiKey = `upi:${row.invoice_id}`;
              const cashKey = `cash:${row.invoice_id}`;
              return (
                <li key={row.invoice_id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold text-ink-900">Table {row.table_label}</span>
                    <span className="font-mono text-xs text-ink-500">{row.invoice_number}</span>
                    <Money paise={row.balance_paise} className="text-sm font-semibold tabular" />
                    {row.paid_paise > 0 && (
                      <span className="text-xs text-ink-500">
                        of {formatPaise(row.total_paise)} · {formatPaise(row.paid_paise)} paid
                      </span>
                    )}
                    {row.cashier_held_at&&<Pill tone="warn">Held · still payable</Pill>}
                    {row.pending_verifications > 0 && <Pill tone="warn">claim pending</Pill>}
                    {row.pending_cash_requests > 0 && <Pill tone="neutral">cash requested</Pill>}

                    <div className="staff-task-actions ml-auto flex flex-wrap items-center gap-2">
                      {!selectedTile&&<button type="button" className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium" onClick={()=>openBill(row.invoice_id)}>View / Print Bill</button>}
                      <button type="button" disabled={busyId!==null} className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium" onClick={()=>void run(`hold:${row.invoice_id}`,async()=>{await setCashierBillHold(supabase,row.invoice_id,!row.cashier_held_at);})}>{row.cashier_held_at?'Resume':'Hold Bill'}</button>
                      <button
                        type="button"
                        disabled={busyId !== null || row.open_splits>0}
                        onClick={() =>
                          void run(upiKey, async () => {
                            setQr(await createUpiPaymentRequest(supabase, row.invoice_id));
                          })
                        }
                        className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                      >
                        {busyId === upiKey ? 'Generating…' : 'UPI QR'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId !== null || row.open_splits>0}
                        onClick={() =>
                          void run(cashKey, async () => void (await requestCashPayment(supabase, row.invoice_id)))
                        }
                        className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                      >
                        {busyId === cashKey ? 'Recording…' : 'Collect Cash'}
                      </button>
                      <button
                        type="button"
                        aria-expanded={splitFor === row.invoice_id}
                        onClick={() =>
                          setSplitFor(splitFor === row.invoice_id ? null : row.invoice_id)
                        }
                        className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800"
                      >
                        {row.open_splits > 0 ? `Split · ${row.open_splits}` : 'Split'}
                      </button>
                    </div>
                  </div>

                  {selectedTile&&<BillActions inline key={row.invoice_id} row={row} permissions={permissions} onClose={()=>{}} onDone={()=>void refresh()} refreshKey={refreshKey} onOpen={(mode)=>openBill(row.invoice_id,mode)}/>}
                  {splitFor === row.invoice_id && (
                    <SplitPanel
                      invoiceId={row.invoice_id}
                      totalPaise={row.total_paise}
                      refreshKey={refreshKey}
                      canCard={permissions.card}
                      onQr={setQr}
                      onDone={refresh}
                    />
                  )}
                  {(errors[upiKey] || errors[cashKey] || errors[`hold:${row.invoice_id}`]) && (
                    <p role="alert" className="mt-2 text-sm text-err">
                      {errors[upiKey] ?? errors[cashKey] ?? errors[`hold:${row.invoice_id}`]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>}

      {/* 4 — cash on the counter */}
      {show('cash')&&(!selectedTile||visibleCash.length>0)&&<Card title="Cash to collect">
        {!visibleCash.length ? (
          <EmptyState title="No cash requests" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {visibleCash.map((row) => {
              const key = `collect:${row.id}`;
              const typed = received[row.id] ?? '';
              // Returns null rather than throwing, so no catch is needed.
              const receivedPaise = typed.trim() ? parseRupeesToPaise(typed) : null;
              const short = receivedPaise !== null && receivedPaise < row.amount_due_paise;
              const change = receivedPaise !== null ? receivedPaise - row.amount_due_paise : 0;
              return (
                <li key={row.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold tabular text-ink-900">
                      {formatPaise(row.amount_due_paise)} due
                    </span>
                    <span className="text-xs text-ink-500">
                      asked{' '}
                      {new Date(row.requested_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </span>

                    <div className="staff-task-actions ml-auto flex items-center gap-2">
                      <label htmlFor={`recv-${row.id}`} className="sr-only">
                        Amount received
                      </label>
                      <input
                        id={`recv-${row.id}`}
                        value={typed}
                        inputMode="decimal"
                        onChange={(e) => setReceived((r) => ({ ...r, [row.id]: e.target.value }))}
                        placeholder="Received ₹"
                        className="w-32 rounded-lg border border-ink-300 px-3 py-1.5 text-sm tabular outline-none focus:border-ink-500"
                      />
                      <button
                        type="button"
                        disabled={busyId !== null || receivedPaise === null || short}
                        onClick={() =>
                          void run(key, async () => {
                            await confirmCashCollection(supabase, row.id, receivedPaise!);
                            setReceived((r) => ({ ...r, [row.id]: '' }));
                          })
                        }
                        className="pressable rounded-lg bg-ok px-4 py-1.5 text-sm font-semibold text-ink-50 disabled:opacity-40"
                      >
                        {busyId === key ? 'Recording…' : 'Collected'}
                      </button>
                    </div>
                  </div>

                  {short && (
                    <p className="mt-1 text-xs text-err">
                      Less than the amount due. Take the rest, or have a manager discount the bill.
                    </p>
                  )}
                  {!short && change > 0 && (
                    <p className="mt-1 text-xs text-ink-600">Change to give: {formatPaise(change)}</p>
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
      </Card>}

      </div></div></>}
      </div></div>
      {detail&&<BillActions key={detail.invoice_id+detailMode} initialMode={detailMode} row={detail} permissions={permissions} onClose={()=>setDetailId(null)} onDone={()=>void refresh()} refreshKey={refreshKey}/>}

      {qr && (
        <Sheet title="Scan to pay" onClose={() => setQr(null)}>
          <div className="text-center">
            <p className="mt-0.5 text-sm text-ink-600">{qr.payee_name}</p>
            <p className="mt-2 text-2xl font-semibold tabular text-ink-900">{formatPaise(qr.amount_paise)}</p>

            <div className="mt-4 flex justify-center">
              <UpiQr url={qr.upi_intent_url} />
            </div>

            <p className="mt-3 font-mono text-xs text-ink-500">{qr.payment_reference}</p>
            {qr.superseded && (
              <p className="mt-2 rounded-lg bg-warn-tint px-3 py-2 text-xs text-warn">
                The previous QR for this bill no longer works. Only this one does.
              </p>
            )}
            <p className="mt-3 text-xs text-ink-500">
              Paying does not settle the bill. The guest taps “I have paid”, and it appears above for you to check
              against the bank.
            </p>

            <button
              type="button"
              onClick={() => setQr(null)}
              className="pressable mt-4 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)]"
            >
              Done
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
