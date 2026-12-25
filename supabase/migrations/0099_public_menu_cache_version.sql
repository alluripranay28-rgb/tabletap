-- Public menu reads only. A revision changes transactionally with every
-- edit to the categories, items, variants or shared dish image library.
-- Operational data, QR validity and branding are never cached by this change.
create table app.public_menu_revision (
  restaurant_id uuid primary key,
  revision bigint not null default 0
);
create table app.public_dish_image_revision (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0
);
insert into app.public_dish_image_revision default values;
revoke all on app.public_menu_revision, app.public_dish_image_revision from public, anon, authenticated;

create function app.bump_public_menu_revision()
returns trigger language plpgsql security definer
set search_path = pg_catalog, app
as $$
begin
  if tg_op <> 'DELETE' then
    insert into app.public_menu_revision(restaurant_id, revision)
    values (new.restaurant_id, 1)
    on conflict (restaurant_id) do update
      set revision = public_menu_revision.revision + 1;
  end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.restaurant_id is distinct from new.restaurant_id) then
    insert into app.public_menu_revision(restaurant_id, revision)
    values (old.restaurant_id, 1)
    on conflict (restaurant_id) do update
      set revision = public_menu_revision.revision + 1;
  end if;
  return null;
end
$$;

create trigger menu_categories_public_revision after insert or update or delete on public.menu_categories
for each row execute function app.bump_public_menu_revision();
create trigger menu_items_public_revision after insert or update or delete on public.menu_items
for each row execute function app.bump_public_menu_revision();
create trigger menu_variants_public_revision after insert or update or delete on public.menu_item_variants
for each row execute function app.bump_public_menu_revision();

create function app.bump_public_dish_image_revision()
returns trigger language plpgsql security definer
set search_path = pg_catalog, app
as $$
begin
  update app.public_dish_image_revision set revision = revision + 1 where singleton;
  return null;
end
$$;
create trigger dish_images_public_revision after insert or update or delete or truncate on public.dish_images
for each statement execute function app.bump_public_dish_image_revision();

-- TRUNCATE doesn't fire row triggers. Invalidate every cached menu.
create trigger menu_categories_public_truncate after truncate on public.menu_categories
for each statement execute function app.bump_public_dish_image_revision();
create trigger menu_items_public_truncate after truncate on public.menu_items
for each statement execute function app.bump_public_dish_image_revision();
create trigger menu_variants_public_truncate after truncate on public.menu_item_variants
for each statement execute function app.bump_public_dish_image_revision();

create function public.public_menu_cache_version(p_restaurant_id uuid)
returns text language sql stable security definer
set search_path = pg_catalog, app
as $$
  select coalesce((select revision from app.public_menu_revision where restaurant_id = p_restaurant_id), 0)::text
    || ':' || (select revision::text from app.public_dish_image_revision where singleton);
$$;

revoke all on function app.bump_public_menu_revision(), app.bump_public_dish_image_revision() from public, anon, authenticated;
revoke all on function public.public_menu_cache_version(uuid) from public, anon, authenticated;
grant execute on function public.public_menu_cache_version(uuid) to service_role;
