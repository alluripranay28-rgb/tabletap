'use client';

import { useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import type { BillLine, BillRow } from './types';

type Mode = 'menu' | 'reopen' | 'void' | 'correct' | 'refund' | 'discount' | 'comp' | 'code' | 'points';

const STATUS_TONE: Record<string, string> = {
  draft: 'bg-ink-100 text-ink-700',
  issued: 'bg-sky-100 text-sky-800',
  partially_paid: 'bg-amber-100 text-amber-800',
  paid: 'bg-emerald-100 text-emerald-800',
  reopened: 'bg-violet-100 text-violet-800',
  void: 'bg-ink-200 text-ink-600',
};

/**
 * Correcting one bill (requirements 40, 42).
 *
 * The buttons on offer are the ones the functions will actually accept, so a
 * manager is never told no after choosing: a paid bill offers a refund and a
 * reopen but no void, an unpaid one offers a void, and lines can only be
 * struck off while the bill is reopened.
 *
 * The refund field is capped at `refundable_paise` from the view, which has
 * already netted off refunds that are pending someone's approval. Typing more
 * than that is refused here rather than by the database, because being told
 * the real ceiling is more useful than being told no.
 */
export function BillPanel({
  bill,
  lines,
  can,
  busy,
  error,
  onClose,
  onReopen,
  onVoid,
  onReissue,
  onCancelLine,
  onRefund,
  onDiscount,
  onRedeemCode,
  onRedeemPoints,
  onComplimentary,
}: {
  bill: BillRow;
  lines: BillLine[];
  can: {
    reopen: boolean;
    void: boolean;
    refund: boolean;
    cancelItem: boolean;
    generate: boolean;
    discount: boolean;
    complimentary: boolean;
  };
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onReopen: (reason: string) => void;
  onVoid: (reason: string) => void;
  onReissue: () => void;
  onCancelLine: (orderItemId: string, reason: string) => void;
  onRefund: (amountPaise: number, method: 'cash' | 'upi_manual' | 'bank_transfer', reason: string) => void;
  onDiscount: (kind: 'percent' | 'flat', value: number, reason: string) => void;
  onRedeemCode: (code: string) => void;
  onRedeemPoints: (points: number) => void;
  onComplimentary: (orderItemId: string, reason: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('menu');
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'upi_manual' | 'bank_transfer'>('cash');
  const [discountKind, setDiscountKind] = useState<'percent' | 'flat'>('percent');
  const [percent, setPercent] = useState('10');
  const [code, setCode] = useState('');
  const [points, setPoints] = useState('');

  const reopened = bill.status === 'reopened';
  const voidable = bill.paid_paise === 0 && bill.status !== 'void';
  const refundable = Number(bill.refundable_paise);
  // apply_bill_discount accepts these four and refuses the rest, so the
  // button is offered on exactly those.
  const discountable = ['issued', 'partially_paid', 'reopened', 'draft'].includes(bill.status);

  // A percentage is sent in basis points, which is how every rate in this
  // project is carried: 12.5% is 1250, and nothing has to round a float.
  const percentBp = Math.round((Number(percent.replace(',', '.')) || 0) * 100);
  const percentProblem =
    !percent.trim() || percentBp <= 0
      ? 'Enter a percentage above zero.'
      : percentBp > 10_000
        ? 'A discount cannot exceed 100%.'
        : null;

  // parseRupeesToPaise returns null for anything it cannot read; it does not
  // throw, so there is nothing here to catch.
  const parsed = amount.trim() ? parseRupeesToPaise(amount) : null;
  const amountPaise = parsed !== null && parsed > 0 && parsed <= refundable ? parsed : null;
  const amountProblem = !amount.trim()
    ? null
    : parsed === null
      ? 'Enter an amount like 250 or 250.50.'
      : parsed <= 0
        ? 'Enter an amount above zero.'
        : parsed > refundable
          ? `Only ${formatPaise(refundable)} of this bill can still be refunded.`
          : null;

  // The same typed amount serves the refund and the flat discount, but their
  // ceilings are different things: one is money already taken, the other is
  // money still owed.
  const discountPaise = parsed !== null && parsed > 0 && parsed <= bill.total_paise ? parsed : null;
  const discountProblem =
    !amount.trim()
      ? null
      : parsed === null
        ? 'Enter an amount like 250 or 250.50.'
        : parsed <= 0
          ? 'Enter an amount above zero.'
          : parsed > bill.total_paise
            ? `That is more than the bill's ${formatPaise(bill.total_paise)}.`
            : null;

  function choose(next: Mode) {
    setMode(next);
    setReason('');
    setAmount('');
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-ink-900/50" />

      <div className="relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl surface p-5 shadow-xl">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-ink-900">{bill.invoice_number}</h2>
          <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_TONE[bill.status] ?? STATUS_TONE.draft}`}>
            {bill.status.replace(/_/g, ' ')}
          </span>
        </div>
        <p className="text-sm text-ink-500">Table {bill.table_label}</p>

        <dl className="mt-3 space-y-1 text-sm">
          <Row label="Total" value={formatPaise(bill.total_paise)} strong />
          {bill.paid_paise > 0 && <Row label="Paid" value={formatPaise(bill.paid_paise)} />}
          {bill.refunded_paise > 0 && (
            <Row label="Refunded" value={`− ${formatPaise(bill.refunded_paise)}`} />
          )}
          {bill.refunds_pending > 0 && (
            <Row
              label={`Refunds awaiting approval (${bill.refunds_pending})`}
              value={formatPaise(bill.refunds_pending_paise)}
            />
          )}
          <Row label="Balance" value={formatPaise(bill.balance_paise)} strong />
        </dl>

        {bill.void_reason && (
          <p className="mt-3 rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-700">
            Voided — {bill.void_reason}
          </p>
        )}
        {reopened && bill.reopen_reason && (
          <p className="mt-3 rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900 ring-1 ring-violet-200">
            Reopened — {bill.reopen_reason}. Strike off whatever is wrong, then reissue it.
          </p>
        )}
        {bill.disputes_open > 0 && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            {bill.disputes_open} open payment {bill.disputes_open === 1 ? 'dispute' : 'disputes'} on this bill.
          </p>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        {mode === 'menu' && (
          <div className="mt-4 space-y-2">
            {can.reopen && !reopened && bill.status !== 'void' && (
              <Action onClick={() => choose('reopen')}>
                Reopen to correct it
                {bill.status === 'paid' && <Note>Settled — this goes to the owner</Note>}
              </Action>
            )}
            {reopened && can.cancelItem && (
              <Action onClick={() => choose('correct')}>Strike something off</Action>
            )}
            {reopened && can.generate && (
              <button
                type="button"
                disabled={busy}
                onClick={onReissue}
                className="pressable w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-50"
              >
                {busy ? 'Reissuing…' : 'Reissue the corrected bill'}
              </button>
            )}
            {can.void && voidable && (
              <Action onClick={() => choose('void')}>Cancel this bill</Action>
            )}
            {can.void && !voidable && bill.status !== 'void' && (
              <p className="rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-600">
                {formatPaise(bill.paid_paise)} has been taken against this bill, so it cannot be
                cancelled. Refund it instead.
              </p>
            )}
            {can.refund && refundable > 0 && (
              <Action onClick={() => choose('refund')}>
                Refund
                <Note>{formatPaise(refundable)} available</Note>
              </Action>
            )}
            {can.discount && discountable && (
              <Action onClick={() => choose('discount')}>
                Take something off the total
                <Note>goes to the owner if over your limit</Note>
              </Action>
            )}
            {/* Offered whenever the bill can be discounted, without first
                checking that a programme or any offer exists. The panel does
                not know either, and threading that state through to find out
                costs more than the one refusal it would save — and the
                refusal names the reason, which is what the cashier has to
                tell the guest anyway. */}
            {can.discount && discountable && (
              <Action onClick={() => choose('code')}>
                Apply a code
                <Note>a voucher or a running offer</Note>
              </Action>
            )}
            {can.discount && discountable && (
              <Action onClick={() => choose('points')}>
                Pay with points
                <Note>needs the guest on the bill</Note>
              </Action>
            )}
            {can.complimentary && reopened && lines.length > 0 && (
              <Action onClick={() => choose('comp')}>Put an item on the house</Action>
            )}
            {can.complimentary && !reopened && discountable && (
              <p className="rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-600">
                To put an item on the house after the bill is out, reopen it first — the guest has
                already seen a total.
              </p>
            )}
          </div>
        )}

        {mode === 'discount' && (
          <div className="mt-4">
            <div className="flex gap-2" role="group" aria-label="Discount kind">
              {(['percent', 'flat'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDiscountKind(k)}
                  className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${
                    discountKind === k
                      ? 'bg-ink-900 text-white'
                      : 'border border-ink-300 text-ink-800'
                  }`}
                >
                  {k === 'percent' ? 'A percentage' : 'An amount'}
                </button>
              ))}
            </div>

            {discountKind === 'percent' ? (
              <div className="mt-3">
                <label htmlFor="pct" className="text-xs font-medium text-ink-700">
                  How much off?
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    id="pct"
                    inputMode="decimal"
                    value={percent}
                    onChange={(e) => setPercent(e.target.value)}
                    className="w-24 rounded-lg border border-ink-300 px-3 py-2 text-sm tabular outline-none focus:border-ink-500"
                  />
                  <span className="text-sm text-ink-600">%</span>
                  {!percentProblem && (
                    <span className="ml-auto text-xs tabular text-ink-500">
                      about {formatPaise(Math.trunc((bill.total_paise * percentBp) / 10_000))}
                    </span>
                  )}
                </div>
                {percentProblem && <p className="mt-1 text-xs text-rose-700">{percentProblem}</p>}
              </div>
            ) : (
              <div className="mt-3">
                <label htmlFor="flat" className="text-xs font-medium text-ink-700">
                  How much off, of {formatPaise(bill.total_paise)}?
                </label>
                <input
                  id="flat"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm tabular outline-none focus:border-ink-500"
                />
                {amount.trim() && discountProblem && (
                  <p className="mt-1 text-xs text-rose-700">{discountProblem}</p>
                )}
              </div>
            )}

            <label htmlFor="disc-reason" className="mt-3 block text-xs font-medium text-ink-700">
              Why? Recorded against your name.
            </label>
            <input
              id="disc-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Long wait for the main course"
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />

            <button
              type="button"
              disabled={
                busy ||
                !reason.trim() ||
                (discountKind === 'percent' ? !!percentProblem : !discountPaise)
              }
              onClick={() =>
                discountKind === 'percent'
                  ? onDiscount('percent', percentBp, reason.trim())
                  : discountPaise && onDiscount('flat', discountPaise, reason.trim())
              }
              className="pressable mt-3 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {busy ? 'Applying…' : 'Take it off'}
            </button>
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {mode === 'code' && (
          <div className="mt-4">
            <label className="block text-sm font-medium text-ink-800">
              The code the guest gave you
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                // Upper-cased on the way in at the database, so what they
                // typed on a napkin in any case will match.
                placeholder="e.g. DIWALI20"
                autoCapitalize="characters"
                className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm uppercase tracking-wide text-ink-900 outline-none focus:border-ink-500"
              />
            </label>
            <button
              type="button"
              disabled={busy || !code.trim()}
              onClick={() => onRedeemCode(code.trim())}
              className="pressable mt-3 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {busy ? 'Checking…' : 'Apply the code'}
            </button>
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {mode === 'points' && (
          <div className="mt-4">
            <label className="block text-sm font-medium text-ink-800">
              How many points
              <input
                value={points}
                onChange={(e) => setPoints(e.target.value)}
                inputMode="numeric"
                placeholder="e.g. 200"
                className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm tabular text-ink-900 outline-none focus:border-ink-500"
              />
            </label>
            <p className="mt-1 text-xs text-ink-500">
              If they have fewer, you will be told how many they do have.
            </p>
            <button
              type="button"
              disabled={busy || !(Number(points) > 0)}
              onClick={() => onRedeemPoints(Number(points))}
              className="pressable mt-3 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {busy ? 'Checking…' : 'Use the points'}
            </button>
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {mode === 'comp' && (
          <div className="mt-4">
            <p className="text-xs font-medium text-ink-700">What is going on the house?</p>
            <p className="mt-0.5 text-xs text-ink-500">
              The line stays on the bill at its real price, marked as given. The guest sees what
              they were not charged for.
            </p>
            <ul className="mt-2 divide-y divide-ink-100">
              {lines.map((l) => (
                <li key={l.id} className="flex items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-ink-900">
                    {l.quantity > 1 && `${l.quantity} × `}
                    {l.description}
                  </span>
                  <span className="text-xs tabular text-ink-600">{formatPaise(l.gross_paise)}</span>
                  {l.is_complimentary ? (
                    <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-800">
                      given
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !l.order_item_id || reason.trim().length < 5}
                      onClick={() => l.order_item_id && onComplimentary(l.order_item_id, reason.trim())}
                      className="shrink-0 rounded-md border border-ink-300 px-2 py-1 text-xs font-medium text-ink-800 disabled:opacity-40"
                    >
                      On the house
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <label htmlFor="comp-reason" className="mt-3 block text-xs font-medium text-ink-700">
              Reason — five characters at least, recorded on each item
            </label>
            <input
              id="comp-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Apology for the wait"
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {mode === 'correct' && (
          <div className="mt-4">
            <p className="text-xs font-medium text-ink-700">What should come off?</p>
            {lines.length === 0 ? (
              <p className="mt-2 text-sm text-ink-500">Nothing is left on this bill.</p>
            ) : (
              <ul className="mt-1 divide-y divide-ink-100">
                {lines.map((l) => (
                  <li key={l.id} className="flex items-center gap-2 py-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-ink-900">
                      {l.quantity > 1 && `${l.quantity} × `}
                      {l.description}
                    </span>
                    <span className="text-xs tabular text-ink-600">{formatPaise(l.gross_paise)}</span>
                    <button
                      type="button"
                      disabled={busy || !l.order_item_id || !reason.trim()}
                      onClick={() => l.order_item_id && onCancelLine(l.order_item_id, reason.trim())}
                      className="shrink-0 rounded-md border border-rose-300 px-2 py-1 text-xs font-medium text-rose-800 disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label htmlFor="line-reason" className="mt-3 block text-xs font-medium text-ink-700">
              Reason — recorded against each line you remove
            </label>
            <input
              id="line-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Never came to the table"
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {(mode === 'reopen' || mode === 'void') && (
          <div className="mt-4">
            <label htmlFor="bill-reason" className="text-xs font-medium text-ink-700">
              Why {mode === 'void' ? 'cancel' : 'reopen'} it? Recorded against your name.
            </label>
            <input
              id="bill-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={mode === 'void' ? 'Duplicate bill raised in error' : 'Wrong item on the bill'}
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />
            <button
              type="button"
              disabled={busy || reason.trim().length < 5}
              onClick={() => (mode === 'void' ? onVoid(reason.trim()) : onReopen(reason.trim()))}
              className="pressable mt-3 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {busy ? 'Working…' : mode === 'void' ? 'Cancel the bill' : 'Reopen it'}
            </button>
            {reason.trim().length > 0 && reason.trim().length < 5 && (
              <p className="mt-1 text-xs text-ink-500">A few more words — five characters at least.</p>
            )}
            <BackButton onClick={() => setMode('menu')} />
          </div>
        )}

        {mode === 'refund' && (
          <div className="mt-4">
            <label htmlFor="refund-amount" className="text-xs font-medium text-ink-700">
              How much, of {formatPaise(refundable)}?
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="refund-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="min-w-0 flex-1 rounded-lg border border-ink-300 px-3 py-2 text-sm tabular outline-none focus:border-ink-500"
              />
              <button
                type="button"
                onClick={() => setAmount((refundable / 100).toFixed(2))}
                className="shrink-0 rounded-lg border border-ink-300 px-3 py-2 text-xs font-medium text-ink-700"
              >
                All of it
              </button>
            </div>
            {amountProblem && <p className="mt-1 text-xs text-rose-700">{amountProblem}</p>}

            <label htmlFor="refund-method" className="mt-3 block text-xs font-medium text-ink-700">
              How is it going back?
            </label>
            <select
              id="refund-method"
              value={method}
              onChange={(e) => setMethod(e.target.value as typeof method)}
              className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm outline-none focus:border-ink-500"
            >
              <option value="cash">Cash from the drawer</option>
              <option value="upi_manual">UPI, sent by hand</option>
              <option value="bank_transfer">Bank transfer</option>
            </select>

            <label htmlFor="refund-reason" className="mt-3 block text-xs font-medium text-ink-700">
              Why?
            </label>
            <input
              id="refund-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Cold food, half refunded"
              className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
            />

            <button
              type="button"
              disabled={busy || !amountPaise || !!amountProblem || reason.trim().length < 5}
              onClick={() => amountPaise && onRefund(amountPaise, method, reason.trim())}
              className="pressable mt-3 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {busy ? 'Recording…' : 'Record the refund'}
            </button>
            <p className="mt-1 text-xs text-ink-500">
              This records what is owed back. The money is marked as handed over separately, once it
              actually has been.
            </p>
            <BackButton onClick={() => setMode('menu')} />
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

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-600">{label}</dt>
      <dd className={`tabular ${strong ? 'font-semibold text-ink-900' : 'text-ink-800'}`}>{value}</dd>
    </div>
  );
}

function Action({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-lg border border-ink-300 px-4 py-2.5 text-left text-sm font-medium text-ink-900"
    >
      {children}
    </button>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <span className="ml-1 text-xs font-normal text-ink-500">· {children}</span>;
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 w-full rounded-lg px-4 py-2 text-sm font-medium text-ink-600"
    >
      Back
    </button>
  );
}
