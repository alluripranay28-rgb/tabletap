import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { AttendanceScreen } from './screen';

export const dynamic = 'force-dynamic';

/**
 * Attendance and performance over a period (module 48).
 *
 * Everything shown here has been recorded since module 11 shipped — every
 * on-duty toggle writes a staff_duty_sessions row. What was missing was a
 * period: v_staff_performance counts from the day someone was hired, which
 * answers no question anybody actually asks.
 */
export default async function AttendancePage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'staff.view_performance')) redirect('/');

  const supabase = await createClient();
  const { data: branches } = await supabase.from('branches').select('id, name').order('name');
  const all = branches ?? [];
  const branchId = identity.branchId ?? all[0]?.id ?? null;
  if (!branchId) return <main className="p-4 text-sm text-ink-600">No branch.</main>;

  return (
    <AttendanceScreen
      branchId={branchId}
      branchName={all.find((b) => b.id === branchId)?.name ?? 'this branch'}
      canCorrect={can(identity, 'staff.manage_duty')}
    />
  );
}
