import { redirect } from 'next/navigation';
import { ROLE_HOME } from '@tabletap/shared';
import { getStaffIdentity, isPlatformAdmin } from '@/lib/auth';
import Link from 'next/link';
import { LoginForm } from './form';
import { safeLoginRedirect } from '@/lib/safe-login-redirect';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const { next, reason } = await searchParams;
  if (reason !== 'no_staff_record') {
    const identity = await getStaffIdentity();
    if (identity) redirect(ROLE_HOME[identity.role]);
    if (await isPlatformAdmin()) redirect('/admin');
  }


  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <h1 className="text-[22px] font-bold tracking-tight text-ink-900">Staff sign in</h1>
      <p className="mt-1 text-sm text-ink-500">
        Use the phone number or email your restaurant registered for you.
      </p>

      {reason === 'no_staff_record' && (
        <p className="mt-4 rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn ring-1 ring-warn-soft">
          This account is not linked to any restaurant yet. Ask your owner or manager to finish setting it up.
        </p>
      )}

      <LoginForm next={safeLoginRedirect(next)} />

      <Link
        href="/reset"
        className="mt-4 text-sm text-ink-500 underline underline-offset-4 transition-colors hover:text-ink-900"
      >
        Forgot your password?
      </Link>
    </main>
  );
}
