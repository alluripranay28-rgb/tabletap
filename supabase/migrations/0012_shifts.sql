-- =====================================================================
-- 0012_shifts.sql
-- Operational shifts, cash drawer reconciliation and end-of-day closing.
-- Modules: 26, 45, 49
-- =====================================================================

create table shifts (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,

  shift_date              date not null default current_date,
  label                   text,                       -- "Lunch", "Dinner", "Full day"
  status                  text not null default 'open'
                            check (status in ('open','closing','closed')),

  opened_by               uuid not null references staff(id),
  opened_at               timestamptz not null default now(),
  opening_cash_paise      bigint not null default 0 check (opening_cash_paise >= 0),

  closed_by               uuid references staff(id) on delete set null,
  closed_at               timestamptz,
  -- What the drawer actually held when counted.
  counted_cash_paise      bigint check (counted_cash_paise >= 0),
  -- What it should have held: opening + cash collected - payouts.
  expected_cash_paise     bigint check (expected_cash_paise >= 0),
  variance_paise          bigint generated always as (
                            case when counted_cash_paise is null or expected_cash_paise is null
                                 then null
                                 else counted_cash_paise - expected_cash_paise end
                          ) stored,
  variance_reason         text,
  approval_request_id     uuid references approval_requests(id) on delete set null,

  notes                   text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint shifts_closed_counted check (
    status <> 'closed' or (counted_cash_paise is not null and closed_by is not null)
  )
);
select app.attach_updated_at('shifts');

create index shifts_branch_date_idx on shifts (branch_id, shift_date desc);
-- One open shift per branch at a time keeps cash attribution unambiguous.
create unique index shifts_one_open_per_branch_idx
  on shifts (branch_id) where status in ('open','closing');

alter table cash_collections
  add constraint cash_collections_shift_fkey
  foreign key (shift_id) references shifts(id) on delete set null;

-- Non-sale cash movements: float top-ups, petty cash payouts, bank drops.
create table cash_movements (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  shift_id                uuid not null references shifts(id) on delete cascade,

  direction               text not null check (direction in ('in','out')),
  kind                    text not null check (kind in
                            ('float_in','bank_drop','petty_cash','refund_paid','tip_out','correction')),
  amount_paise            bigint not null check (amount_paise > 0),
  reason                  text not null,
  reference               text,
  performed_by            uuid not null references staff(id),
  created_at              timestamptz not null default now()
);
create index cash_movements_shift_idx on cash_movements (shift_id, created_at);

-- ---------------------------------------------------------------------
-- End-of-day closing (module 49). A snapshot, not a view: the numbers are
-- frozen at closing time and must not change if someone later reopens a bill.
-- ---------------------------------------------------------------------
create table daily_closings (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  business_date           date not null,

  gross_sales_paise       bigint not null default 0,
  discounts_paise         bigint not null default 0,
  complimentary_paise     bigint not null default 0,
  tax_paise               bigint not null default 0,
  service_charge_paise    bigint not null default 0,
  net_sales_paise         bigint not null default 0,

  upi_collected_paise     bigint not null default 0,
  cash_collected_paise    bigint not null default 0,
  other_collected_paise   bigint not null default 0,
  refunds_paise           bigint not null default 0,

  orders_count            integer not null default 0,
  cancelled_orders_count  integer not null default 0,
  covers_count            integer not null default 0,
  average_order_paise     bigint not null default 0,

  -- Items that block a clean close (module 49 asks these be highlighted).
  open_sessions_count     integer not null default 0,
  unpaid_invoices_count   integer not null default 0,
  unpaid_amount_paise     bigint not null default 0,
  unresolved_complaints_count integer not null default 0,
  pending_verifications_count integer not null default 0,

  cash_variance_paise     bigint not null default 0,
  closed_by               uuid references staff(id) on delete set null,
  closed_at               timestamptz not null default now(),
  -- A manager may close with open items, but must say why.
  forced_close            boolean not null default false,
  force_reason            text,
  notes                   text,

  unique (branch_id, business_date),
  constraint daily_closings_force_reasoned check (not forced_close or force_reason is not null)
);
create index daily_closings_branch_idx on daily_closings (branch_id, business_date desc);
