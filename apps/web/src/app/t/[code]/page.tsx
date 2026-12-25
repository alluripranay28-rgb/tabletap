import { notFound } from 'next/navigation';
import { createServiceClient } from '@/lib/supabase/service';
import { createVersionedCache } from '@/lib/versioned-cache';
import { isOpenNow } from '@tabletap/shared';
import { GuestApp } from './guest-app';

export const dynamic = 'force-dynamic';

/**
 * The guest's whole world: /t/<public_code>.
 *
 * This is what the printed QR encodes, and the code never changes — menu
 * edits, price changes and rebranding all resolve through table_qr_codes at
 * scan time, so a sticker printed today still works years from now
 * (module 3).
 *
 * The menu and branding are fetched here, on the server, so the guest sees
 * the restaurant immediately rather than a spinner. That read uses the
 * service role because no principal exists yet — the guest has not been
 * issued a session token at this point — so it is scoped explicitly to the
 * restaurant the scanned code belongs to, and reads nothing else. Opening the
 * session and everything that follows runs under the guest's own scoped JWT.
 */
type RequestTypeRow = {
  id: string;
  key: string;
  label: string;
  label_translations: Record<string, string>;
  icon: string | null;
  branch_id: string | null;
  sort_order: number;
};

/**
 * A restaurant may define "Drinking water" once for the whole business and
 * again for one branch that words it differently. The branch's row is the
 * more specific answer, so it wins; order is otherwise preserved.
 */
function dedupeByKey(rows: RequestTypeRow[]): RequestTypeRow[] {
  const byKey = new Map<string, RequestTypeRow>();
  for (const row of rows) {
    const held = byKey.get(row.key);
    if (!held || (held.branch_id === null && row.branch_id !== null)) byKey.set(row.key, row);
  }
  return [...byKey.values()].sort((a, b) => a.sort_order - b.sort_order);
}

// Only public menu fields are reused. Keep the QR, active restaurant,
// branch flags, opening hours and table state on their original live reads.
async function queryMenu(service: ReturnType<typeof createServiceClient>, restaurantId: string, allowPartial = false) {
  const [categories, items] = await Promise.all([
      service
        .from('menu_categories')
        .select('id, name, name_translations, description, is_paused')
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .order('sort_order'),
      // The longest list on the page, and the one the guest waits for. Order
      // still happens on sort_order; PostgREST sorts on a column whether or
      // not it is returned, so it does not have to be carried to the phone.
      service
        .from('menu_items')
        .select(
          'id, category_id, name, name_translations, short_description, description_translations, image_url, base_price_paise, compare_at_paise, diet, is_available, is_bestseller, is_recommended, menu_item_variants(id, name, price_paise, is_default, is_available), dish_images!menu_items_dish_image_id_fkey(image_url)',
        )
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .order('sort_order')
  ]);
  if (!allowPartial && (categories.error || items.error)) throw new Error('Public menu read failed');
  return { categories: categories.data ?? [], items: items.data ?? [] };
}

const cachedMenu = createVersionedCache<Awaited<ReturnType<typeof queryMenu>>>();

async function readPublicMenu(service: ReturnType<typeof createServiceClient>, restaurantId: string) {
  const { data: version, error } = await service.rpc('public_menu_cache_version', {
    p_restaurant_id: restaurantId,
  });
  // A version lookup failure must never serve stale pricing/availability.
  try {
    if (error || typeof version !== 'string') return await queryMenu(service, restaurantId, true);
    return await cachedMenu(restaurantId, version, () => queryMenu(service, restaurantId));
  } catch {
    // No partial/stale result goes into the cache.
    return queryMenu(service, restaurantId, true);
  }
}

export default async function TablePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const service = createServiceClient();

  const { data: qr } = await service
    .from('table_qr_codes')
    .select('id, restaurant_id, branch_id, table_id, is_active, custom_caption')
    .eq('public_code', code)
    .eq('is_active', true)
    .maybeSingle();

  if (!qr) notFound();

  const [
    { data: restaurant },
    { data: branch },
    { data: table },
    { data: requestTypes },
    { categories, items },
  ] = await Promise.all([
      // Every column selected here crosses the wire twice — once from
      // Postgres, then again inside the RSC payload the phone downloads — so
      // these lists are the columns the guest screen actually renders and
      // nothing else. The branch's name is still fetched nowhere, and
      // banner_url was in that company until the welcome screen started
      // showing it; add a column back when something shows it.
      // menu_theme_key is here because it is now read: it drives the whole
      // palette through themeVars. It was briefly dropped as dead weight,
      // which it genuinely was while the themes were applied nowhere.
      service
        .from('restaurants')
        .select('id, name, tagline, logo_url, banner_url, brand_primary, brand_accent, menu_theme_key, welcome_message, default_locale, is_active, rating, rating_count')
        .eq('id', qr.restaurant_id)
        .single(),
      service
        .from('branches')
        .select(
          // The address, phone and hours are read by the welcome screen,
          // which is the first thing a scan opens. They sat unread in this
          // table since 0002 — operating_hours was never written by
          // anything until 0086 gave it a shape and a writer.
          'id, latitude, longitude, geofence_enabled, geofence_radius_m, geofence_max_accuracy_m, ordering_paused, ordering_paused_reason, customer_announcement, prices_include_tax, address_line1, address_line2, city, phone, operating_hours, timezone',
        )
        .eq('id', qr.branch_id)
        .single(),
      service.from('restaurant_tables').select('id, label, ordering_disabled').eq('id', qr.table_id).single(),
      // The buttons on the "call waiter" sheet. Branch-specific rows win over
      // restaurant-wide ones, which is why both are fetched and the branch's
      // key takes precedence below.
      service
        .from('service_request_types')
        .select('id, key, label, label_translations, icon, branch_id, sort_order')
        .eq('restaurant_id', qr.restaurant_id)
        .eq('is_active', true)
        .or(`branch_id.eq.${qr.branch_id},branch_id.is.null`)
        .order('sort_order'),
      readPublicMenu(service, qr.restaurant_id),
    ]);

  if (!restaurant?.is_active) notFound();

  return (
    <GuestApp
      publicCode={code}
      restaurant={restaurant}
      branch={branch!}
      table={table!}
      categories={categories ?? []}
      items={items ?? []}
      requestTypes={dedupeByKey(requestTypes ?? [])}
      /* Worked out here, where reading a clock during render is what a
         server component is for. The client re-checks it on a timer: a
         table that sat down at ten to closing should stop being able to
         order at closing, not at their next reload.

         Only when hours have actually been set. isOpenNow answers false
         for a branch with no rows, and a restaurant that has not filled
         in its hours yet means "we did not say", not "we are shut" —
         defaulting to shut would silently close every new restaurant on
         the platform the day it onboards. */
      closedAtLoad={
        branch!.operating_hours?.length
          ? !isOpenNow(branch!.operating_hours, branch!.timezone)
          : false
      }
    />
  );
}
