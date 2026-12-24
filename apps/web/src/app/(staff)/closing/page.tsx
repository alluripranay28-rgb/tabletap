import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { ClosingScreen } from './screen';

export const dynamic = 'force-dynamic';

/**
 * The end of the day (module 49).
 *
 * Two permissions, deliberately different. ops.manage_shift opens and
 * closes a drawer and belongs to whoever is on the till — a cashier counts
 * their own shift. ops.daily_closing freezes the day's books and is in no
 * role bundle at all, so it is the owner's until they hand it out.
 */
export default async function ClosingPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'ops.manage_shift') && !can(identity, 'ops.daily_closing')) redirect('/');

  const supabase = await createClient();
  const { data: branches } = await supabase.from('branches').select('id, name').order('name');
  const all = branches ?? [];
  const branchId = identity.branchId ?? all[0]?.id ?? null;

  if (!branchId) {
    return <main className="p-4 text-sm text-ink-600">No branch to close.</main>;
  }

  return (
    <ClosingScreen
      branchId={branchId}
      branchName={all.find((b) => b.id === branchId)?.name ?? 'this branch'}
      canCloseDay={can(identity, 'ops.daily_closing')}
      canManageShift={can(identity, 'ops.manage_shift')}
    />
  );
}
