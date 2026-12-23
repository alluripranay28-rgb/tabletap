'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { decideApproval } from '@/lib/rpc';

export type ApprovalRow = {
  request_id: string;
  request_type: string;
  status: string;
  reason: string;
  amount_paise: number | null;
  subject_table: string | null;
  subject_label: string | null;
  requested_by_name: string;
  requested_by_role: string;
  requested_at: string;
  expires_at: string;
  is_expired: boolean;
  minutes_left: number;
  decided_by_name: string | null;
  decision_reason: string | null;
};

const TYPE_LABEL: Record<string, string> = {
  discount_over_limit: 'Discount over their limit',
  refund_over_limit: 'Refund over their limit',
  paid_invoice_correction: 'Reopen a settled bill',
  complimentary_over_limit: 'Complimentary over their limit',
  cash_discrepancy: 'Cash discrepancy',
  menu_price_change: 'Menu price change',
  bill_void: 'Cancel a bill',
  order_cancel_after_prep: 'Cancel after the kitchen started',
  other: 'Approval',
};

/**
 * The owner's decisions (requirement 47).
 *
 * Approving a refund is the end of it — the refund row is released and the
 * manager can hand the money over. Everything else only clears the way, and
 * the person who asked has to act again, so the screen says which of the two
 * just happened instead of implying the thing is done.
 *
 * Requests that lapsed are kept on screen under their own heading. An owner
 * who was away should see what they missed, not an empty list.
 */
export function Approvals({
  branchId,
  initialRows,
}: {
  branchId: string;
  initialRows: ApprovalRow[];
}) {
  const supabase = useRef(createClient()).current;
  const [rows, setRows] = useState(initialRows);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const { data } = await supabase
      .from('v_approval_queue')
      .select('*')
      .order('requested_at', { ascending: false })
      .limit(50);
    if (mine !== seq.current) return;
    if (data) setRows(data as ApprovalRow[]);
  }, [supabase]);

  useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    onEvent: (e) => {
      if (e.event_key.startsWith('approval')) void refresh();
    },
  });

  // minutes_left comes from the view, so it is only as fresh as the last
  // fetch. Without this a request would look like it still has twenty minutes
  // on it long after it lapsed.
  useEffect(() => {
    const id = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(id);
  }, [refresh]);

  async function decide(row: ApprovalRow, approve: boolean, why?: string) {
    setBusyId(row.request_id);
    setErrors((e) => ({ ...e, [row.request_id]: '' }));
    try {
      const r = await decideApproval(supabase, row.request_id, approve, why);
      if (r.status === 'expired') {
        setNotes((n) => ({ ...n, [row.request_id]: 'This had already lapsed, so it was not decided.' }));
      } else if (approve && 'acts_on_its_own' in r) {
        setNotes((n) => ({
          ...n,
          [row.request_id]: r.acts_on_its_own
            ? 'Approved. The refund is released — whoever asked can hand the money over.'
            : `Approved. ${row.requested_by_name} has been told and can go ahead.`,
        }));
      }
      setRejecting(null);
      setReason('');
      await refresh();
    } catch (e) {
      setErrors((err) => ({
        ...err,
        [row.request_id]: e instanceof Error ? e.message : 'That did not work. Try again.',
      }));
    } finally {
      setBusyId(null);
    }
  }

  const waiting = rows.filter((r) => r.status === 'pending' && !r.is_expired);
  const lapsed = rows.filter((r) => r.status === 'expired' || (r.status === 'pending' && r.is_expired));
  const decided = rows.filter((r) => r.status === 'approved' || r.status === 'rejected');

  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold text-ink-900">
        Waiting on you{waiting.length > 0 && ` (${waiting.length})`}
      </h2>

      {waiting.length === 0 ? (
        <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-600">
          Nothing needs deciding.
        </p>
      ) : (
        <ul className="space-y-2">
          {waiting.map((r) => (
            <li key={r.request_id} className="rounded-xl border border-ink-200 surface p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold text-ink-900">
                  {TYPE_LABEL[r.request_type] ?? r.request_type.replace(/_/g, ' ')}
                </span>
                {r.amount_paise !== null && (
                  <span className="text-sm tabular font-semibold text-ink-900">
                    {formatPaise(r.amount_paise)}
                  </span>
                )}
                <span
                  className={`ml-auto text-xs tabular ${
                    r.minutes_left < 60 ? 'font-medium text-rose-700' : 'text-ink-500'
                  }`}
                >
                  {r.minutes_left < 60
                    ? `${Math.max(0, r.minutes_left)}m left`
                    : `${Math.floor(r.minutes_left / 60)}h left`}
                </span>
              </div>

              <p className="mt-1 text-sm text-ink-700">{r.reason}</p>
              <p className="mt-0.5 text-xs text-ink-500">
                {r.requested_by_name} · {r.requested_by_role}
                {r.subject_label && ` · ${r.subject_label}`}
              </p>

              {errors[r.request_id] && (
                <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  {errors[r.request_id]}
                </p>
              )}

              {rejecting === r.request_id ? (
                <div className="mt-3">
                  <label htmlFor={`why-${r.request_id}`} className="text-xs font-medium text-ink-700">
                    Why not? {r.requested_by_name} will see this.
                  </label>
                  <input
                    id={`why-${r.request_id}`}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="The bill was correct"
                    className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      disabled={busyId === r.request_id || reason.trim().length < 3}
                      onClick={() => void decide(r, false, reason.trim())}
                      className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
                    >
                      {busyId === r.request_id ? 'Sending…' : 'Reject it'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRejecting(null);
                        setReason('');
                      }}
                      className="rounded-lg px-3 py-2 text-sm font-medium text-ink-600"
                    >
                      Back
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={busyId === r.request_id}
                    onClick={() => void decide(r, true)}
                    className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-50"
                  >
                    {busyId === r.request_id ? 'Working…' : 'Approve'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === r.request_id}
                    onClick={() => {
                      setRejecting(r.request_id);
                      setReason('');
                    }}
                    className="rounded-lg border border-ink-300 px-4 py-2 text-sm font-medium text-ink-800 disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {lapsed.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">
            Lapsed undecided ({lapsed.length})
          </h3>
          <ul className="mt-2 divide-y divide-ink-100 rounded-xl border border-ink-200 surface">
            {lapsed.map((r) => (
              <li key={r.request_id} className="flex flex-wrap items-baseline gap-2 px-4 py-2.5">
                <span className="text-sm text-ink-700">
                  {TYPE_LABEL[r.request_type] ?? r.request_type.replace(/_/g, ' ')}
                </span>
                {r.amount_paise !== null && (
                  <span className="text-sm tabular text-ink-700">{formatPaise(r.amount_paise)}</span>
                )}
                <span className="text-xs text-ink-500">{r.requested_by_name}</span>
                <span className="ml-auto text-xs text-ink-400">
                  {new Date(r.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-ink-500">
            These can no longer be decided. Whoever asked has to ask again.
          </p>
        </div>
      )}

      {Object.entries(notes).some(([, v]) => v) && (
        <ul className="space-y-1">
          {Object.entries(notes)
            .filter(([, v]) => v)
            .map(([id, v]) => (
              <li
                key={id}
                className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200"
              >
                {v}
              </li>
            ))}
        </ul>
      )}

      {decided.length > 0 && (
        <details className="rounded-xl border border-ink-200 surface">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-ink-800">
            Decided today ({decided.length})
          </summary>
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {decided.map((r) => (
              <li key={r.request_id} className="flex flex-wrap items-baseline gap-2 px-4 py-2.5">
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                    r.status === 'approved'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {r.status}
                </span>
                <span className="text-sm text-ink-700">
                  {TYPE_LABEL[r.request_type] ?? r.request_type.replace(/_/g, ' ')}
                </span>
                {r.amount_paise !== null && (
                  <span className="text-sm tabular text-ink-700">{formatPaise(r.amount_paise)}</span>
                )}
                <span className="text-xs text-ink-500">asked by {r.requested_by_name}</span>
                {r.decision_reason && (
                  <span className="w-full text-xs text-ink-500">{r.decision_reason}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
