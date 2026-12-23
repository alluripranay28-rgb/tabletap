-- =====================================================================
-- 0013_crm.sql
-- Customer records, consent, visit history, loyalty and coupons.
-- Modules: 34, 35, 36
-- =====================================================================

-- ---------------------------------------------------------------------
-- Customers. Per-restaurant by construction: there is no global customer
-- table, so one restaurant literally cannot read another's guests
-- (modules 36, 69). The same phone number at two restaurants is two rows.
-- ---------------------------------------------------------------------
create table customers (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,

  -- Everything here is optional: module 35 requires that a guest can order
  -- without identifying themselves at all.
  phone                   text check (phone is null or phone ~ '^\+?[0-9]{10,15}$'),
  name                    text,
  email                   text,
  birthday                date,
  anniversary             date,
  preferred_locale        text,

  -- Aggregates maintained by the visit trigger below.
  visit_count             integer not null default 0,
  total_spend_paise       bigint not null default 0,
  average_spend_paise     bigint not null default 0,
  first_visit_at          timestamptz,
  last_visit_at           timestamptz,
  favourite_item_id       uuid references menu_items(id) on delete set null,

  segment                 text,                      -- 'new','regular','vip','lapsed'
  tags                    text[] not null default '{}',
  internal_notes          text,

  -- Right to erasure (module 36). The row is anonymised in place rather than
  -- deleted, because invoices must keep referencing something.
  anonymised_at           timestamptz,
  deletion_requested_at   timestamptz,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, phone)
);
select app.attach_updated_at('customers');
create index customers_restaurant_idx on customers (restaurant_id);
create index customers_last_visit_idx on customers (restaurant_id, last_visit_at desc);
create index customers_name_trgm_idx on customers using gin (name gin_trgm_ops);

-- ---------------------------------------------------------------------
-- Consent (module 35). Append-only: a withdrawal is a new row, never an
-- update, so "when did they agree, and when did they change their mind?" is
-- always answerable. app.customer_has_consent() reads the latest row.
-- ---------------------------------------------------------------------
create table customer_consents (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  customer_id             uuid not null references customers(id) on delete cascade,

  kind                    app.consent_kind not null,
  is_granted              boolean not null,
  -- Where the guest made this choice, for accountability.
  source                  text not null check (source in
                            ('menu_checkbox','receipt_screen','waiter','manager_entry',
                             'whatsapp_optin','unsubscribe_link','whatsapp_stop','import')),
  channel                 text not null default 'whatsapp'
                            check (channel in ('whatsapp','sms','email','push')),
  session_id              uuid references dining_sessions(id) on delete set null,
  recorded_by             uuid references staff(id) on delete set null,
  evidence                jsonb not null default '{}'::jsonb,
  created_at              timestamptz not null default now()
);
create index customer_consents_lookup_idx
  on customer_consents (customer_id, kind, channel, created_at desc);

-- The authority on whether a message may be sent. Called immediately before
-- each send (module 35), not cached.
create or replace function app.customer_has_consent(
  p_customer_id uuid,
  p_kind        app.consent_kind,
  p_channel     text default 'whatsapp'
)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select coalesce(
    (select cc.is_granted
       from customer_consents cc
      where cc.customer_id = p_customer_id
        and cc.kind = p_kind
        and cc.channel = p_channel
      order by cc.created_at desc
      limit 1),
    false)                                           -- no record = no consent
  and not exists (
    select 1 from customers c
     where c.id = p_customer_id and c.anonymised_at is not null
  );
$$;

-- ---------------------------------------------------------------------
-- Visits. One row per settled dining session that was linked to a customer.
-- ---------------------------------------------------------------------
create table customer_visits (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  customer_id             uuid not null references customers(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete cascade,
  invoice_id              uuid references invoices(id) on delete set null,

  spend_paise             bigint not null default 0 check (spend_paise >= 0),
  items_count             integer not null default 0,
  guest_count             smallint,
  visited_at              timestamptz not null default now(),

  unique (customer_id, session_id)
);
create index customer_visits_customer_idx on customer_visits (customer_id, visited_at desc);

-- Keep the customer aggregates truthful without a nightly job.
create or replace function app.refresh_customer_aggregates()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_customer uuid := coalesce(new.customer_id, old.customer_id);
begin
  update customers c set
    visit_count       = agg.visits,
    total_spend_paise = agg.total,
    average_spend_paise = case when agg.visits > 0 then agg.total / agg.visits else 0 end,
    first_visit_at    = agg.first_at,
    last_visit_at     = agg.last_at
  from (
    select count(*) as visits,
           coalesce(sum(spend_paise), 0) as total,
           min(visited_at) as first_at,
           max(visited_at) as last_at
    from customer_visits where customer_id = v_customer
  ) agg
  where c.id = v_customer;
  return null;
end;
$$;

create trigger trg_customer_visits_aggregate
  after insert or update or delete on customer_visits
  for each row execute function app.refresh_customer_aggregates();

-- ---------------------------------------------------------------------
-- Loyalty (module 36)
-- ---------------------------------------------------------------------
create table loyalty_programs (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  name                    text not null,
  -- Points earned per 100 paise spent, in hundredths of a point.
  earn_rate_per_rupee_cp  integer not null default 100 check (earn_rate_per_rupee_cp > 0),
  -- Paise of discount per point when redeemed.
  redeem_value_paise      integer not null default 10 check (redeem_value_paise > 0),
  min_redeem_points       integer not null default 100 check (min_redeem_points > 0),
  points_expiry_days      integer check (points_expiry_days > 0),
  is_active               boolean not null default true,
  created_at              timestamptz not null default now()
);
create unique index loyalty_programs_one_active_idx
  on loyalty_programs (restaurant_id) where is_active;

create table loyalty_transactions (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  customer_id             uuid not null references customers(id) on delete cascade,
  program_id              uuid not null references loyalty_programs(id) on delete cascade,

  kind                    text not null check (kind in ('earn','redeem','expire','adjust','reverse')),
  points                  integer not null,           -- negative for redeem/expire
  invoice_id              uuid references invoices(id) on delete set null,
  reason                  text,
  performed_by            uuid references staff(id) on delete set null,
  expires_on              date,
  created_at              timestamptz not null default now(),

  constraint loyalty_points_sign check (
    (kind in ('earn','adjust','reverse') and points <> 0) or
    (kind in ('redeem','expire') and points < 0)
  )
);
create index loyalty_transactions_customer_idx
  on loyalty_transactions (customer_id, created_at desc);

create or replace function app.loyalty_balance(p_customer_id uuid)
returns integer
language sql stable security definer set search_path = public, app
as $$
  select coalesce(sum(points), 0)::integer
  from loyalty_transactions
  where customer_id = p_customer_id
    and (expires_on is null or expires_on >= current_date or points < 0);
$$;

-- ---------------------------------------------------------------------
-- Coupons (modules 34, 36, 39)
-- ---------------------------------------------------------------------
create table coupons (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  offer_id                uuid references offers(id) on delete set null,

  code                    text not null,
  -- NULL = open coupon anyone may use; set = issued to one guest.
  customer_id             uuid references customers(id) on delete cascade,
  campaign_id             uuid,                       -- FK added in 0014

  max_redemptions         integer not null default 1 check (max_redemptions > 0),
  redemption_count        integer not null default 0 check (redemption_count >= 0),
  valid_from              timestamptz,
  valid_until             timestamptz,
  is_active               boolean not null default true,

  created_at              timestamptz not null default now(),

  unique (restaurant_id, code),
  constraint coupons_not_over_redeemed check (redemption_count <= max_redemptions),
  constraint coupons_window_ordered check (valid_until is null or valid_from is null
                                           or valid_until > valid_from)
);
create index coupons_customer_idx on coupons (customer_id) where is_active;

create table coupon_redemptions (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  coupon_id               uuid not null references coupons(id) on delete cascade,
  customer_id             uuid references customers(id) on delete set null,
  invoice_id              uuid references invoices(id) on delete set null,
  session_id              uuid references dining_sessions(id) on delete set null,
  discount_paise          bigint not null check (discount_paise > 0),
  redeemed_at             timestamptz not null default now(),
  redeemed_by             uuid references staff(id) on delete set null,

  -- A coupon may not be redeemed twice against the same invoice.
  unique (coupon_id, invoice_id)
);
create index coupon_redemptions_coupon_idx on coupon_redemptions (coupon_id, redeemed_at desc);

-- Link a dining session to a customer record (modules 33, 36). Nullable on
-- dining_sessions so anonymous ordering stays the default path.
alter table dining_sessions
  add column customer_id uuid references customers(id) on delete set null;
create index dining_sessions_customer_idx on dining_sessions (customer_id)
  where customer_id is not null;
