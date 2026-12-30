import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Pos, type PosCategory, type PosItem, type PosTable } from './pos';

export const dynamic = 'force-dynamic';

/**
 * Taking an order at the table (modules 2 and 10).
 *
 * The guest app is not the only way an order is placed. A guest who does not
 * want to use their phone, a table of eight ordering together, a regular who
 * recites the order while the waiter stands there — all of those end with a
 * waiter typing. Until now the only screens that could create an order were
 * the guest's, so those orders were either written on paper and typed in
 * later or not recorded at all, and a bill assembled from paper is a bill
 * that argues with the kitchen.
 *
 * It goes through `place_order`, the same function the guest app calls.
 * There is no waiter-only ordering path: a waiter-placed order gets the same
 * idempotency, the same menu-derived prices, the same KOT, the same tracking
 * and the same audit row, and the only difference — `placed_by: 'waiter'`
 * and the recorded geofence bypass — is decided inside the database, not
 * here. Two code paths to the same table is how a POS and an app start
 * disagreeing about what was ordered.
 *
 * The whole menu is fetched once rather than per category. It is one
 * restaurant's menu, a few hundred rows at most, and a waiter standing at a
 * table cannot wait for a round trip each time they change category.
 */
export default async function WaiterOrderPage({ searchParams }: { searchParams: Promise<{ table?: string | string[] }> }) {
  const { table } = await searchParams;
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');

  // The same gate as the Service tab in the nav. There is no separate
  // "may place an order" permission: `place_order` admits any staff member
  // with access to the session, so a UI-only key here would suggest a
  // control that does not exist.
  if (!can(identity, 'order.mark_served')) redirect('/');

  const supabase = await createClient();

  const [categories, items, tables] = await Promise.all([
    supabase
      .from('menu_categories')
      .select('id, name, is_paused')
      .eq('is_active', true)
      .order('sort_order'),
    supabase
      .from('menu_items')
      .select(
        'id, category_id, name, short_description, image_url, base_price_paise, diet, ' +
          'is_available, is_bestseller, ' +
          'menu_item_variants(id, name, price_paise, is_default, is_available, sort_order), ' +
          'dish_images!menu_items_dish_image_id_fkey(image_url), ' +
          'menu_item_addon_groups(is_required, sort_order, ' +
          'addon_groups(id, name, min_select, max_select, is_active, ' +
          'addons(id, name, price_paise, is_available, sort_order)))',
      )
      .eq('is_active', true)
      .order('sort_order'),
    // Only this branch's floor, and only what a waiter needs to choose a
    // table: which are occupied, by how many, and for how long.
    supabase
      .from('v_floor_plan')
      .select(
        'table_id, label, zone, seats, session_id, session_status, guest_count, ' +
          'running_total_paise, occupied_minutes, waiter_id, waiter_name, ordering_disabled',
      )
      .order('label'),
  ]);

  return (
    <Pos
      categories={(categories.data ?? []) as PosCategory[]}
      items={(items.data ?? []) as unknown as PosItem[]}
      tables={(tables.data ?? []) as unknown as PosTable[]}
      staffId={identity.staffId}
      branchId={identity.branchId ?? ''}
      initialTableId={typeof table === 'string' ? table : undefined}
    />
  );
}
