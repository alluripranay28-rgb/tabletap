'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

export function NewPasswordForm() {
  const router = useRouter();
  const [ready, setReady] = useState<'checking' | 'ok' | 'expired'>('checking');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The library reads the fragment and signs the person in on load. If that
  // did not happen the link was already used, or it expired, and saying so
  // is kinder than a form that fails on submit.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) setReady(data.session ? 'ok' : 'expired');
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!cancelled && session) setReady('ok');
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  if (ready === 'checking') {
    return <p className="mt-6 text-sm text-ink-500">Checking the link…</p>;
  }

  if (ready === 'expired') {
    return (
      <div className="mt-6 space-y-3">
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          This link has already been used or has expired. Ask for a new one.
        </p>
        <a
          href="/reset"
          className="block w-full rounded-lg bg-ink-900 px-3 py-2 text-center text-sm font-medium text-white
                     transition-colors hover:bg-ink-800"
        >
          Send a new link
        </a>
      </div>
    );
  }

  return (
    <form
      className="mt-6 space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (password.length < 10) {
          setProblem('Use at least ten characters.');
          return;
        }
        setProblem(null);
        setBusy(true);
        const supabase = createClient();
        const { error } = await supabase.auth.updateUser({ password });
        setBusy(false);
        if (error) {
          setProblem(error.message);
          return;
        }
        router.replace('/');
        router.refresh();
      }}
    >
      <label className="block">
        <span className="text-sm text-ink-700">New password</span>
        <input
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                     outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
        />
      </label>
      {problem ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-lg bg-ink-900 px-3 py-2 text-sm font-medium text-white
                   transition-colors hover:bg-ink-800 disabled:opacity-60"
      >
        {busy ? 'Saving…' : 'Save and sign in'}
      </button>
    </form>
  );
}
