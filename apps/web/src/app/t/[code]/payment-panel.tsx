'use client';

import { useState } from 'react';
import { formatPaise } from '@tabletap/shared';

export type GuestPayment = {
  id: string;
  method: string;
  status: string;
  amount_paise: number;
  payment_reference: string;
  upi_intent_url: string | null;
  upi_payee_snapshot: string | null;
  claimed_at: string | null;
  claimed_utr: string | null;
  rejection_reason: string | null;
};

const PAID_STATES = new Set(['verified']);

/**
 * Paying (requirements 24, 25, 26).
 *
 * The UPI intent URL is opened directly rather than drawn as a QR: the guest
 * is holding the phone that would have to scan it, and a link hands the same
 * payload straight to their UPI app with the amount already pinned. The QR on
 * the counter screen exists for guests who would rather scan.
 *
 * "I have paid" records a claim, and the wording here never says the bill is
 * settled, because it is not — a cashier has to see the credit first. Saying
 * otherwise would be the single most expensive lie this screen could tell.
 */
export function PaymentPanel({
  payments,
  balancePaise,
  busy,
  error,
  onPayUpi,
  onClaim,
  onPayCash,
}: {
  payments: GuestPayment[];
  balancePaise: number;
  busy: string | null;
  error: string | null;
  onPayUpi: () => void;
  onClaim: (paymentId: string, utr: string) => void;
  onPayCash: () => void;
}) {
  const [utr, setUtr] = useState('');

  const settled = balancePaise <= 0;
  const live = payments.find((p) => p.status === 'requested');
  const claimed = payments.find((p) => p.status === 'awaiting_verification');
  const verified = payments.filter((p) => PAID_STATES.has(p.status));
  const rejected = payments.find((p) => p.status === 'rejected');
  const cashRequested = payments.some((p) => p.method === 'cash' && p.status === 'requested');

  if (settled && verified.length > 0) {
    return (
      <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">
        <p className="font-medium">Paid in full. Thank you.</p>
        <p className="mt-0.5">Your receipt is on its way.</p>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {rejected && (
        <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
          <p className="font-medium">A payment could not be confirmed</p>
          <p className="mt-0.5">
            {rejected.rejection_reason ?? 'The restaurant could not find the credit.'} Your server is looking into it.
          </p>
        </div>
      )}

      {claimed ? (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          <p className="font-medium">Checking your payment</p>
          <p className="mt-0.5">
            {formatPaise(claimed.amount_paise)}
            {claimed.claimed_utr && <span className="font-mono"> · {claimed.claimed_utr}</span>}. Someone is confirming
            the credit now. Your table is not settled until they do.
          </p>
        </div>
      ) : live && live.method === 'upi' && live.upi_intent_url ? (
        <div className="rounded-lg border border-ink-200 p-3">
          <p className="text-sm font-medium text-ink-900">
            Pay {formatPaise(live.amount_paise)}
            {live.upi_payee_snapshot && <span className="font-normal text-ink-500"> to {live.upi_payee_snapshot}</span>}
          </p>

          <a
            href={live.upi_intent_url}
            className="mt-2 block w-full rounded-lg px-5 py-3 text-center text-sm font-semibold text-white"
            style={{ background: 'var(--brand-primary)' }}
          >
            Open your UPI app
          </a>
          <p className="mt-1 text-center text-xs text-ink-500">
            The amount is fixed and cannot be edited in your app.
          </p>

          <div className="mt-3 border-t border-ink-100 pt-3">
            <label htmlFor="utr" className="text-xs font-medium text-ink-700">
              Paid already? Enter the UPI reference (UTR) from your app
            </label>
            <input
              id="utr"
              value={utr}
              onChange={(e) => setUtr(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="123456789012"
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 font-mono text-sm outline-none focus:border-ink-500"
            />
            <button
              type="button"
              disabled={busy !== null || utr.trim().length < 4}
              onClick={() => onClaim(live.id, utr)}
              className="mt-2 w-full rounded-lg border border-ink-300 px-5 py-2.5 text-sm font-semibold text-ink-900 disabled:opacity-50"
            >
              {busy === 'claim' ? 'Sending…' : 'I have paid'}
            </button>
          </div>
        </div>
      ) : cashRequested ? (
        <p className="rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-700">
          Someone is coming to collect {formatPaise(balancePaise)} in cash.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={onPayUpi}
            className="rounded-lg px-4 py-3 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--brand-primary)' }}
          >
            {busy === 'upi' ? 'Preparing…' : 'Pay by UPI'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={onPayCash}
            className="rounded-lg border border-ink-300 px-4 py-3 text-sm font-semibold text-ink-900 disabled:opacity-50"
          >
            {busy === 'cash' ? 'Telling them…' : 'Pay cash'}
          </button>
        </div>
      )}

      {verified.length > 0 && balancePaise > 0 && (
        <p className="text-xs text-ink-600">
          {formatPaise(verified.reduce((s, p) => s + p.amount_paise, 0))} received so far ·{' '}
          {formatPaise(balancePaise)} still to pay.
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
          {error}
        </p>
      )}
    </div>
  );
}
