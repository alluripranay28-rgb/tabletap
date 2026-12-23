import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Diary } from './diary';
import type { DiaryRow, TableOption } from './types';

export const dynamic = 'force-dynamic';

/**
 * The reservation diary (requirement 17).
 *
 * Today and tomorrow only. A booking three weeks out is a different screen's
 * problem — this one is for the person standing at the door now.
 */
export default async function DiaryPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'table.reserve')) redirect('/');

  const supabase = await createClient();
  const [diary, tables] = await Promise.all([
    supabase.from('v_reservation_diary').select('*').order('reserved_for'),
    supabase.from('restaurant_tables').select('id, label, seats').eq('is_active', true).order('label'),
  ]);

  return (
    <Diary
      initialRows={(diary.data ?? []) as DiaryRow[]}
      tables={(tables.data ?? []) as TableOption[]}
      branchId={identity.branchId}
    />
  );
}
