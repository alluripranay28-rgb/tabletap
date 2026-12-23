-- =====================================================================
-- 0005_menu.sql
-- Digital menu: categories, items, variants, add-ons, combos, offers,
-- day-part scheduling and themes.
-- Modules: 5, 6, 43, 67
-- =====================================================================

-- ---------------------------------------------------------------------
-- Menu themes (module 5 requires at least five). Platform-provided rows
-- plus restaurant-authored ones, which is why restaurant_id is nullable.
-- ---------------------------------------------------------------------
create table menu_themes (
  key             text primary key,
  restaurant_id   uuid references restaurants(id) on delete cascade,
  name            text not null,
  description     text,
  preview_url     text,
  -- Design tokens the customer web app consumes directly.
  tokens          jsonb not null default '{}'::jsonb,
  requires_feature text references feature_flags(key),
  is_active       boolean not null default true,
  sort_order      integer not null default 100,
  created_at      timestamptz not null default now()
);

insert into menu_themes (key, name, description, sort_order) values
  ('classic',   'Classic',   'Clean white cards, photo-forward, high legibility',        10),
  ('midnight',  'Midnight',  'Dark theme for dimly lit dining rooms',                    20),
  ('bistro',    'Bistro',    'Warm serif typography, compact list layout, no photos',    30),
  ('street',    'Street',    'Bold colour blocks for cafés and fast-food counters',      40),
  ('fineline',  'Fine Line', 'Minimal editorial layout for fine dining',                 50),
  ('thali',     'Thali',     'Dense category grid suited to large Indian menus',         60);

-- ---------------------------------------------------------------------
-- Categories. Scoped to a branch so a chain can run different sections per
-- outlet; branch_id NULL means "shared across all branches".
-- ---------------------------------------------------------------------
create table menu_categories (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,

  name                text not null,
  description         text,
  image_url           text,
  sort_order          integer not null default 100,

  is_active           boolean not null default true,
  -- Manager emergency control (module 43): pause a whole section.
  is_paused           boolean not null default false,
  paused_reason       text,

  -- Day-part scheduling (module 5). NULL window = always available.
  available_from      time,
  available_to        time,
  available_days      smallint[] not null default '{0,1,2,3,4,5,6}',

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint menu_categories_days_valid check (
    available_days <@ array[0,1,2,3,4,5,6]::smallint[]
  )
);
select app.attach_updated_at('menu_categories');
create index menu_categories_lookup_idx
  on menu_categories (restaurant_id, branch_id, sort_order) where is_active;

-- ---------------------------------------------------------------------
-- Menu items
-- ---------------------------------------------------------------------
create table menu_items (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,
  category_id         uuid not null references menu_categories(id) on delete cascade,

  name                text not null,
  short_description   text,
  description         text,
  image_url           text,
  gallery_urls        text[] not null default '{}',

  -- Base price in paise. Variants may override it.
  base_price_paise    bigint not null check (base_price_paise >= 0),
  -- Strike-through price for offers (module 5).
  compare_at_paise    bigint check (compare_at_paise > 0),
  tax_rate_bp         integer check (tax_rate_bp between 0 and 5000),  -- NULL = branch default
  hsn_code            text,

  -- Dietary labelling (module 2 filters on this).
  diet                text not null default 'veg'
                        check (diet in ('veg','non_veg','egg','vegan','jain')),
  spice_level         smallint check (spice_level between 0 and 5),
  allergens           text[] not null default '{}',

  prep_minutes        integer not null default 15 check (prep_minutes between 0 and 240),
  -- Which kitchen station cooks this (module 9 routing). FK added in 0008.
  station_id          uuid,

  is_active           boolean not null default true,
  is_available        boolean not null default true,     -- sold out toggle (modules 5, 43)
  unavailable_reason  text,
  unavailable_until   timestamptz,

  is_recommended      boolean not null default false,
  is_bestseller       boolean not null default false,
  -- Maintained by reporting jobs, not by hand.
  popularity_score    numeric(8,3) not null default 0,

  -- Day-part scheduling, independent of the category's window.
  available_from      time,
  available_to        time,
  available_days      smallint[] not null default '{0,1,2,3,4,5,6}',

  -- Optional link to ingredient stock (module 50).
  track_inventory     boolean not null default false,

  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint menu_items_compare_price_higher check (
    compare_at_paise is null or compare_at_paise > base_price_paise
  )
);
select app.attach_updated_at('menu_items');

create index menu_items_category_idx on menu_items (category_id, sort_order) where is_active;
create index menu_items_branch_idx on menu_items (restaurant_id, branch_id) where is_active;
create index menu_items_search_idx on menu_items using gin (name gin_trgm_ops);
create index menu_items_available_idx
  on menu_items (restaurant_id, branch_id) where is_active and is_available;

-- Enforce the plan's menu item ceiling in the database, not just the UI
-- (module 60 explicitly requires backend enforcement).
create or replace function app.enforce_menu_item_limit()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_limit integer;
  v_count integer;
begin
  v_limit := app.restaurant_limit(new.restaurant_id, 'menu_items');
  if v_limit is null then
    return new;                       -- unlimited
  end if;
  select count(*) into v_count from menu_items
   where restaurant_id = new.restaurant_id and is_active;
  if v_count >= v_limit then
    raise exception 'menu item limit reached for this subscription plan (% items)', v_limit
      using errcode = 'check_violation', hint = 'plan_limit:menu_items';
  end if;
  return new;
end;
$$;

create trigger trg_menu_items_limit
  before insert on menu_items
  for each row execute function app.enforce_menu_item_limit();

-- ---------------------------------------------------------------------
-- Variants (Half / Full, 8" / 12", ...). Exactly one must be default.
-- ---------------------------------------------------------------------
create table menu_item_variants (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  item_id             uuid not null references menu_items(id) on delete cascade,

  name                text not null,
  -- Absolute price, not a delta: deltas make invoices harder to audit.
  price_paise         bigint not null check (price_paise >= 0),
  prep_minutes_delta  integer not null default 0,
  is_default          boolean not null default false,
  is_available        boolean not null default true,
  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),

  unique (item_id, name)
);
create unique index menu_item_variants_default_idx
  on menu_item_variants (item_id) where is_default;
create index menu_item_variants_item_idx on menu_item_variants (item_id, sort_order);

-- ---------------------------------------------------------------------
-- Add-on groups ("Choose a base", "Extra toppings") and their options.
-- ---------------------------------------------------------------------
create table addon_groups (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  name                text not null,
  description         text,
  min_select          integer not null default 0 check (min_select >= 0),
  max_select          integer check (max_select >= 1),
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  constraint addon_groups_bounds check (max_select is null or max_select >= min_select)
);

create table addons (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  group_id            uuid not null references addon_groups(id) on delete cascade,
  name                text not null,
  price_paise         bigint not null default 0 check (price_paise >= 0),
  diet                text not null default 'veg'
                        check (diet in ('veg','non_veg','egg','vegan','jain')),
  is_available        boolean not null default true,
  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),
  unique (group_id, name)
);

create table menu_item_addon_groups (
  item_id             uuid not null references menu_items(id) on delete cascade,
  group_id            uuid not null references addon_groups(id) on delete cascade,
  is_required         boolean not null default false,
  sort_order          integer not null default 100,
  primary key (item_id, group_id)
);

-- ---------------------------------------------------------------------
-- Combos (module 5). A combo is itself a menu_item so it can be ordered,
-- priced, taxed and printed through exactly the same code path; this table
-- only records what it contains.
-- ---------------------------------------------------------------------
create table combo_components (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  combo_item_id       uuid not null references menu_items(id) on delete cascade,
  component_item_id   uuid not null references menu_items(id) on delete restrict,
  variant_id          uuid references menu_item_variants(id) on delete set null,
  quantity            integer not null default 1 check (quantity > 0),
  is_swappable        boolean not null default false,
  sort_order          integer not null default 100,
  constraint combo_not_self check (combo_item_id <> component_item_id)
);
create index combo_components_combo_idx on combo_components (combo_item_id);

-- ---------------------------------------------------------------------
-- Offers (module 5). Deliberately simple: percentage or flat, scoped to the
-- whole bill, a category, or specific items. Coupon-code offers live here
-- too and are redeemed through coupon_redemptions in 0013.
-- ---------------------------------------------------------------------
create table offers (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,

  name                text not null,
  description         text,
  code                text,                -- NULL = automatic offer, no code needed
  discount_kind       text not null check (discount_kind in ('percent','flat')),
  percent_bp          integer check (percent_bp between 1 and 10000),
  flat_paise          bigint check (flat_paise > 0),
  max_discount_paise  bigint check (max_discount_paise > 0),
  min_order_paise     bigint not null default 0 check (min_order_paise >= 0),

  applies_to          text not null default 'bill'
                        check (applies_to in ('bill','category','items')),
  target_category_ids uuid[] not null default '{}',
  target_item_ids     uuid[] not null default '{}',

  starts_at           timestamptz,
  ends_at             timestamptz,
  active_days         smallint[] not null default '{0,1,2,3,4,5,6}',
  active_from         time,
  active_to           time,

  usage_limit_total   integer check (usage_limit_total > 0),
  usage_limit_per_customer integer check (usage_limit_per_customer > 0),
  usage_count         integer not null default 0,

  is_active           boolean not null default true,
  created_by          uuid references staff(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint offers_kind_matches_value check (
    (discount_kind = 'percent' and percent_bp is not null and flat_paise is null) or
    (discount_kind = 'flat'    and flat_paise is not null and percent_bp is null)
  ),
  constraint offers_window_ordered check (ends_at is null or starts_at is null or ends_at > starts_at)
);
select app.attach_updated_at('offers');
create unique index offers_code_idx
  on offers (restaurant_id, upper(code)) where code is not null and is_active;

-- ---------------------------------------------------------------------
-- Is this item orderable right now? Used by the menu read path and asserted
-- again inside the place-order RPC, because a cart can sit open for an hour.
-- ---------------------------------------------------------------------
create or replace function app.item_orderable_now(p_item_id uuid, p_at timestamptz default now())
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select
    i.is_active
    and i.is_available
    and (i.unavailable_until is null or i.unavailable_until <= p_at)
    and c.is_active
    and not c.is_paused
    and not b.ordering_paused
    and extract(dow from (p_at at time zone b.timezone))::smallint = any (i.available_days)
    and extract(dow from (p_at at time zone b.timezone))::smallint = any (c.available_days)
    and (i.available_from is null or (p_at at time zone b.timezone)::time >= i.available_from)
    and (i.available_to   is null or (p_at at time zone b.timezone)::time <= i.available_to)
    and (c.available_from is null or (p_at at time zone b.timezone)::time >= c.available_from)
    and (c.available_to   is null or (p_at at time zone b.timezone)::time <= c.available_to)
  from menu_items i
  join menu_categories c on c.id = i.category_id
  join branches b on b.id = coalesce(i.branch_id, c.branch_id,
                                     (select id from branches where restaurant_id = i.restaurant_id and is_primary))
  where i.id = p_item_id;
$$;
