-- =====================================================================
-- 0008_orders.sql
-- Kitchen stations, orders, order items, item-level status lifecycle,
-- KOT tickets and cancellation records.
-- Modules: 6, 8, 9, 41, 43
-- =====================================================================

-- ---------------------------------------------------------------------
-- Kitchen stations (module 9). Tandoor, Chinese, Bakery, Bar...
-- ---------------------------------------------------------------------
create table kitchen_stations (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,

  name                text not null,
  code                text not null,
  description         text,
  -- Categories routed here when an item has no explicit station.
  category_ids        uuid[] not null default '{}',
  is_active           boolean not null default true,
  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),

  unique (branch_id, code)
);
create index kitchen_stations_branch_idx on kitchen_stations (branch_id) where is_active;

alter table menu_items
  add constraint menu_items_station_fkey
  foreign key (station_id) references kitchen_stations(id) on delete set null;

-- ---------------------------------------------------------------------
-- Orders. One row per "place order" action, so an additional round of
-- ordering at the same table is a new order on the same session (module 6).
-- ---------------------------------------------------------------------
create table orders (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  table_id                uuid not null references restaurant_tables(id) on delete restrict,

  order_number            bigint not null,
  -- 1 for the first order of a session, 2+ for additional rounds. Lets the
  -- kitchen display flag "ADDITIONAL ORDER" without a count query.
  sequence_in_session     integer not null default 1 check (sequence_in_session >= 1),

  status                  app.order_status not null default 'pending',

  placed_by               text not null default 'customer'
                            check (placed_by in ('customer','waiter','manager')),
  placed_by_staff_id      uuid references staff(id) on delete set null,

  -- Duplicate-submission guard (module 6). The client mints this id once per
  -- cart and resends it on retry; the unique index below makes a double tap,
  -- a page refresh and a flaky network all collapse to one order.
  client_request_id       text not null,

  -- Geofence evidence captured at placement (module 4). Stored even when the
  -- order was allowed, so a dispute can be reviewed later.
  geo_latitude            double precision,
  geo_longitude           double precision,
  geo_accuracy_m          double precision,
  geo_distance_m          double precision,
  geo_verdict             text check (geo_verdict is null or geo_verdict in
                            ('inside_geofence','outside_geofence','geofence_disabled',
                             'location_unavailable','location_accuracy_too_low','staff_bypass')),

  special_instructions    text,
  is_priority             boolean not null default false,
  priority_reason         text,

  placed_at               timestamptz not null default now(),
  accepted_at             timestamptz,
  preparing_at            timestamptz,
  ready_at                timestamptz,
  served_at               timestamptz,
  cancelled_at            timestamptz,

  -- Promised preparation time, computed at placement from item prep_minutes
  -- plus the branch's current padding (module 43).
  promised_minutes        integer,

  -- Money snapshot for this order. Authoritative prices are re-read from the
  -- menu inside the place-order RPC; these columns are the result, never
  -- client input (module 6).
  subtotal_paise          bigint not null default 0 check (subtotal_paise >= 0),

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, order_number)
);
select app.attach_updated_at('orders');

create unique index orders_idempotency_idx on orders (session_id, client_request_id);
create index orders_session_idx on orders (session_id, sequence_in_session);
create index orders_kitchen_queue_idx
  on orders (branch_id, placed_at)
  where status in ('pending','accepted','preparing');
create index orders_branch_day_idx on orders (branch_id, placed_at desc);

-- ---------------------------------------------------------------------
-- Order items. Status lives at the item level because every customer-facing
-- promise in this spec is per-item: partial serving (module 8), item-level
-- ready (module 9), and the Request Bill gate (module 21).
-- ---------------------------------------------------------------------
create table order_items (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  order_id                uuid not null references orders(id) on delete cascade,

  item_id                 uuid not null references menu_items(id) on delete restrict,
  variant_id              uuid references menu_item_variants(id) on delete restrict,
  station_id              uuid references kitchen_stations(id) on delete set null,

  -- Name and price are snapshotted, not joined. A bill printed in March must
  -- still read correctly in September after the dish was renamed and repriced.
  item_name_snapshot      text not null,
  variant_name_snapshot   text,
  unit_price_paise        bigint not null check (unit_price_paise >= 0),
  addons_price_paise      bigint not null default 0 check (addons_price_paise >= 0),
  quantity                integer not null check (quantity > 0),
  line_total_paise        bigint not null generated always as
                            ((unit_price_paise + addons_price_paise) * quantity) stored,
  tax_rate_bp             integer not null default 0 check (tax_rate_bp between 0 and 5000),

  status                  app.order_item_status not null default 'pending',
  cooking_instructions    text,
  prep_minutes            integer not null default 15,

  -- Complimentary items stay fully visible to the kitchen, in order history
  -- and in consumption reports; only the money is zeroed (module 39).
  is_complimentary        boolean not null default false,
  complimentary_reason    text,
  complimentary_by        uuid references staff(id),

  accepted_at             timestamptz,
  preparing_at            timestamptz,
  ready_at                timestamptz,
  served_at               timestamptz,
  served_by               uuid references staff(id) on delete set null,
  cancelled_at            timestamptz,
  cancelled_by            uuid references staff(id) on delete set null,
  cancel_reason           text,
  -- True when the item was already in production when it was killed, so
  -- wastage reporting can separate it from a clean pre-prep cancellation.
  cancelled_after_prep    boolean not null default false,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint order_items_complimentary_reasoned check (
    not is_complimentary or complimentary_reason is not null
  ),
  constraint order_items_cancel_reasoned check (
    status <> 'cancelled' or cancel_reason is not null
  )
);
select app.attach_updated_at('order_items');

create index order_items_order_idx on order_items (order_id);
create index order_items_session_idx on order_items (session_id);
create index order_items_station_queue_idx
  on order_items (station_id, created_at)
  where status in ('pending','accepted','preparing');
create index order_items_ready_idx
  on order_items (branch_id, ready_at)
  where status = 'ready';
create index order_items_item_idx on order_items (item_id);

-- Chosen add-ons, snapshotted the same way.
create table order_item_addons (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  order_item_id           uuid not null references order_items(id) on delete cascade,
  addon_id                uuid references addons(id) on delete set null,
  addon_name_snapshot     text not null,
  price_paise             bigint not null default 0 check (price_paise >= 0),
  quantity                integer not null default 1 check (quantity > 0)
);
create index order_item_addons_item_idx on order_item_addons (order_item_id);

-- ---------------------------------------------------------------------
-- Status event log. Append-only: this is what module 7 replays to a client
-- that reconnects after a dropout, and what module 48 measures staff on.
-- ---------------------------------------------------------------------
create table order_item_events (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  order_item_id           uuid not null references order_items(id) on delete cascade,

  from_status             app.order_item_status,
  to_status               app.order_item_status not null,
  actor_staff_id          uuid references staff(id) on delete set null,
  actor_kind              text not null default 'staff'
                            check (actor_kind in ('customer','staff','system')),
  reason                  text,
  occurred_at             timestamptz not null default now()
);
create index order_item_events_item_idx on order_item_events (order_item_id, occurred_at);
create index order_item_events_session_idx on order_item_events (session_id, occurred_at);
-- Missed-event recovery (module 7) reads this range scan.
create index order_item_events_branch_recovery_idx on order_item_events (branch_id, id);

-- Record every item status change automatically, so no code path can move an
-- item without leaving a trace.
create or replace function app.log_order_item_event()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    insert into order_item_events (restaurant_id, branch_id, session_id, order_item_id,
                                   from_status, to_status, actor_kind)
    values (new.restaurant_id, new.branch_id, new.session_id, new.id,
            null, new.status, 'customer');
  elsif new.status is distinct from old.status then
    insert into order_item_events (restaurant_id, branch_id, session_id, order_item_id,
                                   from_status, to_status, actor_staff_id, actor_kind, reason)
    values (new.restaurant_id, new.branch_id, new.session_id, new.id,
            old.status, new.status,
            coalesce(new.served_by, new.cancelled_by, new.complimentary_by),
            'staff', new.cancel_reason);
  end if;
  return new;
end;
$$;

create trigger trg_order_items_event_log
  after insert or update on order_items
  for each row execute function app.log_order_item_event();

-- ---------------------------------------------------------------------
-- Kitchen Order Tickets (module 9). A KOT is the printable grouping of the
-- items one station must cook for one order.
-- ---------------------------------------------------------------------
create table kot_tickets (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  order_id                uuid not null references orders(id) on delete cascade,
  station_id              uuid references kitchen_stations(id) on delete set null,

  kot_number              bigint not null,
  kind                    text not null default 'new'
                            check (kind in ('new','additional','modification','cancellation')),
  table_label_snapshot    text not null,
  printed_at              timestamptz,
  print_job_id            uuid,                    -- FK added in 0015
  created_at              timestamptz not null default now(),

  unique (restaurant_id, kot_number)
);
create index kot_tickets_order_idx on kot_tickets (order_id);

create table kot_ticket_items (
  kot_id                  uuid not null references kot_tickets(id) on delete cascade,
  order_item_id           uuid not null references order_items(id) on delete cascade,
  primary key (kot_id, order_item_id)
);

-- ---------------------------------------------------------------------
-- Cancellation and modification records (module 41). Separate from the
-- order_items columns because a single manager action can touch several
-- items and needs one reviewable record with a wastage valuation.
-- ---------------------------------------------------------------------
create table order_modifications (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  order_id                uuid references orders(id) on delete set null,

  action                  text not null check (action in
                            ('cancel_order','cancel_item','change_quantity','replace_item',
                             'add_item','mark_complimentary')),
  requested_by            text not null default 'manager'
                            check (requested_by in ('customer','waiter','kitchen','manager','cashier')),
  performed_by            uuid references staff(id),
  approval_request_id     uuid references approval_requests(id) on delete set null,

  affected_item_ids       uuid[] not null default '{}',
  before_value            jsonb,
  after_value             jsonb,

  reason                  text not null,
  -- Menu value of food already in production when it was cancelled.
  wastage_value_paise     bigint not null default 0 check (wastage_value_paise >= 0),
  after_prep_started      boolean not null default false,

  created_at              timestamptz not null default now()
);
create index order_modifications_session_idx on order_modifications (session_id, created_at desc);
create index order_modifications_branch_idx on order_modifications (branch_id, created_at desc);

-- ---------------------------------------------------------------------
-- Module 21's gate, in one place.
--
-- "Request Bill" unlocks only when the session has at least one item and
-- every non-cancelled item across every order in the bill group is served.
-- The UI reads this; the issue-invoice RPC asserts it again.
-- ---------------------------------------------------------------------
create or replace function app.session_billing_eligible(p_session_id uuid)
returns table (
  eligible          boolean,
  total_items       integer,
  served_items      integer,
  cancelled_items   integer,
  outstanding_items integer
)
language sql
stable
security definer
set search_path = public, app
as $$
  with scope as (select app.sessions_in_bill_group(p_session_id) as sid),
  counted as (
    select
      count(*) filter (where oi.status <> 'cancelled')                      as total_items,
      count(*) filter (where oi.status = 'served')                          as served_items,
      count(*) filter (where oi.status = 'cancelled')                       as cancelled_items,
      count(*) filter (where oi.status not in ('served','cancelled'))       as outstanding_items
    from order_items oi
    where oi.session_id in (select sid from scope)
  )
  select
    (total_items > 0 and outstanding_items = 0),
    total_items::integer,
    served_items::integer,
    cancelled_items::integer,
    outstanding_items::integer
  from counted;
$$;

comment on function app.session_billing_eligible is
  'Module 21 billing gate. Returns the counts as well as the verdict so the
   customer screen can say "2 of 7 items still to be served" instead of a
   bare disabled button.';
