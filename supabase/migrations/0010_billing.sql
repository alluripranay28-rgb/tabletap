-- =====================================================================
-- 0010_billing.sql
-- Invoices, line snapshots, taxes, discounts, complimentary items, split
-- bills, voiding and reopening.
-- Modules: 19, 20, 21, 22, 39, 40
-- =====================================================================

-- ---------------------------------------------------------------------
-- Invoice templates (module 22). Platform rows have restaurant_id NULL.
-- ---------------------------------------------------------------------
create table invoice_templates (
  key             text primary key,
  restaurant_id   uuid references restaurants(id) on delete cascade,
  name            text not null,
  paper           text not null default 'thermal_80'
                    check (paper in ('thermal_58','thermal_80','a4','a5')),
  layout          jsonb not null default '{}'::jsonb,
  footer_text     text,
  show_gst_breakup boolean not null default true,
  show_qr_review  boolean not null default false,
  is_active       boolean not null default true
);

insert into invoice_templates (key, name, paper, show_gst_breakup) values
  ('thermal_standard', 'Thermal 80mm — standard', 'thermal_80', true),
  ('thermal_compact',  'Thermal 58mm — compact',  'thermal_58', false),
  ('a4_gst',           'A4 GST invoice',          'a4',         true);

-- ---------------------------------------------------------------------
-- Invoices.
--
-- An invoice is issued against a *session group*, which for an unmerged
-- table is a group of one. That is what makes module 19's consolidated
-- billing work without a second code path.
-- ---------------------------------------------------------------------
create table invoices (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  -- Primary session; every session in the group is listed in invoice_sessions.
  session_id              uuid not null references dining_sessions(id) on delete restrict,
  session_group_id        uuid references dining_session_groups(id) on delete set null,

  invoice_number          text not null,
  status                  app.invoice_status not null default 'draft',
  template_key            text not null default 'thermal_standard'
                            references invoice_templates(key),

  -- Snapshot of statutory identity at issue time. A GSTIN change next year
  -- must not retroactively alter last year's invoices.
  restaurant_name_snapshot text not null,
  branch_address_snapshot  text,
  gstin_snapshot           text,
  table_label_snapshot     text not null,
  guest_count              smallint,

  -- Money. Every figure in paise, derived by app.recalculate_invoice().
  gross_paise             bigint not null default 0 check (gross_paise >= 0),
  item_discount_paise     bigint not null default 0 check (item_discount_paise >= 0),
  bill_discount_paise     bigint not null default 0 check (bill_discount_paise >= 0),
  complimentary_paise     bigint not null default 0 check (complimentary_paise >= 0),
  taxable_paise           bigint not null default 0 check (taxable_paise >= 0),
  tax_paise               bigint not null default 0 check (tax_paise >= 0),
  service_charge_paise    bigint not null default 0 check (service_charge_paise >= 0),
  rounding_paise          bigint not null default 0,
  total_paise             bigint not null default 0 check (total_paise >= 0),
  paid_paise              bigint not null default 0 check (paid_paise >= 0),
  refunded_paise          bigint not null default 0 check (refunded_paise >= 0),
  -- Generated so "what is still owed" is never computed two different ways.
  balance_paise           bigint generated always as (total_paise - paid_paise + refunded_paise) stored,

  prices_include_tax      boolean not null default true,

  issued_at               timestamptz,
  issued_by               uuid references staff(id) on delete set null,
  finalised_at            timestamptz,
  settled_at              timestamptz,

  -- Void / reopen (module 40)
  voided_at               timestamptz,
  voided_by               uuid references staff(id) on delete set null,
  void_reason             text,
  reopened_at             timestamptz,
  reopened_by             uuid references staff(id) on delete set null,
  reopen_reason           text,
  revision                integer not null default 1 check (revision >= 1),
  supersedes_invoice_id   uuid references invoices(id) on delete set null,

  -- Billing-eligibility override (module 21)
  eligibility_overridden  boolean not null default false,
  override_by             uuid references staff(id) on delete set null,
  override_reason         text,

  notes                   text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, invoice_number),

  constraint invoices_void_reasoned   check (voided_at is null   or void_reason   is not null),
  constraint invoices_reopen_reasoned check (reopened_at is null or reopen_reason is not null),
  constraint invoices_override_reasoned check (not eligibility_overridden or
                                               (override_by is not null and override_reason is not null))
);
select app.attach_updated_at('invoices');

create index invoices_session_idx on invoices (session_id);
create index invoices_branch_day_idx on invoices (branch_id, issued_at desc);
create index invoices_unpaid_idx
  on invoices (branch_id, issued_at)
  where status in ('issued','partially_paid','reopened');

-- One live invoice per session. Voided and superseded rows are excluded, so
-- a correction cycle (void → reissue) is legal but double-billing is not.
create unique index invoices_one_live_per_session_idx
  on invoices (session_id)
  where status in ('draft','issued','partially_paid','reopened','paid');

-- Which sessions this invoice consolidates (module 19).
create table invoice_sessions (
  invoice_id      uuid not null references invoices(id) on delete cascade,
  session_id      uuid not null references dining_sessions(id) on delete restrict,
  table_label_snapshot text not null,
  primary key (invoice_id, session_id)
);

-- ---------------------------------------------------------------------
-- Invoice lines. A frozen copy of the order items at issue time, so a later
-- menu edit cannot change a printed bill.
-- ---------------------------------------------------------------------
create table invoice_lines (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete cascade,
  order_item_id           uuid references order_items(id) on delete set null,
  order_id                uuid references orders(id) on delete set null,
  session_id              uuid references dining_sessions(id) on delete set null,

  description             text not null,
  variant_description     text,
  addons_description      text,
  hsn_code                text,

  quantity                integer not null check (quantity > 0),
  unit_price_paise        bigint not null check (unit_price_paise >= 0),
  gross_paise             bigint not null check (gross_paise >= 0),
  discount_paise          bigint not null default 0 check (discount_paise >= 0),
  taxable_paise           bigint not null default 0 check (taxable_paise >= 0),
  tax_rate_bp             integer not null default 0 check (tax_rate_bp between 0 and 5000),
  tax_paise               bigint not null default 0 check (tax_paise >= 0),
  total_paise             bigint not null check (total_paise >= 0),

  is_complimentary        boolean not null default false,
  sort_order              integer not null default 100,

  constraint invoice_lines_discount_within_gross check (discount_paise <= gross_paise)
);
create index invoice_lines_invoice_idx on invoice_lines (invoice_id, sort_order);

-- GST breakup for the printed bill (module 22).
create table invoice_taxes (
  id                      uuid primary key default gen_random_uuid(),
  invoice_id              uuid not null references invoices(id) on delete cascade,
  tax_name                text not null,           -- CGST, SGST, IGST, VAT
  rate_bp                 integer not null check (rate_bp between 0 and 5000),
  taxable_paise           bigint not null check (taxable_paise >= 0),
  tax_paise               bigint not null check (tax_paise >= 0),
  sort_order              integer not null default 100
);
create index invoice_taxes_invoice_idx on invoice_taxes (invoice_id, sort_order);

-- ---------------------------------------------------------------------
-- Discounts (module 39). Every discount carries who, why and when —
-- enforced by constraint, not convention.
-- ---------------------------------------------------------------------
create table invoice_discounts (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete cascade,
  -- NULL scope = bill-level discount; otherwise it targets one line.
  invoice_line_id         uuid references invoice_lines(id) on delete cascade,

  kind                    text not null check (kind in ('percent','flat','coupon','complimentary')),
  percent_bp              integer check (percent_bp between 1 and 10000),
  amount_paise            bigint not null check (amount_paise > 0),
  offer_id                uuid references offers(id) on delete set null,
  coupon_code             text,

  reason                  text not null,
  applied_by              uuid not null references staff(id),
  approval_request_id     uuid references approval_requests(id) on delete set null,
  -- True when the amount exceeded the applier's ceiling and an owner signed off.
  required_approval       boolean not null default false,

  applied_at              timestamptz not null default now(),
  reversed_at             timestamptz,
  reversed_by             uuid references staff(id) on delete set null,
  reversal_reason         text,

  constraint invoice_discounts_percent_present check (
    kind <> 'percent' or percent_bp is not null
  ),
  constraint invoice_discounts_coupon_present check (
    kind <> 'coupon' or coupon_code is not null
  ),
  constraint invoice_discounts_approved_when_required check (
    not required_approval or approval_request_id is not null
  )
);
create index invoice_discounts_invoice_idx on invoice_discounts (invoice_id)
  where reversed_at is null;
create index invoice_discounts_staff_idx on invoice_discounts (applied_by, applied_at desc);

-- ---------------------------------------------------------------------
-- Split bills (module 20). Each split is independently payable and gets its
-- own payment reference and UPI QR.
-- ---------------------------------------------------------------------
create table invoice_splits (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete cascade,

  split_number            smallint not null check (split_number >= 1),
  label                   text,                     -- "Guest 2", "Rahul"
  strategy                text not null check (strategy in ('equal','by_items','custom')),

  amount_paise            bigint not null check (amount_paise > 0),
  paid_paise              bigint not null default 0 check (paid_paise >= 0),
  balance_paise           bigint generated always as (amount_paise - paid_paise) stored,
  status                  text not null default 'pending'
                            check (status in ('pending','partially_paid','paid','cancelled')),

  -- Unique per-split reference used in the UPI payload.
  payment_reference       text not null,

  created_by              uuid references staff(id),
  created_at              timestamptz not null default now(),
  cancelled_at            timestamptz,

  unique (invoice_id, split_number),
  unique (restaurant_id, payment_reference),
  constraint invoice_splits_not_overpaid check (paid_paise <= amount_paise)
);
create index invoice_splits_invoice_idx on invoice_splits (invoice_id, split_number);

-- Which lines belong to a by-items split.
create table invoice_split_lines (
  split_id                uuid not null references invoice_splits(id) on delete cascade,
  invoice_line_id         uuid not null references invoice_lines(id) on delete cascade,
  -- Allows one line to be shared across splits ("we'll halve the biryani").
  share_bp                integer not null default 10000 check (share_bp between 1 and 10000),
  primary key (split_id, invoice_line_id)
);

-- The splits of an invoice must add up to the invoice. Checked after each
-- change rather than per-row, because a split set is only ever valid as a whole.
create or replace function app.assert_splits_balance()
returns trigger
language plpgsql
as $$
declare
  v_invoice uuid := coalesce(new.invoice_id, old.invoice_id);
  v_total   bigint;
  v_sum     bigint;
begin
  select total_paise into v_total from invoices where id = v_invoice;
  select coalesce(sum(amount_paise), 0) into v_sum
    from invoice_splits where invoice_id = v_invoice and status <> 'cancelled';

  if v_sum > 0 and v_sum <> v_total then
    raise exception 'split amounts (% paise) do not equal invoice total (% paise)', v_sum, v_total
      using errcode = 'check_violation', hint = 'invoice_splits_must_balance';
  end if;
  return null;
end;
$$;

create constraint trigger trg_invoice_splits_balance
  after insert or update or delete on invoice_splits
  deferrable initially deferred
  for each row execute function app.assert_splits_balance();

-- ---------------------------------------------------------------------
-- Invoice revisions (module 40). Reopening a bill writes a revision row
-- before anything changes, so the pre-correction state is always recoverable.
-- ---------------------------------------------------------------------
create table invoice_revisions (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete cascade,
  revision                integer not null,
  action                  text not null check (action in
                            ('reopen','line_removed','quantity_changed','discount_added',
                             'discount_reversed','void','reissue','tax_corrected')),
  snapshot                jsonb not null,
  reason                  text not null,
  performed_by            uuid not null references staff(id),
  approval_request_id     uuid references approval_requests(id) on delete set null,
  created_at              timestamptz not null default now(),

  unique (invoice_id, revision, action, created_at)
);
create index invoice_revisions_invoice_idx on invoice_revisions (invoice_id, created_at desc);

-- ---------------------------------------------------------------------
-- Recalculate an invoice from its lines and discounts.
--
-- One function, called after every mutation, so totals can never drift from
-- the lines that produced them. Tax-inclusive pricing is the Indian default
-- and is handled by back-computing the taxable base.
-- ---------------------------------------------------------------------
create or replace function app.recalculate_invoice(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv             record;
  v_gross         bigint;
  v_item_disc     bigint;
  v_comp          bigint;
  v_bill_disc     bigint;
  v_taxable       bigint;
  v_tax           bigint;
  v_service       bigint;
  v_subtotal      bigint;
  v_rounded       bigint;
  v_rounding      bigint;
  v_paid          bigint;
  v_refunded      bigint;
  v_new_status    app.invoice_status;
begin
  select i.*, b.service_charge_enabled, b.service_charge_bp, b.bill_rounding_paise
    into inv
  from invoices i
  join branches b on b.id = i.branch_id
  where i.id = p_invoice_id
  for update;

  if not found then
    raise exception 'invoice % not found', p_invoice_id;
  end if;

  select
    coalesce(sum(gross_paise)    filter (where not is_complimentary), 0),
    coalesce(sum(discount_paise) filter (where not is_complimentary), 0),
    coalesce(sum(gross_paise)    filter (where is_complimentary), 0),
    coalesce(sum(tax_paise)      filter (where not is_complimentary), 0),
    coalesce(sum(taxable_paise)  filter (where not is_complimentary), 0)
    into v_gross, v_item_disc, v_comp, v_tax, v_taxable
  from invoice_lines where invoice_id = p_invoice_id;

  select coalesce(sum(amount_paise), 0) into v_bill_disc
  from invoice_discounts
  where invoice_id = p_invoice_id
    and invoice_line_id is null
    and reversed_at is null
    and kind <> 'complimentary';

  -- A bill-level discount may not exceed what is owed.
  v_bill_disc := least(v_bill_disc, greatest(v_taxable + v_tax, 0));

  v_service := case
    when inv.service_charge_enabled
      then ((v_taxable - v_bill_disc) * inv.service_charge_bp) / 10000
    else 0
  end;

  v_subtotal := v_taxable + v_tax + v_service - v_bill_disc;
  v_subtotal := greatest(v_subtotal, 0);

  -- Round the payable amount to the branch's chosen unit; keep the delta so
  -- the printed bill can show it explicitly.
  v_rounded  := (round(v_subtotal::numeric / inv.bill_rounding_paise) * inv.bill_rounding_paise)::bigint;
  v_rounding := v_rounded - v_subtotal;

  select coalesce(sum(p.amount_paise), 0) into v_paid
  from payments p
  where p.invoice_id = p_invoice_id and p.status = 'verified';

  select coalesce(sum(r.amount_paise), 0) into v_refunded
  from refunds r
  where r.invoice_id = p_invoice_id and r.status = 'completed';

  v_new_status := case
    when inv.status = 'void'                      then 'void'
    when inv.status = 'draft'                     then 'draft'
    when v_paid >= v_rounded and v_rounded > 0    then 'paid'
    when v_paid > 0                               then 'partially_paid'
    when inv.status = 'reopened'                  then 'reopened'
    else 'issued'
  end;

  update invoices set
    gross_paise          = v_gross,
    item_discount_paise  = v_item_disc,
    bill_discount_paise  = v_bill_disc,
    complimentary_paise  = v_comp,
    taxable_paise        = v_taxable,
    tax_paise            = v_tax,
    service_charge_paise = v_service,
    rounding_paise       = v_rounding,
    total_paise          = v_rounded,
    paid_paise           = v_paid,
    refunded_paise       = v_refunded,
    status               = v_new_status,
    settled_at           = case when v_new_status = 'paid' and settled_at is null
                                then now() else settled_at end
  where id = p_invoice_id;
end;
$$;
