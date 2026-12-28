'use client';

import { nativePush, nativeVoice, TOKEN_KEY } from '@/components/native-push';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Signing out.
 *
 * WHY THIS EXISTS
 *
 * It did not. There was no way to sign out of this application from any
 * screen — not here, not in the header, nowhere in `apps/web/src`. That is
 * survivable for a product one person uses on their own laptop and wrong for
 * this one, because of how a restaurant actually works:
 *
 *   - One tablet on the pass is used by whoever is on shift. At handover the
 *     next person needs to be themselves, or every order, every served mark
 *     and every attendance row is attributed to the person who went home.
 *   - A cashier's till device settles bills. Leaving it signed in to a
 *     cashier account overnight is an unattended till.
 *   - A device that is lost or walks out stays signed in forever, because a
 *     Supabase session refreshes itself indefinitely.
 *
 * The audit trail in `audit_logs` is only worth what the identity behind it
 * is worth, and without a sign-out that identity is "whoever first touched
 * this tablet".
 *
 * WHY HERE
 *
 * The header already sends everybody to this page from their own name, and
 * the page is already the one place that answers "who am I and what can I
 * change about myself". Sign-out belongs with that question rather than as a
 * fourteenth item in a nav that is otherwise about the restaurant.
 *
 * WHY IT CONFIRMS
 *
 * A mis-tap in a busy kitchen should not end the shift's session. The second
 * press is deliberately a different button in a different place, not a
 * dialog, because a dialog on a tablet behind a pass is dismissed by the next
 * stray touch anyway.
 */
export function SignOut() {
  const router = useRouter();
  const [asked, setAsked] = useState(false);
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function signOut() {
    setGoing(true);
    setProblem(null);

    const supabase = createClient();
    const push = nativePush();
    if (push) {
      try {
        const token = localStorage.getItem(TOKEN_KEY);
        if (token) {
          const { error: removalError } = await supabase.rpc('remove_push_subscription', { p_endpoint: token });
          if (removalError) throw removalError;
        }
        await nativeVoice()?.clearStaff();
        await push.unregister();
        localStorage.removeItem(TOKEN_KEY);
      } catch {
        setGoing(false);
        setProblem('Could not disable device alerts. Check the connection and retry sign out.');
        return;
      }
    }
    const { error } = await supabase.auth.signOut();

    if (error) {
      // Worth saying rather than swallowing: somebody who believes they have
      // signed out of a shared till and has not is worse off than somebody
      // who knows it failed.
      setGoing(false);
      setProblem('Could not sign out. Check the connection and try again.');
      return;
    }

    // replace, not push: Back must not return to a signed-in screen. refresh
    // drops the server-rendered pages this session already fetched, which
    // still hold the old identity.
    router.replace('/login');
    router.refresh();
  }

  return (
    <section className="mt-10 border-t border-ink-200 pt-6">
      <h2 className="text-sm font-medium text-ink-800">Signing out</h2>
      <p className="mt-1 text-sm text-ink-500">
        Sign out when you hand this device to someone else, so their work is
        recorded against their name and not yours.
      </p>

      {problem && (
        <p role="alert" className="mt-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {problem}
        </p>
      )}

      {!asked ? (
        <button
          type="button"
          onClick={() => setAsked(true)}
          className="mt-4 rounded-lg px-3 py-2 text-sm font-medium text-ink-800 ring-1 ring-ink-300 transition-colors hover:bg-ink-50"
        >
          Sign out
        </button>
      ) : (
        <div className="mt-4 space-y-3 motion-safe:animate-[fadeIn_200ms_ease-out]">
          <p className="text-sm text-ink-700">
            Sign out of this device? You will need your password to come back.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={signOut}
              disabled={going}
              className="rounded-lg bg-err px-3 py-2 text-sm font-medium text-ink-50 transition-colors hover:bg-err disabled:opacity-60"
            >
              {going ? 'Signing out…' : 'Yes, sign out'}
            </button>
            <button
              type="button"
              onClick={() => setAsked(false)}
              disabled={going}
              className="text-sm text-ink-500 underline underline-offset-4 transition-colors hover:text-ink-900 disabled:opacity-60"
            >
              Stay signed in
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
