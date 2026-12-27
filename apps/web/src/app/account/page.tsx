import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { ChangePasswordForm } from './form';
import { SignOut } from './sign-out';
import { SoundSettings } from './sound';
import { AppearanceChoice } from '@/components/appearance';

export const dynamic = 'force-dynamic';

/**
 * Your own account.
 *
 * Deliberately below the staff/admin split. It asks Supabase auth who you
 * are and nothing else — no staff record, no platform_admins row — so the
 * same page serves a waiter, an owner and a platform administrator. Three
 * copies of a password form is three places for one of them to go stale.
 *
 * This is the piece the two reset routes did not cover. /reset is for
 * someone locked out, and the Staff screen is for a manager standing next
 * to someone locked out. Neither helps the ordinary case: somebody who is
 * signed in, knows their password, and wants a different one — including
 * the person who has just been handed a temporary password read aloud
 * across a dining room, who should change it immediately.
 */
export default async function AccountPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (!data.user) redirect('/login?next=/account');

  // Which hat they are wearing, for the line under the heading. Both lookups
  // are allowed to come back empty: a platform administrator has no staff
  // row, and a staff member has no admin row.
  const [{ data: staff }, { data: admin }] = await Promise.all([
    supabase.from('staff').select('id, full_name, role, sound_enabled, sound_language, sound_volume').eq('auth_user_id', data.user.id).maybeSingle(),
    supabase.from('platform_admins').select('full_name, admin_role').eq('auth_user_id', data.user.id).maybeSingle(),
  ]);

  const who = staff
    ? `${staff.full_name} · ${staff.role}`
    : admin
      ? `${admin.full_name} · ${admin.admin_role.replace('_', ' ')}`
      : data.user.email;

  return (
    <main className="mx-auto w-full max-w-md px-5 py-10">
      <Link
        href={admin && !staff ? '/admin' : '/'}
        className="text-sm text-ink-500 underline underline-offset-4 transition-colors hover:text-ink-900"
      >
        Back
      </Link>

      <h1 className="mt-4 text-[22px] font-bold tracking-tight text-ink-900">Your account</h1>
      <p className="mt-1 text-sm text-ink-500">{who}</p>
      <p className="mt-0.5 text-sm text-ink-400">{data.user.email}</p>

      {/* The two things you can do to your own account, together and before
          the per-device settings below. Someone opening this page has come to
          do one of these two; the sound switch and the app download are
          things you set once. */}
      <ChangePasswordForm email={data.user.email ?? ''} />

      <SignOut />

      {/* Only staff have a sound setting: a platform administrator has no
          staff row and no screen that would speak. */}
      {staff && (
        <SoundSettings
          staffId={staff.id}
          enabled={staff.sound_enabled ?? true}
          language={staff.sound_language ?? 'en'}
          volume={Number(staff.sound_volume ?? 1)}
        />
      )}

      {/* A per-device setting, which is why it sits down here with the
          sound switch rather than up with the password: it belongs to the
          tablet on the counter, not to the person signed into it. */}
      <section className="mt-10 rounded-2xl border border-ink-200 surface p-5">
        <h2 className="text-base font-semibold text-ink-900">Appearance</h2>
        <p className="mt-1 mb-3 text-sm text-ink-500">
          For this device. The guest menu always keeps the restaurant&rsquo;s own
          colours.
        </p>
        <AppearanceChoice />
      </section>

    </main>
  );
}

