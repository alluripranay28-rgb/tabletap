'use client';

import { useState } from 'react';
import { useT } from './locale';
import { UpsellStrip, type Suggestion } from './upsell-strip';
import { formatPaise } from '@tabletap/shared';

export type ReviewLine = {
  itemId: string;
  name: string;
  /** Resolved by the caller: the restaurant's own photo, else the library's. */
  imageUrl: string | null;
  variantName: string | null;
  quantity: number;
  unitPaise: number;
  totalPaise: number;
};

/**
 * The last screen before an order exists.
 *
 * Deliberately presentational: it collects a note and a tap, and the caller
 * owns the transaction. The prices shown here are the client's arithmetic and
 * are re-read from the menu inside place_order — if a price changed while the
 * cart sat open, the server's figure wins and the confirmation will differ
 * from this screen. That is the correct direction for the disagreement to go.
 */
export function ReviewSheet({
  suggestions,
  inCart,
  onAddSuggestion,
  lines,
  totalPaise,
  pricesIncludeTax,
  tableLabel,
  notice,
  error,
  submitting,
  onClose,
  onPlace,
}: {
  suggestions: Suggestion[];
  inCart: Record<string, number>;
  onAddSuggestion: (id: string) => void;
  lines: ReviewLine[];
  totalPaise: number;
  pricesIncludeTax: boolean;
  tableLabel: string;
  notice: string | null;
  error: string | null;
  submitting: boolean;
  onClose: () => void;
  onPlace: (instructions: string) => void;
}) {
  const t = useT();
  const [instructions, setInstructions] = useState('');

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center" role="dialog" aria-modal="true" aria-label="Review your order">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        disabled={submitting}
        className="absolute inset-0 bg-ink-900/40"
      />

      <div className="relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl">
        <div className="sticky top-0 flex items-center justify-between border-b border-ink-200 bg-white px-5 py-3">
          <div>
            <h2 className="text-base font-semibold text-ink-900">{t('reviewYourOrder')}</h2>
            <p className="text-xs text-ink-500">{t('table')} {tableLabel}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg px-2 py-1 text-sm font-medium text-ink-600 disabled:opacity-50"
          >{t('back')}</button>
        </div>

        <ul className="divide-y divide-ink-100 px-5">
          {lines.map((line) => (
            <li key={line.itemId} className="flex items-center gap-3 py-3">
              {/* The picture earns its place here as much as on the menu:
                  this is the screen where a guest checks they ordered what
                  they meant to, and a photograph answers that faster than a
                  name does. A line with no photo keeps the quantity in the
                  same column as the others rather than shifting the row. */}
              {line.imageUrl ? (
                <img
                  src={line.imageUrl}
                  alt=""
                  width={44}
                  height={44}
                  loading="lazy"
                  decoding="async"
                  className="size-11 shrink-0 rounded-lg object-cover ring-1 ring-ink-200"
                />
              ) : (
                <span className="size-11 shrink-0" aria-hidden />
              )}
              <span className="shrink-0 text-sm font-semibold tabular text-ink-500">{line.quantity}×</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink-900">{line.name}</p>
                {line.variantName && <p className="text-xs text-ink-500">{line.variantName}</p>}
                <p className="text-xs text-ink-500">{formatPaise(line.unitPaise)} {t('each')}</p>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular text-ink-900">{formatPaise(line.totalPaise)}</span>
            </li>
          ))}
        </ul>

        {/* Between the order and the note, so it is read on the way to the
            button rather than in place of it. See upsell-strip.tsx. */}
        <div className="px-5">
          <UpsellStrip suggestions={suggestions} inCart={inCart} onAdd={onAddSuggestion} />
        </div>

        <div className="px-5 pt-3">
          <label htmlFor="order-instructions" className="text-xs font-medium text-ink-700">{t('kitchenNote')}</label>
          <textarea
            id="order-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={2}
            maxLength={280}
            placeholder={t('kitchenNotePlaceholder')}
            className="mt-1 w-full resize-none rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
          />
        </div>

        {notice && (
          <p className="mx-5 mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="mx-5 mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        <div className="mt-4 border-t border-ink-200 px-5 pt-3">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-ink-600">{t('total')}</span>
            <span className="text-lg font-semibold tabular text-ink-900">{formatPaise(totalPaise)}</span>
          </div>
          <p className="mt-0.5 text-xs text-ink-500">
            {pricesIncludeTax ? t('taxesIncludedSentence') : t('taxesAddedSentence')}
          </p>

          <button
            type="button"
            onClick={() => onPlace(instructions)}
            disabled={submitting || lines.length === 0}
            className="mt-3 w-full rounded-lg px-5 py-3 text-sm font-semibold text-white disabled:opacity-60"
            style={{ background: 'var(--brand-primary)' }}
          >
            {submitting ? t('sendingToKitchen') : `${t('placeOrder')} · ${formatPaise(totalPaise)}`}
          </button>
        </div>
      </div>
    </div>
  );
}
