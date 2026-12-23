-- =====================================================================
-- 0016_inventory.sql
-- Ingredients, suppliers, purchases, recipes, stock movements and wastage.
-- Modules: 50, 51 (partly)
-- =====================================================================

create table units_of_measure (
  code            text primary key,
  label           text not null,
  dimension       text not null check (dimension in ('mass','volume','count')),
  -- Conversion to the dimension's base unit (g, ml, each).
  to_base_factor  numeric(14,6) not null check (to_base_factor > 0)
);

insert into units_of_measure (code, label, dimension, to_base_factor) values
  ('g',   'Gram',       'mass',   1),
  ('kg',  'Kilogram',   'mass',   1000),
  ('ml',  'Millilitre', 'volume', 1),
  ('l',   'Litre',      'volume', 1000),
  ('each','Each',       'count',  1),
  ('dozen','Dozen',     'count',  12);

create table suppliers (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,

  name                text not null,
  contact_person      text,
  phone               text,
  email               text,
  address             text,
  gstin               text,
  payment_terms_days  integer check (payment_terms_days >= 0),
  is_active           boolean not null default true,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('suppliers');
create index suppliers_restaurant_idx on suppliers (restaurant_id) where is_active;

create table ingredients (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,

  name                text not null,
  sku                 text,
  category            text,
  unit_code           text not null references units_of_measure(code),

  -- Current stock in `unit_code`. Maintained solely by the stock_movements
  -- trigger, never written directly.
  stock_quantity      numeric(14,3) not null default 0,
  min_stock_quantity  numeric(14,3) not null default 0 check (min_stock_quantity >= 0),
  reorder_quantity    numeric(14,3) check (reorder_quantity > 0),

  -- Weighted average cost per base unit, in paise. Used for food costing.
  avg_cost_paise      bigint not null default 0 check (avg_cost_paise >= 0),
  last_purchase_paise bigint check (last_purchase_paise >= 0),

  default_supplier_id uuid references suppliers(id) on delete set null,
  is_active           boolean not null default true,
  low_stock_notified_at timestamptz,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (restaurant_id, branch_id, name)
);
select app.attach_updated_at('ingredients');
create index ingredients_low_stock_idx
  on ingredients (restaurant_id, branch_id)
  where is_active and stock_quantity <= min_stock_quantity;

-- ---------------------------------------------------------------------
-- Recipes: what one unit of a menu item (or variant) consumes.
-- ---------------------------------------------------------------------
create table recipes (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  item_id             uuid not null references menu_items(id) on delete cascade,
  variant_id          uuid references menu_item_variants(id) on delete cascade,
  yield_quantity      numeric(10,3) not null default 1 check (yield_quantity > 0),
  notes               text,
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('recipes');
-- One active recipe per item/variant combination.
create unique index recipes_item_variant_idx
  on recipes (item_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where is_active;

create table recipe_ingredients (
  id                  uuid primary key default gen_random_uuid(),
  recipe_id           uuid not null references recipes(id) on delete cascade,
  ingredient_id       uuid not null references ingredients(id) on delete restrict,
  quantity            numeric(14,4) not null check (quantity > 0),
  unit_code           text not null references units_of_measure(code),
  is_optional         boolean not null default false,
  unique (recipe_id, ingredient_id)
);

-- ---------------------------------------------------------------------
-- Purchases
-- ---------------------------------------------------------------------
create table purchases (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  supplier_id         uuid references suppliers(id) on delete set null,

  purchase_number     text not null,
  invoice_number      text,
  purchased_on        date not null default current_date,
  subtotal_paise      bigint not null default 0 check (subtotal_paise >= 0),
  tax_paise           bigint not null default 0 check (tax_paise >= 0),
  total_paise         bigint not null default 0 check (total_paise >= 0),
  amount_paid_paise   bigint not null default 0 check (amount_paid_paise >= 0),
  status              text not null default 'received'
                        check (status in ('draft','ordered','received','partially_received','cancelled')),
  notes               text,
  recorded_by         uuid references staff(id) on delete set null,
  created_at          timestamptz not null default now(),

  unique (restaurant_id, purchase_number)
);
create index purchases_branch_date_idx on purchases (branch_id, purchased_on desc);

create table purchase_items (
  id                  uuid primary key default gen_random_uuid(),
  purchase_id         uuid not null references purchases(id) on delete cascade,
  ingredient_id       uuid not null references ingredients(id) on delete restrict,
  quantity            numeric(14,3) not null check (quantity > 0),
  unit_code           text not null references units_of_measure(code),
  unit_cost_paise     bigint not null check (unit_cost_paise >= 0),
  total_paise         bigint not null generated always as
                        ((quantity * unit_cost_paise)::bigint) stored
);
create index purchase_items_purchase_idx on purchase_items (purchase_id);

-- ---------------------------------------------------------------------
-- Stock movements — the single source of truth for stock levels. Every
-- change to ingredients.stock_quantity goes through here, so the ledger and
-- the balance can never disagree.
-- ---------------------------------------------------------------------
create table stock_movements (
  id                  bigserial primary key,
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  ingredient_id       uuid not null references ingredients(id) on delete cascade,

  kind                text not null check (kind in
                        ('purchase','consumption','wastage','adjustment','return','opening','transfer')),
  -- Positive adds stock, negative removes it. In the ingredient's own unit.
  quantity_delta      numeric(14,4) not null check (quantity_delta <> 0),
  balance_after       numeric(14,3),
  unit_cost_paise     bigint check (unit_cost_paise >= 0),

  -- What caused it.
  order_item_id       uuid references order_items(id) on delete set null,
  purchase_item_id    uuid references purchase_items(id) on delete set null,
  reason              text,
  performed_by        uuid references staff(id) on delete set null,
  occurred_at         timestamptz not null default now()
);
create index stock_movements_ingredient_idx on stock_movements (ingredient_id, occurred_at desc);
create index stock_movements_branch_idx on stock_movements (branch_id, occurred_at desc);
-- An item's consumption is posted exactly once.
create unique index stock_movements_consumption_once_idx
  on stock_movements (order_item_id) where kind = 'consumption' and order_item_id is not null;

create or replace function app.apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare v_balance numeric(14,3);
begin
  update ingredients
     set stock_quantity = stock_quantity + new.quantity_delta
   where id = new.ingredient_id
  returning stock_quantity into v_balance;

  new.balance_after := v_balance;
  return new;
end;
$$;

create trigger trg_stock_movements_apply
  before insert on stock_movements
  for each row execute function app.apply_stock_movement();

-- Wastage (module 50), kept separate from stock_movements so it can carry
-- its own reporting dimensions.
create table wastage_records (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  ingredient_id       uuid references ingredients(id) on delete set null,
  order_item_id       uuid references order_items(id) on delete set null,

  kind                text not null check (kind in
                        ('spoilage','breakage','overcooked','order_cancelled','expired','spillage','other')),
  quantity            numeric(14,3),
  unit_code           text references units_of_measure(code),
  value_paise         bigint not null default 0 check (value_paise >= 0),
  reason              text not null,
  recorded_by         uuid references staff(id) on delete set null,
  occurred_at         timestamptz not null default now()
);
create index wastage_records_branch_idx on wastage_records (branch_id, occurred_at desc);

-- Deduct a served item's recipe from stock. Called by the serve/ready
-- transition when the restaurant has inventory enabled; idempotent thanks to
-- stock_movements_consumption_once_idx.
create or replace function app.consume_stock_for_order_item(p_order_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public, app
as $$
declare
  oi  record;
  rec record;
  ri  record;
begin
  select * into oi from order_items where id = p_order_item_id;
  if not found then return; end if;

  if not app.restaurant_has_feature(oi.restaurant_id, 'inventory') then
    return;
  end if;

  select r.* into rec
  from recipes r
  where r.item_id = oi.item_id
    and (r.variant_id is not distinct from oi.variant_id or r.variant_id is null)
    and r.is_active
  order by (r.variant_id is not null) desc      -- prefer the variant-specific recipe
  limit 1;

  if not found then return; end if;

  for ri in
    select ri.ingredient_id, ri.quantity, ri.unit_code, i.unit_code as stock_unit,
           um_r.to_base_factor as recipe_factor, um_s.to_base_factor as stock_factor
    from recipe_ingredients ri
    join ingredients i on i.id = ri.ingredient_id
    join units_of_measure um_r on um_r.code = ri.unit_code
    join units_of_measure um_s on um_s.code = i.unit_code
    where ri.recipe_id = rec.id and not ri.is_optional
  loop
    insert into stock_movements (restaurant_id, branch_id, ingredient_id, kind,
                                 quantity_delta, order_item_id, reason)
    values (oi.restaurant_id, oi.branch_id, ri.ingredient_id, 'consumption',
            -1 * (ri.quantity * oi.quantity / rec.yield_quantity)
                 * (ri.recipe_factor / ri.stock_factor),
            oi.id, 'recipe consumption')
    on conflict do nothing;
  end loop;
end;
$$;
