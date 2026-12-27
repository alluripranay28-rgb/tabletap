'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { safeLoginRedirect } from '@/lib/safe-login-redirect';

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const { error } = await createClient().auth.signInWithPassword({ email, password });
      if (error) {
        // Deliberately not distinguishing "no such account" from "wrong
        // password": the difference tells an attacker which staff emails exist.
        setError('That email and password do not match an account.');
        return;
      }
      const destination = safeLoginRedirect(next);
      // The admin document has a scoped microphone Permissions-Policy.
      // A client-side route transition cannot replace a document policy.
      if (destination === '/admin') { window.location.replace(destination); return; }
      router.replace(destination);
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-3">
      <label className="block">
        <span className="text-sm font-medium text-ink-700">Email</span>
        <input
          type="email"
          required
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500 focus:ring-2 focus:ring-ink-200"
        />
      </label>

      <label className="block">
        <span className="text-sm font-medium text-ink-700">Password</span>
        <input
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500 focus:ring-2 focus:ring-ink-200"
        />
      </label>

      {error && <p className="text-sm text-err">{error}</p>}

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-ink-900 px-4 py-2 text-sm font-medium text-ink-50 transition hover:bg-ink-700 disabled:opacity-60"
      >
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
