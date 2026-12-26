'use client';

import { useState } from 'react';
import { formatPaise, themeVars } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { downloadReceiptPdf, receiptDate } from '@/lib/receipt-pdf';
import { googleReviewHref } from '@/lib/google-review-link';

export type ReceiptData = {
  receipt_number: string;
  invoice_number?: string;
  has_visit_rating?: boolean;
  issued_at: string;
  total_paise: number;
  payment_methods: string[];
  thank_you_message: string | null;
  restaurant_name: string;
  logo_url: string | null;
  menu_theme_key: string | null;
  brand_primary: string | null;
  brand_accent: string | null;
  branch_name: string | null;
  branch_address: string | null;
  gstin?: string | null;
  timezone?: string | null;
  branch_phone: string | null;
  table_label: string | null;
  review_url: string | null;
  lines: {
    description: string; variant: string | null; addons: string | null;
    quantity: number; total_paise: number;
  }[];
};

const METHOD: Record<string, string> = {
  upi: 'UPI', cash: 'Cash', card: 'Card', external: 'Settled at the counter',
};

/**
 * The receipt's server response is the proof of settlement. Google and
 * private feedback are separate actions, for every rating (or no rating).
 */
export function Receipt({ token, data }: { token: string; data: ReceiptData }) {
  const [supabase] = useState(createClient);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(Boolean(data.has_visit_rating));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState(false);

  const vars = themeVars(data.menu_theme_key, {
    primary: data.brand_primary, accent: data.brand_accent,
  });
  const reviewUrl = googleReviewHref(data.review_url);
  const action = { background: 'var(--action)', color: 'var(--on-action)' };
  const lineTotal = data.lines.reduce((sum, item) => sum + Number(item.total_paise), 0);

  async function submitRating() {
    if (!rating || busy || submitted) return;
    setBusy(true);
    setError(null);
    try {
      const { data: result, error: failure } = await supabase.rpc('submit_visit_rating', {
        p_token: token, p_rating: rating, p_note: note.trim() || null,
      });
      if (failure || !(result as { submitted?: boolean } | null)?.submitted) throw failure ?? new Error('Not saved');
      setSubmitted(true);
      setRatingOpen(false);
      setNote('');
    } catch {
      setError('Could not save your rating. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="themed min-h-dvh px-4 py-6 sm:py-10" style={vars as React.CSSProperties}>
      <main className="mx-auto max-w-md space-y-4">
        <header className="flex items-center justify-between gap-3 px-1">
          <h1 className="text-2xl font-bold text-ink-900">Receipt</h1>
          <span className="rounded-full bg-ok-tint px-4 py-2 text-sm font-bold text-ok">✓ Paid</span>
        </header>

        <section className="surface rounded-2xl border border-ink-200 p-5 text-center shadow-sm" aria-label="Payment confirmation">
          <div className="mx-auto grid size-14 place-items-center rounded-full bg-ok-tint text-3xl font-bold text-ok" aria-hidden="true">✓</div>
          <p className="mt-3 text-sm font-semibold text-ok">Payment successful</p>
          <p className="mt-1 break-words text-4xl font-bold tabular-nums text-ink-900">{formatPaise(data.total_paise)}</p>
          <p className="mt-2 text-sm text-ink-600">Confirmed by the restaurant.</p>
          <button type="button" aria-expanded={receiptOpen} aria-controls="thermal-receipt"
            onClick={() => setReceiptOpen(open => !open)}
            className="mt-4 min-h-[52px] w-full rounded-xl px-4 py-3 text-base font-bold" style={action}>
            {receiptOpen ? 'Hide receipt' : 'View receipt'}
          </button>
        </section>
        <div id="thermal-receipt" hidden={!receiptOpen} className="space-y-4">
          {receiptOpen && <>
        <section className="relative overflow-hidden rounded-t-sm bg-white px-4 py-6 text-neutral-900 shadow-lg sm:px-6" aria-label="Paid bill"
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', borderBottom: '5px dotted #dedbd5' }}>
          <div className="text-center">
            <h2 className="break-words text-xl font-extrabold uppercase tracking-wide sm:text-2xl">{data.restaurant_name}</h2>
            {data.branch_address && <p className="mt-2 break-words text-xs leading-relaxed">{data.branch_address}</p>}
            {data.gstin && <p className="mt-1 break-words text-xs">GSTIN: {data.gstin}</p>}
          </div>
          <div className="my-4 border-t-2 border-dashed border-neutral-400" />
          <h3 className="text-center text-base font-bold tracking-wide">PAYMENT RECEIPT</h3>
          <dl className="mt-4 space-y-1 text-xs sm:text-sm">
            <div className="flex gap-2"><dt className="shrink-0">Bill:</dt><dd className="min-w-0 break-all">{data.invoice_number ?? data.receipt_number}</dd></div>
            {data.table_label && <div className="flex gap-2"><dt>Table:</dt><dd className="break-words">{data.table_label}</dd></div>}
            <div className="flex gap-2"><dt>Date:</dt><dd><time dateTime={data.issued_at}>{receiptDate(data.issued_at, data.timezone)}</time></dd></div>
          </dl>
          <div className="my-4 border-t-2 border-dashed border-neutral-400" />
          <table className="w-full table-fixed text-xs sm:text-sm">
            <thead className="border-b-2 border-dashed border-neutral-400">
              <tr><th scope="col" className="w-[52%] pb-2 text-left">ITEM</th><th scope="col" className="w-[13%] pb-2 text-center">QTY</th><th scope="col" className="w-[35%] pb-2 text-right">AMOUNT</th></tr>
            </thead>
            <tbody>
              {data.lines.map((l, i) => (
                <tr key={i} className="align-top">
                  <td className="break-words py-2 pr-1">{l.description}{(l.variant || l.addons) && <span className="block text-[11px] text-neutral-600">{[l.variant, l.addons].filter(Boolean).join(' · ')}</span>}</td>
                  <td className="break-words py-2 text-center">{l.quantity}</td>
                  <td className="break-words py-2 text-right tabular-nums">{formatPaise(l.total_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 space-y-2 border-t-2 border-dashed border-neutral-400 pt-4 text-xs sm:text-sm">
            <div className="flex justify-between gap-2"><span>Item total</span><span className="text-right">{formatPaise(lineTotal)}</span></div>
            {lineTotal !== Number(data.total_paise) && <div className="flex justify-between gap-2"><span>Net bill adjustments</span><span className="text-right">{formatPaise(Number(data.total_paise) - lineTotal)}</span></div>}
            <div className="flex items-baseline justify-between gap-2 text-base font-bold sm:text-lg"><span>TOTAL PAID</span><span className="min-w-0 break-words text-right tabular-nums">{formatPaise(data.total_paise)}</span></div>
          </div>
          {data.payment_methods.length > 0 && <p className="mt-5 break-words text-xs sm:text-sm">Payment method: {data.payment_methods.map(m => METHOD[m] ?? m).join(' + ')}</p>}
          <p className="mt-5 text-center text-sm font-bold text-green-800">PAID • Restaurant confirmed</p>
          <p className="mt-4 break-words text-center text-xs sm:text-sm">{data.thank_you_message || 'Thank you! Visit again.'}</p>
        </section>
        <button type="button" className="min-h-[52px] w-full rounded-xl px-4 py-3 text-base font-bold shadow-sm" style={action}
          onClick={() => { setDownloadError(false); try { downloadReceiptPdf(data); } catch { setDownloadError(true); } }}>
          <span aria-hidden="true" className="mr-2">↓</span>Download PDF
        </button>
        {downloadError && <p role="alert" className="text-xs text-err">Could not download your receipt. Please try again.</p>}
          </>}
        </div>

        <section className="surface rounded-2xl border border-ink-200 p-5">
          <h2 className="text-lg font-bold text-ink-900">How was your meal?</h2>
          <p className="mt-1 text-sm text-ink-600">Share an honest review or send private feedback to {data.restaurant_name}.</p>
          {reviewUrl && (
            <a href={reviewUrl} target="_blank" rel="noopener noreferrer"
              onClick={() => {
                // Tracking is best effort. A normal link opens immediately
                // even if Supabase is offline or the browser blocks popups.
                void supabase.rpc('record_review_click', { p_token: token, p_source: 'receipt' }).then(() => undefined, () => undefined);
              }}
              className="mt-4 flex min-h-[48px] items-center justify-center gap-2 rounded-xl border-2 px-4 py-3 text-center text-sm font-semibold" style={{ borderColor: 'var(--action)', color: 'var(--action)' }}>
              Write a Google review <span aria-hidden="true">↗</span>
            </a>
          )}
          {submitted ? (
            <p role="status" className="mt-3 rounded-xl bg-ok-tint px-3 py-3 text-center text-sm font-medium text-ok">Thank you for rating your visit!</p>
          ) : (
            <>
              <button type="button" aria-expanded={ratingOpen} aria-controls="visit-rating"
                onClick={() => setRatingOpen((open) => !open)}
                className="mt-3 min-h-[48px] w-full rounded-xl border border-ink-300 px-4 py-3 text-sm font-semibold text-ink-900">
                {ratingOpen ? 'Close private rating' : 'Rate your visit'}
              </button>
              <div hidden={!ratingOpen} id="visit-rating" className="mt-4 space-y-3 border-t border-ink-100 pt-4">
                <fieldset>
                  <legend className="text-sm font-medium text-ink-900">Your rating (1–5 stars)</legend>
                  <div className="mt-2 flex flex-wrap justify-center gap-1">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <label key={value} className="relative cursor-pointer">
                        <input type="radio" name="visit-rating" value={value} checked={rating === value}
                          onChange={() => setRating(value)} disabled={busy}
                          className="peer sr-only" aria-label={`${value} ${value === 1 ? 'star' : 'stars'}`} />
                        <span aria-hidden="true" className={`grid size-12 place-items-center rounded-lg text-3xl peer-focus-visible:ring-2 peer-focus-visible:ring-ink-500 ${value <= rating ? 'text-amber-500' : 'text-ink-300'}`}>★</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label htmlFor="visit-note" className="block text-sm font-medium text-ink-700">Anything else? (Optional)</label>
                <textarea id="visit-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
                  disabled={busy} rows={3} placeholder="Tell us about your experience"
                  className="surface w-full resize-y rounded-lg border border-ink-300 p-3 text-sm text-ink-900" />
                <p className="text-xs text-ink-500">Only the restaurant receives this feedback. It is not a Google review.</p>
                {error && <p role="alert" className="text-sm text-err">{error}</p>}
                <button type="button" disabled={!rating || busy} onClick={() => void submitRating()}
                  className="min-h-[48px] w-full rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-50" style={action}>
                  {busy ? 'Sending…' : 'Submit rating'}
                </button>
              </div>
            </>
          )}
        </section>
        <footer className="pb-4 text-center text-xs text-ink-500">Keep this link to reopen your receipt later.</footer>
      </main>
    </div>
  );
}
