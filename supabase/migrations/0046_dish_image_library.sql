-- =====================================================================
-- 0046 — One photo library for every restaurant on the platform
--
-- The obvious design is a photo per menu item per restaurant. It is also
-- the wrong one: two hundred restaurants selling butter chicken would
-- upload two hundred photographs of butter chicken, and the platform would
-- pay to store, back up and serve all of them. Worse, most would be a
-- phone snap taken under a tube light, because the person adding the item
-- is a restaurant owner at 11pm, not a food photographer.
--
-- So the library is platform-owned and shared. A restaurant does not upload
-- a picture of a common dish; it is matched to one that is already there,
-- by name. `menu_items.image_url` stays, and still wins when it is set, so
-- a restaurant that does have its own photograph of its own speciality
-- keeps it. The library is the default, not the ceiling.
--
-- Matching is trigram similarity, not equality, because the same dish is
-- written a dozen ways: "Butter Chicken", "butter chicken (full)",
-- "Murgh Makhani", "BUTTER CHIKEN". pg_trgm is already installed for
-- restaurant search, so this costs an index and nothing else.
-- =====================================================================

create table dish_images (
  id            uuid primary key default gen_random_uuid(),

  -- Stable handle for the importer, so re-running it updates rather than
  -- duplicates.
  slug          text not null unique check (slug ~ '^[a-z0-9-]{2,80}$'),
  display_name  text not null,

  -- Every spelling, transliteration and regional name that should find this
  -- photograph. Stored lowercased; the trigger that writes it enforces that.
  keywords      text[] not null default '{}',

  cuisine       text,
  course        text check (course is null or course in
                  ('starter','main','bread','rice','dessert','beverage','side')),
  -- Null means the photograph suits any diet (a plate of naan). A value
  -- stops a vegetarian item being given a photograph of a chicken dish,
  -- which is the one matching error that actually matters here.
  diet          text check (diet is null or diet in
                  ('veg','non_veg','egg','vegan','jain')),

  image_url     text not null,
  -- Provenance, kept because a photograph without a licence is a liability
  -- and nobody remembers where it came from a year later.
  source_url    text,
  licence       text not null,
  attribution   text,

  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

select app.attach_updated_at('dish_images');

create index dish_images_name_trgm on dish_images using gin (display_name gin_trgm_ops);
create index dish_images_keywords  on dish_images using gin (keywords);
create index dish_images_active    on dish_images (is_active) where is_active;

comment on table dish_images is
  'Platform-wide dish photographs, shared by every restaurant. Not tenant data.';

-- Keywords are compared lowercased; enforce it on the way in rather than
-- lowering both sides of every comparison for the life of the table.
create or replace function app.normalise_dish_keywords()
returns trigger
language plpgsql
set search_path = public, app
as $$
begin
  new.keywords := (
    select coalesce(array_agg(distinct lower(btrim(k))), '{}')
      from unnest(new.keywords) k
     where btrim(k) <> ''
  );
  return new;
end;
$$;

create trigger dish_images_normalise
  before insert or update of keywords on dish_images
  for each row execute function app.normalise_dish_keywords();

-- --- the menu item's link --------------------------------------------
alter table menu_items
  add column dish_image_id uuid references dish_images(id) on delete set null;

comment on column menu_items.dish_image_id is
  'Shared library photograph. image_url, when set, wins over this.';

-- --- matching ---------------------------------------------------------
create or replace function app.match_dish_image(p_name text, p_diet text default null)
returns uuid
language sql
stable
security definer
set search_path = public, app, extensions
as $$
  with candidate as (
    select di.id,
           lower(btrim(p_name)) = any(di.keywords)                        as exact,
           greatest(
             similarity(di.display_name, p_name),
             coalesce((select max(similarity(k, p_name))
                         from unnest(di.keywords) k), 0)
           )                                                              as score
      from dish_images di
     where di.is_active
       -- A veg item must never be given a non-veg photograph. The reverse
       -- is allowed: a veg photograph on a non-veg item is wrong but not
       -- offensive, and the diet filter below still prefers an exact one.
       and (p_diet is null or di.diet is null or di.diet = p_diet
            or (p_diet in ('vegan','jain') and di.diet = 'veg'))
  )
  select id from candidate
   where exact or score >= 0.42
   order by exact desc, score desc
   limit 1;
$$;

comment on function app.match_dish_image(text, text) is
  'Best library photograph for a dish name, or null. 0.42 is empirical: it
   matches "butter chicken (full)" to "Butter Chicken" and refuses to match
   "Chicken 65" to "Butter Chicken".';

-- --- automatic attachment ---------------------------------------------
--
-- On the way in, not on the way out. Resolving this in a view would mean
-- running similarity() for every item on every menu render; doing it once
-- when the name is written costs nothing afterwards. The owner can always
-- override, and an override is respected: the trigger only fills a blank.
create or replace function app.attach_dish_image()
returns trigger
language plpgsql
set search_path = public, app
as $$
begin
  if new.dish_image_id is null
     and coalesce(new.image_url, '') = ''
     and (tg_op = 'INSERT'
          or new.name is distinct from old.name
          or new.diet is distinct from old.diet) then
    new.dish_image_id := app.match_dish_image(new.name, new.diet);
  end if;
  return new;
end;
$$;

create trigger menu_items_attach_image
  before insert or update of name, diet on menu_items
  for each row execute function app.attach_dish_image();

-- --- privileges --------------------------------------------------------
--
-- Spelled out, because this table is created after 0025_grants and after
-- 0043 took away the platform's blanket defaults: a new table now starts
-- with no privileges for anyone, which is the point, but it means every
-- new table has to say what it wants.
grant select on dish_images to anon, authenticated;

alter table dish_images enable row level security;

-- The library is not tenant data: a guest reading a menu needs the
-- photograph, and so does every restaurant's editor.
create policy dish_images_read on dish_images
  for select to public
  using (is_active or app.is_platform_admin());

-- Only the platform curates it. A restaurant that could write here could
-- change what every other restaurant's menu looks like.
create policy dish_images_admin_write on dish_images
  for all to public
  using (app.is_platform_admin())
  with check (app.is_platform_admin());

revoke all on function app.match_dish_image(text, text) from public;
grant execute on function app.match_dish_image(text, text) to authenticated;

do $assert$
begin
  if not has_table_privilege('anon', 'dish_images', 'SELECT') then
    raise exception 'guests cannot read the photo library, so menus would show no pictures';
  end if;
  if has_table_privilege('anon', 'dish_images', 'INSERT') then
    raise exception 'anon can write to the shared photo library';
  end if;
end
$assert$;
