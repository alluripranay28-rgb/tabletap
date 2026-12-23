import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Diary } from './diary';
import { Waitlist, type WaitRow } from './waitlist';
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
  const [diary, tables, waiting, branches] = await Promise.all([
    supabase.from('v_reservation_diary').select('*').order('reserved_for'),
    supabase.from('restaurant_tables').select('id, label, seats').eq('is_active', true).order('label'),
    // The queue at the door. Only the live part of it: somebody seated an
    // hour ago is history, and history belongs in the reports.
    supabase
      .from('waitlist_entries')
      .select('id, guest_name, guest_phone, guest_count, quoted_wait_minutes, status, position, joined_at, notified_at, notes')
      .in('status', ['waiting', 'notified'])
      .order('position'),
    // An owner has no branch of their own — they span all of them — so the
    // form has to ask which door the party is standing at. A manager has one
    // and is never asked.
    supabase.from('branches').select('id, name').eq('is_active', true).order('name'),
  ]);

  return (
    <>
      <Diary
        initialRows={(diary.data ?? []) as DiaryRow[]}
      tables={(tables.data ?? []) as TableOption[]}
      branchId={identity.branchId}
      />
      <Waitlist
        initialRows={(waiting.data ?? []) as WaitRow[]}
        tables={(tables.data ?? []) as TableOption[]}
        branchId={identity.branchId}
        branches={(branches.data ?? []) as { id: string; name: string }[]}
      />
    </>
  );
}
