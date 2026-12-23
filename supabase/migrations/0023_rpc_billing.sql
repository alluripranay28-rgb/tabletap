-- =====================================================================
-- 0023_rpc_billing.sql
-- Transactional entry points for billing and payment.
--
-- The load-bearing rule in this file: a payment row is a *request* until a
-- cashier marks it verified against a real bank credit. Nothing a guest can
-- call sets `verified`.
-- Modules: 21, 22, 24, 25, 26, 27, 39
-- =====================================================================

-- ---------------------------------------------------------------------
-- request_bill (module 21)
-- ---------------------------------------------------------------------
create or replace function request_bill(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  access      record;
  ds          record;
  tbl         record;
  gate        record;
  v_waiter    uuid;
begin
  select * into access from app.require_session_access(p_session_id);
  select * into ds from dining_sessions where id = p_session_id for update;

  if ds.status not in ('open','billing') then
    raise exception 'this dining session is closed' using errcode = 'invalid_parameter_value';
  end if;

  -- Idempotent: a second tap is not a second request.
  if ds.bill_requested_at is not null then
    return jsonb_build_object('session_id', p_session_id, 'already_requested', true,
                              'requested_at', ds.bill_requested_at);
  end if;

  select * into gate from app.session_billing_eligible(p_session_id);
  if not gate.eligible then
    raise exception 'the bill cannot be requested yet: % of % items are still to be served',
      gate.outstanding_items, gate.total_items
      using errcode = 'invalid_parameter_value', hint = 'items_not_served';
  end if;

  select * into tbl from restaurant_tables where id = ds.table_id;
  v_waiter := app.responsible_waiter_for_session(p_session_id);

  update dining_sessions
     set bill_requested_at = now(),
         bill_requested_by = case
           when not access.is_staff then 'customer'
           else app.current_staff_role()::text end,
         status = 'billing'
   where id = p_session_id;

  update restaurant_tables set state = 'billing_pending' where id = ds.table_id;

  -- The cashiers on shift, plus the one responsible waiter.
  insert into notifications (
    restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
    priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
  )
  select ds.restaurant_id, ds.branch_id, 'bill.requested', s.id,
         'Bill requested — table ' || tbl.label, null,
         1, 'dining_sessions', p_session_id, p_session_id, ds.table_id,
         '/cashier/sessions/' || p_session_id,
         'bill.requested:' || p_session_id || ':' || s.id,
         jsonb_build_object('table_number', tbl.label)
  from staff s
  where s.branch_id = ds.branch_id
    and s.is_active
    and (
      (s.role = 'cashier' and s.is_on_duty)
      or s.id = v_waiter
    );

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (ds.restaurant_id, ds.branch_id, 'branch', ds.branch_id, 'bill.requested',
     'dining_sessions', p_session_id, jsonb_build_object('table_label', tbl.label)),
    (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'bill.requested',
     'dining_sessions', p_session_id, '{}'::jsonb);

  return jsonb_build_object('session_id', p_session_id, 'already_requested', false,
                            'notified_waiter_id', v_waiter);
end;
$$;

revoke all on function request_bill(uuid) from public;
grant execute on function request_bill(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------
-- issue_invoice (modules 19, 21, 22)
--
-- Freezes the session's items into invoice lines, computes GST, and issues.
-- An override requires both the permission and a reason — module 21 asks for
-- a mandatory reason and an audit record, and the invoice constraint plus
-- app.audit_row() together guarantee both.
-- ---------------------------------------------------------------------
create or replace function issue_invoice(
  p_session_id      uuid,
  p_override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ds            record;
  br            record;
  r             record;
  tbl           record;
  gate          record;
  v_staff       uuid := app.current_staff_id();
  v_invoice_id  uuid;
  v_number      text;
  v_override    boolean := false;
  v_sessions    uuid[];
  -- The invoice total, re-read after app.recalculate_invoice derives it.
  -- bigint, because invoices.total_paise is: an integer would silently
  -- overflow on a large party's consolidated bill.
  v_total       bigint;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  perform app.require_session_access(p_session_id, 'bill.generate');

  select * into ds  from dining_sessions where id = p_session_id for update;
  select * into br  from branches    where id = ds.branch_id;
  select * into r   from restaurants where id = ds.restaurant_id;
  select * into tbl from restaurant_tables where id = ds.table_id;

  -- Reuse a live invoice rather than minting a second one.
  select id into v_invoice_id from invoices
   where session_id = p_session_id
     and status in ('draft','issued','partially_paid','reopened','paid');
  if v_invoice_id is not null then
    return jsonb_build_object('invoice_id', v_invoice_id, 'already_issued', true);
  end if;

  select * into gate from app.session_billing_eligible(p_session_id);
  if not gate.eligible then
    if p_override_reason is null or length(trim(p_override_reason)) < 5 then
      raise exception '% of % items are not yet served; an override reason is required',
        gate.outstanding_items, gate.total_items
        using errcode = 'invalid_parameter_value', hint = 'override_reason_required';
    end if;
    if not app.staff_can('bill.override_eligibility') then
      raise exception 'you are not permitted to bill before all items are served'
        using errcode = 'insufficient_privilege', hint = 'bill.override_eligibility';
    end if;
    v_override := true;
  end if;

  select array_agg(sid) into v_sessions from app.sessions_in_bill_group(p_session_id) as sid;

  v_number := coalesce(br.code, 'INV') || '-' ||
              to_char(now() at time zone br.timezone, 'YYYYMM') || '-' ||
              lpad(app.next_document_number(
                     ds.restaurant_id, ds.branch_id, 'invoice',
                     to_char(now() at time zone br.timezone, 'YYYY-MM'))::text, 5, '0');

  insert into invoices (
    restaurant_id, branch_id, session_id, session_group_id, invoice_number, status,
    template_key, restaurant_name_snapshot, branch_address_snapshot, gstin_snapshot,
    table_label_snapshot, guest_count, prices_include_tax,
    issued_at, issued_by, eligibility_overridden, override_by, override_reason
  ) values (
    ds.restaurant_id, ds.branch_id, p_session_id, ds.session_group_id, v_number, 'issued',
    'thermal_standard', r.name,
    concat_ws(', ', br.address_line1, br.address_line2, br.city, br.state, br.postal_code),
    coalesce(br.gstin, r.gstin),
    tbl.label, ds.guest_count, br.prices_include_tax,
    now(), v_staff, v_override,
    case when v_override then v_staff else null end,
    case when v_override then p_override_reason else null end
  ) returning id into v_invoice_id;

  insert into invoice_sessions (invoice_id, session_id, table_label_snapshot)
  select v_invoice_id, s.id, t.label
  from dining_sessions s join restaurant_tables t on t.id = s.table_id
  where s.id = any (v_sessions);

  -- Freeze the lines.
  --
  -- Tax-inclusive pricing (the Indian norm) back-computes the taxable base
  -- from the gross; tax-exclusive adds on top. Doing this once, here, is why
  -- no other code in the system needs to know which mode a branch uses.
  insert into invoice_lines (
    restaurant_id, invoice_id, order_item_id, order_id, session_id,
    description, variant_description, addons_description, hsn_code,
    quantity, unit_price_paise, gross_paise, discount_paise,
    taxable_paise, tax_rate_bp, tax_paise, total_paise,
    is_complimentary, sort_order
  )
  select
    oi.restaurant_id, v_invoice_id, oi.id, oi.order_id, oi.session_id,
    oi.item_name_snapshot, oi.variant_name_snapshot,
    (select string_agg(a.addon_name_snapshot, ', ' order by a.addon_name_snapshot)
       from order_item_addons a where a.order_item_id = oi.id),
    mi.hsn_code,
    oi.quantity,
    oi.unit_price_paise + oi.addons_price_paise,
    case when oi.is_complimentary then oi.line_total_paise else oi.line_total_paise end,
    0,
    case
      when oi.is_complimentary then 0
      when br.prices_include_tax
        then oi.line_total_paise - ((oi.line_total_paise * oi.tax_rate_bp) / (10000 + oi.tax_rate_bp))
      else oi.line_total_paise
    end,
    oi.tax_rate_bp,
    case
      when oi.is_complimentary then 0
      when br.prices_include_tax
        then (oi.line_total_paise * oi.tax_rate_bp) / (10000 + oi.tax_rate_bp)
      else (oi.line_total_paise * oi.tax_rate_bp) / 10000
    end,
    case
      when oi.is_complimentary then 0
      when br.prices_include_tax then oi.line_total_paise
      else oi.line_total_paise + ((oi.line_total_paise * oi.tax_rate_bp) / 10000)
    end,
    oi.is_complimentary,
    row_number() over (order by oi.created_at)
  from order_items oi
  join menu_items mi on mi.id = oi.item_id
  where oi.session_id = any (v_sessions)
    and oi.status = 'served';

  -- GST breakup. Intra-state supply splits equally into CGST and SGST, which
  -- is the case for a dine-in restaurant bill.
  insert into invoice_taxes (invoice_id, tax_name, rate_bp, taxable_paise, tax_paise, sort_order)
  select v_invoice_id, n.name, (l.tax_rate_bp / 2), sum(l.taxable_paise), sum(l.tax_paise) / 2, n.ord
  from invoice_lines l
  cross join (values ('CGST', 1), ('SGST', 2)) as n(name, ord)
  where l.invoice_id = v_invoice_id and l.tax_rate_bp > 0
  group by n.name, n.ord, l.tax_rate_bp;

  perform app.recalculate_invoice(v_invoice_id);

  select total_paise into v_total from invoices where id = v_invoice_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'invoice.issued',
          'invoices', v_invoice_id,
          jsonb_build_object('invoice_number', v_number, 'total_paise', v_total));

  return jsonb_build_object(
    'invoice_id',     v_invoice_id,
    'invoice_number', v_number,
    'total_paise',    v_total,
    'overridden',     v_override,
    'already_issued', false);
end;
$$;

revoke all on function issue_invoice(uuid, text) from public;
grant execute on function issue_invoice(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- create_upi_payment_request (module 24)
--
-- Builds a dynamic UPI intent URL from the branch's own VPA. No payment
-- gateway is involved and no funds pass through the platform.
-- ---------------------------------------------------------------------
create or replace function create_upi_payment_request(
  p_invoice_id uuid,
  p_split_id   uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv         record;
  cfg         record;
  spl         record;
  v_amount    bigint;
  v_ref       text;
  v_payment   uuid;
  v_url       text;
  v_prior     uuid;
begin
  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(inv.session_id);

  if inv.status not in ('issued','partially_paid','reopened') then
    raise exception 'invoice is % and cannot take a payment', inv.status
      using errcode = 'invalid_parameter_value';
  end if;

  select * into cfg from upi_configs
   where branch_id = inv.branch_id and is_current and upi_enabled;
  if not found then
    raise exception 'this branch has not configured UPI payments'
      using errcode = 'invalid_parameter_value', hint = 'upi_not_configured';
  end if;

  if p_split_id is not null then
    select * into spl from invoice_splits where id = p_split_id and invoice_id = p_invoice_id;
    if not found then
      raise exception 'split does not belong to this invoice' using errcode = 'invalid_parameter_value';
    end if;
    v_amount := spl.balance_paise;
    v_ref    := spl.payment_reference;
  else
    v_amount := inv.balance_paise;
    v_ref    := inv.invoice_number || '-P' ||
                app.next_document_number(inv.restaurant_id, inv.branch_id, 'payment')::text;
  end if;

  if v_amount <= 0 then
    raise exception 'nothing is outstanding on this %',
      case when p_split_id is null then 'invoice' else 'split' end
      using errcode = 'invalid_parameter_value';
  end if;

  -- Supersede any live request for the same target. Module 24 requires a
  -- regenerated request when the bill changes; two payable QRs at one table
  -- is how double payments happen.
  select id into v_prior from payments
   where invoice_id = p_invoice_id
     and split_id is not distinct from p_split_id
     and status in ('requested','awaiting_verification');
  if v_prior is not null then
    update payments
       set status = 'cancelled', cancelled_at = now(), superseded_at = now()
     where id = v_prior;
  end if;

  -- UPI deep link. The amount is fixed in the payload so the guest cannot
  -- edit it in their UPI app.
  v_url := 'upi://pay?pa=' || cfg.upi_vpa
        || '&pn=' || replace(cfg.payee_name, ' ', '%20')
        || '&am=' || to_char(v_amount / 100.0, 'FM9999999990.00')
        || '&cu=INR'
        || '&tn=' || replace(v_ref, ' ', '%20')
        || '&tr=' || v_ref;

  insert into payments (
    restaurant_id, branch_id, session_id, invoice_id, split_id,
    payment_reference, method, status, amount_paise,
    upi_config_id, upi_vpa_snapshot, upi_payee_snapshot, upi_intent_url,
    qr_generated_at, supersedes_payment_id
  ) values (
    inv.restaurant_id, inv.branch_id, inv.session_id, p_invoice_id, p_split_id,
    v_ref, 'upi', 'requested', v_amount,
    cfg.id, cfg.upi_vpa, cfg.payee_name, v_url,
    now(), v_prior
  ) returning id into v_payment;

  return jsonb_build_object(
    'payment_id',        v_payment,
    'payment_reference', v_ref,
    'amount_paise',      v_amount,
    'upi_intent_url',    v_url,
    'payee_name',        cfg.payee_name,
    'superseded',        v_prior is not null);
end;
$$;

revoke all on function create_upi_payment_request(uuid, uuid) from public;
grant execute on function create_upi_payment_request(uuid, uuid) to anon, authenticated;

-- ---------------------------------------------------------------------
-- claim_upi_payment (module 25)
--
-- The guest's "I have paid". It records a claim and alerts the cashier. It
-- deliberately cannot reach the verification columns.
-- ---------------------------------------------------------------------
create or replace function claim_upi_payment(
  p_payment_id uuid,
  p_utr        text default null,
  p_note       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  pay   record;
  tbl   record;
  ds    record;
begin
  select * into pay from payments where id = p_payment_id for update;
  if not found then
    raise exception 'payment request not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(pay.session_id);

  if pay.status = 'awaiting_verification' then
    return jsonb_build_object('payment_id', pay.id, 'status', pay.status, 'already', true);
  end if;
  if pay.status <> 'requested' then
    raise exception 'this payment request is % and cannot be claimed', pay.status
      using errcode = 'invalid_parameter_value';
  end if;

  update payments
     set status      = 'awaiting_verification',
         claimed_at  = now(),
         claimed_utr = nullif(trim(p_utr), ''),
         claimed_note = nullif(trim(p_note), '')
   where id = p_payment_id;

  select * into ds  from dining_sessions where id = pay.session_id;
  select * into tbl from restaurant_tables where id = ds.table_id;

  insert into notifications (
    restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
    priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
  )
  select pay.restaurant_id, pay.branch_id, 'payment.verify_upi', s.id,
         'Verify UPI — table ' || tbl.label,
         '₹' || to_char(pay.amount_paise / 100.0, 'FM9999999990.00') ||
         coalesce(' · UTR ' || nullif(trim(p_utr), ''), ''),
         1, 'payments', pay.id, pay.session_id, ds.table_id,
         '/cashier/payments/' || pay.id,
         'payment.verify_upi:' || pay.id || ':' || s.id,
         jsonb_build_object('table_number', tbl.label,
                            'bill_amount', to_char(pay.amount_paise / 100.0, 'FM9999999990.00'),
                            'payment_reference', pay.payment_reference)
  from staff s
  where s.branch_id = pay.branch_id
    and s.is_active
    and ((s.role = 'cashier' and s.is_on_duty) or s.role = 'manager');

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (pay.restaurant_id, pay.branch_id, 'branch', pay.branch_id, 'payment.verify_upi',
          'payments', pay.id, jsonb_build_object('table_label', tbl.label,
                                                 'amount_paise', pay.amount_paise));

  return jsonb_build_object('payment_id', pay.id, 'status', 'awaiting_verification',
                            'already', false);
end;
$$;

revoke all on function claim_upi_payment(uuid, text, text) from public;
grant execute on function claim_upi_payment(uuid, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- verify_payment (module 25)
--
-- The only path to status = 'verified'. Requires the permission, a bank
-- reference the cashier actually read, and leaves an attempt record either way.
-- ---------------------------------------------------------------------
create or replace function verify_payment(
  p_payment_id     uuid,
  p_approve        boolean,
  p_bank_reference text default null,
  p_note           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  pay       record;
  v_staff   uuid := app.current_staff_id();
  v_invoice record;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into pay from payments where id = p_payment_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(pay.session_id, 'payment.verify_upi');

  if pay.status = 'verified' then
    return jsonb_build_object('payment_id', pay.id, 'status', 'verified', 'already', true);
  end if;
  if pay.status not in ('requested','awaiting_verification') then
    raise exception 'payment is % and cannot be verified', pay.status
      using errcode = 'invalid_parameter_value';
  end if;

  if p_approve then
    if p_bank_reference is null or length(trim(p_bank_reference)) < 4 then
      raise exception 'the bank or UPI transaction reference is required to approve a payment'
        using errcode = 'invalid_parameter_value', hint = 'bank_reference_required';
    end if;

    -- Reuse of a reference is caught by payments_bank_reference_unique_idx,
    -- but a clear message beats a constraint name in the cashier's face.
    if exists (
      select 1 from payments p
      where p.restaurant_id = pay.restaurant_id
        and p.status = 'verified'
        and upper(p.bank_reference) = upper(trim(p_bank_reference))
        and p.id <> pay.id
    ) then
      raise exception 'transaction reference % has already settled another payment', p_bank_reference
        using errcode = 'unique_violation', hint = 'reference_already_used';
    end if;

    update payments
       set status           = 'verified',
           verified_at      = now(),
           verified_by      = v_staff,
           bank_reference   = trim(p_bank_reference),
           verification_note = nullif(trim(p_note), '')
     where id = p_payment_id;
  else
    if p_note is null or length(trim(p_note)) < 3 then
      raise exception 'a reason is required to reject a payment'
        using errcode = 'invalid_parameter_value', hint = 'rejection_reason_required';
    end if;

    update payments
       set status           = 'rejected',
           rejected_at      = now(),
           rejected_by      = v_staff,
           rejection_reason = trim(p_note)
     where id = p_payment_id;

    -- A rejected claim is a dispute waiting to happen; open it now so the
    -- manager sees it rather than the guest arguing at the counter.
    insert into payment_disputes (
      restaurant_id, branch_id, invoice_id, payment_id, session_id,
      kind, description, disputed_amount_paise, raised_by, raised_by_staff_id
    ) values (
      pay.restaurant_id, pay.branch_id, pay.invoice_id, pay.id, pay.session_id,
      'rejected_upi',
      'UPI payment claim rejected by cashier: ' || trim(p_note),
      pay.amount_paise, 'cashier', v_staff
    );
  end if;

  insert into payment_verification_attempts (
    restaurant_id, payment_id, outcome, bank_reference, amount_seen_paise, note, performed_by
  ) values (
    pay.restaurant_id, p_payment_id,
    case when p_approve then 'approved' else 'rejected' end,
    nullif(trim(p_bank_reference), ''), pay.amount_paise, nullif(trim(p_note), ''), v_staff
  );

  select * into v_invoice from invoices where id = pay.invoice_id;

  -- Settlement closes the loop: mark the session settled and raise the
  -- cleaning task the responsible waiter is notified about (module 16).
  if p_approve and v_invoice.status = 'paid' then
    perform app.settle_session(pay.session_id);
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (pay.restaurant_id, pay.branch_id, 'session', pay.session_id,
          case when p_approve then 'payment.verified' else 'payment.rejected' end,
          'payments', pay.id,
          jsonb_build_object('amount_paise', pay.amount_paise,
                             'invoice_status', v_invoice.status,
                             'balance_paise', v_invoice.balance_paise));

  return jsonb_build_object(
    'payment_id',      pay.id,
    'status',          case when p_approve then 'verified' else 'rejected' end,
    'invoice_status',  v_invoice.status,
    'balance_paise',   v_invoice.balance_paise,
    'already',         false);
end;
$$;

revoke all on function verify_payment(uuid, boolean, text, text) from public;
grant execute on function verify_payment(uuid, boolean, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- settle_session — issue the receipt, release the table to cleaning.
-- Modules: 16, 27, 28, 36
-- ---------------------------------------------------------------------
create or replace function app.settle_session(p_session_id uuid)
returns uuid
language plpgsql
security definer
-- pgcrypto (gen_random_bytes / digest) lives in the `extensions` schema on
-- Supabase, not in `public`. Without `extensions` on the path this function
-- raises "function digest(text, unknown) does not exist" — at CREATE time for
-- a `language sql` function, and only at RUN time for plpgsql, which is worse:
-- it would first fail on a real guest's QR scan. A schema that does not exist
-- is silently ignored in a search_path, so this is a no-op under PGlite,
-- where pgcrypto sits in public.
set search_path = public, app, extensions
as $$
declare
  ds          record;
  br          record;
  inv         record;
  v_receipt   uuid;
  v_token     text;
  v_number    text;
  v_waiter    uuid;
  v_methods   text[];
begin
  select * into ds from dining_sessions where id = p_session_id for update;
  select * into br from branches where id = ds.branch_id;

  select * into inv from invoices
   where session_id = p_session_id and status = 'paid'
   order by created_at desc limit 1;
  if not found then
    return null;                              -- nothing settled yet
  end if;

  if exists (select 1 from receipts where invoice_id = inv.id) then
    select id into v_receipt from receipts where invoice_id = inv.id;
    return v_receipt;                         -- idempotent
  end if;

  select array_agg(distinct p.method::text) into v_methods
  from payments p where p.invoice_id = inv.id and p.status = 'verified';

  v_token  := encode(gen_random_bytes(24), 'base64');
  v_token  := translate(v_token, '+/=', '-_');
  v_number := coalesce(br.code, 'RCP') || '-' ||
              lpad(app.next_document_number(ds.restaurant_id, ds.branch_id, 'receipt')::text, 6, '0');

  insert into receipts (
    restaurant_id, branch_id, invoice_id, session_id, receipt_number, public_token,
    total_paise, payment_methods, review_url_snapshot, thank_you_message
  ) values (
    ds.restaurant_id, ds.branch_id, inv.id, p_session_id, v_number, v_token,
    inv.total_paise, coalesce(v_methods, '{}'),
    case when br.google_review_enabled then br.google_review_url else null end,
    (select welcome_message from restaurants where id = ds.restaurant_id)
  ) returning id into v_receipt;

  update dining_sessions set status = 'settled', settled_at = now() where id = p_session_id;
  update restaurant_tables set state = 'cleaning_required' where id = ds.table_id;

  v_waiter := app.responsible_waiter_for_session(p_session_id);

  insert into table_cleaning_tasks (restaurant_id, branch_id, table_id, session_id, assigned_waiter_id)
  values (ds.restaurant_id, ds.branch_id, ds.table_id, p_session_id, v_waiter);

  if v_waiter is not null then
    insert into notifications (
      restaurant_id, branch_id, event_key, recipient_staff_id, title,
      priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
    )
    select ds.restaurant_id, ds.branch_id, 'table.cleaning', v_waiter,
           'Clean table ' || t.label, 2, 'dining_sessions', p_session_id,
           p_session_id, ds.table_id, '/waiter/tables/' || ds.table_id,
           'table.cleaning:' || p_session_id,
           jsonb_build_object('table_number', t.label)
    from restaurant_tables t where t.id = ds.table_id;
  end if;

  -- Record the visit if the guest chose to identify themselves (module 36).
  if ds.customer_id is not null then
    insert into customer_visits (restaurant_id, branch_id, customer_id, session_id,
                                 invoice_id, spend_paise, items_count, guest_count)
    select ds.restaurant_id, ds.branch_id, ds.customer_id, p_session_id, inv.id,
           inv.total_paise,
           (select count(*) from order_items oi
             where oi.session_id = p_session_id and oi.status = 'served'),
           ds.guest_count
    on conflict (customer_id, session_id) do nothing;
  end if;

  return v_receipt;
end;
$$;

-- ---------------------------------------------------------------------
-- request_cash_payment and confirm_cash_collection (module 26)
-- ---------------------------------------------------------------------
create or replace function request_cash_payment(
  p_invoice_id uuid,
  p_split_id   uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv       record;
  cfg       record;
  ds        record;
  tbl       record;
  v_amount  bigint;
  v_waiter  uuid;
  v_id      uuid;
begin
  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(inv.session_id);

  select * into cfg from upi_configs where branch_id = inv.branch_id and is_current;
  if found and not cfg.cash_enabled then
    raise exception 'this branch does not accept cash' using errcode = 'invalid_parameter_value';
  end if;

  if p_split_id is not null then
    select balance_paise into v_amount from invoice_splits
     where id = p_split_id and invoice_id = p_invoice_id;
  else
    v_amount := inv.balance_paise;
  end if;

  if coalesce(v_amount, 0) <= 0 then
    raise exception 'nothing is outstanding' using errcode = 'invalid_parameter_value';
  end if;

  select id into v_id from cash_collections
   where invoice_id = p_invoice_id
     and split_id is not distinct from p_split_id
     and status = 'requested';
  if v_id is not null then
    return jsonb_build_object('cash_collection_id', v_id, 'already_requested', true);
  end if;

  select * into ds  from dining_sessions where id = inv.session_id;
  select * into tbl from restaurant_tables where id = ds.table_id;
  v_waiter := app.responsible_waiter_for_session(inv.session_id);

  insert into cash_collections (
    restaurant_id, branch_id, session_id, invoice_id, split_id, shift_id,
    status, amount_due_paise, assigned_waiter_id
  ) values (
    inv.restaurant_id, inv.branch_id, inv.session_id, p_invoice_id, p_split_id,
    (select id from shifts where branch_id = inv.branch_id and status = 'open' limit 1),
    'requested', v_amount, v_waiter
  ) returning id into v_id;

  insert into notifications (
    restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
    priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
  )
  select inv.restaurant_id, inv.branch_id, 'payment.cash_requested', s.id,
         'Collect cash — table ' || tbl.label,
         '₹' || to_char(v_amount / 100.0, 'FM9999999990.00'),
         1, 'cash_collections', v_id, inv.session_id, ds.table_id,
         '/cashier/cash/' || v_id,
         'payment.cash_requested:' || v_id || ':' || s.id,
         jsonb_build_object('table_number', tbl.label,
                            'bill_amount', to_char(v_amount / 100.0, 'FM9999999990.00'))
  from staff s
  where s.branch_id = inv.branch_id
    and s.is_active
    and ((s.role = 'cashier' and s.is_on_duty) or s.id = v_waiter);

  return jsonb_build_object('cash_collection_id', v_id, 'amount_due_paise', v_amount,
                            'assigned_waiter_id', v_waiter, 'already_requested', false);
end;
$$;

revoke all on function request_cash_payment(uuid, uuid) from public;
grant execute on function request_cash_payment(uuid, uuid) to anon, authenticated;

create or replace function confirm_cash_collection(
  p_collection_id       uuid,
  p_amount_received_paise bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cc        record;
  v_staff   uuid := app.current_staff_id();
  v_payment uuid;
  v_invoice record;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into cc from cash_collections where id = p_collection_id for update;
  if not found then
    raise exception 'cash collection request not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(cc.session_id, 'payment.collect_cash');

  if cc.status = 'collected' then
    return jsonb_build_object('cash_collection_id', cc.id, 'already', true);
  end if;

  if p_amount_received_paise < cc.amount_due_paise then
    raise exception 'received amount is less than the amount due'
      using errcode = 'invalid_parameter_value', hint = 'short_payment';
  end if;

  -- Cash is cash: the collection itself is the verification, so the payment
  -- row is created already verified, with the collecting staff on record.
  insert into payments (
    restaurant_id, branch_id, session_id, invoice_id, split_id,
    payment_reference, method, status, amount_paise,
    verified_at, verified_by, bank_reference, verification_note
  ) values (
    cc.restaurant_id, cc.branch_id, cc.session_id, cc.invoice_id, cc.split_id,
    'CASH-' || app.next_document_number(cc.restaurant_id, cc.branch_id, 'payment')::text,
    'cash', 'verified', cc.amount_due_paise,
    now(), v_staff, 'CASH:' || p_collection_id::text,
    'collected in cash'
  ) returning id into v_payment;

  update cash_collections
     set status = 'collected',
         amount_received_paise = p_amount_received_paise,
         collected_at = now(),
         collected_by = v_staff,
         payment_id = v_payment
   where id = p_collection_id;

  select * into v_invoice from invoices where id = cc.invoice_id;
  if v_invoice.status = 'paid' then
    perform app.settle_session(cc.session_id);
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (cc.restaurant_id, cc.branch_id, 'session', cc.session_id, 'payment.verified',
          'payments', v_payment,
          jsonb_build_object('method', 'cash', 'amount_paise', cc.amount_due_paise,
                             'invoice_status', v_invoice.status));

  return jsonb_build_object(
    'cash_collection_id', cc.id,
    'payment_id',         v_payment,
    'change_paise',       p_amount_received_paise - cc.amount_due_paise,
    'invoice_status',     v_invoice.status,
    'balance_paise',      v_invoice.balance_paise,
    'already',            false);
end;
$$;

revoke all on function confirm_cash_collection(uuid, bigint) from public;
grant execute on function confirm_cash_collection(uuid, bigint) to authenticated;
