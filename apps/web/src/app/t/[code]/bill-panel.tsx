'use client';

import { formatPaise } from '@tabletap/shared';
import { useLocale } from './locale';

export type BillPreview = {
  session_id: string;
  table_label: string;
  session_status: string;
  bill_requested_at: string | null;
  total_items: number;
  served_items: number;
  outstanding_items: number;
  billing_eligible: boolean;
  gross_paise: number;
  estimated_tax_paise: number;
  estimated_total_paise: number;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_status: string | null;
  invoice_total_paise: number | null;
  invoice_balance_paise: number | null;
};

/**
 * The bill, and the gate in front of it.
 *
 * Requirement 21 asks that "Request Bill" stay disabled until every
 * non-cancelled item has been served. A disabled button with no explanation
 * is the usual way that gets built and it reads as a broken app, so the gate
 * reports its own arithmetic: app.session_billing_eligible returns the counts
 * as well as the verdict, and this says which items are still coming.
 *
 * The total shown is an estimate until the cashier issues the invoice, which
 * is the moment tax, rounding and any discount are fixed. Once an invoice
 * exists its figure replaces this one, because that is the number the guest
 * will actually pay.
 */
export function BillPanel({
  preview,
  requesting,
  error,
  onRequestBill,
  children,
}: {
  preview: BillPreview;
  requesting: boolean;
  error: string | null;
  onRequestBill: () => void;
  /** The payment controls, once an invoice exists for them to act on. */
  children?: React.ReactNode;
}) {
  const { t, f } = useLocale();
  const invoiced = preview.invoice_id !== null;
  const requested = preview.bill_requested_at !== null;

  return (
    <section className="mt-6 px-5">
      <div className="rounded-xl border border-ink-200 bg-white p-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold text-ink-900">{t('yourBill')}</h2>
          {invoiced && preview.invoice_number && (
            <span className="text-xs tabular text-ink-500">{preview.invoice_number}</span>
          )}
        </div>

        <dl className="mt-3 space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-ink-600">{t('billItems')}</dt>
            <dd className="tabular text-ink-900">{formatPaise(preview.gross_paise)}</dd>
          </div>
          {preview.estimated_tax_paise > 0 && (
            <div className="flex justify-between">
              <dt className="text-ink-600">{t('tax')}</dt>
              <dd className="tabular text-ink-900">{formatPaise(preview.estimated_tax_paise)}</dd>
            </div>
          )}
          <div className="flex justify-between border-t border-ink-100 pt-1">
            <dt className="font-medium text-ink-900">{invoiced ? 'Total' : t('estimatedTotal')}</dt>
            <dd className="font-semibold tabular text-ink-900">
              {formatPaise(invoiced ? preview.invoice_total_paise ?? 0 : preview.estimated_total_paise)}
            </dd>
          </div>
          {invoiced && (preview.invoice_balance_paise ?? 0) !== preview.invoice_total_paise && (
            <div className="flex justify-between">
              <dt className="text-ink-600">{t('stillToPay')}</dt>
              <dd className="tabular text-ink-900">{formatPaise(preview.invoice_balance_paise ?? 0)}</dd>
            </div>
          )}
        </dl>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        {invoiced ? (
          children ?? (
            <p className="mt-3 rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-700">{t('billReady')}</p>
          )
        ) : requested ? (
          <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">{t('billRequested')}</p>
        ) : (
          <>
            <button
              type="button"
              disabled={!preview.billing_eligible || requesting}
              onClick={onRequestBill}
              className="mt-3 w-full rounded-lg px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"
              style={{ background: 'var(--brand-primary)' }}
            >
              {requesting ? t('requestingBill') : t('requestBill')}
            </button>
            {!preview.billing_eligible && (
              <p className="mt-2 text-center text-xs text-ink-500">
                {preview.total_items === 0
                  ? t('orderSomethingFirst')
                  : f('itemsStillToServe', {
                      done: preview.outstanding_items,
                      total: preview.total_items,
                    })}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
