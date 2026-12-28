'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import {
  clearInvoiceSplits, createUpiPaymentRequest, requestCashPayment, splitInvoice,
  type UpiPaymentRequest,
} from '@/lib/rpc';
import { CardPaymentForm } from './bill-actions';
import { Money, Pill } from '@/components/ui';

type SplitRow = {
  split_id: string; split_number: number; label: string; strategy: string;
  amount_paise: number; paid_paise: number; balance_paise: number; status: string;
  payment_reference: string; lines: { description: string; share_bp: number }[];
};
type Line = { id: string; description: string; total_paise: number };

/**
 * Dividing a bill at the counter (module 20).
 *
 * Three ways, because they are the three that happen. Equal is the common
 * one and needs only a number. By items is for the table where one person
 * had the biryani and one had a lassi, and splitting that equally is the
 * argument the cashier is trying to end. Custom is the escape hatch for
 * "I'll put two thousand on mine" — the arithmetic is the guest's, and the
 * function refuses anything that does not add up to the bill.
 *
 * Every share gets its own UPI QR and its own cash request, because that is
 * the point: four people at one table paying four different ways, each
 * against a reference the cashier can reconcile afterwards.
 */
export function SplitPanel({
  invoiceId, totalPaise, refreshKey, onQr, onDone, canCard=false,
}: {
  invoiceId: string;
  totalPaise: number;
  /** Bumped by the board whenever it re-reads. A split can be paid from the
   *  cash section rather than from here, and a panel that only refreshed
   *  after its own buttons would go on offering a share that is settled. */
  refreshKey: number;
  canCard?: boolean;
  onQr: (qr: UpiPaymentRequest) => void;
  onDone: () => void;
}) {
  const [supabase] = useState(createClient);
  const [splits, setSplits] = useState<SplitRow[] | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [ways, setWays] = useState(2);
  const [mode, setMode] = useState<'equal' | 'by_items' | 'custom'>('equal');
  const [assign, setAssign] = useState<Record<string, number>>({});
  const [custom, setCustom] = useState<string[]>(['', '']);
  const [cardFor,setCardFor]=useState<string|null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Bumped to ask for a fresh read after a change.
   *
   * The fetch lives inside the effect rather than in a callback the effect
   * calls, because a callback that sets state reads to the linter — and to
   * anyone skimming — as state being set during the effect itself. It is
   * also what lets the cancelled flag actually work: a panel closed while
   * its read is in flight must not write to state afterwards.
   */
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [s, l] = await Promise.all([
        supabase.from('v_invoice_splits').select('*').eq('invoice_id', invoiceId).order('split_number'),
        supabase.from('invoice_lines').select('id, description, total_paise')
          .eq('invoice_id', invoiceId).order('sort_order'),
      ]);
      if (cancelled) return;
      setSplits((s.data ?? []) as SplitRow[]);
      setLines((l.data ?? []) as Line[]);
    })();
    return () => { cancelled = true; };
  }, [supabase, invoiceId, version, refreshKey]);

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); setVersion((v) => v + 1); onDone(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, [onDone]);

  // Shown live, so a custom split that does not add up is obvious before
  // the button is pressed rather than after the server says no.
  const customTotal = useMemo(
    () => custom.reduce((n, v) => n + Math.round((Number(v) || 0) * 100), 0),
    [custom],
  );

  const everyLineAssigned = useMemo(
    () => lines.length > 0 && lines.every((l) => assign[l.id] !== undefined),
    [lines, assign],
  );

  if (splits === null) return <p className="mt-2 text-xs text-ink-500">Loading…</p>;

  if (splits.length > 0) {
    const paid = splits.filter((s) => s.status === 'paid').length;
    return (
      <div className="mt-3 rounded-lg border border-ink-200 bg-ink-50 p-3">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">
            Split {splits.length} ways
          </span>
          <Pill tone={paid === splits.length ? 'success' : 'neutral'}>{paid} of {splits.length} paid</Pill>
          <button
            type="button"
            disabled={busy || paid > 0}
            title={paid > 0 ? 'Someone has already paid their share' : undefined}
            className="ml-auto text-xs text-ink-600 underline disabled:opacity-40 disabled:no-underline"
            onClick={() => void run(() => clearInvoiceSplits(supabase, invoiceId))}
          >
            Undo split
          </button>
        </div>

        <ul className="divide-y divide-ink-200">
          {splits.map((s) => (
            <li key={s.split_id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="text-sm font-medium text-ink-900">{s.label}</span>
              <Money paise={s.balance_paise} className="text-sm tabular" />
              {s.paid_paise > 0 && s.balance_paise > 0 && (
                <span className="text-[11px] text-ink-500">of {formatPaise(s.amount_paise)}</span>
              )}
              {s.lines.length > 0 && (
                <span className="text-[11px] text-ink-500">
                  {s.lines.map((l) => l.share_bp < 10000
                    ? `${l.description} (${l.share_bp / 100}%)` : l.description).join(', ')}
                </span>
              )}
              {s.status === 'paid' ? (
                <Pill tone="success">paid</Pill>
              ) : (
                <span className="staff-task-actions ml-auto flex gap-1.5">
                  <button
                    type="button" disabled={busy}
                    className="rounded border border-ink-300 px-2 py-1 text-[11px] disabled:opacity-40"
                    onClick={() => void run(async () => {
                      onQr(await createUpiPaymentRequest(supabase, invoiceId, s.split_id));
                    })}
                  >UPI</button>
                  <button
                    type="button" disabled={busy}
                    className="rounded border border-ink-300 px-2 py-1 text-[11px] disabled:opacity-40"
                    onClick={() => void run(() => requestCashPayment(supabase, invoiceId, s.split_id))}
                  >Cash</button>
                  {canCard&&<button type="button" disabled={busy} className="rounded border border-ink-300 px-2 py-1 text-[11px]" onClick={()=>setCardFor(s.split_id)}>Card</button>}
                </span>
              )}
              {cardFor===s.split_id&&s.status!=='paid'&&<CardPaymentForm key={s.balance_paise} invoiceId={invoiceId} splitId={s.split_id} amount={Number(s.balance_paise)} onCancel={()=>setCardFor(null)} onDone={()=>{setCardFor(null);setVersion(v=>v+1);onDone();}}/>}
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-2 text-xs text-err">{error}</p>}
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-ink-200 bg-ink-50 p-3">
      <div className="mb-2 flex gap-1.5">
        {(['equal', 'by_items', 'custom'] as const).map((m) => (
          <button
            key={m} type="button"
            onClick={() => setMode(m)}
            className={`rounded px-2 py-1 text-[11px] ${
              mode === m ? 'bg-ink-900 text-ink-50' : 'border border-ink-300 text-ink-600'}`}
          >
            {m === 'equal' ? 'Equally' : m === 'by_items' ? 'By dish' : 'Set amounts'}
          </button>
        ))}
      </div>

      {mode === 'equal' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1.5">
            <span className="text-ink-600">Ways</span>
            <input
              type="number" min={2} max={20} value={ways}
              onChange={(e) => setWays(Math.max(2, Math.min(20, Number(e.target.value) || 2)))}
              className="w-16 rounded border border-ink-300 surface px-2 py-1"
            />
          </label>
          <span className="text-xs text-ink-500">
            {formatPaise(Math.floor(totalPaise / ways))} each
            {totalPaise % ways !== 0 && `, with ${totalPaise % ways}p over`}
          </span>
          <button
            type="button" disabled={busy}
            className="btn-s ml-auto rounded-lg bg-ink-900 px-3 py-1.5 text-xs text-ink-50 disabled:opacity-40"
            onClick={() => void run(() => splitInvoice(supabase, invoiceId, 'equal', ways))}
          >Split</button>
        </div>
      )}

      {mode === 'by_items' && (
        <div className="space-y-1.5 text-sm">
          <p className="text-xs text-ink-500">Tap a dish to move it between guests.</p>
          {lines.map((l) => (
            <div key={l.id} className="staff-split-row flex items-center gap-2">
              <span className="flex-1 truncate text-ink-800">{l.description}</span>
              <span className="tabular text-xs text-ink-500">{formatPaise(l.total_paise)}</span>
              <span className="staff-split-targets flex gap-1">
                {Array.from({ length: ways }, (_, i) => (
                  <button
                    key={i} type="button"
                    onClick={() => setAssign((a) => ({ ...a, [l.id]: i }))}
                    className={`h-6 w-6 rounded text-[11px] ${
                      assign[l.id] === i ? 'bg-ink-900 text-ink-50' : 'border border-ink-300 text-ink-500'}`}
                  >{i + 1}</button>
                ))}
              </span>
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <label className="flex items-center gap-1.5 text-xs text-ink-600">
              Guests
              <input
                type="number" min={2} max={8} value={ways}
                onChange={(e) => setWays(Math.max(2, Math.min(8, Number(e.target.value) || 2)))}
                className="w-14 rounded border border-ink-300 surface px-2 py-1"
              />
            </label>
            {!everyLineAssigned && (
              <span className="text-[11px] text-warn">
                Every dish needs a guest, or nobody is paying for it.
              </span>
            )}
            <button
              type="button" disabled={busy || !everyLineAssigned}
              className="btn-s ml-auto rounded-lg bg-ink-900 px-3 py-1.5 text-xs text-ink-50 disabled:opacity-40"
              onClick={() => void run(() => splitInvoice(supabase, invoiceId, 'by_items', undefined,
                Array.from({ length: ways }, (_, i) => ({
                  label: `Guest ${i + 1}`,
                  lines: lines.filter((l) => assign[l.id] === i).map((l) => ({ line_id: l.id })),
                })).filter((p) => p.lines.length > 0)))}
            >Split</button>
          </div>
        </div>
      )}

      {mode === 'custom' && (
        <div className="space-y-1.5 text-sm">
          {custom.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-16 text-xs text-ink-600">Guest {i + 1}</span>
              <input
                type="number" step="0.01" min="0" value={v} placeholder="0.00"
                onChange={(e) => setCustom((c) => c.map((x, j) => (j === i ? e.target.value : x)))}
                className="w-28 rounded border border-ink-300 surface px-2 py-1 tabular"
              />
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <button type="button" className="btn-s text-xs text-ink-600 underline"
              onClick={() => setCustom((c) => [...c, ''])}>Add a guest</button>
            <span className={`text-xs ${customTotal === totalPaise ? 'text-ok' : 'text-warn'}`}>
              {formatPaise(customTotal)} of {formatPaise(totalPaise)}
              {customTotal !== totalPaise && ` · ${formatPaise(Math.abs(totalPaise - customTotal))} ${
                customTotal > totalPaise ? 'too much' : 'short'}`}
            </span>
            <button
              type="button" disabled={busy || customTotal !== totalPaise}
              className="btn-s ml-auto rounded-lg bg-ink-900 px-3 py-1.5 text-xs text-ink-50 disabled:opacity-40"
              onClick={() => void run(() => splitInvoice(supabase, invoiceId, 'custom', undefined,
                custom.map((v, i) => ({
                  label: `Guest ${i + 1}`,
                  amount_paise: Math.round((Number(v) || 0) * 100),
                }))))}
            >Split</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="mt-2 text-xs text-err">{error}</p>}
    </div>
  );
}

