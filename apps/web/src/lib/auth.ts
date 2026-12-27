import 'server-only';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import type { Permission, StaffRole } from '@tabletap/shared';

export type StaffIdentity = {
  staffId: string;
  restaurantId: string;
  branchId: string | null;
  role: StaffRole;
  fullName: string;
  /** The address they sign in with; the account card shows it back to them. */
  email: string;
  isOnDuty: boolean;
  /** Whether this person's screens speak, and in which language (0047). */
  soundEnabled: boolean;
  soundLanguage: string;
  soundVolume: number;
  permissions: Set<Permission>;
  restaurantName: string;
  branchName: string | null;
  /**
   * The restaurant's own colours, so staff screens match the guest app, and
   * NULL when the owner has set none.
   *
   * Null rather than a stand-in colour, because the only consumer resolves
   * `brandPrimary || theme.action`: any default here, however sensible,
   * makes the left side always truthy and puts the theme's colour out of
   * reach. That is what happened — every staff screen rendered slate
   * #0f172a and no theme could change it, while the guest app beside it
   * used the theme. The absence has to survive the trip.
   */
  brandPrimary: string | null;
  brandAccent: string | null;
  /** The theme the owner chose, so staff see what guests see. */
  menuThemeKey: string | null;
};

/**
 * The signed-in staff member, or null.
 *
 * Cached per request so a layout and its pages do not each re-query. The
 * permission set here is for rendering only — the database checks every one
 * of them again with app.staff_can().
 */
export const getStaffIdentity = cache(async (): Promise<StaffIdentity | null> => {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  // `branches!staff_branch_id_fkey`, not `branches`.
  //
  // There are two foreign keys between these tables: staff.branch_id points
  // at a branch, and branches.ordering_paused_by points back at the staff
  // member who paused it (module 43). PostgREST will not guess which one an
  // embed means — it answers 300 with PGRST201 and embeds nothing.
  //
  // This cost an afternoon, because the failure did not look like itself:
  // the error was discarded, `staff` came back null, and every sign-in
  // redirected to /login?reason=no_staff_record. Nobody could sign in at
  // all, and the 192 tests all passed, because they speak SQL to the
  // database directly and never go through PostgREST, which is the only
  // layer that has this rule. Hence also the throw below: an unreadable
  // staff row and a malformed query are not the same thing, and the second
  // one should never again be able to impersonate the first.
  const { data: staff, error } = await supabase
    .from('staff')
    .select('id, restaurant_id, branch_id, role, full_name, is_on_duty, sound_enabled, sound_language, sound_volume, restaurants(name, brand_primary, brand_accent, menu_theme_key), branches!staff_branch_id_fkey(name)')
    .eq('auth_user_id', auth.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (error) {
    throw new Error(
      `staff lookup failed (${error.code ?? 'no code'}): ${error.message}`,
    );
  }
  if (!staff) return null;

  // Role defaults plus this person's overrides, resolved the same way
  // app.staff_can() resolves them.
  const [{ data: defaults }, { data: overrides }] = await Promise.all([
    supabase.from('role_default_permissions').select('permission_key').eq('role', staff.role),
    supabase.from('staff_permission_overrides').select('permission_key, is_granted').eq('staff_id', staff.id),
  ]);

  const permissions = new Set<Permission>(
    staff.role === 'owner' ? [] : (defaults ?? []).map((d) => d.permission_key as Permission),
  );
  for (const o of overrides ?? []) {
    if (o.is_granted) permissions.add(o.permission_key as Permission);
    else permissions.delete(o.permission_key as Permission);
  }

  const restaurant = staff.restaurants as unknown as
    | {
        name: string;
        brand_primary: string | null;
        brand_accent: string | null;
        menu_theme_key: string | null;
      }
    | null;
  const branch = staff.branches as unknown as { name: string } | null;

  return {
    staffId: staff.id,
    restaurantId: staff.restaurant_id,
    branchId: staff.branch_id,
    role: staff.role as StaffRole,
    fullName: staff.full_name,
    email: auth.user.email ?? '',
    soundEnabled: staff.sound_enabled ?? true,
    soundLanguage: staff.sound_language ?? 'en',
    soundVolume: Number(staff.sound_volume ?? 1),
    isOnDuty: staff.is_on_duty,
    permissions,
    restaurantName: restaurant?.name ?? '',
    branchName: branch?.name ?? null,
    brandPrimary: restaurant?.brand_primary ?? null,
    brandAccent: restaurant?.brand_accent ?? null,
    menuThemeKey: restaurant?.menu_theme_key ?? null,
  };
});

/** Owners hold everything, exactly as app.staff_can() decides it. */
/**
 * Whether the signed-in person runs the platform itself.
 *
 * A platform administrator is not staff anywhere: they have no row in
 * `staff`, no restaurant and no role, so getStaffIdentity returns null for
 * them and every screen that asks only that question concludes they are a
 * stranger. They are not — they are the one account that can see every
 * restaurant.
 *
 * Cached per request, like the staff identity, so a page that asks both
 * questions does not query twice.
 */
export const isPlatformAdmin = cache(async (): Promise<boolean> => {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return false;

  // Read under the caller's own privileges, as everything else here is:
  // platform_admins carries a policy that lets somebody read their own row
  // and nothing else, so a signed-in waiter asking this gets false from the
  // database rather than from a check in front of it.
  const { data } = await supabase
    .from('platform_admins')
    .select('id')
    .eq('auth_user_id', auth.user.id)
    .maybeSingle();

  return Boolean(data);
});

export function can(identity: StaffIdentity | null, permission: Permission): boolean {
  if (!identity) return false;
  if (identity.role === 'owner') return true;
  return identity.permissions.has(permission);
}
