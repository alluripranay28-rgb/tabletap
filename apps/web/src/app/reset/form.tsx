'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

export function ResetRequestForm() {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <form
      className="mt-6 space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setProblem(null);
        setState('sending');
        const supabase = createClient();
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/reset/confirm`,
        });
        // Deliberately the same answer either way. Telling a stranger
        // whether an address has an account here is telling them which
        // restaurants use this product and who works at them.
        if (error && !/rate|limit/i.test(error.message)) setProblem(null);
        if (error && /rate|limit/i.test(error.message)) {
          setProblem('Too many attempts just now. Wait a minute and try again.');
          setState('idle');
          return;
        }
        setState('sent');
      }}
    >
      {state === 'sent' ? (
        <p
          role="status"
          className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900 ring-1 ring-green-200
                     motion-safe:animate-[fadeIn_200ms_ease-out]"
        >
          If that address has an account, the link is on its way. Check spam too.
        </p>
      ) : (
        <>
          <label className="block">
            <span className="text-sm text-ink-700">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2 text-sm
                         outline-none transition-shadow focus:ring-2 focus:ring-ink-900"
            />
          </label>
          {problem ? (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {problem}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={state === 'sending'}
            className="w-full rounded-lg bg-ink-900 px-3 py-2 text-sm font-medium text-white
                       transition-colors hover:bg-ink-800 disabled:opacity-60"
          >
            {state === 'sending' ? 'Sending…' : 'Email me a link'}
          </button>
        </>
      )}
    </form>
  );
}
