import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { ReportsScreen } from './screen';

export const dynamic = 'force-dynamic';

/**
 * Business reports (module 66).
 *
 * `reports.view` is what keeps the day's takings off a waiter's screen —
 * not the database. invoices_staff_select in 0020 is tenant-scoped, because
 * a waiter needs the bill for the table they are serving, so any staff
 * member could sum the day's trade with a query. The gate is here, and the
 * permission keys for it have existed since 0004 with nothing checking them.
 *
 * `reports.financial` is the second, sensitive key: margins and profit,
 * which an owner may not want a manager reading. No role bundle carries it.
 */
export default async function ReportsPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'reports.view')) redirect('/');

  const supabase = await createClient();
  const { data: branches } = await supabase
    .from('branches')
    .select('id, name, timezone')
    .order('name');

  return (
    <ReportsScreen
      branches={(branches ?? []) as { id: string; name: string; timezone: string }[]}
      branchId={identity.branchId}
      canSeeFinancial={can(identity, 'reports.financial')}
    />
  );
}
