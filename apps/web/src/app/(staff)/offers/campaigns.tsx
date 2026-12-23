'use client';

import { useCallback, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Money, Pill } from '@/components/ui';

export type CampaignRow = {
  id: string; name: string; objective: string | null; status: string;
  segment: Record<string, unknown>; estimated_audience: number | null;
  queued_count: number; sent_count: number; delivered_count: number; read_count: number;
  failed_count: number; skipped_no_consent_count: number; actual_cost_paise: number;
  started_at: string | null; created_at: string;
};

const OBJECTIVES = ['festival', 'weekend', 'birthday', 'new_menu', 'loyalty', 'winback', 'combo', 'announcement'] as const;
const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';

/**
 * Campaigns.
 *
 * The sending half already existed — the worker drains whatsapp_messages and
 * talks to Meta — so a campaign is not a new way of sending. It is a way of
 * putting many rows into that same queue at once.
 *
 * The number this screen leads with is not how many will be sent but how many
 * will NOT be, because that is the number an owner is surprised by. Consent
 * to order updates is not consent to marketing, and people who said no are
 * counted rather than quietly dropped.
 */
export function Campaigns({
  initial,
  restaurantId,
}: {
  initial: CampaignRow[];
  restaurantId: string;
}) {
  const [supabase] = useState(createClient);
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  type Reach = { matched: number; will_send: number; no_consent: number };
  const [preview, setPreview] = useState<Record<string, Reach>>({});

  const refresh = useCallback(async () => {
    const { data } = await supabase
      .from('whatsapp_campaigns').select('*').order('created_at', { ascending: false }).limit(30);
    if (data) setRows(data as CampaignRow[]);
  }, [supabase]);

  const rpc = useCallback(
    async (fn: string, args: Record<string, unknown>, onOk: (r: Record<string, unknown>) => string) => {
      setBusy(true); setError(null); setNote(null);
      const { data, error: failure } = await supabase.rpc(fn, args);
      if (failure) setError(failure.message);
      else {
        const r = (data ?? {}) as Record<string, unknown>;
        // A refusal — nothing connected, already sent — is data, and the
        // reason is written to be read.
        if (r.launched === false || r.cancelled === false) setError(String(r.reason));
        else { await refresh(); setNote(onOk(r)); }
      }
      setBusy(false);
    },
    [supabase, refresh],
  );

  return (
    <Card title="WhatsApp campaigns">
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {note && <p role="status" className="mb-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{note}</p>}

      {rows.length === 0 ? (
        <EmptyState
          title="No campaigns yet"
          body="A campaign writes to guests who agreed to hear from you. Everyone else is counted, not written to."
        />
      ) : (
        <ul className="divide-y divide-ink-100">
          {rows.map((c) => {
            const p = preview[c.id];
            const draft = c.status === 'draft' || c.status === 'scheduled';
            return (
              <li key={c.id} className="animate-rise py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-ink-900">{c.name}</span>
                  {c.objective && <span className="text-xs text-ink-500">{c.objective.replace('_', ' ')}</span>}
                  <Pill tone={c.status === 'sent' ? 'success' : c.status === 'cancelled' ? 'warn' : 'info'}>
                    {c.status}
                  </Pill>
                  {c.actual_cost_paise > 0 && (
                    <span className="text-xs text-ink-500">cost <Money paise={c.actual_cost_paise} /></span>
                  )}
                </div>

                {c.status !== 'draft' && (
                  <p className="mt-1 text-sm tabular text-ink-600">
                    {c.sent_count} sent · {c.delivered_count} delivered · {c.read_count} read
                    {c.queued_count > 0 && ` · ${c.queued_count} waiting`}
                    {c.failed_count > 0 && ` · ${c.failed_count} failed`}
                    {c.skipped_no_consent_count > 0 && (
                      <>
                        {' · '}
                        {/* Said plainly rather than hidden: it explains a
                            campaign that looks smaller than expected. */}
                        <span className="text-ink-500">
                          {c.skipped_no_consent_count} not written to — they had not agreed
                        </span>
                      </>
                    )}
                  </p>
                )}

                {p && draft && (
                  <p className="mt-1 text-sm text-ink-600">
                    {p.matched} match this segment · <span className="font-medium text-ink-900">{p.will_send} will be sent</span>
                    {p.no_consent > 0 && ` · ${p.no_consent} have not agreed to marketing`}
                  </p>
                )}

                <div className="mt-2 flex flex-wrap gap-2">
                  {draft && (
                    <button
                      type="button" disabled={busy}
                      onClick={async () => {
                        setBusy(true); setError(null);
                        const { data, error: f } = await supabase.rpc('preview_campaign', { p_campaign_id: c.id });
                        if (f) setError(f.message);
                        else setPreview((prev) => ({ ...prev, [c.id]: data as Reach }));
                        setBusy(false);
                      }}
                      className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                    >
                      Who would this reach?
                    </button>
                  )}
                  {draft && (
                    <button
                      type="button" disabled={busy}
                      onClick={() => rpc('launch_campaign', { p_campaign_id: c.id },
                        (r) => `${r.queued} queued. ${r.skipped_no_consent} were not written to — they had not agreed.`)}
                      className="pressable rounded-lg bg-[var(--action)] px-3 py-1.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
                    >
                      Send it
                    </button>
                  )}
                  {(c.status === 'sending' || c.status === 'scheduled') && (
                    <button
                      type="button" disabled={busy}
                      onClick={() => rpc('cancel_campaign', { p_campaign_id: c.id },
                        (r) => `Stopped. ${r.stopped} had not gone yet; anything already sent cannot be recalled.`)}
                      className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                    >
                      Stop it
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form
        className="mt-4 grid gap-2 border-t border-ink-100 pt-4 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const name = String(f.get('name') ?? '').trim();
          if (!name) return;
          // The segment is kept as jsonb so a new rule can be added without a
          // migration; the two here are the ones an owner actually asks for.
          const segment: Record<string, number> = {};
          if (Number(f.get('visits')) > 0) segment.min_visits = Number(f.get('visits'));
          if (Number(f.get('since')) > 0) segment.not_seen_days = Number(f.get('since'));
          void (async () => {
            setBusy(true); setError(null); setNote(null);
            const { error: failure } = await supabase.from('whatsapp_campaigns').insert({
              restaurant_id: restaurantId, name,
              objective: String(f.get('objective') ?? '') || null,
              segment,
            });
            if (failure) setError(failure.message);
            else { await refresh(); setNote('Campaign drafted. Check who it reaches before sending.'); }
            setBusy(false);
          })();
          e.currentTarget.reset();
        }}
      >
        <input name="name" required placeholder="Diwali hours" className={`sm:col-span-2 ${field}`} aria-label="Campaign name" />
        <select name="objective" defaultValue="announcement" className={field} aria-label="What it is for">
          {OBJECTIVES.map((o) => <option key={o} value={o}>{o.replace('_', ' ')}</option>)}
        </select>
        <input name="visits" type="number" min={0} placeholder="min visits" className={`tabular ${field}`} aria-label="Minimum visits" />
        <input name="since" type="number" min={0} placeholder="not seen in N days" className={`tabular ${field} sm:col-span-2`} aria-label="Not seen in days" />
        <button type="submit" disabled={busy}
          className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-2">
          Draft the campaign
        </button>
      </form>
    </Card>
  );
}
