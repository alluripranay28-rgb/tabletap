'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { useT } from './locale';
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

/** Loaded only when a UPI payment is actually live: the encoder is dead
 *  weight in the bundle of a guest who is still reading the menu. */
const UpiQr = dynamic(() => import('./upi-qr'), {
  ssr: false,
  loading: () => <div className="mx-auto mt-3 h-40 w-40 animate-pulse rounded-lg bg-ink-100" />,
});

/**
 * Paying (requirements 24, 25, 26).
 *
 * The UPI intent URL is both a button and a code. The button is first
 * because most guests are holding the phone that would scan it, and a link
 * hands the payload straight to their UPI app with the amount pinned. The
 * code is under it because "most" is not "all": one person paying for the
 * table scans from somebody else's phone, some Android launchers do nothing
 * with a upi:// link, and a guest on a tablet has no app to open at all.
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
  const t = useT();
  const [utr, setUtr] = useState('');

  const settled = balancePaise <= 0;
  const live = payments.find((p) => p.status === 'requested');
  const claimed = payments.find((p) => p.status === 'awaiting_verification');
  const verified = payments.filter((p) => PAID_STATES.has(p.status));
  const rejected = payments.find((p) => p.status === 'rejected');
  const cashRequested = payments.some((p) => p.method === 'cash' && p.status === 'requested');

  if (settled && verified.length > 0) {
    return (
      <div className="mt-3 rounded-lg bg-ok-tint px-3 py-2 text-sm text-ok ring-1 ring-ok-soft">
        <p className="font-medium">{t('paidInFull')}</p>
        <p className="mt-0.5">{t('receiptOnItsWay')}</p>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {rejected && (
        <div className="rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          <p className="font-medium">{t('paymentNotConfirmed')}</p>
          <p className="mt-0.5">
            {rejected.rejection_reason ?? t('creditNotFound')} Your server is looking into it.
          </p>
        </div>
      )}

      {claimed ? (
        <div className="rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn ring-1 ring-warn-soft">
          <p className="font-medium">{t('checkingPayment')}</p>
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
            style={{ background: 'var(--action)' }}
          >{t('openUpiApp')}</a>
          <p className="mt-1 text-center text-xs text-ink-500">{t('amountFixed')}</p>

          <UpiQr url={live.upi_intent_url} label={t('orScanToPay')} />

          <div className="mt-3 border-t border-ink-100 pt-3">
            <label htmlFor="utr" className="text-xs font-medium text-ink-700">{t('enterUtr')}</label>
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
              {busy === 'claim' ? t('sending') : 'I have paid'}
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
            style={{ background: 'var(--action)' }}
          >
            {busy === 'upi' ? t('preparing') : t('payByUpi')}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={onPayCash}
            className="rounded-lg border border-ink-300 px-4 py-3 text-sm font-semibold text-ink-900 disabled:opacity-50"
          >
            {busy === 'cash' ? t('tellingThem') : t('payCash')}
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
        <p role="alert" className="rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {error}
        </p>
      )}
    </div>
  );
}
