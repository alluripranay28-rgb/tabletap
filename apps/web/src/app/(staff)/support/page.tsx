import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getStaffIdentity } from '@/lib/auth';
import { SupportScreen } from './support';
import type { TicketRow } from './types';

export const dynamic = 'force-dynamic';

/**
 * Support (requirement 68), the restaurant's side.
 *
 * Open to any signed-in staff member for reading, because the person who
 * notices the printer has stopped is whoever is standing next to it. Raising
 * and answering a ticket is narrower — the policy limits writes on
 * `support_tickets` to an owner or manager — so the screen shows the form
 * only to them rather than offering a button the database will refuse.
 */
export default async function SupportPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');

  const supabase = await createClient();
  const { data } = await supabase
    .from('v_support_tickets')
    .select('*')
    .order('created_at', { ascending: false });

  return (
    <SupportScreen
      initialTickets={(data ?? []) as TicketRow[]}
      canRaise={identity.role === 'owner' || identity.role === 'manager'}
      asPlatform={false}
    />
  );
}
