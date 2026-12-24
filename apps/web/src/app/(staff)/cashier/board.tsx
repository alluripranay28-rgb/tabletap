'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import {
  issueInvoice,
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
  canOverride,
}: {
  branchId: string;
  initialQueue: QueueRow[];
  initialAwaiting: AwaitingRow[];
  initialPayments: PaymentRow[];
  initialCash: CashRow[];
  canOverride: boolean;
}) {
  const supabase = useRef(createClient()).current;

  const [queue, setQueue] = useState(initialQueue);
  const [awaiting, setAwaiting] = useState(initialAwaiting);
  const [payments, setPayments] = useState(initialPayments);
  const [cash, setCash] = useState(initialCash);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [qr, setQr] = useState<UpiPaymentRequest | null>(null);
  // Which bill's split panel is open. One at a time: four sets of shares on
  // screen at once is how a cashier takes money against the wrong table.
  const [splitFor, setSplitFor] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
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
  const refresh = useCallback(async () => {
    const mine = ++seq.current;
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
        .in('status', ['requested', 'awaiting_verification'])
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
    if (q.data) setQueue(q.data as QueueRow[]);
    if (a.data) setAwaiting(a.data as AwaitingRow[]);
    if (p.data) setPayments(p.data as PaymentRow[]);
    if (c.data) setCash(c.data as CashRow[]);
  }, [supabase]);

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    enabled: Boolean(branchId),
    onEvent: (event) => {
      const key = event.event_key;
      if (
        key.startsWith('bill.') ||
        key.startsWith('invoice.') ||
        key.startsWith('payment.') ||
        key.startsWith('item.') ||
        key.startsWith('order.')
      ) {
        void refresh();
      }
    },
  });

  // A credit can land in the bank while this screen sits idle, and no event
  // is written when that happens — nothing in the database knows yet. A slow
  // poll keeps the claim list from going stale between realtime pushes.
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function run(key: string, work: () => Promise<void>) {
    if (busyId) return;
    setError(key, null);
    setBusyId(key);
    try {
      await work();
      await refresh();
    } catch (error) {
      setError(key, error instanceof RpcError ? error.message : 'That did not go through. Nothing was changed.');
    } finally {
      setBusyId(null);
    }
  }

  const claimed = payments.filter((p) => p.status === 'awaiting_verification');
  const outstanding = queue.reduce((sum, row) => sum + Number(row.balance_paise ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-ink-900">Billing</h1>
        <ConnectionBadge state={state} />
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Bills to issue" value={awaiting.length} />
        <Stat label="Open bills" value={queue.length} />
        <Stat label="Outstanding" value={<Money paise={outstanding} />} />
        <Stat label="To verify" value={claimed.length} hint="Check the bank credit first" />
      </div>

      {/* Two columns from `xl` up, as the prototype has it: a counter
          screen is wide and these four cards are each short, so stacking
          them put the cash to collect below the fold while half the screen
          sat empty. The order is untouched, so a phone still reads them
          1, 2, 3, 4 down the page, and `items-start` keeps a short card
          short instead of stretching it to match its neighbour. */}
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
      {/* 1 — asked for the bill, no invoice yet */}
      <Card title="Asked for the bill">
        {!awaiting.length ? (
          <EmptyState title="No tables waiting for a bill" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {awaiting.map((row) => {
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

                    <div className="ml-auto flex items-center gap-2">
                      {blocked && canOverride && overrideFor !== row.session_id && (
                        <button
                          type="button"
                          onClick={() => {
                            setOverrideReason('');
                            setOverrideFor(row.session_id);
                          }}
                          className="rounded-lg px-3 py-1.5 text-sm font-medium text-amber-800"
                        >
                          Bill anyway
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId !== null || (blocked && !canOverride)}
                        onClick={() => void run(key, async () => void (await issueInvoice(supabase, row.session_id)))}
                        className="pressable rounded-lg bg-[var(--action)] px-4 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                      >
                        {busyId === key ? 'Issuing…' : 'Issue invoice'}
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
                    <div className="mt-2 rounded-lg bg-amber-50 p-3 ring-1 ring-amber-200">
                      <label htmlFor={`ovr-${row.session_id}`} className="text-xs font-medium text-amber-900">
                        Reason for billing before everything is served (recorded against your name)
                      </label>
                      <input
                        id={`ovr-${row.session_id}`}
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="Guest leaving for a train; remaining items cancelled"
                        className="mt-1 w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500"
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
                          className="rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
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
                    <p role="alert" className="mt-2 text-sm text-rose-700">
                      {errors[key]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* 2 — claimed, awaiting a human */}
      <Card title="UPI payments awaiting verification" action={<Pill tone="warn">A claim is not a payment</Pill>}>
        {!claimed.length ? (
          <EmptyState title="Nothing to verify" body="A guest's “I have paid” lands here, not in the bill." />
        ) : (
          <ul className="space-y-3">
            {claimed.map((payment) => (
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
      </Card>

      {/* 3 — open invoices and how to take money for them */}
      <Card title="Open bills">
        {!queue.length ? (
          <EmptyState title="No open bills" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {queue.map((row) => {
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
                    {row.pending_verifications > 0 && <Pill tone="warn">claim pending</Pill>}
                    {row.pending_cash_requests > 0 && <Pill tone="neutral">cash requested</Pill>}

                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId !== null}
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
                        disabled={busyId !== null}
                        onClick={() =>
                          void run(cashKey, async () => void (await requestCashPayment(supabase, row.invoice_id)))
                        }
                        className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                      >
                        {busyId === cashKey ? 'Recording…' : 'Take cash'}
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

                  {splitFor === row.invoice_id && (
                    <SplitPanel
                      invoiceId={row.invoice_id}
                      totalPaise={row.total_paise}
                      refreshKey={refreshKey}
                      onQr={setQr}
                      onDone={refresh}
                    />
                  )}
                  {(errors[upiKey] || errors[cashKey]) && (
                    <p role="alert" className="mt-2 text-sm text-rose-700">
                      {errors[upiKey] ?? errors[cashKey]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* 4 — cash on the counter */}
      <Card title="Cash to collect">
        {!cash.length ? (
          <EmptyState title="No cash requests" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {cash.map((row) => {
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

                    <div className="ml-auto flex items-center gap-2">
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
                        className="pressable rounded-lg bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
                      >
                        {busyId === key ? 'Recording…' : 'Collected'}
                      </button>
                    </div>
                  </div>

                  {short && (
                    <p className="mt-1 text-xs text-rose-700">
                      Less than the amount due. Take the rest, or have a manager discount the bill.
                    </p>
                  )}
                  {!short && change > 0 && (
                    <p className="mt-1 text-xs text-ink-600">Change to give: {formatPaise(change)}</p>
                  )}
                  {errors[key] && (
                    <p role="alert" className="mt-2 text-sm text-rose-700">
                      {errors[key]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      </div>

      {qr && (
        <div className="fixed inset-0 z-30 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <button type="button" aria-label="Close" onClick={() => setQr(null)} className="absolute inset-0 bg-ink-900/50" />
          <div className="relative w-full max-w-sm rounded-2xl surface p-5 text-center shadow-xl">
            <h2 className="text-base font-semibold text-ink-900">Scan to pay</h2>
            <p className="mt-0.5 text-sm text-ink-600">{qr.payee_name}</p>
            <p className="mt-2 text-2xl font-semibold tabular text-ink-900">{formatPaise(qr.amount_paise)}</p>

            <div className="mt-4 flex justify-center">
              <UpiQr url={qr.upi_intent_url} />
            </div>

            <p className="mt-3 font-mono text-xs text-ink-500">{qr.payment_reference}</p>
            {qr.superseded && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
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
        </div>
      )}
    </div>
  );
}
