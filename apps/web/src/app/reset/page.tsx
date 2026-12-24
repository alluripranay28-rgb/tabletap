import Link from 'next/link';
import { ResetRequestForm } from './form';

/**
 * Asking for a reset link.
 *
 * Two routes exist out of a forgotten password, because restaurant staff
 * are not office workers:
 *
 *   1. This page, for anyone whose email account they can actually open.
 *   2. The owner or manager resetting it for them, on the Staff screen.
 *      A waiter's registered address is often the owner's, or an account
 *      nobody has opened in a year. Making the self-service path the only
 *      path means a waiter at the start of a shift cannot work, and the
 *      shift does not wait.
 */
export default function ResetPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <h1 className="text-[22px] font-bold tracking-tight text-ink-900">Reset your password</h1>
      <p className="mt-1 text-sm text-ink-500">
        We will email you a link. It works once, and expires in an hour.
      </p>

      <ResetRequestForm />

      <p className="mt-6 text-sm text-ink-500">
        Cannot open that mailbox? Ask your owner or manager — they can set a new password for
        you from the Staff screen.
      </p>
      <Link href="/login" className="mt-4 text-sm text-ink-600 underline underline-offset-4">
        Back to sign in
      </Link>
    </main>
  );
}
