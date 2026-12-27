import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { StaffDirectory } from './directory';
import type { DirectoryRow, PermissionRow } from './types';

export const dynamic = 'force-dynamic';

/**
 * Staff and role management (requirement 46).
 *
 * The screen renders from `v_staff_directory`, which resolves each person's
 * effective permissions by the same rule `app.staff_can()` uses. That is
 * deliberate: a screen that worked out authority for itself would be a second
 * copy of the rule, and the copy on screen is the one that would go stale.
 */
export default async function StaffPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'staff.manage')) redirect('/');

  const supabase = await createClient();
  const [directory, permissions, branches] = await Promise.all([
    supabase.from('v_staff_directory').select('*').order('is_active', { ascending: false }).order('full_name'),
    supabase.from('permissions').select('key, label, category, is_sensitive').order('category').order('key'),
    // For the hire form's branch picker. A waiter must be given one.
    supabase.from('branches').select('id, name').eq('is_active', true).order('name'),
  ]);

  return (
    <StaffDirectory
      initialRows={(directory.data ?? []) as DirectoryRow[]}
      catalogue={(permissions.data ?? []) as PermissionRow[]}
      selfStaffId={identity.staffId}
      isOwner={identity.role === 'owner'}
      myRole={identity.role}
      myPermissions={[...identity.permissions]}
      branches={(branches.data ?? []) as { id: string; name: string }[]}
    />
  );
}
