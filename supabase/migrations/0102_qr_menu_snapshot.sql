-- QR entry: one live metadata read on every scan, one consistent menu read
-- on a cache miss. Only the trusted server can call this RPC. It resolves
-- tenant/branch/table exclusively from the active QR, not caller-supplied
-- tenant identifiers. No new session, scan, or order writes are performed.
create function public.qr_menu_snapshot(
  p_public_code text, p_include_menu boolean default false
) returns jsonb
language sql stable security definer
set search_path = pg_catalog, public, app
as $$
  select jsonb_build_object(
    'restaurant', jsonb_build_object(
      'id', r.id, 'name', r.name, 'tagline', r.tagline,
      'logo_url', r.logo_url, 'banner_url', r.banner_url,
      'brand_primary', r.brand_primary, 'brand_accent', r.brand_accent,
      'menu_theme_key', r.menu_theme_key, 'welcome_message', r.welcome_message,
      'default_locale', r.default_locale, 'rating', r.rating, 'rating_count', r.rating_count
    ),
    'branch', jsonb_build_object(
      'id', b.id, 'latitude', b.latitude, 'longitude', b.longitude,
      'geofence_enabled', b.geofence_enabled, 'geofence_radius_m', b.geofence_radius_m,
      'geofence_max_accuracy_m', b.geofence_max_accuracy_m,
      'ordering_paused', b.ordering_paused, 'ordering_paused_reason', b.ordering_paused_reason,
      'customer_announcement', b.customer_announcement, 'prices_include_tax', b.prices_include_tax,
      'address_line1', b.address_line1, 'address_line2', b.address_line2,
      'city', b.city, 'phone', b.phone, 'operating_hours', b.operating_hours, 'timezone', b.timezone
    ),
    'table', jsonb_build_object('id', t.id, 'label', t.label, 'ordering_disabled', t.ordering_disabled),
    'requestTypes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'key', s.key, 'label', s.label,
        'label_translations', s.label_translations, 'icon', s.icon,
        'branch_id', s.branch_id, 'sort_order', s.sort_order
      ) order by s.sort_order, s.id)
      from public.service_request_types s
      where s.restaurant_id = r.id and s.is_active
        and (s.branch_id = b.id or s.branch_id is null)
    ), '[]'::jsonb),
    'menu_version', public.public_menu_cache_version(r.id),
    'menu', case when p_include_menu then jsonb_build_object(
      'categories', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', c.id, 'name', c.name, 'name_translations', c.name_translations,
          'description', c.description, 'is_paused', c.is_paused
        ) order by c.sort_order, c.id)
        from public.menu_categories c where c.restaurant_id = r.id and c.is_active
      ), '[]'::jsonb),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', i.id, 'category_id', i.category_id, 'name', i.name,
          'name_translations', i.name_translations, 'short_description', i.short_description,
          'description_translations', i.description_translations, 'image_url', i.image_url,
          'base_price_paise', i.base_price_paise, 'compare_at_paise', i.compare_at_paise,
          'diet', i.diet, 'is_available', i.is_available, 'is_bestseller', i.is_bestseller,
          'is_recommended', i.is_recommended,
          'menu_item_variants', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', v.id, 'name', v.name, 'price_paise', v.price_paise,
              'is_default', v.is_default, 'is_available', v.is_available
            ) order by v.sort_order, v.id)
            from public.menu_item_variants v
            where v.item_id = i.id and v.restaurant_id = r.id
          ), '[]'::jsonb),
          'dish_images', case when d.id is null then null
            else jsonb_build_object('image_url', d.image_url) end
        ) order by i.sort_order, i.id)
        from public.menu_items i
        left join public.dish_images d on d.id = i.dish_image_id
        where i.restaurant_id = r.id and i.is_active
      ), '[]'::jsonb)
    ) else null end
  )
  from public.table_qr_codes q
  join public.restaurants r on r.id = q.restaurant_id and r.is_active
  join public.branches b on b.id = q.branch_id and b.restaurant_id = r.id
  join public.restaurant_tables t on t.id = q.table_id
    and t.restaurant_id = r.id and t.branch_id = b.id
  where q.public_code = p_public_code and q.is_active;
$$;

revoke all on function public.qr_menu_snapshot(text, boolean) from public, anon, authenticated;
grant execute on function public.qr_menu_snapshot(text, boolean) to service_role;
