'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import {
  closeDay, closeShift, dayClosePreview, openShift, recordCashMovement,
  type DayClosePreview,
} from '@/lib/rpc';
import { Card, EmptyState, Money, Pill, Stat } from '@/components/ui';

type ShiftCash = {
  shift_id: string; label: string | null; status: string; opened_at: string;
  opening_cash_paise: number; cash_collected_paise: number; collection_count: number;
  paid_in_paise: number; paid_out_paise: number; expected_cash_paise: number;
  counted_cash_paise: number | null; variance_paise: number | null;
};

const rupees = (v: string) => Math.round((Number(v) || 0) * 100);

/**
 * Counting the drawer and closing the books.
 *
 * The expected figure is never typed by anyone: it is the float plus the
 * cash actually received plus what was paid in, less what was paid out, and
 * it comes from v_shift_cash so this screen and close_shift cannot arrive
 * at different numbers.
 *
 * What the cashier types is the one thing only they know — what is actually
 * in the drawer. The difference is shown the moment they type it, before
 * they commit, because a cashier who learns the till is 600 short while the
 * money is still in front of them can go and look for it.
 */
export function ClosingScreen({
  branchId, branchName, canCloseDay, canManageShift,
}: {
  branchId: string; branchName: string; canCloseDay: boolean; canManageShift: boolean;
}) {
  const [supabase] = useState(createClient);
  const [shift, setShift] = useState<ShiftCash | null | undefined>(undefined);
  const [day, setDay] = useState<DayClosePreview | null>(null);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [float, setFloat] = useState('');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveKind, setMoveKind] = useState<'petty_cash' | 'bank_drop' | 'float_in'>('petty_cash');
  const [forceReason, setForceReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [s, d] = await Promise.all([
        supabase.from('v_shift_cash').select('*').eq('branch_id', branchId)
          .in('status', ['open', 'closing']).maybeSingle(),
        dayClosePreview(supabase, branchId).catch(() => null),
      ]);
      if (cancelled) return;
      setShift((s.data as ShiftCash | null) ?? null);
      setDay(d);
    })();
    return () => { cancelled = true; };
  }, [supabase, branchId, version]);

  const run = useCallback(async (fn: () => Promise<unknown>, said?: string) => {
    setBusy(true); setError(null); setNote(null);
    try { await fn(); setVersion((v) => v + 1); if (said) setNote(said); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, []);

  // Shown live as they type, so the gap is known while the money is still
  // on the counter.
  const countedPaise = counted === '' ? null : rupees(counted);
  const variance = shift && countedPaise !== null
    ? countedPaise - Number(shift.expected_cash_paise) : null;

  const blockers = day?.blockers;
  const blocked = !!blockers && (blockers.open_sessions > 0 || blockers.unpaid_invoices > 0
    || blockers.open_shifts > 0 || blockers.pending_verifications > 0);

  return (
    <main className="space-y-4">
      <h1 className="text-xl font-semibold text-ink-900">Closing — {branchName}</h1>

      {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      {note && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{note}</p>}

      <Card title="The drawer">
        {shift === undefined ? (
          <p className="text-sm text-ink-500">Counting…</p>
        ) : shift === null ? (
          <div className="space-y-3">
            <EmptyState title="No shift is open" />
            {canManageShift && (
              <div className="flex flex-wrap items-end gap-2 text-sm">
                <label className="flex flex-col gap-1">
                  <span className="text-ink-600">Opening float ₹</span>
                  <input
                    type="number" step="0.01" min="0" value={float}
                    onChange={(e) => setFloat(e.target.value)}
                    className="w-32 rounded-lg border border-ink-300 surface px-3 py-2 tabular"
                  />
                </label>
                <button
                  type="button" disabled={busy}
                  className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-white disabled:opacity-40"
                  onClick={() => void run(
                    () => openShift(supabase, branchId, 'Shift', rupees(float)),
                    'Shift open. Cash taken from now on belongs to it.')}
                >Open a shift</button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <Stat label="Opening float" value={formatPaise(shift.opening_cash_paise)} />
              <Stat label="Cash taken" value={formatPaise(shift.cash_collected_paise)}
                hint={`${shift.collection_count} collections`} />
              <Stat label="Paid in / out"
                value={`${formatPaise(shift.paid_in_paise)} / ${formatPaise(shift.paid_out_paise)}`} />
              <Stat label="Should be in the drawer"
                value={formatPaise(shift.expected_cash_paise)} />
            </div>

            {canManageShift && (
              <div className="rounded-lg border border-ink-200 bg-ink-50 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
                  Money in or out
                </p>
                <div className="flex flex-wrap items-end gap-2 text-sm">
                  <select
                    value={moveKind}
                    onChange={(e) => setMoveKind(e.target.value as typeof moveKind)}
                    className="rounded-lg border border-ink-300 surface px-3 py-2"
                  >
                    <option value="petty_cash">Petty cash out</option>
                    <option value="bank_drop">Bank drop</option>
                    <option value="float_in">Float in</option>
                  </select>
                  <input
                    type="number" step="0.01" min="0" placeholder="₹" value={moveAmount}
                    onChange={(e) => setMoveAmount(e.target.value)}
                    className="w-28 rounded-lg border border-ink-300 surface px-3 py-2 tabular"
                  />
                  <input
                    type="text" placeholder="What for?" value={moveReason}
                    onChange={(e) => setMoveReason(e.target.value)}
                    className="min-w-48 flex-1 rounded-lg border border-ink-300 surface px-3 py-2"
                  />
                  <button
                    type="button"
                    disabled={busy || !moveAmount || moveReason.trim() === ''}
                    className="rounded-lg border border-ink-300 px-3 py-2 text-sm disabled:opacity-40"
                    onClick={() => void run(async () => {
                      await recordCashMovement(supabase, shift.shift_id,
                        moveKind === 'float_in' ? 'in' : 'out', moveKind,
                        rupees(moveAmount), moveReason);
                      setMoveAmount(''); setMoveReason('');
                    }, 'Recorded.')}
                  >Record</button>
                </div>
              </div>
            )}

            {canManageShift && (
              <div className="rounded-lg border border-ink-200 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
                  Count and close
                </p>
                <div className="flex flex-wrap items-end gap-3 text-sm">
                  <label className="flex flex-col gap-1">
                    <span className="text-ink-600">Counted in the drawer ₹</span>
                    <input
                      type="number" step="0.01" min="0" value={counted}
                      onChange={(e) => setCounted(e.target.value)}
                      className="w-36 rounded-lg border border-ink-300 surface px-3 py-2 tabular"
                    />
                  </label>
                  {variance !== null && (
                    <span className={`text-sm font-medium ${
                      variance === 0 ? 'text-emerald-700'
                        : Math.abs(variance) >= 5000 ? 'text-rose-700' : 'text-amber-700'}`}>
                      {variance === 0 ? 'Balances exactly'
                        : `${formatPaise(Math.abs(variance))} ${variance > 0 ? 'over' : 'short'}`}
                      {Math.abs(variance) >= 5000 && ' · the owner will be asked about this'}
                    </span>
                  )}
                  {variance !== null && variance !== 0 && (
                    <input
                      type="text" placeholder="Why is it off?" value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      className="min-w-56 flex-1 rounded-lg border border-ink-300 surface px-3 py-2"
                    />
                  )}
                  <button
                    type="button"
                    disabled={busy || countedPaise === null
                      || (variance !== 0 && reason.trim() === '')}
                    className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-white disabled:opacity-40"
                    onClick={() => void run(async () => {
                      const r = await closeShift(supabase, shift.shift_id, countedPaise!, reason);
                      setCounted(''); setReason('');
                      setNote(r.approval_request_id
                        ? 'Shift closed. The discrepancy has gone to the owner.'
                        : 'Shift closed.');
                    })}
                  >Close the shift</button>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {canCloseDay && day && (
        <Card title={`The day — ${day.business_date}`}>
          {day.already_closed ? (
            <p className="text-sm text-emerald-700">This day is closed. Its figures are frozen.</p>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="Net sales" value={formatPaise(day.sales.net_paise)}
                  hint={`${day.sales.invoices} bills`} />
                <Stat label="UPI" value={formatPaise(day.collections.upi_paise)} />
                <Stat label="Cash" value={formatPaise(day.collections.cash_paise)} />
                <Stat label="Covers" value={String(day.covers)} />
              </div>

              <div className="rounded-lg border border-ink-200 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
                  Before you close
                </p>
                {!blocked ? (
                  <p className="text-sm text-emerald-700">Nothing is outstanding.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {blockers!.open_sessions > 0 && (
                      <li className="flex items-center gap-2">
                        <Pill tone="warn">{blockers!.open_sessions}</Pill> tables still seated
                      </li>
                    )}
                    {blockers!.unpaid_invoices > 0 && (
                      <li className="flex items-center gap-2">
                        <Pill tone="danger">{blockers!.unpaid_invoices}</Pill> unpaid bills,
                        <Money paise={blockers!.unpaid_amount_paise} className="tabular" />
                      </li>
                    )}
                    {blockers!.open_shifts > 0 && (
                      <li className="flex items-center gap-2">
                        <Pill tone="warn">{blockers!.open_shifts}</Pill> shifts not counted
                      </li>
                    )}
                    {blockers!.pending_verifications > 0 && (
                      <li className="flex items-center gap-2">
                        <Pill tone="warn">{blockers!.pending_verifications}</Pill> UPI claims
                        still to verify
                      </li>
                    )}
                    {blockers!.unresolved_complaints > 0 && (
                      <li className="flex items-center gap-2">
                        <Pill tone="neutral">{blockers!.unresolved_complaints}</Pill> complaints
                        open — these do not block the close
                      </li>
                    )}
                  </ul>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-3 text-sm">
                {blocked && (
                  <input
                    type="text" placeholder="Why close with these outstanding?"
                    value={forceReason}
                    onChange={(e) => setForceReason(e.target.value)}
                    className="min-w-64 flex-1 rounded-lg border border-ink-300 surface px-3 py-2"
                  />
                )}
                <button
                  type="button"
                  disabled={busy || (blocked && forceReason.trim() === '')}
                  className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-white disabled:opacity-40"
                  onClick={() => void run(async () => {
                    const r = await closeDay(supabase, branchId, undefined,
                      blocked ? forceReason : undefined);
                    setForceReason('');
                    setNote(`Day closed at ${formatPaise(r.net_sales_paise)} net.${
                      r.forced ? ' Recorded as a forced close.' : ''}`);
                  })}
                >{blocked ? 'Close anyway' : 'Close the day'}</button>
              </div>
              <p className="text-xs text-ink-500">
                Closing freezes these figures. Reopening a bill afterwards will not
                change them.
              </p>
            </div>
          )}
        </Card>
      )}
    </main>
  );
}
