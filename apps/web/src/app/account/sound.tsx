'use client';

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Whether this person's screens speak, and in which language.
 *
 * Per staff member, not per restaurant, which is the only way it can
 * work: the kitchen wants to hear every order and the manager in the
 * office upstairs wants silence, and they are looking at the same data.
 * The language is theirs too — a Telugu-speaking waiter and a Hindi-
 * speaking one share a pass.
 *
 * Only these two columns are writable by their owner (0047), so this
 * cannot become a way to edit anything else about a staff record.
 */

const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'te', label: 'తెలుగు' },
  { code: 'hi', label: 'हिन्दी' },
];

export function SoundSettings({
  staffId,
  enabled,
  language,
}: {
  staffId: string;
  enabled: boolean;
  language: string;
}) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useCallback(
    async (patch: { sound_enabled?: boolean; sound_language?: string }) => {
      setBusy(true);
      setProblem(null);
      setSaved(false);
      const { error } = await supabase.from('staff').update(patch).eq('id', staffId);
      setBusy(false);
      if (error) {
        setProblem(error.message);
        return;
      }
      setSaved(true);
      // The value shown comes from the server, so without this the switch
      // springs back on the next navigation.
      router.refresh();
    },
    [supabase, staffId, router],
  );

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <h2 className="text-base font-semibold text-ink-900">Spoken alerts</h2>
      <p className="mt-1 text-sm text-ink-600">
        Your screens can say what happened out loud — &ldquo;table four, food is ready&rdquo; — so you do
        not have to be looking at them.
      </p>

      <label className="mt-4 flex items-center justify-between gap-4">
        <span className="text-sm text-ink-800">Speak alerts on this account</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={busy}
          onClick={() => save({ sound_enabled: !enabled })}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200
                      disabled:opacity-50 ${enabled ? 'bg-emerald-600' : 'bg-ink-300'}`}
        >
          <span
            className={`absolute top-0.5 size-5 rounded-full bg-white transition-transform duration-200
                        motion-reduce:transition-none ${enabled ? 'translate-x-5' : 'translate-x-0.5'}`}
          />
        </button>
      </label>

      <div className="mt-4">
        <p className="text-sm text-ink-800">Language</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {LANGUAGES.map((l) => (
            <button
              key={l.code}
              type="button"
              disabled={busy || !enabled}
              onClick={() => save({ sound_language: l.code })}
              aria-pressed={l.code === language}
              className={`rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-40 ${
                l.code === language
                  ? 'bg-ink-900 text-white'
                  : 'bg-ink-100 text-ink-700 hover:bg-ink-150'
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-500">
          Alerts are recorded voices, not a machine reading text. If a clip has not been recorded in
          your language yet, that alert stays silent rather than speaking the wrong one.
        </p>
      </div>

      {problem && (
        <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
          {problem}
        </p>
      )}
      {saved && !problem && <p className="mt-3 text-sm text-emerald-700">Saved.</p>}
    </section>
  );
}
