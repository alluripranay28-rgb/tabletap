'use client';

import { useState } from 'react';
import { formatPaise, themeVars } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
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
  const [details, setDetails] = useState(false);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(Boolean(data.has_visit_rating));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const vars = themeVars(data.menu_theme_key, {
    primary: data.brand_primary, accent: data.brand_accent,
  });
  const reviewUrl = googleReviewHref(data.review_url);
  const action = { background: 'var(--action)', color: 'var(--on-action)' };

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
        <header className="flex items-center gap-3 px-1">
          {data.logo_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={data.logo_url} alt="" width={48} height={48} className="size-12 shrink-0 rounded-xl object-cover" />
          )}
          <div className="min-w-0">
            <h1 className="break-words text-xl font-bold text-ink-900">{data.restaurant_name}</h1>
            <p className="text-sm text-ink-500">
              {[data.branch_name, data.table_label ? `Table ${data.table_label}` : null].filter(Boolean).join(' · ')}
            </p>
          </div>
        </header>

        <section className="surface overflow-hidden rounded-2xl border border-ink-200 shadow-sm" aria-label="Paid bill">
          <div className="p-5 text-center">
            <div className="mx-auto grid size-14 place-items-center rounded-full bg-ok-tint text-3xl font-bold text-ok ring-1 ring-ok-soft" aria-hidden="true">✓</div>
            <p className="mt-3 text-sm font-semibold text-ok">Paid</p>
            <p className="mt-1 break-words text-4xl font-bold tabular tracking-tight text-ink-900">{formatPaise(data.total_paise)}</p>
            <p className="mt-2 text-sm font-medium text-ok">
              {data.payment_methods.length ? 'Payment confirmed by the restaurant.' : 'Bill settled by the restaurant.'}
            </p>
          </div>
          <div className="border-t border-ink-100 px-5 py-4">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-500">{data.invoice_number ? 'Bill number' : 'Receipt number'}</dt>
                <dd className="break-all text-right font-medium tabular text-ink-900">{data.invoice_number ?? data.receipt_number}</dd>
              </div>
              {data.payment_methods.length > 0 && (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-500">Payment</dt>
                  <dd className="text-right font-medium text-ink-900">{data.payment_methods.map((m) => METHOD[m] ?? m).join(' + ')}</dd>
                </div>
              )}
            </dl>
            <button type="button" aria-expanded={details} aria-controls="receipt-details"
              onClick={() => setDetails((open) => !open)}
              className="mt-4 min-h-[48px] w-full rounded-xl px-4 py-3 text-sm font-semibold" style={action}>
              {details ? 'Hide receipt' : 'View receipt'}
            </button>
            <div id="receipt-details" hidden={!details} className="mt-4 border-t border-dashed border-ink-200 pt-4">
              <div className="flex flex-wrap justify-between gap-2 text-xs text-ink-500">
                <span className="break-all tabular">{data.receipt_number}</span>
                <time dateTime={data.issued_at} className="tabular">{new Date(data.issued_at).toLocaleString('en-IN', {
                  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
                })}</time>
              </div>
              {data.branch_address && <p className="mt-2 text-xs text-ink-500">{data.branch_address}</p>}
              {data.branch_phone && <a href={`tel:${data.branch_phone}`} className="text-xs text-ink-500 underline">{data.branch_phone}</a>}
              <ul className="mt-3 divide-y divide-ink-100">
                {data.lines.map((l, i) => (
                  <li key={`${l.description}-${i}`} className="flex items-start gap-3 py-2 text-sm">
                    <span className="shrink-0 tabular text-ink-500">{l.quantity}×</span>
                    <span className="min-w-0 flex-1 break-words text-ink-900">
                      {l.description}
                      {(l.variant || l.addons) && <span className="block text-xs text-ink-500">{[l.variant, l.addons].filter(Boolean).join(' · ')}</span>}
                    </span>
                    <span className="shrink-0 tabular text-ink-900">{formatPaise(l.total_paise)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex justify-between gap-3 border-t border-ink-200 pt-3">
                <span className="font-medium text-ink-900">Total paid</span>
                <span className="font-semibold tabular text-ink-900">{formatPaise(data.total_paise)}</span>
              </div>
            </div>
          </div>
        </section>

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
              className="mt-4 flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-4 py-3 text-center text-sm font-semibold" style={action}>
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
        {data.thank_you_message && <p className="text-center text-sm text-ink-600">{data.thank_you_message}</p>}
        <footer className="pb-4 text-center text-xs text-ink-500">Keep this link to reopen your receipt later.</footer>
      </main>
    </div>
  );
}
