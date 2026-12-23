import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ROLE_HOME } from '@tabletap/shared';
import { getStaffIdentity } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Sends a signed-in staff member to their own dashboard; otherwise explains itself. */
export default async function HomePage() {
  const identity = await getStaffIdentity();
  if (identity) redirect(ROLE_HOME[identity.role]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight text-ink-900">TableTap</h1>
      <p className="mt-2 text-ink-600">
        Restaurant operations from the table to the kitchen to the till.
      </p>

      <div className="mt-8 space-y-3 text-sm text-ink-600">
        <p>
          <strong className="font-medium text-ink-800">Guests</strong> do not come here. They scan the QR
          code on their table, which opens <code className="rounded bg-ink-100 px-1 py-0.5 font-mono text-xs">/t/&lt;code&gt;</code> —
          no app to install and no account to create.
        </p>
        <p>
          <strong className="font-medium text-ink-800">Staff</strong> sign in and land on the dashboard for
          their role.
        </p>
      </div>

      <Link
        href="/login"
        className="mt-8 inline-flex w-fit rounded-lg bg-ink-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-ink-700"
      >
        Staff sign in
      </Link>
    </main>
  );
}
