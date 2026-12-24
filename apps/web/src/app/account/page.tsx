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
  const [{ data: staff }, { data: admin }, { data: release }] = await Promise.all([
    supabase.from('staff').select('id, full_name, role, sound_enabled, sound_language').eq('auth_user_id', data.user.id).maybeSingle(),
    supabase.from('platform_admins').select('full_name, admin_role').eq('auth_user_id', data.user.id).maybeSingle(),
    // Not gated on a permission or a role. A waiter needs the app more
    // than an owner does — they are the one carrying a phone round a
    // dining room with the screen off.
    supabase
      .from('v_current_app_release')
      .select('version_name, file_url, file_size_bytes, release_notes, published_at')
      .eq('platform', 'android')
      .maybeSingle(),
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

      <AndroidApp release={release} />
    </main>
  );
}

/**
 * The staff Android app.
 *
 * Here rather than in the restaurant's settings screen because that screen
 * is behind configuration permissions a waiter does not have, and the
 * waiter is exactly who this is for. Everybody reaches this page from their
 * own name in the header.
 *
 * The button is shown and disabled rather than hidden while no build has
 * been published. Hiding it would mean nobody knows the app is coming;
 * showing a dead button with a sentence explaining why is honest, and the
 * same page starts working the moment the platform uploads a file — no
 * release of this web app required.
 */
function AndroidApp({
  release,
}: {
  release: {
    version_name: string;
    file_url: string;
    file_size_bytes: number | null;
    release_notes: string | null;
    published_at: string | null;
  } | null;
}) {
  const megabytes = release?.file_size_bytes
    ? `${(Number(release.file_size_bytes) / 1_048_576).toFixed(1)} MB`
    : null;

  return (
    <section className="surface mt-10 rounded-2xl border border-ink-200 p-5">
      <h2 className="text-base font-semibold text-ink-900">Staff app for Android</h2>
      <p className="mt-1 text-sm leading-relaxed text-ink-500">
        {release
          ? 'Install it to keep getting new orders and service calls when your screen is off. The browser only notifies you while it is open.'
          : 'Not ready yet. When it is, this is where you will get it — it will notify you about new orders and service calls even when your screen is off, which the browser cannot do.'}
      </p>

      {release ? (
        <>
          <a
            href={release.file_url}
            download
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-ink-900 px-4 py-2.5 text-sm
                       font-medium text-white transition-colors hover:bg-ink-800"
          >
            Download the app
          </a>
          <p className="mt-2 text-xs text-ink-400">
            Version {release.version_name}
            {megabytes ? ` · ${megabytes}` : ''}
            {release.published_at ? ` · ${new Date(release.published_at).toLocaleDateString('en-IN')}` : ''}
          </p>
          {release.release_notes ? (
            <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-ink-500">
              {release.release_notes}
            </p>
          ) : null}
          <p className="mt-3 text-xs leading-relaxed text-ink-400">
            Your phone will ask you to allow installing from this source. That is normal for an app
            handed out directly rather than through the Play Store.
          </p>
        </>
      ) : (
        <button
          type="button"
          disabled
          className="mt-4 inline-flex cursor-not-allowed items-center gap-2 rounded-lg bg-ink-100
                     px-4 py-2.5 text-sm font-medium text-ink-400"
        >
          Download the app
        </button>
      )}
    </section>
  );
}
