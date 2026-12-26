'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { setReviewLink } from '@/lib/rpc';
import { Card } from '@/components/ui';
import { googleReviewHref } from '@/lib/google-review-link';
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
type VisitSummary = {
  count: number;
  average: number | null;
  recent: { rating: number; note: string | null; created_at: string }[];
};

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
  const [feedback, setFeedback] = useState<Record<string, VisitSummary>>({});
  const [feedbackBusy, setFeedbackBusy] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const loadFeedback = async (branchId: string) => {
    setFeedbackBusy(branchId); setFeedbackError(null);
    try {
      const { data, error: failure } = await supabase.rpc('visit_rating_summary', { p_branch_id: branchId });
      if (failure || !data) throw failure ?? new Error('No data');
      setFeedback((old) => ({ ...old, [branchId]: data as VisitSummary }));
    } catch {
      setFeedbackError(branchId);
    } finally { setFeedbackBusy(null); }
  };

  const save = async (b: BranchRow, enabled: boolean) => {
    setBusy(b.id); setError(null); setHint(null); setSaved(null);
    try {
      const url = enabled ? googleReviewHref(draft[b.id]?.trim()) : b.google_review_url;
      if (enabled && !url) {
        setError('Paste a valid Google Business Profile review link or Google Maps share link.');
        return;
      }
      await setReviewLink(supabase, b.id, url ?? '', enabled);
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
        Guests see this optional link after payment. Private visit ratings are separate and never affect who sees the Google review button.
      </p>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err">
          {error}{hint && !hint.includes('_') ? ` ${hint}` : ''}
        </p>
      )}

      <ul className="space-y-4">
        {branches.map((b) => {
          const branchFeedback = feedback[b.id];
          return (
          <li key={b.id} className="rounded-lg border border-ink-200 p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="font-medium text-ink-900">{b.name}</span>
              {b.google_review_enabled && (
                <span className="text-xs text-ok">showing on receipts</span>
              )}
              {saved === b.id && <span className="ml-auto text-xs text-ok">saved</span>}
            </div>
            <input
              type="url"
              aria-label={`Google review link for ${b.name}`}
              placeholder="https://g.page/r/…/review"
              value={draft[b.id] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [b.id]: e.target.value }))}
              className="w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
            />
            <p className="mt-1 text-xs text-ink-500">
              In Google Business Profile, open <em>Read reviews</em>, then <em>Get more reviews</em>; copy the review link. Use that link rather than a general listing URL to open the review form.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy === b.id || (draft[b.id] ?? '').trim() === ''}
                onClick={() => void save(b, true)}
                className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-ink-50 disabled:opacity-40"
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
            <div className="mt-4 border-t border-ink-200 pt-3">
              <button type="button" onClick={() => void loadFeedback(b.id)} disabled={feedbackBusy !== null}
                className="rounded-lg border border-ink-300 px-3 py-2 text-sm font-medium disabled:opacity-50">
                {feedbackBusy === b.id ? 'Loading…' : branchFeedback ? 'Refresh private feedback' : 'View private visit ratings'}
              </button>
              {feedbackError === b.id && <p role="alert" className="mt-2 text-xs text-err">Could not load ratings. Try again.</p>}
              {branchFeedback && (
                <div className="mt-3 space-y-2 text-sm">
                  <p className="font-semibold text-ink-900">
                    {branchFeedback.count === 0 ? 'No private ratings yet' : `${branchFeedback.average} / 5 · ${branchFeedback.count} visit ratings`}
                  </p>
                  {branchFeedback.recent.length > 0 && (
                    <ul className="divide-y divide-ink-200">
                      {branchFeedback.recent.map((entry, index) => (
                        <li key={`${entry.created_at}-${index}`} className="py-2">
                          <div className="flex flex-wrap justify-between gap-2">
                            <span className="font-medium text-ink-900">{entry.rating} / 5</span>
                            <time dateTime={entry.created_at} className="text-xs text-ink-500">
                              {new Date(entry.created_at).toLocaleDateString('en-IN')}
                            </time>
                          </div>
                          {entry.note && <p className="mt-1 whitespace-pre-wrap break-words text-ink-700">{entry.note}</p>}
                        </li>
                        );
        })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
