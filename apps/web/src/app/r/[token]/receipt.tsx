'use client';

import { useState } from 'react';
import { formatPaise, themeVars } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';

export type ReceiptData = {
  receipt_number: string;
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
 * The receipt a guest keeps, and the one place the restaurant asks for a
 * Google review (module 28).
 *
 * The ask comes after the money, on a page the guest opened themselves,
 * which is the only moment in the whole flow where asking is neither
 * interrupting a meal nor holding up a bill.
 *
 * EVERY guest who paid sees the same button. There is deliberately no "how
 * was your meal?" step in front of it: showing the review link only to people
 * who said they were happy is review gating, Google prohibits it, and having
 * a restaurant's reviews delisted would cost far more than one middling
 * rating. Someone with a complaint has their own path, and it is not wired
 * to this button.
 */
export function Receipt({ token, data }: { token: string; data: ReceiptData }) {
  const [supabase] = useState(createClient);
  const [opening, setOpening] = useState(false);

  const vars = themeVars(data.menu_theme_key, {
    primary: data.brand_primary, accent: data.brand_accent,
  });

  const openReview = async () => {
    setOpening(true);
    // The window is opened first, synchronously, because a browser only
    // trusts window.open inside the gesture that caused it — opening it after
    // an awaited round trip gets it blocked as a popup.
    const tab = window.open('', '_blank', 'noopener,noreferrer');
    try {
      const { data: r, error } = await supabase.rpc('record_review_click', {
        p_token: token, p_source: 'receipt',
      });
      // The URL comes back from the server rather than being trusted from
      // this page's own props.
      const url = (r as { review_url?: string } | null)?.review_url;
      if (error || !url) throw error ?? new Error('no link');
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch {
      // The review matters more than the tally. If recording the click
      // fails, still send them.
      if (data.review_url) {
        if (tab) tab.location.href = data.review_url;
        else window.location.href = data.review_url;
      } else if (tab) tab.close();
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="themed min-h-dvh px-4 py-8" style={vars as React.CSSProperties}>
      <main className="mx-auto max-w-md space-y-4">
        <header className="text-center">
          {data.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={data.logo_url} alt="" className="mx-auto mb-3 h-14 w-14 rounded-full object-cover" />
          ) : null}
          <h1 className="text-[22px] font-bold text-ink-900">{data.restaurant_name}</h1>
          {data.branch_address && (
            <p className="mt-1 text-xs text-ink-500">{data.branch_address}</p>
          )}
          {data.branch_phone && (
            <a href={`tel:${data.branch_phone}`} className="text-xs text-ink-500 underline-offset-2 hover:underline">
              {data.branch_phone}
            </a>
          )}
        </header>

        <section className="surface rounded-2xl border border-ink-200 p-4">
          <div className="flex items-baseline justify-between text-xs text-ink-500">
            <span className="tabular">{data.receipt_number}</span>
            <span className="tabular">
              {new Date(data.issued_at).toLocaleString('en-IN', {
                day: 'numeric', month: 'short', year: 'numeric',
                hour: '2-digit', minute: '2-digit',
              })}
            </span>
          </div>
          {data.table_label && (
            <p className="mt-1 text-xs text-ink-500">Table {data.table_label}</p>
          )}

          <ul className="mt-3 divide-y divide-ink-100">
            {data.lines.map((l, i) => (
              <li key={`${l.description}-${i}`} className="flex items-start gap-3 py-2 text-sm">
                <span className="tabular text-ink-500">{l.quantity}×</span>
                <span className="flex-1 text-ink-900">
                  {l.description}
                  {(l.variant || l.addons) && (
                    <span className="block text-xs text-ink-500">
                      {[l.variant, l.addons].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                <span className="tabular text-ink-900">{formatPaise(l.total_paise)}</span>
              </li>
            ))}
          </ul>

          <div className="mt-3 flex items-baseline justify-between border-t border-ink-200 pt-3">
            <span className="font-medium text-ink-900">Paid</span>
            <span className="tabular text-lg font-semibold text-ink-900">
              {formatPaise(data.total_paise)}
            </span>
          </div>
          {data.payment_methods.length > 0 && (
            <p className="mt-1 text-right text-xs text-ink-500">
              {data.payment_methods.map((m) => METHOD[m] ?? m).join(' + ')}
            </p>
          )}
        </section>

        {data.thank_you_message && (
          <p className="text-center text-sm text-ink-600">{data.thank_you_message}</p>
        )}

        {data.review_url && (
          <section className="surface rounded-2xl border border-ink-200 p-4 text-center">
            <p className="text-sm text-ink-900">Enjoyed your meal?</p>
            <p className="mt-1 text-xs text-ink-500">
              A review on Google helps people nearby find us.
            </p>
            <button
              type="button"
              onClick={() => void openReview()}
              disabled={opening}
              className="mt-3 w-full rounded-xl px-4 py-3 text-sm font-medium disabled:opacity-60"
              style={{
                background: 'var(--action)',
                color: 'var(--on-action)',
              }}
            >
              {opening ? 'Opening Google…' : 'Review us on Google'}
            </button>
          </section>
        )}

        <footer className="pb-4 text-center text-xs text-ink-400">
          Keep this link to reopen your receipt later.
        </footer>
      </main>
    </div>
  );
}
