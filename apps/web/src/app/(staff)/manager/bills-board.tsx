'use client';

import { useCallback, useRef, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import {
  applyBillDiscount,
  redeemCode,
  redeemLoyaltyPoints,
  cancelOrderItem,
  completeRefund,
  markItemComplimentary,
  reissueInvoice,
  reopenInvoice,
  requestRefund,
  voidInvoice,
  type RefundMethod,
} from '@/lib/rpc';
import { BillPanel } from './bill-panel';
import type { BillLine, BillRow } from './types';

type PendingRefund = {
  id: string;
  invoice_id: string;
  refund_reference: string;
  amount_paise: number;
  method: string;
  status: string;
  reason: string;
  approval_request_id: string | null;
  invoice_number: string;
};

/**
 * Today's bills, and what can still be done to each (requirements 40, 42).
 *
 * Sits below the floor rather than beside it because these are not live work:
 * a manager comes here when something has already gone wrong, usually with a
 * guest in front of them.
 *
 * Refunds that have been recorded but not handed over get their own list.
 * A refund is a promise until someone actually opens the drawer, and a
 * promise nobody can see is one that gets forgotten.
 */
export function BillsBoard({
  branchId,
  initialBills,
  initialPending,
  can,
}: {
  branchId: string;
  initialBills: BillRow[];
  initialPending: PendingRefund[];
  can: {
    reopen: boolean;
    void: boolean;
    refund: boolean;
    cancelItem: boolean;
    generate: boolean;
    discount: boolean;
    complimentary: boolean;
  };
}) {
  const supabase = useRef(createClient()).current;
  const [bills, setBills] = useState(initialBills);
  const [pending, setPending] = useState(initialPending);
  const [openId, setOpenId] = useState<string | null>(null);
  const [lines, setLines] = useState<BillLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const seq = useRef(0);

  const loadLines = useCallback(
    async (invoiceId: string) => {
      const { data } = await supabase
        .from('invoice_lines')
        .select('id, order_item_id, description, quantity, gross_paise, is_complimentary, order_items(status)')
        .eq('invoice_id', invoiceId)
        .order('description');
      setLines(
        (data ?? []).map((row) => {
          const { order_items, ...rest } = row as typeof row & { order_items: { status: string } | null };
          return { ...rest, item_status: order_items?.status ?? null } as BillLine;
        }),
      );
    },
    [supabase],
  );

  const requestedOpen = useRef<string | undefined>(undefined);
  const readSnapshot = useCallback(
    async () => {
      const keepOpen = requestedOpen.current;
      const mine = ++seq.current;
      const [b, r] = await Promise.all([
        supabase.from('v_recent_bills').select('*').eq('branch_id', branchId).order('issued_at'),
        supabase
          .from('refunds')
          .select('id, invoice_id, refund_reference, amount_paise, method, status, reason, approval_request_id, invoices(invoice_number)')
          .in('status', ['pending', 'approved'])
          .order('created_at'),
      ]);
      if (mine !== seq.current) return;
      if (b.data) setBills(b.data as BillRow[]);
      if (r.data) {
        setPending(
          r.data.map((row) => {
            const { invoices, ...rest } = row as typeof row & {
              invoices: { invoice_number: string } | null;
            };
            return { ...rest, invoice_number: invoices?.invoice_number ?? '' } as PendingRefund;
          }),
        );
      }
      if (keepOpen) await loadLines(keepOpen);
    },
    [supabase, branchId, loadLines],
  );

  const queuedRefresh = useRefreshQueue(readSnapshot);
  const refresh = useCallback((keepOpen?: string) => {
    requestedOpen.current = keepOpen;
    return queuedRefresh();
  }, [queuedRefresh]);

  useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    snapshotOnly: true,
    onRecover: () => refresh(openId ?? undefined),
    onEvent: (e) => {
      if (e.event_key.startsWith('invoice') || e.event_key.startsWith('payment') ||
          e.event_key.startsWith('refund') || e.event_key.startsWith('order.cancelled')) {
        void refresh(openId ?? undefined);
      }
    },
  });

  async function run(work: () => Promise<unknown>, opts?: { close?: boolean; note?: string }) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await work();
      await refresh(opts?.close ? undefined : openId ?? undefined);
      if (opts?.close) setOpenId(null);
      if (opts?.note) setNote(opts.note);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function open(bill: BillRow) {
    setError(null);
    setNote(null);
    setOpenId(bill.invoice_id);
    await loadLines(bill.invoice_id);
  }

  const bill = bills.find((b) => b.invoice_id === openId) ?? null;

  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold text-ink-900">Today&rsquo;s bills</h2>

      {note && (
        <p className="rounded-lg bg-ok-tint px-3 py-2 text-sm text-ok ring-1 ring-ok-soft">
          {note}
        </p>
      )}

      {bills.length === 0 ? (
        <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-600">
          No bills have been raised today.
        </p>
      ) : (
        <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200 surface">
          {bills.map((b) => (
            <li key={b.invoice_id}>
              <button
                type="button"
                onClick={() => void open(b)}
                className="staff-bill-row flex w-full items-center gap-3 px-4 py-2.5 text-left"
              >
                <span className="text-sm font-medium text-ink-900">{b.invoice_number}</span>
                <span className="text-xs text-ink-500">Table {b.table_label}</span>
                {b.status !== 'paid' && (
                  <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[11px] text-ink-700">
                    {b.status.replace(/_/g, ' ')}
                  </span>
                )}
                {b.refunds_pending > 0 && (
                  <span className="rounded bg-warn-soft px-1.5 py-0.5 text-[11px] text-warn">
                    refund waiting
                  </span>
                )}
                {b.disputes_open > 0 && (
                  <span className="rounded bg-err-soft px-1.5 py-0.5 text-[11px] text-err">
                    disputed
                  </span>
                )}
                <span className="ml-auto text-sm tabular text-ink-900">{formatPaise(b.total_paise)}</span>
                {b.refunded_paise > 0 && (
                  <span className="text-xs tabular text-ink-500">
                    − {formatPaise(b.refunded_paise)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {pending.length > 0 && (
        <div className="rounded-xl border border-warn-soft bg-warn-tint p-4">
          <h3 className="text-sm font-semibold text-warn">Refunds not yet handed over</h3>
          <ul className="mt-2 space-y-2">
            {pending.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-warn">{r.refund_reference}</span>
                <span className="text-xs text-warn">{r.invoice_number}</span>
                <span className="text-sm tabular font-medium text-warn">
                  {formatPaise(r.amount_paise)}
                </span>
                {r.approval_request_id && r.status === 'pending' ? (
                  <span className="rounded surface/70 px-1.5 py-0.5 text-[11px] text-warn">
                    waiting on the owner
                  </span>
                ) : (
                  can.refund && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() => completeRefund(supabase, r.id), {
                          note: `${formatPaise(r.amount_paise)} marked as handed back.`,
                        })
                      }
                      className="ml-auto rounded-md bg-warn px-2.5 py-1 text-xs font-semibold text-ink-50 disabled:opacity-50"
                    >
                      Handed over
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {bill && (
        <BillPanel
          bill={bill}
          lines={lines}
          can={can}
          busy={busy}
          error={error}
          onClose={() => setOpenId(null)}
          onReopen={(reason) =>
            void run(async () => {
              const r = await reopenInvoice(supabase, bill.invoice_id, reason);
              if ('reopened' in r && r.reopened === false) {
                setNote('This bill is settled, so it has gone to the owner to approve.');
              }
            })
          }
          onVoid={(reason) =>
            void run(() => voidInvoice(supabase, bill.invoice_id, reason), {
              close: true,
              note: `${bill.invoice_number} cancelled.`,
            })
          }
          onReissue={() =>
            void run(() => reissueInvoice(supabase, bill.invoice_id), {
              note: `${bill.invoice_number} reissued.`,
            })
          }
          onCancelLine={(orderItemId, reason) =>
            void run(async () => {
              const r = await cancelOrderItem(supabase, orderItemId, reason);
              if ('cancelled' in r && r.cancelled === false) {
                setNote('The kitchen had already started this, so it has gone to the owner.');
              }
            })
          }
          onDiscount={(kind, value, reason) =>
            void run(async () => {
              const r = await applyBillDiscount(supabase, bill.invoice_id, kind, value, reason);
              setNote(
                r.applied
                  ? `${formatPaise(r.amount_paise)} taken off — the bill is now ${formatPaise(r.total_paise)}.`
                  : `${formatPaise(r.amount_paise)} is over your limit, so it has gone to the owner.`,
              );
            })
          }
          onRedeemCode={(code) =>
            void run(async () => {
              const r = await redeemCode(supabase, bill.invoice_id, code);
              setNote(
                r.applied
                  ? `${r.offer_name} — ${formatPaise(r.amount_paise)} off. The bill is now ${formatPaise(r.total_paise)}.`
                  : r.reason,
              );
            })
          }
          onRedeemPoints={(points) =>
            void run(async () => {
              const r = await redeemLoyaltyPoints(supabase, bill.invoice_id, points);
              setNote(
                r.applied
                  ? `${formatPaise(r.amount_paise)} off. ${r.points_left} points left.`
                  : r.reason,
              );
            })
          }
          onComplimentary={(orderItemId, reason) =>
            void run(async () => {
              const r = await markItemComplimentary(supabase, orderItemId, reason);
              if ('applied' in r) {
                setNote(
                  r.applied
                    ? `${formatPaise(r.amount_paise)} put on the house.`
                    : 'That is over what you may give away on this table, so it has gone to the owner.',
                );
              }
            })
          }
          onRefund={(amountPaise, method, reason) =>
            void run(async () => {
              const r = await requestRefund(
                supabase,
                bill.invoice_id,
                amountPaise,
                method as RefundMethod,
                reason,
              );
              setNote(
                r.needs_approval
                  ? `${formatPaise(amountPaise)} is over your limit, so it has gone to the owner.`
                  : `${formatPaise(amountPaise)} recorded — mark it handed over once it has been.`,
              );
            })
          }
        />
      )}
    </section>
  );
}
