-- =====================================================================
-- 0011_payments.sql
-- Dynamic UPI payment requests, manual verification, cash collection,
-- refunds, disputes, digital receipts and Google review tracking.
-- Modules: 24, 25, 26, 27, 28, 42
-- =====================================================================

-- ---------------------------------------------------------------------
-- Payments.
--
-- The single most important distinction in this table is between a *payment
-- request* and a *verified receipt of funds* (module 25). Creating a row
-- means "we generated a QR and asked for money". Only `verified` status —
-- set by a cashier who has looked at the bank credit — means money arrived.
-- Nothing a customer can do, including pressing "I have paid" or returning
-- from a UPI app, may set that status.
-- ---------------------------------------------------------------------
create table payments (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete restrict,
  invoice_id              uuid not null references invoices(id) on delete restrict,
  split_id                uuid references invoice_splits(id) on delete set null,

  -- Our own reference, embedded in the UPI payload as the transaction note.
  payment_reference       text not null,
  method                  app.payment_method not null,
  status                  app.payment_status not null default 'requested',
  amount_paise            bigint not null check (amount_paise > 0),

  -- UPI request details, snapshotted from the branch's live config so a
  -- later VPA change cannot rewrite history.
  upi_config_id           uuid references upi_configs(id) on delete set null,
  upi_vpa_snapshot        text,
  upi_payee_snapshot      text,
  -- The full `upi://pay?...` string that was encoded into the QR.
  upi_intent_url          text,
  qr_generated_at         timestamptz,
  -- A regenerated request supersedes its predecessor when the bill changes
  -- (module 24), rather than leaving two live QRs for one table.
  supersedes_payment_id   uuid references payments(id) on delete set null,
  superseded_at           timestamptz,

  -- Customer claim (module 25). Recorded, never trusted.
  claimed_at              timestamptz,
  claimed_utr             text,
  claimed_note            text,

  -- Cashier verification
  verified_at             timestamptz,
  verified_by             uuid references staff(id) on delete set null,
  -- The UTR / RRN the cashier read off the bank or UPI app.
  bank_reference          text,
  verification_note       text,
  rejected_at             timestamptz,
  rejected_by             uuid references staff(id) on delete set null,
  rejection_reason        text,

  cancelled_at            timestamptz,
  cancelled_by            uuid references staff(id) on delete set null,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, payment_reference),

  -- Verification must name both the verifier and the bank reference: an
  -- approval with neither is indistinguishable from a guess.
  constraint payments_verified_complete check (
    status <> 'verified' or (verified_by is not null and verified_at is not null
                             and bank_reference is not null)
  ),
  constraint payments_rejected_reasoned check (
    status <> 'rejected' or (rejected_by is not null and rejection_reason is not null)
  ),
  constraint payments_upi_has_payload check (
    method <> 'upi' or status in ('cancelled') or upi_vpa_snapshot is not null
  )
);
select app.attach_updated_at('payments');

create index payments_invoice_idx on payments (invoice_id);
create index payments_session_idx on payments (session_id, created_at desc);
-- The cashier's verification queue.
create index payments_pending_verification_idx
  on payments (branch_id, claimed_at)
  where status = 'awaiting_verification';
create index payments_branch_day_idx on payments (branch_id, created_at desc);

-- A bank reference may settle exactly one payment, ever. This is the
-- structural half of module 25's "prevent reuse of verified transaction
-- references"; the other half is the cashier actually checking the account.
create unique index payments_bank_reference_unique_idx
  on payments (restaurant_id, upper(bank_reference))
  where status = 'verified' and bank_reference is not null;

-- At most one live UPI request per split (or per invoice when unsplit), so a
-- table never shows two payable QR codes at once.
create unique index payments_one_live_request_idx
  on payments (invoice_id, coalesce(split_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('requested','awaiting_verification');

-- Keep invoice and split totals in step with verified payments.
create or replace function app.sync_payment_totals()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_invoice uuid := coalesce(new.invoice_id, old.invoice_id);
  v_split   uuid := coalesce(new.split_id,   old.split_id);
begin
  if v_split is not null then
    update invoice_splits s set
      paid_paise = coalesce((select sum(p.amount_paise) from payments p
                              where p.split_id = s.id and p.status = 'verified'), 0)
    where s.id = v_split;

    update invoice_splits s set
      status = case
        when s.status = 'cancelled'          then 'cancelled'
        when s.paid_paise >= s.amount_paise  then 'paid'
        when s.paid_paise > 0                then 'partially_paid'
        else 'pending'
      end
    where s.id = v_split;
  end if;

  perform app.recalculate_invoice(v_invoice);
  return null;
end;
$$;

create trigger trg_payments_sync_totals
  after insert or update of status, amount_paise or delete on payments
  for each row execute function app.sync_payment_totals();

-- Every verification decision, including rejections and retries (module 25).
create table payment_verification_attempts (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  payment_id              uuid not null references payments(id) on delete cascade,
  outcome                 text not null check (outcome in ('approved','rejected','deferred')),
  bank_reference          text,
  amount_seen_paise       bigint,
  note                    text,
  performed_by            uuid not null references staff(id),
  performed_at            timestamptz not null default now()
);
create index payment_verification_attempts_payment_idx
  on payment_verification_attempts (payment_id, performed_at desc);

-- ---------------------------------------------------------------------
-- Cash collection (module 26)
-- ---------------------------------------------------------------------
create table cash_collections (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete restrict,
  invoice_id              uuid not null references invoices(id) on delete restrict,
  payment_id              uuid references payments(id) on delete set null,
  split_id                uuid references invoice_splits(id) on delete set null,
  shift_id                uuid,                      -- FK added in 0012

  status                  text not null default 'requested'
                            check (status in ('requested','collected','cancelled')),
  amount_due_paise        bigint not null check (amount_due_paise > 0),
  amount_received_paise   bigint check (amount_received_paise >= 0),
  change_given_paise      bigint generated always as (
                            case when amount_received_paise is null then null
                                 else amount_received_paise - amount_due_paise end
                          ) stored,

  requested_at            timestamptz not null default now(),
  -- The waiter who was notified to go and collect.
  assigned_waiter_id      uuid references staff(id) on delete set null,
  collected_at            timestamptz,
  collected_by            uuid references staff(id) on delete set null,
  cancelled_at            timestamptz,
  cancellation_reason     text,
  note                    text,

  constraint cash_collections_received_when_collected check (
    status <> 'collected' or (amount_received_paise is not null and collected_by is not null)
  ),
  constraint cash_collections_no_short_payment check (
    amount_received_paise is null or amount_received_paise >= amount_due_paise
  )
);
create index cash_collections_open_idx
  on cash_collections (branch_id, requested_at) where status = 'requested';
create index cash_collections_waiter_idx
  on cash_collections (assigned_waiter_id, requested_at) where status = 'requested';
create index cash_collections_invoice_idx on cash_collections (invoice_id);

-- ---------------------------------------------------------------------
-- Refunds (module 42). The platform records refunds; it does not move money
-- unless an authorised refund API is wired up, which is why `method` has an
-- explicit 'manual_outside_platform' value.
-- ---------------------------------------------------------------------
create table refunds (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete restrict,
  payment_id              uuid references payments(id) on delete set null,
  dispute_id              uuid,                      -- FK added below

  refund_reference        text not null,
  amount_paise            bigint not null check (amount_paise > 0),
  is_partial              boolean not null default false,

  method                  text not null check (method in
                            ('upi_manual','cash','bank_transfer','credit_note',
                             'gateway_api','manual_outside_platform')),
  status                  text not null default 'pending'
                            check (status in ('pending','approved','completed','rejected','failed')),

  reason                  text not null,
  requested_by            uuid not null references staff(id),
  approved_by             uuid references staff(id) on delete set null,
  approval_request_id     uuid references approval_requests(id) on delete set null,
  approved_at             timestamptz,
  completed_at            timestamptz,
  settlement_reference    text,
  rejection_reason        text,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, refund_reference),
  constraint refunds_approved_before_completed check (
    status <> 'completed' or (approved_by is not null and completed_at is not null)
  )
);
select app.attach_updated_at('refunds');
create index refunds_invoice_idx on refunds (invoice_id);
create index refunds_branch_idx on refunds (branch_id, created_at desc);

create trigger trg_refunds_sync_invoice
  after insert or update of status, amount_paise or delete on refunds
  for each row execute function app.sync_payment_totals();

-- ---------------------------------------------------------------------
-- Payment disputes (module 42)
-- ---------------------------------------------------------------------
create table payment_disputes (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete restrict,
  payment_id              uuid references payments(id) on delete set null,
  session_id              uuid references dining_sessions(id) on delete set null,

  kind                    text not null check (kind in
                            ('rejected_upi','duplicate_payment','wrong_amount',
                             'not_credited','billing_dispute','chargeback','other')),
  status                  text not null default 'open'
                            check (status in ('open','investigating','resolved','rejected','escalated')),
  description             text not null,
  disputed_amount_paise   bigint check (disputed_amount_paise > 0),

  raised_by               text not null default 'customer'
                            check (raised_by in ('customer','waiter','cashier','manager','system')),
  raised_by_staff_id      uuid references staff(id) on delete set null,
  assigned_to             uuid references staff(id) on delete set null,

  resolution              text,
  resolved_by             uuid references staff(id) on delete set null,
  resolved_at             timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint payment_disputes_resolution_recorded check (
    status not in ('resolved','rejected') or (resolution is not null and resolved_by is not null)
  )
);
select app.attach_updated_at('payment_disputes');
create index payment_disputes_open_idx
  on payment_disputes (branch_id, created_at desc) where status in ('open','investigating','escalated');

alter table refunds
  add constraint refunds_dispute_fkey
  foreign key (dispute_id) references payment_disputes(id) on delete set null;

-- ---------------------------------------------------------------------
-- Digital receipts (module 27). Issued only after verified settlement.
-- ---------------------------------------------------------------------
create table receipts (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  invoice_id              uuid not null references invoices(id) on delete cascade,
  session_id              uuid not null references dining_sessions(id) on delete set null,

  receipt_number          text not null,
  -- Unguessable public token: lets a guest reopen their receipt later without
  -- an account (module 27) while keeping it out of reach of enumeration.
  public_token            text not null unique
                            check (public_token ~ '^[A-Za-z0-9_-]{24,64}$'),

  total_paise             bigint not null check (total_paise >= 0),
  payment_methods         text[] not null default '{}',
  pdf_url                 text,
  thank_you_message       text,
  -- Snapshot of the review link offered on this receipt, since a branch may
  -- change or disable it later.
  review_url_snapshot     text,

  issued_at               timestamptz not null default now(),
  whatsapp_sent_at        timestamptz,
  printed_at              timestamptz,
  expires_at              timestamptz,

  unique (restaurant_id, receipt_number)
);
create index receipts_invoice_idx on receipts (invoice_id);
create index receipts_branch_day_idx on receipts (branch_id, issued_at desc);

-- ---------------------------------------------------------------------
-- Google review link clicks (module 28).
--
-- A click is a click. The spec is explicit that this must not be recorded as
-- a completed review, and there is no column here that could be mistaken for
-- one: Google does not tell us whether a review was written.
-- ---------------------------------------------------------------------
create table review_link_clicks (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  receipt_id              uuid references receipts(id) on delete set null,
  session_id              uuid references dining_sessions(id) on delete set null,
  source                  text not null default 'receipt'
                            check (source in ('receipt','whatsapp','printed_qr','sms')),
  clicked_at              timestamptz not null default now()
);
create index review_link_clicks_branch_idx on review_link_clicks (branch_id, clicked_at desc);

comment on table review_link_clicks is
  'Module 28: tracks that the review button was opened. It cannot and must
   not be treated as evidence that a review was left — Google provides no
   such signal, and no column here implies one.';
