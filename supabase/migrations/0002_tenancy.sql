-- =====================================================================
-- 0002_tenancy.sql
-- The tenant root: platform admins, restaurants, branches, branding and
-- per-branch operational configuration (geofence, UPI, Google reviews).
-- Modules: 1, 4, 23, 28, 53, 54, 67, 69
-- =====================================================================

-- ---------------------------------------------------------------------
-- Super Admin (module 54). Separate from restaurant staff on purpose: a
-- platform admin is never a row in `staff`, so no RLS path can ever let a
-- restaurant escalate into platform scope by editing its own staff list.
-- ---------------------------------------------------------------------
create table platform_admins (
  id              uuid primary key default gen_random_uuid(),
  auth_user_id    uuid not null unique references auth.users(id) on delete cascade,
  full_name       text not null,
  email           text not null,
  -- 'super_admin' may do everything; 'support' is read-mostly + ticketing.
  admin_role      text not null default 'support'
                    check (admin_role in ('super_admin','support','billing')),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
select app.attach_updated_at('platform_admins');

-- ---------------------------------------------------------------------
-- Restaurants — the tenant boundary. Everything else in this schema hangs
-- off restaurant_id, and RLS keys off it.
-- ---------------------------------------------------------------------
create table restaurants (
  id                  uuid primary key default gen_random_uuid(),

  -- Identity
  name                text not null,
  legal_name          text,
  slug                text not null unique
                        check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$'),
  -- Optional white-label host (module 67), e.g. 'order.spicegarden.in'
  custom_domain       text unique,

  -- Contact / statutory
  owner_name          text,
  contact_phone       text,
  contact_email       text,
  gstin               text check (gstin is null or gstin ~ '^[0-9A-Z]{15}$'),
  fssai_licence_no    text,

  -- Branding (module 67). Applied to menu, invoices, QR codes, receipts.
  logo_url            text,
  banner_url          text,
  brand_primary       text default '#111827' check (brand_primary ~ '^#[0-9a-fA-F]{6}$'),
  brand_accent        text default '#f97316' check (brand_accent  ~ '^#[0-9a-fA-F]{6}$'),
  brand_font          text,
  menu_theme_key      text not null default 'classic',
  welcome_message     text,
  default_locale      text not null default 'en'
                        check (default_locale in ('en','hi','te','ta','kn','ml','mr','bn','gu')),

  -- Lifecycle (module 54: activate / suspend). Suspension is enforced in
  -- RLS so a suspended tenant cannot write, but existing dining sessions
  -- and pending settlements stay readable (module 59).
  is_active           boolean not null default true,
  suspended_at        timestamptz,
  suspension_reason   text,

  onboarding_state    jsonb not null default '{}'::jsonb,
  settings            jsonb not null default '{}'::jsonb,

  created_by_admin_id uuid references platform_admins(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('restaurants');

create index restaurants_active_idx on restaurants (is_active) where is_active;
create index restaurants_name_trgm_idx on restaurants using gin (name gin_trgm_ops);

-- ---------------------------------------------------------------------
-- Branches (module 53). A single-outlet restaurant still has exactly one
-- branch, so every downstream table can depend on branch_id without
-- special-casing. This is the most important shape decision in the schema:
-- it means multi-branch support costs nothing to add later.
-- ---------------------------------------------------------------------
create table branches (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,

  name                    text not null,
  code                    text not null,          -- short code used in QR payloads / invoice prefixes
  is_primary              boolean not null default false,
  is_active               boolean not null default true,

  -- Address
  address_line1           text,
  address_line2           text,
  city                    text,
  state                   text,
  postal_code             text,
  country                 text not null default 'IN',
  phone                   text,

  -- Geofence (module 4). NULL latitude disables the check, which is an
  -- explicit owner decision, not a default: see app.branch_allows_ordering_from().
  latitude                double precision check (latitude  between -90  and 90),
  longitude               double precision check (longitude between -180 and 180),
  geofence_radius_m       integer not null default 120 check (geofence_radius_m between 20 and 5000),
  geofence_enabled        boolean not null default true,
  -- A phone reporting ±500m accuracy inside a 120m fence tells us nothing.
  -- Readings worse than this are rejected rather than trusted.
  geofence_max_accuracy_m integer not null default 100 check (geofence_max_accuracy_m between 10 and 2000),

  -- Taxes (modules 22, 66)
  gstin                   text check (gstin is null or gstin ~ '^[0-9A-Z]{15}$'),
  prices_include_tax      boolean not null default true,
  default_tax_rate_bp     integer not null default 500 check (default_tax_rate_bp between 0 and 5000),
  service_charge_bp       integer not null default 0 check (service_charge_bp between 0 and 2000),
  service_charge_enabled  boolean not null default false,
  -- Rounding of the final payable amount, in paise. 100 = round to rupee.
  bill_rounding_paise     integer not null default 100 check (bill_rounding_paise in (1, 5, 10, 25, 50, 100)),

  -- Google reviews (module 28)
  google_review_url       text,
  google_review_enabled   boolean not null default false,

  -- Operating hours as [{day:0-6, open:'09:00', close:'23:00'}]
  operating_hours         jsonb not null default '[]'::jsonb,
  timezone                text not null default 'Asia/Kolkata',

  -- Emergency controls (module 43)
  ordering_paused         boolean not null default false,
  ordering_paused_reason  text,
  ordering_paused_at      timestamptz,
  ordering_paused_by      uuid,                   -- staff.id; FK added in 0004
  customer_announcement   text,
  prep_time_padding_min   integer not null default 0 check (prep_time_padding_min between 0 and 120),

  settings                jsonb not null default '{}'::jsonb,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, code)
);
select app.attach_updated_at('branches');

create index branches_restaurant_idx on branches (restaurant_id) where is_active;
-- At most one primary branch per restaurant.
create unique index branches_one_primary_idx
  on branches (restaurant_id) where is_primary;

-- ---------------------------------------------------------------------
-- UPI configuration (module 23). Per branch, so a chain can route each
-- outlet's collections to its own account. Customer money never touches
-- the platform: these credentials are only ever used to *build a QR
-- payload*, never to move funds.
-- ---------------------------------------------------------------------
create table upi_configs (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,

  upi_vpa             text not null
                        check (upi_vpa ~ '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$'),
  payee_name          text not null,
  -- Shown on the customer's UPI app; some PSPs truncate beyond 35 chars.
  merchant_code       text,

  upi_enabled         boolean not null default true,
  cash_enabled        boolean not null default true,

  is_current          boolean not null default true,
  -- Previous rows are retained, never updated in place: module 23 asks for
  -- "payment configuration history" and a dispute six months from now needs
  -- to know which VPA was live at the time.
  replaced_at         timestamptz,
  created_by          uuid,                       -- staff.id; FK added in 0004
  created_at          timestamptz not null default now()
);

create unique index upi_configs_current_idx
  on upi_configs (branch_id) where is_current;
create index upi_configs_branch_idx on upi_configs (branch_id, created_at desc);

-- ---------------------------------------------------------------------
-- Geofence decision helper (module 4). Returns the full verdict so the
-- caller can log exactly why an order was allowed or blocked.
-- ---------------------------------------------------------------------
create or replace function app.branch_allows_ordering_from(
  p_branch_id uuid,
  p_lat       double precision,
  p_lon       double precision,
  p_accuracy  double precision default null
)
returns table (
  allowed          boolean,
  reason           text,
  distance_m       double precision,
  radius_m         integer
)
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  b record;
  v_distance double precision;
begin
  select geofence_enabled, latitude, longitude, geofence_radius_m, geofence_max_accuracy_m
    into b
  from branches where id = p_branch_id;

  if not found then
    return query select false, 'unknown_branch', null::double precision, null::integer;
    return;
  end if;

  if not b.geofence_enabled or b.latitude is null or b.longitude is null then
    return query select true, 'geofence_disabled', null::double precision, b.geofence_radius_m;
    return;
  end if;

  if p_lat is null or p_lon is null then
    return query select false, 'location_unavailable', null::double precision, b.geofence_radius_m;
    return;
  end if;

  if p_accuracy is not null and p_accuracy > b.geofence_max_accuracy_m then
    return query select false, 'location_accuracy_too_low', null::double precision, b.geofence_radius_m;
    return;
  end if;

  v_distance := app.distance_metres(b.latitude, b.longitude, p_lat, p_lon);

  return query
    select v_distance <= b.geofence_radius_m,
           case when v_distance <= b.geofence_radius_m then 'inside_geofence' else 'outside_geofence' end,
           v_distance,
           b.geofence_radius_m;
end;
$$;

comment on function app.branch_allows_ordering_from is
  'Server-side geofence verdict for module 4. Client-supplied coordinates are
   untrusted input: this function is advisory hardening against casual fake
   orders, not proof of presence. It cannot defeat a spoofed GPS provider.';
