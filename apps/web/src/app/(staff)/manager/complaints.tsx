'use client';

import { useCallback, useRef, useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { resolveComplaint } from '@/lib/rpc';

export type ComplaintRow = {
  id: string;
  reference: string;
  kind: string;
  severity: number;
  source: string;
  description: string;
  status: string;
  created_at: string;
  resolution: string | null;
  discount_given_paise: number;
  complimentary_paise: number;
  recovery_cost_paise: number;
  replacement_ordered: boolean;
};

const KIND_LABEL: Record<string, string> = {
  delayed_service: 'Slow service',
  delayed_food: 'Slow food',
  wrong_item: 'Wrong item',
  food_quality: 'Food quality',
  hygiene: 'Hygiene',
  staff_behaviour: 'Staff behaviour',
  billing: 'Billing',
  payment: 'Payment',
  ambience: 'Ambience',
  other: 'Other',
};

/**
 * Complaints and what was done about them (requirement 44).
 *
 * Resolving one asks for the cost of putting it right, because
 * `complaints.recovery_cost_paise` is generated from those two figures and is
 * what the owner's recovery reporting adds up. A resolution with no cost is
 * perfectly valid — an apology is free — but it has to be entered as zero
 * rather than left blank and guessed at.
 *
 * What this does NOT do is apply the discount. `resolve_complaint` records
 * what a recovery cost; `apply_bill_discount` is what actually takes money off
 * a bill, and it has its own ceiling and its own approval. Doing both from one
 * button would quietly bypass that ceiling, so the note says to use the bill.
 */
export function Complaints({
  branchId,
  initialRows,
  canResolve,
}: {
  branchId: string;
  initialRows: ComplaintRow[];
  canResolve: boolean;
}) {
  const supabase = useRef(createClient()).current;
  const [rows, setRows] = useState(initialRows);
  const [openId, setOpenId] = useState<string | null>(null);
  const [resolution, setResolution] = useState('');
  const [discount, setDiscount] = useState('');
  const [comp, setComp] = useState('');
  const [replacement, setReplacement] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const seq = useRef(0);

  const readSnapshot = useCallback(async () => {
    const mine = ++seq.current;
    const { data } = await supabase
      .from('complaints')
      .select(
        'id, reference, kind, severity, source, description, status, created_at, resolution, discount_given_paise, complimentary_paise, recovery_cost_paise, replacement_ordered',
      )
      .eq('branch_id', branchId)
      .order('severity')
      .order('created_at', { ascending: false })
      .limit(50);
    if (mine !== seq.current) return;
    if (data) setRows(data as ComplaintRow[]);
  }, [supabase, branchId]);

  const refresh = useRefreshQueue(readSnapshot);

  useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    onRecover: refresh,
    snapshotOnly: true,
    onEvent: (e) => {
      if (e.event_key.startsWith('complaint')) void refresh();
    },
  });

  const discountPaise = discount.trim() ? parseRupeesToPaise(discount) : 0;
  const compPaise = comp.trim() ? parseRupeesToPaise(comp) : 0;
  const amountsBad =
    discountPaise === null || compPaise === null || discountPaise < 0 || compPaise < 0;

  async function submit(row: ComplaintRow) {
    setBusyId(row.id);
    setErrors((e) => ({ ...e, [row.id]: '' }));
    try {
      await resolveComplaint(supabase, row.id, resolution.trim(), {
        discountPaise: discountPaise ?? 0,
        complimentaryPaise: compPaise ?? 0,
        replacement,
      });
      setOpenId(null);
      setResolution('');
      setDiscount('');
      setComp('');
      setReplacement(false);
      await refresh();
    } catch (e) {
      setErrors((err) => ({
        ...err,
        [row.id]: e instanceof Error ? e.message : 'That did not work. Try again.',
      }));
    } finally {
      setBusyId(null);
    }
  }

  const open = rows.filter((r) => !['resolved', 'closed', 'rejected'].includes(r.status));
  const closed = rows.filter((r) => ['resolved', 'closed'].includes(r.status));
  const recovered = closed.reduce((sum, r) => sum + Number(r.recovery_cost_paise), 0);

  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink-900">
          Complaints{open.length > 0 && ` (${open.length} open)`}
        </h2>
        {recovered > 0 && (
          <span className="text-xs text-ink-500">
            {formatPaise(recovered)} spent putting things right today
          </span>
        )}
      </div>

      {open.length === 0 ? (
        <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-600">
          Nothing outstanding.
        </p>
      ) : (
        <ul className="space-y-2">
          {open.map((r) => (
            <li key={r.id} className="rounded-xl border border-ink-200 surface p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold text-ink-900">
                  {KIND_LABEL[r.kind] ?? r.kind.replace(/_/g, ' ')}
                </span>
                {r.severity === 1 && (
                  <span className="rounded bg-err-soft px-1.5 py-0.5 text-[11px] font-medium text-err">
                    serious
                  </span>
                )}
                <span className="text-xs text-ink-500">{r.reference}</span>
                <span className="ml-auto text-xs text-ink-500">
                  {r.source === 'customer' ? 'from the guest' : `raised by the ${r.source}`}
                </span>
              </div>
              <p className="mt-1 text-sm text-ink-700">{r.description}</p>

              {errors[r.id] && (
                <p role="alert" className="mt-2 rounded-lg bg-err-tint px-3 py-2 text-sm text-err">
                  {errors[r.id]}
                </p>
              )}

              {!canResolve ? (
                <p className="mt-2 text-xs text-ink-500">
                  Resolving needs <code>ops.resolve_complaints</code>.
                </p>
              ) : openId === r.id ? (
                <div className="mt-3 space-y-3">
                  <div>
                    <label htmlFor={`res-${r.id}`} className="text-xs font-medium text-ink-700">
                      What was done about it?
                    </label>
                    <input
                      id={`res-${r.id}`}
                      value={resolution}
                      onChange={(e) => setResolution(e.target.value)}
                      placeholder="Replaced the dish and apologised"
                      className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor={`disc-${r.id}`} className="text-xs font-medium text-ink-700">
                        Discount given
                      </label>
                      <input
                        id={`disc-${r.id}`}
                        inputMode="decimal"
                        value={discount}
                        onChange={(e) => setDiscount(e.target.value)}
                        placeholder="0.00"
                        className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm tabular outline-none focus:border-ink-500"
                      />
                    </div>
                    <div>
                      <label htmlFor={`comp-${r.id}`} className="text-xs font-medium text-ink-700">
                        Put on the house
                      </label>
                      <input
                        id={`comp-${r.id}`}
                        inputMode="decimal"
                        value={comp}
                        onChange={(e) => setComp(e.target.value)}
                        placeholder="0.00"
                        className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm tabular outline-none focus:border-ink-500"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-ink-500">
                    These record what the recovery cost. To actually take it off the bill, use the
                    bill itself — a discount has a limit of its own.
                  </p>
                  {amountsBad && (
                    <p className="text-xs text-err">Enter amounts like 150 or 150.50.</p>
                  )}

                  <label className="flex items-center gap-2 text-sm text-ink-700">
                    <input
                      type="checkbox"
                      checked={replacement}
                      onChange={(e) => setReplacement(e.target.checked)}
                      className="size-4"
                    />
                    A replacement was ordered
                  </label>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyId === r.id || resolution.trim().length < 5 || amountsBad}
                      onClick={() => void submit(r)}
                      className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                    >
                      {busyId === r.id ? 'Saving…' : 'Mark it resolved'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenId(null)}
                      className="rounded-lg px-3 py-2 text-sm font-medium text-ink-600"
                    >
                      Back
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setOpenId(r.id);
                    setResolution('');
                    setDiscount('');
                    setComp('');
                    setReplacement(false);
                  }}
                  className="mt-3 rounded-lg border border-ink-300 px-4 py-2 text-sm font-medium text-ink-800"
                >
                  Put it right
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {closed.length > 0 && (
        <details className="rounded-xl border border-ink-200 surface">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-ink-800">
            Resolved today ({closed.length})
          </summary>
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {closed.map((r) => (
              <li key={r.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-sm text-ink-800">
                    {KIND_LABEL[r.kind] ?? r.kind.replace(/_/g, ' ')}
                  </span>
                  <span className="text-xs text-ink-500">{r.reference}</span>
                  {r.replacement_ordered && (
                    <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[11px] text-ink-700">
                      replaced
                    </span>
                  )}
                  {Number(r.recovery_cost_paise) > 0 && (
                    <span className="ml-auto text-xs tabular text-ink-600">
                      {formatPaise(r.recovery_cost_paise)}
                    </span>
                  )}
                </div>
                {r.resolution && <p className="mt-0.5 text-xs text-ink-500">{r.resolution}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
