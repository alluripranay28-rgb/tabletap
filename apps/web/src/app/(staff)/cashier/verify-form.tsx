'use client';

import { useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import type { PaymentRow } from './types';

/**
 * Verifying a UPI credit.
 *
 * The guest's claimed UTR is shown but is never prefilled into the reference
 * field, and that is deliberate. A prefilled value turns the act of checking
 * the bank into the act of pressing a button, which is exactly the failure
 * requirement 25 is guarding against — the whole control here is a human
 * confirming the money arrived. The cashier types what the bank shows.
 *
 * The function refuses to approve without a reference and refuses to reject
 * without a reason, so neither is optional in the form either.
 */
export function VerifyForm({
  payment,
  busy,
  error,
  onApprove,
  onReject,
}: {
  payment: PaymentRow;
  busy: boolean;
  error: string | null;
  onApprove: (bankReference: string, note: string) => void;
  onReject: (reason: string) => void;
}) {
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const referenceOk = reference.trim().length >= 4;
  const matchesClaim =
    payment.claimed_utr !== null &&
    reference.trim().length > 0 &&
    payment.claimed_utr.trim().toUpperCase() === reference.trim().toUpperCase();

  return (
    <div className="rounded-xl border border-warn-soft bg-warn-tint/40 p-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-xs text-ink-500">{payment.payment_reference}</span>
        <span className="text-sm font-semibold tabular text-ink-900">{formatPaise(payment.amount_paise)}</span>
        {payment.claimed_at && (
          <span className="text-xs text-ink-500">
            claimed {new Date(payment.claimed_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </span>
        )}
      </div>

      <p className="mt-1 text-xs text-ink-600">
        Guest says UTR{' '}
        <span className="font-mono font-medium text-ink-800">{payment.claimed_utr ?? 'not given'}</span>
        {payment.claimed_note && <span className="text-ink-500"> · “{payment.claimed_note}”</span>}
      </p>

      {rejecting ? (
        <div className="mt-3">
          <label htmlFor={`reason-${payment.id}`} className="text-xs font-medium text-ink-700">
            Why is this being rejected? (recorded, and opens a dispute)
          </label>
          <input
            id={`reason-${payment.id}`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="No credit in the account against this reference"
            className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy || reason.trim().length < 3}
              onClick={() => onReject(reason)}
              className="pressable rounded-lg bg-err px-4 py-2 text-sm font-semibold text-ink-50 disabled:opacity-50"
            >
              {busy ? 'Rejecting…' : 'Reject payment'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRejecting(false)}
              className="rounded-lg px-3 py-2 text-sm font-medium text-ink-600"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <label htmlFor={`ref-${payment.id}`} className="text-xs font-medium text-ink-700">
            Reference from your bank or UPI app
          </label>
          <input
            id={`ref-${payment.id}`}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="Type what the credit shows"
            className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 font-mono text-sm outline-none focus:border-ink-500"
          />
          {matchesClaim && (
            <p className="mt-1 text-xs text-ok">Matches what the guest entered.</p>
          )}
          {reference.trim().length > 0 && !referenceOk && (
            <p className="mt-1 text-xs text-ink-500">At least four characters.</p>
          )}

          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional)"
            className="mt-2 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
          />

          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy || !referenceOk}
              onClick={() => onApprove(reference, note)}
              className="pressable rounded-lg bg-ok px-4 py-2 text-sm font-semibold text-ink-50 disabled:opacity-50"
            >
              {busy ? 'Verifying…' : 'Credit received — settle'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRejecting(true)}
              className="rounded-lg px-3 py-2 text-sm font-medium text-err"
            >
              Not received
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {error}
        </p>
      )}
    </div>
  );
}
