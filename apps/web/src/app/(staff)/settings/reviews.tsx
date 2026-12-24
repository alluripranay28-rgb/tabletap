'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { setReviewLink } from '@/lib/rpc';
import { Card } from '@/components/ui';
import type { BranchRow } from './types';

/**
 * The Google review link, per branch (module 28).
 *
 * Per branch and not per restaurant, because a review belongs to a place:
 * two branches of the same restaurant are two listings on Google and sharing
 * one link would send every guest to whichever one was pasted first.
 *
 * The link is validated server-side against Google's own hosts. A typo that
 * silently sends guests to the wrong page is worse than a refusal the owner
 * can read, and the owner is pasting this straight out of Google Business
 * Profile anyway.
 */
export function ReviewsSection({
  branches, onChanged,
}: { branches: BranchRow[]; onChanged: () => void }) {
  const [supabase] = useState(createClient);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(branches.map((b) => [b.id, b.google_review_url ?? ''])));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (b: BranchRow, enabled: boolean) => {
    setBusy(b.id); setError(null); setHint(null); setSaved(null);
    try {
      await setReviewLink(supabase, b.id, draft[b.id] ?? '', enabled);
      setSaved(b.id);
      onChanged();
    } catch (e) {
      const err = e as { message?: string; hint?: string };
      setError(err.message ?? String(e));
      if (err.hint) setHint(err.hint);
    } finally { setBusy(null); }
  };

  return (
    <Card title="Google reviews">
      <p className="mb-3 text-sm text-ink-600">
        Guests see this on their receipt, after they have paid. Everyone who
        paid is asked — the link is never hidden from guests who might leave a
        poor rating, because Google treats that as review gating and can
        delist a restaurant&rsquo;s reviews entirely.
      </p>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}{hint && !hint.includes('_') ? ` ${hint}` : ''}
        </p>
      )}

      <ul className="space-y-4">
        {branches.map((b) => (
          <li key={b.id} className="rounded-lg border border-ink-200 p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="font-medium text-ink-900">{b.name}</span>
              {b.google_review_enabled && (
                <span className="text-xs text-emerald-700">showing on receipts</span>
              )}
              {saved === b.id && <span className="ml-auto text-xs text-emerald-700">saved</span>}
            </div>
            <input
              type="url"
              placeholder="https://g.page/r/…/review"
              value={draft[b.id] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [b.id]: e.target.value }))}
              className="w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
            />
            <p className="mt-1 text-xs text-ink-500">
              In Google Business Profile, choose <em>Ask for reviews</em> and copy
              the link it gives you.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy === b.id || (draft[b.id] ?? '').trim() === ''}
                onClick={() => void save(b, true)}
                className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-white disabled:opacity-40"
              >{b.google_review_enabled ? 'Save' : 'Save and show on receipts'}</button>
              {b.google_review_enabled && (
                <button
                  type="button"
                  disabled={busy === b.id}
                  onClick={() => void save(b, false)}
                  className="rounded-lg border border-ink-300 px-3 py-2 text-sm disabled:opacity-40"
                >Stop showing it</button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
