'use client';

import { useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';

/**
 * Changing your own password.
 *
 * The current password is asked for and checked, which Supabase does not
 * require: updateUser({ password }) will change it on the strength of the
 * session alone. That is the wrong default here. These accounts live on
 * tablets wedged behind a till and phones left on a pass, and a session
 * someone walked away from should not be enough to lock the owner out of
 * their own restaurant. Checking it costs one round trip.
 */
export function ChangePasswordForm({ email }: { email: string }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);

    if (next.length < 10) return setProblem('Use at least ten characters.');
    if (next !== again) return setProblem('The two new passwords are not the same.');
    if (next === current) return setProblem('That is the password you already have.');

    setBusy(true);
    const supabase = createClient();

    // Prove it is them, not just their unlocked screen. Signing in as the
    // same user replaces the session with an equivalent one, so nothing is
    // lost if the rest fails.
    const { error: wrongPassword } = await supabase.auth.signInWithPassword({
      email,
      password: current,
    });
    if (wrongPassword) {
      setBusy(false);
      return setProblem('That current password is not right.');
    }

    const { error: failed } = await supabase.auth.updateUser({ password: next });
    setBusy(false);
    if (failed) return setProblem(failed.message);

    setCurrent('');
    setNext('');
    setAgain('');
    setDone(true);
  }

  if (done) {
    return (
      <div className="mt-6 space-y-3 motion-safe:animate-[fadeIn_200ms_ease-out]">
        <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900 ring-1 ring-green-200">
          Password changed. Use the new one next time you sign in.
        </p>
        <button
          type="button"
          onClick={() => setDone(false)}
          className="text-sm text-ink-500 underline underline-offset-4 transition-colors hover:text-ink-900"
        >
          Change it again
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-4">
      <Field label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
      <Field label="New password" hint="At least ten characters. Longer beats complicated." value={next} onChange={setNext} autoComplete="new-password" />
      <Field label="New password again" value={again} onChange={setAgain} autoComplete="new-password" />

      {problem ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800
                                    motion-safe:animate-[fadeIn_200ms_ease-out]">
          {problem}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-lg bg-ink-900 px-3 py-2.5 text-sm font-medium text-white
                   transition-colors hover:bg-ink-800 disabled:opacity-60"
      >
        {busy ? 'Changing…' : 'Change password'}
      </button>

      <p className="text-sm text-ink-500">
        Forgotten the current one?{' '}
        <Link href="/reset" className="underline underline-offset-4 transition-colors hover:text-ink-900">
          Email yourself a link
        </Link>
        .
      </p>
    </form>
  );
}

function Field({
  label, hint, value, onChange, autoComplete,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
}) {
  return (
    <label className="block">
      <span className="block text-sm text-ink-700">{label}</span>
      {hint ? <span className="mb-1 block text-xs text-ink-400">{hint}</span> : null}
      <input
        type="password"
        required
        minLength={label.startsWith('Current') ? undefined : 10}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                   outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
      />
    </label>
  );
}
