import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LoginForm } from '../form';
import { getStaffIdentity, isPlatformAdmin } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * The platform administrator's own door.
 *
 * /login is written for staff — it says "Staff sign in", it asks for the
 * number your restaurant registered for you, and it sends you to the
 * dashboard for your role. The person who runs the platform is none of
 * those things: no restaurant, no role, no registered number. Sending them
 * through the staff door and hoping the redirect sorts it out is what made
 * signing in look broken in the first place.
 *
 * This is a signpost, not a lock. Anyone may open this page; it holds
 * nothing back and reveals nothing. The gate is on /admin itself, which
 * reads platform_admins under the caller's own privileges and sends
 * everybody else away — and underneath that, the database's own policies,
 * which are what actually keep the platform's data in.
 */
export default async function AdminLoginPage() {
  // Already signed in and already the platform: do not make them type it
  // again just because they reached for the door.
  if (await isPlatformAdmin()) redirect('/admin');

  // Signed in as somebody else. Say so plainly, because the alternative is
  // typing the right password into a form that then sends you to a waiter's
  // screen and tells you nothing.
  const staff = await getStaffIdentity();

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <h1 className="text-xl font-semibold tracking-tight text-ink-900">Platform sign in</h1>
      <p className="mt-1 text-sm text-ink-500">
        For the administrator of TableTap itself. Restaurant staff sign in{' '}
        <Link href="/login" className="underline underline-offset-4">here</Link>.
      </p>

      {staff && (
        <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          You are signed in as {staff.fullName}, who is {staff.role} at this restaurant — not the
          platform administrator. Sign out from{' '}
          <Link href="/account" className="underline underline-offset-4">your account</Link> first,
          then come back here.
        </p>
      )}

      <LoginForm next="/admin" />

      <Link
        href="/reset"
        className="mt-4 text-sm text-ink-500 underline underline-offset-4 transition-colors hover:text-ink-900"
      >
        Forgot your password?
      </Link>
    </main>
  );
}
