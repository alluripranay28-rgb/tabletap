-- =====================================================================
-- 0003_subscriptions.sql
-- Plan builder, per-restaurant custom plans, subscription lifecycle, SaaS
-- billing and backend-enforced feature gating.
-- Modules: 56, 57, 58, 59, 60
-- =====================================================================

-- ---------------------------------------------------------------------
-- The catalogue of features a plan can grant. Rows, not an enum, so Super
-- Admin can introduce a new premium feature without a migration (module 60).
-- ---------------------------------------------------------------------
create table feature_flags (
  key             text primary key
                    check (key ~ '^[a-z][a-z0-9_]{2,63}$'),
  label           text not null,
  description     text,
  category        text not null default 'general',
  -- Features every plan gets regardless of configuration. Ordering, kitchen
  -- and billing must never be gated: a lapsed subscription may not strand
  -- guests mid-meal (module 59).
  is_core         boolean not null default false,
  sort_order      integer not null default 100,
  created_at      timestamptz not null default now()
);

insert into feature_flags (key, label, category, is_core, sort_order) values
  ('qr_ordering',          'QR self-ordering',             'core',        true,  10),
  ('kitchen_display',      'Kitchen display system',       'core',        true,  20),
  ('waiter_dashboard',     'Waiter dashboard',             'core',        true,  30),
  ('billing',              'Billing and invoices',         'core',        true,  40),
  ('upi_payments',         'Dynamic UPI QR payments',      'core',        true,  50),
  ('cash_payments',        'Cash payment management',      'core',        true,  60),
  ('custom_qr_branding',   'Customised QR branding',       'branding',    false, 100),
  ('menu_themes',          'Premium menu themes',          'branding',    false, 110),
  ('white_label',          'White-label / custom domain',  'branding',    false, 120),
  ('voice_notifications',  'Custom voice notifications',   'operations',  false, 200),
  ('reservations',         'Table reservations',           'operations',  false, 210),
  ('table_merge_split',    'Table merging and split bills','operations',  false, 220),
  ('manager_dashboard',    'Advanced manager dashboard',   'operations',  false, 230),
  ('thermal_printing',     'Thermal printer integration',  'integrations',false, 300),
  ('universal_printing',   'Universal printer integration','integrations',false, 310),
  ('whatsapp_automation',  'WhatsApp automation',          'integrations',false, 320),
  ('whatsapp_marketing',   'WhatsApp promotional campaigns','integrations',false,330),
  ('google_reviews',       'Google reviews integration',   'integrations',false, 340),
  ('external_pos',         'External POS integration',     'integrations',false, 350),
  ('crm',                  'Customer relationship management','growth',   false, 400),
  ('loyalty',              'Loyalty and rewards',          'growth',      false, 410),
  ('advanced_analytics',   'Advanced analytics',           'insights',    false, 500),
  ('inventory',            'Inventory and stock management','insights',   false, 510),
  ('expense_tracking',     'Expense and profit management','insights',    false, 520),
  ('multi_branch',         'Multi-branch management',      'scale',       false, 600),
  ('android_app',          'Native Android staff app',     'scale',       false, 610);

-- ---------------------------------------------------------------------
-- Subscription plans (module 56). Prices in paise; NULL means "this billing
-- period is not offered on this plan".
-- ---------------------------------------------------------------------
create table plans (
  id                      uuid primary key default gen_random_uuid(),
  code                    text not null unique,
  name                    text not null,
  description             text,
  tagline                 text,

  price_monthly_paise     bigint check (price_monthly_paise    >= 0),
  price_quarterly_paise   bigint check (price_quarterly_paise  >= 0),
  price_half_yearly_paise bigint check (price_half_yearly_paise>= 0),
  price_annual_paise      bigint check (price_annual_paise     >= 0),
  price_lifetime_paise    bigint check (price_lifetime_paise   >= 0),
  setup_fee_paise         bigint not null default 0 check (setup_fee_paise >= 0),
  gst_rate_bp             integer not null default 1800 check (gst_rate_bp between 0 and 5000),

  trial_days              integer not null default 0 check (trial_days between 0 and 365),

  -- Usage limits. NULL = unlimited. Enforced in app.check_plan_limit().
  max_branches            integer check (max_branches     > 0),
  max_tables              integer check (max_tables       > 0),
  max_staff               integer check (max_staff        > 0),
  max_menu_items          integer check (max_menu_items   > 0),
  max_orders_per_month    integer check (max_orders_per_month > 0),

  visibility              text not null default 'public'
                            check (visibility in ('public','private','enterprise')),
  is_active               boolean not null default true,
  archived_at             timestamptz,
  sort_order              integer not null default 100,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  -- A plan must be purchasable on at least one cadence, or be complimentary.
  constraint plans_has_a_price check (
    coalesce(price_monthly_paise, price_quarterly_paise, price_half_yearly_paise,
             price_annual_paise, price_lifetime_paise) is not null
    or visibility = 'enterprise'
  )
);
select app.attach_updated_at('plans');

-- Which features a plan grants.
create table plan_features (
  plan_id         uuid not null references plans(id) on delete cascade,
  feature_key     text not null references feature_flags(key) on delete cascade,
  is_enabled      boolean not null default true,
  -- Optional per-feature quota, e.g. whatsapp_messages_per_month.
  quota           integer check (quota >= 0),
  primary key (plan_id, feature_key)
);

-- ---------------------------------------------------------------------
-- Subscriptions. One active row per restaurant; history is retained.
-- ---------------------------------------------------------------------
create table subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  restaurant_id         uuid not null references restaurants(id) on delete cascade,
  plan_id               uuid not null references plans(id),

  status                app.subscription_status not null default 'trialing',
  billing_period        text not null default 'monthly'
                          check (billing_period in ('monthly','quarterly','half_yearly','annual','lifetime','complimentary')),

  -- Negotiated terms (module 57). When set, these override the plan's own
  -- values. Public plan price changes therefore cannot silently rewrite an
  -- existing agreement.
  negotiated_price_paise bigint check (negotiated_price_paise >= 0),
  negotiated_setup_paise bigint check (negotiated_setup_paise >= 0),
  price_locked_until     date,
  override_max_branches  integer check (override_max_branches   > 0),
  override_max_tables    integer check (override_max_tables     > 0),
  override_max_staff     integer check (override_max_staff      > 0),
  override_max_menu_items integer check (override_max_menu_items > 0),

  trial_ends_at         timestamptz,
  current_period_start  timestamptz not null default now(),
  current_period_end    timestamptz,
  grace_days            integer not null default 7 check (grace_days between 0 and 90),
  grace_ends_at         timestamptz,

  cancel_at_period_end  boolean not null default false,
  cancelled_at          timestamptz,
  suspended_at          timestamptz,
  notes                 text,

  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
select app.attach_updated_at('subscriptions');

-- Exactly one live subscription per restaurant.
create unique index subscriptions_one_live_idx
  on subscriptions (restaurant_id)
  where status in ('trialing','active','past_due','grace');
create index subscriptions_renewal_idx
  on subscriptions (current_period_end)
  where status in ('trialing','active','past_due','grace');

-- Per-restaurant feature overrides (modules 57, 60). Highest precedence.
create table restaurant_feature_overrides (
  restaurant_id   uuid not null references restaurants(id) on delete cascade,
  feature_key     text not null references feature_flags(key) on delete cascade,
  is_enabled      boolean not null,
  quota           integer check (quota >= 0),
  reason          text,
  set_by_admin_id uuid references platform_admins(id),
  expires_at      timestamptz,
  created_at      timestamptz not null default now(),
  primary key (restaurant_id, feature_key)
);

-- ---------------------------------------------------------------------
-- SaaS billing (module 58) — kept strictly separate from restaurant food
-- payments. Different tables, different reports, different money.
-- ---------------------------------------------------------------------
create table subscription_invoices (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  subscription_id     uuid not null references subscriptions(id) on delete cascade,

  invoice_number      text not null,
  issued_on           date not null default current_date,
  due_on              date not null,
  period_start        date not null,
  period_end          date not null,

  subtotal_paise      bigint not null check (subtotal_paise >= 0),
  discount_paise      bigint not null default 0 check (discount_paise >= 0),
  gst_rate_bp         integer not null default 1800,
  gst_paise           bigint not null default 0 check (gst_paise >= 0),
  total_paise         bigint not null check (total_paise >= 0),
  amount_paid_paise   bigint not null default 0 check (amount_paid_paise >= 0),

  status              text not null default 'issued'
                        check (status in ('draft','issued','partially_paid','paid','void','credited')),
  pdf_url             text,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (restaurant_id, invoice_number),
  constraint subscription_invoices_period_ordered check (period_end >= period_start),
  constraint subscription_invoices_not_overpaid check (amount_paid_paise <= total_paise)
);
select app.attach_updated_at('subscription_invoices');

create table subscription_payments (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  invoice_id          uuid not null references subscription_invoices(id) on delete cascade,

  amount_paise        bigint not null check (amount_paise > 0),
  method              text not null
                        check (method in ('upi','bank_transfer','cash','cheque','gateway','adjustment')),
  reference           text,
  paid_on             date not null default current_date,

  -- Manual verification mirrors module 25: a claim is not a payment.
  verified_by_admin_id uuid references platform_admins(id),
  verified_at         timestamptz,
  status              text not null default 'pending'
                        check (status in ('pending','verified','rejected','refunded')),
  rejection_reason    text,
  notes               text,
  created_at          timestamptz not null default now()
);
create index subscription_payments_invoice_idx on subscription_payments (invoice_id);
-- A verified reference can never be reused to settle a second invoice.
create unique index subscription_payments_reference_idx
  on subscription_payments (reference) where status = 'verified' and reference is not null;

create table subscription_credit_notes (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  invoice_id          uuid not null references subscription_invoices(id),
  note_number         text not null,
  amount_paise        bigint not null check (amount_paise > 0),
  reason              text not null,
  issued_by_admin_id  uuid references platform_admins(id),
  issued_on           date not null default current_date,
  created_at          timestamptz not null default now(),
  unique (restaurant_id, note_number)
);

-- Audit trail of every lifecycle transition (module 59).
create table subscription_events (
  id                  uuid primary key default gen_random_uuid(),
  subscription_id     uuid not null references subscriptions(id) on delete cascade,
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  event_type          text not null,   -- trial_started, activated, renewed, upgraded, suspended, ...
  from_status         app.subscription_status,
  to_status           app.subscription_status,
  from_plan_id        uuid references plans(id),
  to_plan_id          uuid references plans(id),
  proration_paise     bigint,
  reason              text,
  actor_admin_id      uuid references platform_admins(id),
  metadata            jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now()
);
create index subscription_events_sub_idx on subscription_events (subscription_id, created_at desc);

-- ---------------------------------------------------------------------
-- Backend feature gate (module 60). The UI also hides gated features, but
-- this function is the authority — every privileged RPC calls it.
--
-- Precedence: core features > restaurant override > plan grant > denied.
-- ---------------------------------------------------------------------
create or replace function app.restaurant_has_feature(
  p_restaurant_id uuid,
  p_feature_key   text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  v_is_core    boolean;
  v_override   boolean;
  v_plan_grant boolean;
  v_status     app.subscription_status;
begin
  select is_core into v_is_core from feature_flags where key = p_feature_key;
  if v_is_core is null then
    return false;                       -- unknown feature: fail closed
  end if;
  if v_is_core then
    return true;                        -- ordering / kitchen / billing are never gated
  end if;

  select is_enabled into v_override
  from restaurant_feature_overrides
  where restaurant_id = p_restaurant_id
    and feature_key = p_feature_key
    and (expires_at is null or expires_at > now());
  if v_override is not null then
    return v_override;
  end if;

  select s.status, coalesce(pf.is_enabled, false)
    into v_status, v_plan_grant
  from subscriptions s
  left join plan_features pf
    on pf.plan_id = s.plan_id and pf.feature_key = p_feature_key
  where s.restaurant_id = p_restaurant_id
    and s.status in ('trialing','active','past_due','grace')
  limit 1;

  if v_status is null then
    return false;                       -- no live subscription: premium features off
  end if;

  return coalesce(v_plan_grant, false);
end;
$$;

-- Effective usage limit for a restaurant: subscription override beats plan.
create or replace function app.restaurant_limit(
  p_restaurant_id uuid,
  p_limit_key     text   -- 'branches' | 'tables' | 'staff' | 'menu_items'
)
returns integer
language sql
stable
security definer
set search_path = public, app
as $$
  select case p_limit_key
    when 'branches'   then coalesce(s.override_max_branches,   p.max_branches)
    when 'tables'     then coalesce(s.override_max_tables,     p.max_tables)
    when 'staff'      then coalesce(s.override_max_staff,      p.max_staff)
    when 'menu_items' then coalesce(s.override_max_menu_items, p.max_menu_items)
  end
  from subscriptions s
  join plans p on p.id = s.plan_id
  where s.restaurant_id = p_restaurant_id
    and s.status in ('trialing','active','past_due','grace')
  limit 1;
$$;

-- True when the restaurant may still take new orders. Deliberately
-- permissive: module 59 forbids interrupting an active dining session, so
-- only hard suspension stops the kitchen.
create or replace function app.restaurant_can_operate(p_restaurant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select r.is_active
     and coalesce(
           (select s.status not in ('suspended','cancelled','expired')
              from subscriptions s
             where s.restaurant_id = r.id
             order by s.created_at desc
             limit 1),
           false)
  from restaurants r
  where r.id = p_restaurant_id;
$$;
