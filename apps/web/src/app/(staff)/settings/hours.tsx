'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card } from '@/components/ui';
import { formatClock } from '@tabletap/shared';
import type { BranchRow, OpeningHourRow } from './types';

/**
 * Opening hours, per branch.
 *
 * Per branch and not per restaurant for the same reason as the review link:
 * hours belong to a place. The branch in a mall keeps the mall's hours.
 *
 * The guest's welcome screen reads these — it says "Open 11:00 am to 11:30
 * pm", or that the kitchen is shut — so an owner who leaves this empty gets
 * a welcome screen with no hours on it rather than a wrong one. Empty is a
 * legitimate answer here and is not nagged about.
 *
 * Day 0 is Sunday, as 0002 declared and 0086 now enforces. The rows are
 * shown in that order rather than a Monday-first week, so what is on screen
 * and what is in the column are the same thing in the same order.
 */
const DAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
] as const;

type DayDraft = { open: boolean; from: string; to: string };

function toDraft(hours: OpeningHourRow[] | null): DayDraft[] {
  return DAYS.map((_, day) => {
    const row = hours?.find((h) => h.day === day);
    return row
      ? { open: true, from: row.open, to: row.close }
      : { open: false, from: '11:00', to: '23:00' };
  });
}

function toRows(draft: DayDraft[]): OpeningHourRow[] {
  return draft
    .map((d, day) => (d.open ? { day, open: d.from, close: d.to } : null))
    .filter((d): d is OpeningHourRow => d !== null);
}

export function HoursSection({
  branches,
  onChanged,
}: {
  branches: BranchRow[];
  onChanged: () => void;
}) {
  const [supabase] = useState(createClient);
  const [drafts, setDrafts] = useState<Record<string, DayDraft[]>>(() =>
    Object.fromEntries(branches.map((b) => [b.id, toDraft(b.operating_hours)])),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const edit = (branchId: string, day: number, patch: Partial<DayDraft>) => {
    setDrafts((all) => {
      const week = all[branchId];
      if (!week) return all;
      const next = week.slice();
      const current = next[day];
      if (!current) return all;
      next[day] = { ...current, ...patch };
      return { ...all, [branchId]: next };
    });
  };

  /** Most restaurants keep one set of hours all week; this saves the other six. */
  const copyDownwards = (branchId: string, from: number) => {
    setDrafts((all) => {
      const week = all[branchId];
      const source = week?.[from];
      if (!week || !source) return all;
      return { ...all, [branchId]: week.map(() => ({ ...source })) };
    });
  };

  const save = async (branch: BranchRow) => {
    const week = drafts[branch.id];
    if (!week) return;
    setBusy(branch.id);
    setError(null);
    setSaved(null);
    try {
      const { error: failed } = await supabase
        .from('branches')
        .update({ operating_hours: toRows(week) })
        .eq('id', branch.id);
      if (failed) throw failed;
      setSaved(branch.id);
      onChanged();
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="Opening hours">
      <p className="mb-3 text-sm text-ink-600">
        Guests see these when they scan the QR code, and whether you are open
        right now. The times are read on this branch&rsquo;s own clock, not on
        the guest&rsquo;s phone. Leave a day unticked to show it as closed, and
        leave the whole week empty to show no hours at all.
      </p>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </p>
      )}

      <ul className="space-y-5">
        {branches.map((branch) => {
          const week = drafts[branch.id] ?? [];
          return (
            <li key={branch.id} className="rounded-lg border border-ink-200 p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink-900">{branch.name}</span>
                <span className="text-xs text-ink-500">{branch.timezone}</span>
                {saved === branch.id && (
                  <span className="ml-auto text-xs text-emerald-700">saved</span>
                )}
              </div>

              <ul className="space-y-1.5">
                {week.map((day, index) => (
                  <li key={DAYS[index]} className="flex flex-wrap items-center gap-2 text-sm">
                    <label className="flex w-36 shrink-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={day.open}
                        onChange={(e) => edit(branch.id, index, { open: e.target.checked })}
                        className="size-4"
                      />
                      <span className={day.open ? 'text-ink-900' : 'text-ink-400'}>
                        {DAYS[index]}
                      </span>
                    </label>

                    {day.open ? (
                      <>
                        <input
                          type="time"
                          value={day.from}
                          onChange={(e) => edit(branch.id, index, { from: e.target.value })}
                          className="rounded-md border border-ink-300 px-2 py-1 text-sm"
                          aria-label={`${DAYS[index]} opening time`}
                        />
                        <span className="text-ink-400">to</span>
                        <input
                          type="time"
                          value={day.to}
                          onChange={(e) => edit(branch.id, index, { to: e.target.value })}
                          className="rounded-md border border-ink-300 px-2 py-1 text-sm"
                          aria-label={`${DAYS[index]} closing time`}
                        />
                        {/* A kitchen that shuts at half past midnight is the
                            normal case, not a typo, so it is explained rather
                            than rejected. */}
                        {day.to <= day.from && (
                          <span className="text-xs text-ink-500">
                            closes {formatClock(day.to)} the next morning
                          </span>
                        )}
                        {index === 0 && (
                          <button
                            type="button"
                            onClick={() => copyDownwards(branch.id, 0)}
                            className="ml-auto text-xs text-ink-500 underline underline-offset-2"
                          >
                            use for every day
                          </button>
                        )}
                      </>
                    ) : (
                      <span className="text-sm text-ink-400">closed</span>
                    )}
                  </li>
                ))}
              </ul>

              <button
                type="button"
                onClick={() => void save(branch)}
                disabled={busy === branch.id}
                className="pressable mt-3 rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
              >
                {busy === branch.id ? 'Saving…' : 'Save hours'}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
