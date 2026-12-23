import { createClient } from '@/lib/supabase/server';
import { getStaffIdentity } from '@/lib/auth';
import { KitchenBoard } from './board';

export const dynamic = 'force-dynamic';

/**
 * Kitchen Display System (module 9).
 *
 * The initial queue is fetched on the server so the screen is populated
 * before JavaScript runs — a kitchen tablet on restaurant wifi should not
 * show a spinner. The client component then takes over for live updates.
 */
export default async function KitchenPage() {
  const identity = await getStaffIdentity();
  const supabase = await createClient();

  const { data: queue } = await supabase
    .from('v_kitchen_queue')
    .select('*')
    .order('is_priority', { ascending: false })
    .order('placed_at', { ascending: true });

  const { data: stations } = await supabase
    .from('kitchen_stations')
    .select('id, name')
    .eq('is_active', true)
    .order('sort_order');

  return (
    <KitchenBoard
      initialQueue={queue ?? []}
      stations={stations ?? []}
      branchId={identity?.branchId ?? ''}
      soundEnabled={identity?.soundEnabled ?? false}
      soundLanguage={identity?.soundLanguage ?? 'en'}
    />
  );
}
