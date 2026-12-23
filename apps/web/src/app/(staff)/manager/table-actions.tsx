'use client';

import { useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import type { FloorRow, WaiterOption } from './types';

type Action = 'transfer' | 'merge' | 'assign';

/**
 * What a manager can do to one table.
 *
 * Opened from the table itself rather than from a toolbar, because every one
 * of these needs a table to act on and a manager standing on the floor is
 * looking at the table, not at a list.
 *
 * Merge targets exclude tables that already have a bill: `merge_sessions`
 * refuses the whole set once any member has been invoiced, so offering one
 * would only produce a refusal.
 */
export function TableActions({
  table,
  tables,
  waiters,
  canTransfer,
  canMerge,
  canAssign,
  busy,
  error,
  onClose,
  onTransfer,
  onMerge,
  onUnmerge,
  onAssign,
}: {
  table: FloorRow;
  tables: FloorRow[];
  waiters: WaiterOption[];
  canTransfer: boolean;
  canMerge: boolean;
  canAssign: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onTransfer: (toTableId: string, reason: string, waiterFollows: boolean) => void;
  onMerge: (withSessionId: string, reason: string) => void;
  onUnmerge: (reason: string) => void;
  onAssign: (waiterId: string, reason: string) => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [waiterFollows, setWaiterFollows] = useState(true);

  const free = tables.filter((t) => t.table_id !== table.table_id && t.session_id === null);
  const mergeable = tables.filter(
    (t) => t.table_id !== table.table_id && t.session_id !== null && t.bill_requested_at === null,
  );
  const onDuty = waiters.filter((w) => w.is_on_duty && w.id !== table.waiter_id);

  function choose(next: Action) {
    setAction(next);
    setTarget('');
    setReason('');
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-ink-900/50" />

      <div className="relative max-h-[88dvh] w-full max-w-sm overflow-y-auto rounded-2xl surface p-5 shadow-xl">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold text-ink-900">Table {table.label}</h2>
          <span className="text-xs capitalize text-ink-500">{table.state.replace(/_/g, ' ')}</span>
        </div>

        <dl className="mt-2 space-y-0.5 text-sm text-ink-600">
          {table.session_id && (
            <div className="flex justify-between">
              <dt>On the table</dt>
              <dd className="tabular text-ink-900">{formatPaise(table.running_total_paise)}</dd>
            </div>
          )}
          {table.session_id && (
            <div className="flex justify-between">
              <dt>Items</dt>
              <dd className="text-ink-900">
                {table.items_outstanding} of {table.items_total} still to serve
              </dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt>Waiter</dt>
            <dd className="text-ink-900">
              {table.waiter_name ?? 'unassigned'}
              {table.waiter_name && table.waiter_on_duty === false && ' (off duty)'}
            </dd>
          </div>
          {table.session_group_id && (
            <div className="flex justify-between">
              <dt>Merged</dt>
              <dd className="text-ink-900">part of a joined bill</dd>
            </div>
          )}
        </dl>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        {action === null ? (
          <div className="mt-4 space-y-2">
            {canAssign && table.session_id && (
              <button
                type="button"
                onClick={() => choose('assign')}
                className="w-full rounded-lg border border-ink-300 px-4 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                Change waiter
              </button>
            )}
            {canTransfer && table.session_id && (
              <button
                type="button"
                onClick={() => choose('transfer')}
                className="w-full rounded-lg border border-ink-300 px-4 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                Move this table&rsquo;s guests
              </button>
            )}
            {canMerge && table.session_id && !table.session_group_id && (
              <button
                type="button"
                onClick={() => choose('merge')}
                className="w-full rounded-lg border border-ink-300 px-4 py-2.5 text-left text-sm font-medium text-ink-900"
              >
                Join with another table
              </button>
            )}
            {canMerge && table.session_group_id && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUnmerge('separated at the guests’ request')}
                className="w-full rounded-lg border border-ink-300 px-4 py-2.5 text-left text-sm font-medium text-ink-900 disabled:opacity-50"
              >
                {busy ? 'Separating…' : 'Separate the joined bill'}
              </button>
            )}
            {!table.session_id && (
              <p className="rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-600">
                Nobody is seated here. Transfers, joins and waiter changes all need a live table.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-4">
            <label htmlFor="action-target" className="text-xs font-medium text-ink-700">
              {action === 'transfer' ? 'Move to' : action === 'merge' ? 'Join with' : 'Hand to'}
            </label>
            <select
              id="action-target"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm outline-none focus:border-ink-500"
            >
              <option value="">Choose…</option>
              {action === 'transfer' &&
                free.map((t) => (
                  <option key={t.table_id} value={t.table_id}>
                    Table {t.label} · {t.seats} seats
                  </option>
                ))}
              {action === 'merge' &&
                mergeable.map((t) => (
                  <option key={t.table_id} value={t.session_id!}>
                    Table {t.label} · {formatPaise(t.running_total_paise)}
                  </option>
                ))}
              {action === 'assign' &&
                onDuty.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.full_name}
                  </option>
                ))}
            </select>

            {action === 'transfer' && free.length === 0 && (
              <p className="mt-1 text-xs text-ink-500">Every other table is occupied.</p>
            )}
            {action === 'merge' && mergeable.length === 0 && (
              <p className="mt-1 text-xs text-ink-500">
                No other table can be joined — a table whose bill has been requested cannot be merged.
              </p>
            )}
            {action === 'assign' && onDuty.length === 0 && (
              <p className="mt-1 text-xs text-ink-500">No other waiter is on duty.</p>
            )}

            <label htmlFor="action-reason" className="mt-3 block text-xs font-medium text-ink-700">
              Reason {action === 'transfer' ? '(recorded)' : '(optional)'}
            </label>
            <input
              id="action-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                action === 'transfer'
                  ? 'Guests moved to a quieter table'
                  : action === 'merge'
                    ? 'One party, two tables'
                    : 'Covering a break'
              }
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />

            {action === 'transfer' && (
              <label className="mt-3 flex items-center gap-2 text-sm text-ink-700">
                <input
                  type="checkbox"
                  checked={waiterFollows}
                  onChange={(e) => setWaiterFollows(e.target.checked)}
                  className="size-4"
                />
                The waiter follows the guests
              </label>
            )}

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={busy || !target}
                onClick={() => {
                  if (action === 'transfer') onTransfer(target, reason, waiterFollows);
                  else if (action === 'merge') onMerge(target, reason);
                  else onAssign(target, reason);
                }}
                className="pressable flex-1 rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-50"
              >
                {busy ? 'Working…' : action === 'transfer' ? 'Move' : action === 'merge' ? 'Join' : 'Hand over'}
              </button>
              <button
                type="button"
                onClick={() => setAction(null)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-ink-600"
              >
                Back
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-3 w-full rounded-lg px-4 py-2 text-sm font-medium text-ink-600"
        >
          Close
        </button>
      </div>
    </div>
  );
}
