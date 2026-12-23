import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { MenuEditor } from './editor';
import type { Category, Item, Variant } from './types';

export const dynamic = 'force-dynamic';

/**
 * The menu editor (requirement 5).
 *
 * Every write on this screen is a plain table write, not an RPC. That is not
 * a shortcut: the policies generated in 0020 already gate `menu_categories`,
 * `menu_items` and `menu_item_variants` on the `menu.manage` permission and
 * scope them to the branch, and nothing here needs more than one row changed
 * at a time. An RPC would only be re-stating the policy in a second place.
 *
 * The permission check below is for rendering. It decides what to draw, never
 * what is allowed — a staff member who reached this URL without the
 * permission would be refused by the database, not by this line.
 */
export default async function MenuPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'menu.manage')) redirect('/');

  const supabase = await createClient();

  const [categories, items, variants] = await Promise.all([
    supabase.from('menu_categories').select('*').order('sort_order').order('name'),
    supabase.from('menu_items').select('*').order('sort_order').order('name'),
    supabase.from('menu_item_variants').select('*').order('sort_order').order('name'),
  ]);

  return (
    <MenuEditor
      initialCategories={(categories.data ?? []) as Category[]}
      initialItems={(items.data ?? []) as Item[]}
      initialVariants={(variants.data ?? []) as Variant[]}
      restaurantId={identity.restaurantId}
      branchId={identity.branchId}
    />
  );
}
