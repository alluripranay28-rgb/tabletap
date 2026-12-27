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
  { code: 'ta', label: 'தமிழ்' },
  { code: 'kn', label: 'ಕನ್ನಡ' },
  { code: 'ml', label: 'മലയാളം' },
  { code: 'mr', label: 'मराठी' },
  { code: 'bn', label: 'বাংলা' },
  { code: 'gu', label: 'ગુજરાતી' },
];

export function SoundSettings({
  staffId,
  enabled,
  language,
  volume,
}: {
  staffId: string;
  enabled: boolean;
  language: string;
  volume: number;
}) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useCallback(
    async (patch: { sound_enabled?: boolean; sound_language?: string; sound_volume?: number }) => {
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
    <section className="surface rounded-xl border border-ink-200 p-5">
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
                      disabled:opacity-50 ${enabled ? 'bg-ok' : 'bg-ink-300'}`}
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
                  ? 'bg-ink-900 text-ink-50'
                  : 'bg-ink-100 text-ink-700 hover:bg-ink-150'
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-500">
          English, Telugu and Hindi have device-speech fallback when supported. Other languages require recorded clips.
          Your restaurant controls which events speak, not your language or volume.
        </p>
      </div>

      <label className="mt-4 block text-sm text-ink-800">
        Voice volume: {Math.round(volume * 100)}%
        <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" value={volume} disabled={busy || !enabled}
          onChange={e => save({ sound_volume: Number(e.target.value) })}>
          {[...new Set([0, .25, .5, .75, 1, volume])].sort((a,b) => a-b).map(v => <option key={v} value={v}>{Math.round(v*100)}%</option>)}
        </select>
      </label>
      <p className="mt-1 text-xs text-ink-500">Some phones use the device media volume for recordings.</p>

      {problem && (
        <p className="mt-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {problem}
        </p>
      )}
      {saved && !problem && <p className="mt-3 text-sm text-ok">Saved.</p>}
    </section>
  );
}
