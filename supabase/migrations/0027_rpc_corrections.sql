-- =====================================================================
-- 0027 — Corrections
--
-- Everything that undoes something: cancelling an item or an order, voiding
-- or reopening a bill, refunding money, handling a dispute or a complaint,
-- and deciding an approval.
--
-- These are the functions a manager reaches for when the normal path has
-- already happened and was wrong. Two rules run through all of them:
--
--   1. Nothing is undone silently. Every one takes a reason, and the reason
--      is stored on the row the audit trigger reads.
--   2. Money that has been taken is never un-taken by a status change. A paid
--      invoice cannot be voided, only refunded; the refund is its own row with
--      its own approval, and invoices.refunded_paise is derived from it by
--      app.recalculate_invoice. No function here writes a money column by hand.
--
-- Modules: 39, 40, 41, 42, 44, 47
-- =====================================================================

-- ---------------------------------------------------------------------
-- Over-limit approvals (module 47).
--
-- apply_bill_discount already does this inline; now that three more callers
-- need it, the insert-and-notify is one function instead of four copies.
-- ---------------------------------------------------------------------
create or replace function app.raise_approval_request(
  p_restaurant_id uuid,
  p_branch_id     uuid,
  p_request_type  text,
  p_staff_id      uuid,
  p_reason        text,
  p_subject_table text,
  p_subject_id    uuid,
  p_amount_paise  bigint,
  p_proposed      jsonb,
  p_title         text
)
returns uuid
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_id   uuid;
  v_name text;
begin
  insert into approval_requests (
    restaurant_id, branch_id, request_type, requested_by, reason,
    subject_table, subject_id, amount_paise, proposed_value
  ) values (
    p_restaurant_id, p_branch_id, p_request_type, p_staff_id, p_reason,
    p_subject_table, p_subject_id, p_amount_paise, p_proposed
  ) returning id into v_id;

  select full_name into v_name from staff where id = p_staff_id;

  -- Addressed to every active owner, not broadcast: an approval is a decision
  -- someone has to make, and an unaddressed one is nobody's.
  insert into notifications (
    restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
    priority, subject_table, subject_id, deep_link, dedupe_key, payload
  )
  select p_restaurant_id, p_branch_id, 'approval.requested', s.id,
         p_title,
         coalesce('₹' || to_char(p_amount_paise / 100.0, 'FM9999999990.00') || ' · ', '')
           || p_reason,
         1, 'approval_requests', v_id,
         '/owner/approvals/' || v_id, 'approval.requested:' || v_id || ':' || s.id,
         jsonb_build_object('request_type', p_request_type,
                            'amount', to_char(coalesce(p_amount_paise, 0) / 100.0, 'FM9999999990.00'),
                            'staff_name', v_name)
  from staff s
  where s.restaurant_id = p_restaurant_id and s.role = 'owner' and s.is_active;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (p_restaurant_id, p_branch_id, 'branch', p_branch_id, 'approval.requested',
          'approval_requests', v_id, jsonb_build_object('request_type', p_request_type));

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Is this bill still open to change?
--
-- An item cannot be struck off a bill that has been issued — the guest has
-- seen a total, and the printed or messaged copy is already out. Reopening
-- the bill is the deliberate act that makes it changeable again.
-- ---------------------------------------------------------------------
create or replace function app.session_bill_locked(p_session_id uuid)
returns table (locked boolean, invoice_id uuid, invoice_status text)
language sql
stable
security definer
set search_path = public, app
as $$
  select
    i.id is not null and i.status in ('issued','partially_paid','paid'),
    i.id,
    i.status::text
  from (select 1) x
  left join lateral (
    select inv.id, inv.status
    from invoices inv
    where inv.session_id in (select app.sessions_in_bill_group(p_session_id))
      and inv.status <> 'void'
    order by inv.created_at desc
    limit 1
  ) i on true;
$$;

-- ---------------------------------------------------------------------
-- The amendment trail (module 40).
--
-- invoice_revisions exists to answer "what was done to this bill, by whom,
-- and why" without reading the whole audit log. Every function below that
-- changes a bill writes one, so a reprint and its history agree.
-- ---------------------------------------------------------------------
create or replace function app.record_invoice_revision(
  p_invoice_id uuid,
  p_action     text,
  p_snapshot   jsonb,
  p_reason     text,
  p_staff_id   uuid,
  p_approval   uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_rev integer;
  v_restaurant uuid;
begin
  select restaurant_id into v_restaurant from invoices where id = p_invoice_id;

  select coalesce(max(revision), 0) + 1 into v_rev
  from invoice_revisions where invoice_id = p_invoice_id;

  insert into invoice_revisions (restaurant_id, invoice_id, revision, action,
                                 snapshot, reason, performed_by, approval_request_id)
  values (v_restaurant, p_invoice_id, v_rev, p_action,
          p_snapshot, p_reason, p_staff_id, p_approval);

  return v_rev;
end;
$$;

-- ---------------------------------------------------------------------
-- cancel_order_item (module 41)
--
-- Before the kitchen starts, cancelling is routine. Once it has started the
-- food exists and somebody has paid for the ingredients, so it needs the
-- separate order.cancel_after_prep right — and without that right the
-- request goes to the owner rather than being refused outright, because the
-- guest is standing there either way.
-- ---------------------------------------------------------------------
create or replace function cancel_order_item(
  p_item_id uuid,
  p_reason  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  it         record;
  ord        record;
  v_staff    uuid := app.current_staff_id();
  v_lock     record;
  v_approval uuid;
  v_after    boolean;
  v_remaining int;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then
    raise exception 'a reason is required to cancel an item'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into it from order_items where id = p_item_id for update;
  if not found then
    raise exception 'order item not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(it.session_id, 'order.cancel_item');

  if it.status = 'cancelled' then
    return jsonb_build_object('item_id', it.id, 'already', true);
  end if;

  select * into v_lock from app.session_bill_locked(it.session_id);
  if v_lock.locked then
    raise exception 'the bill is % — reopen it before changing what is on it', v_lock.invoice_status
      using errcode = 'invalid_parameter_value', hint = 'bill_locked';
  end if;

  -- Food that reached the table is not cancelled in the ordinary way: the
  -- guest ate it or sent it back, and either way that is a complaint or a
  -- refund. The exception is a bill someone has deliberately reopened, where
  -- striking a served line off is the whole point of the correction.
  if it.status = 'served' and coalesce(v_lock.invoice_status, '') <> 'reopened' then
    raise exception 'a served item cannot be cancelled — raise a complaint or a refund instead'
      using errcode = 'invalid_parameter_value', hint = 'already_served';
  end if;

  -- 'pending' means the kitchen has not acknowledged it; anything further
  -- means work has begun on it.
  v_after := it.status <> 'pending';

  if v_after and not app.staff_can('order.cancel_after_prep') then
    select * into ord from orders where id = it.order_id;
    v_approval := app.raise_approval_request(
      it.restaurant_id, it.branch_id, 'order_cancel_after_prep', v_staff, trim(p_reason),
      'order_items', it.id, it.line_total_paise,
      jsonb_build_object('item', it.item_name_snapshot, 'status', it.status,
                         'order_number', ord.order_number),
      'Cancel after prep — ' || it.item_name_snapshot);
    return jsonb_build_object(
      'cancelled',           false,
      'approval_request_id', v_approval,
      'item_id',             it.id,
      'reason',              'the kitchen has already started this; sent to the owner for approval');
  end if;

  update order_items
     set status = 'cancelled', cancelled_at = now(), cancelled_by = v_staff,
         cancel_reason = trim(p_reason), cancelled_after_prep = v_after
   where id = p_item_id;

  -- An order whose every item is gone is itself cancelled; one that still has
  -- live items is not, so its status is left to the kitchen flow.
  select count(*) into v_remaining
  from order_items where order_id = it.order_id and status <> 'cancelled';
  if v_remaining = 0 then
    update orders set status = 'cancelled', cancelled_at = now() where id = it.order_id;
  end if;

  select * into ord from orders where id = it.order_id;

  -- A cancellation chit, not an edit to the original. kot_tickets has a
  -- 'cancellation' kind for exactly this: the kitchen keeps the ticket it
  -- cooked from and gets a second one telling it to stop, which is what a
  -- paper pass does and what the printer queue expects.
  if v_after then
    with t as (
      insert into kot_tickets (restaurant_id, branch_id, session_id, order_id, station_id,
                               kot_number, kind, table_label_snapshot)
      select it.restaurant_id, it.branch_id, it.session_id, it.order_id, it.station_id,
             app.next_document_number(it.restaurant_id, null, 'kot'),
             'cancellation', (select t.label from restaurant_tables t where t.id = ord.table_id)
      returning id
    )
    insert into kot_ticket_items (kot_id, order_item_id)
    select t.id, it.id from t;
  end if;

  insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                             event_key, title, body, subject_table, subject_id, payload)
  select it.restaurant_id, it.branch_id, it.session_id, s.id,
         'order.cancelled', 'Cancelled: ' || it.item_name_snapshot, trim(p_reason),
         'order_items', it.id,
         jsonb_build_object('food_item', it.item_name_snapshot, 'order_number', ord.order_number)
  from staff s
  where s.restaurant_id = it.restaurant_id
    and s.role in ('kitchen', 'waiter')
    and s.is_active and s.is_on_duty
    and s.branch_id is not distinct from it.branch_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select it.restaurant_id, it.branch_id, scope.kind, scope.id, 'order.cancelled',
         'order_items', it.id,
         jsonb_build_object('item', it.item_name_snapshot, 'after_prep', v_after)
  from (values ('branch', it.branch_id), ('session', it.session_id)) as scope(kind, id);

  -- An invoice line is a snapshot taken when the bill was issued, so
  -- cancelling the order item does not by itself change what is charged.
  -- Without this the correction is cosmetic: the item shows as cancelled on
  -- the order and the guest is still billed for it.
  --
  -- The line is deleted rather than zeroed. A bill reprinted after a
  -- correction should not carry a ₹0 ghost of something that never arrived,
  -- and what happened to it is on the order item and in the audit log.
  if v_lock.invoice_id is not null then
    with gone as (
      delete from invoice_lines
       where invoice_id = v_lock.invoice_id and order_item_id = it.id
      returning description, quantity, gross_paise
    )
    select app.record_invoice_revision(
             v_lock.invoice_id, 'line_removed',
             jsonb_build_object('description', g.description, 'quantity', g.quantity,
                                'gross_paise', g.gross_paise, 'order_item_id', it.id),
             trim(p_reason), v_staff)
      into v_remaining  -- discarded; the revision number is of no use here
    from gone g;

    perform app.recalculate_invoice(v_lock.invoice_id);
  end if;

  return jsonb_build_object(
    'cancelled',    true,
    'item_id',      it.id,
    'after_prep',   v_after,
    'order_closed', v_remaining = 0);
end;
$$;

-- ---------------------------------------------------------------------
-- cancel_order (module 41) — the whole order, item by item, under the same
-- rules. Written as a loop over cancel_order_item so there is exactly one
-- place that decides what cancelling an item means.
-- ---------------------------------------------------------------------
create or replace function cancel_order(
  p_order_id uuid,
  p_reason   text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ord        record;
  it         record;
  v_done     int := 0;
  v_pending  int := 0;
  v_result   jsonb;
  v_approvals uuid[] := '{}';
begin
  select * into ord from orders where id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(ord.session_id, 'order.cancel_item');

  for it in
    select id from order_items
    where order_id = p_order_id and status not in ('cancelled', 'served')
    order by created_at
  loop
    v_result := cancel_order_item(it.id, p_reason);
    if (v_result ->> 'cancelled')::boolean then
      v_done := v_done + 1;
    else
      v_pending := v_pending + 1;
      v_approvals := v_approvals || (v_result ->> 'approval_request_id')::uuid;
    end if;
  end loop;

  return jsonb_build_object(
    'order_id',             p_order_id,
    'cancelled_items',      v_done,
    'awaiting_approval',    v_pending,
    'approval_request_ids', to_jsonb(v_approvals));
end;
$$;

-- ---------------------------------------------------------------------
-- void_invoice (module 40)
--
-- Cancels a bill outright. Refused once any money has been taken against it:
-- voiding a paid invoice would make the payment belong to nothing, and the
-- money would still be in the drawer. That case is a refund, which is a
-- different act with a different ceiling and its own audit row.
-- ---------------------------------------------------------------------
create or replace function void_invoice(
  p_invoice_id uuid,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv     record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then
    raise exception 'a reason of at least five characters is required to void a bill'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'bill.void');

  if inv.status = 'void' then
    return jsonb_build_object('invoice_id', inv.id, 'already', true);
  end if;
  if inv.paid_paise > 0 then
    raise exception 'this bill has % paise paid against it — refund it instead of voiding it',
      inv.paid_paise using errcode = 'invalid_parameter_value', hint = 'already_paid';
  end if;

  update invoices
     set status = 'void', voided_at = now(), voided_by = v_staff, void_reason = trim(p_reason)
   where id = p_invoice_id;

  -- Any payment request still sitting unpaid against it is withdrawn, so a
  -- guest's phone does not keep offering a QR for a bill that no longer
  -- exists.
  update payments set status = 'cancelled'
   where invoice_id = p_invoice_id and status in ('requested', 'awaiting_verification');
  update cash_collections set status = 'cancelled'
   where invoice_id = p_invoice_id and status = 'requested';

  -- The guests are still at the table, so the table goes back to serving
  -- them rather than to the cleaning queue.
  update dining_sessions
     set status = 'open', bill_requested_at = null
   where id = inv.session_id and status in ('billing', 'settled');
  update restaurant_tables set state = 'occupied'
   where id = (select table_id from dining_sessions where id = inv.session_id)
     and state = 'billing_pending';

  perform app.record_invoice_revision(
    inv.id, 'void',
    jsonb_build_object('invoice_number', inv.invoice_number, 'total_paise', inv.total_paise,
                       'status_before', inv.status),
    trim(p_reason), v_staff);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select inv.restaurant_id, inv.branch_id, scope.kind, scope.id, 'invoice.voided',
         'invoices', inv.id,
         jsonb_build_object('invoice_number', inv.invoice_number, 'reason', trim(p_reason))
  from (values ('branch', inv.branch_id), ('session', inv.session_id)) as scope(kind, id);

  return jsonb_build_object(
    'invoice_id',     inv.id,
    'invoice_number', inv.invoice_number,
    'already',        false);
end;
$$;

-- ---------------------------------------------------------------------
-- reopen_invoice (module 40)
--
-- Puts an issued bill back into a state where items can be struck off and
-- added. Reopening one that is already paid is a correction to a settled
-- transaction, which module 47 reserves for the owner.
-- ---------------------------------------------------------------------
create or replace function reopen_invoice(
  p_invoice_id uuid,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv        record;
  v_staff    uuid := app.current_staff_id();
  v_approval uuid;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then
    raise exception 'a reason of at least five characters is required to reopen a bill'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'bill.reopen');

  if inv.status = 'reopened' then
    return jsonb_build_object('invoice_id', inv.id, 'already', true);
  end if;
  if inv.status not in ('issued', 'partially_paid', 'paid') then
    raise exception 'an invoice that is % cannot be reopened', inv.status
      using errcode = 'invalid_parameter_value', hint = 'not_reopenable';
  end if;

  if inv.status = 'paid' and app.current_staff_role() <> 'owner' then
    v_approval := app.raise_approval_request(
      inv.restaurant_id, inv.branch_id, 'paid_invoice_correction', v_staff, trim(p_reason),
      'invoices', inv.id, inv.total_paise,
      jsonb_build_object('invoice_number', inv.invoice_number, 'status', inv.status),
      'Reopen a paid bill — ' || inv.invoice_number);
    return jsonb_build_object(
      'reopened',            false,
      'approval_request_id', v_approval,
      'invoice_id',          inv.id,
      'reason',              'this bill is settled; reopening it needs the owner');
  end if;

  update invoices
     set status = 'reopened', reopened_at = now(), reopened_by = v_staff,
         reopen_reason = trim(p_reason)
   where id = p_invoice_id;

  update dining_sessions set status = 'open'
   where id = inv.session_id and status in ('billing', 'settled');

  perform app.record_invoice_revision(
    inv.id, 'reopen',
    jsonb_build_object('invoice_number', inv.invoice_number, 'total_paise', inv.total_paise,
                       'paid_paise', inv.paid_paise, 'status_before', inv.status),
    trim(p_reason), v_staff);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select inv.restaurant_id, inv.branch_id, scope.kind, scope.id, 'invoice.reopened',
         'invoices', inv.id,
         jsonb_build_object('invoice_number', inv.invoice_number, 'reason', trim(p_reason))
  from (values ('branch', inv.branch_id), ('session', inv.session_id)) as scope(kind, id);

  return jsonb_build_object(
    'reopened',       true,
    'invoice_id',     inv.id,
    'invoice_number', inv.invoice_number,
    'paid_paise',     inv.paid_paise);
end;
$$;

-- ---------------------------------------------------------------------
-- reissue_invoice (module 40) — the other half of reopening. Recomputes the
-- bill from whatever it now contains and puts it back on the normal ladder,
-- so a corrected bill can be paid like any other.
-- ---------------------------------------------------------------------
create or replace function reissue_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv     record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'bill.generate');

  if inv.status <> 'reopened' then
    raise exception 'this invoice is %, not reopened', inv.status
      using errcode = 'invalid_parameter_value', hint = 'not_reopened';
  end if;

  -- Back to 'issued' first so recalculate_invoice derives the status from the
  -- money rather than seeing a reopened bill and keeping it reopened.
  update invoices set status = 'issued' where id = p_invoice_id;
  perform app.recalculate_invoice(p_invoice_id);

  select * into inv from invoices where id = p_invoice_id;

  perform app.record_invoice_revision(
    inv.id, 'reissue',
    jsonb_build_object('invoice_number', inv.invoice_number, 'total_paise', inv.total_paise,
                       'line_count', (select count(*) from invoice_lines l
                                       where l.invoice_id = inv.id)),
    coalesce(inv.reopen_reason, 'corrected and reissued'), v_staff);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select inv.restaurant_id, inv.branch_id, scope.kind, scope.id, 'invoice.issued',
         'invoices', inv.id,
         jsonb_build_object('invoice_number', inv.invoice_number, 'total_paise', inv.total_paise)
  from (values ('branch', inv.branch_id), ('session', inv.session_id)) as scope(kind, id);

  return jsonb_build_object(
    'invoice_id',     inv.id,
    'invoice_number', inv.invoice_number,
    'status',         inv.status,
    'total_paise',    inv.total_paise,
    'balance_paise',  inv.balance_paise);
end;
$$;


-- ---------------------------------------------------------------------
-- One reordered arm in app.recalculate_invoice. Everything else is 0010's
-- text unchanged.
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
    -- Reopened before the paid checks, not after: a bill being corrected is
    -- reopened whatever has been paid against it, and striking an item off it
    -- must not quietly settle it again mid-correction. reissue_invoice() is
    -- what ends the reopened state, and then this derivation resumes.
    when inv.status = 'reopened'                  then 'reopened'
    when v_paid >= v_rounded and v_rounded > 0    then 'paid'
    when v_paid > 0                               then 'partially_paid'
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

-- ---------------------------------------------------------------------
-- request_refund (module 42)
--
-- A refund row is a claim on money already taken, so it starts 'pending' and
-- nothing moves until complete_refund. invoices.refunded_paise is derived
-- from completed refunds by app.recalculate_invoice through the existing
-- trigger on this table; this function never touches it.
-- ---------------------------------------------------------------------
create or replace function request_refund(
  p_invoice_id   uuid,
  p_amount_paise bigint,
  p_method       text,
  p_reason       text,
  p_payment_id   uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv        record;
  me         record;
  v_staff    uuid := app.current_staff_id();
  v_refunded bigint;
  v_room     bigint;
  v_id       uuid;
  v_approval uuid;
  v_ref      text;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then
    raise exception 'a reason of at least five characters is required for a refund'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'a refund must be for a positive amount'
      using errcode = 'invalid_parameter_value', hint = 'bad_amount';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'payment.refund');

  -- Pending refunds count against the ceiling too, or the same money could be
  -- claimed twice by raising two requests before either is paid out.
  select coalesce(sum(r.amount_paise), 0) into v_refunded
  from refunds r
  where r.invoice_id = p_invoice_id and r.status in ('pending', 'approved', 'completed');

  v_room := inv.paid_paise - v_refunded;
  if p_amount_paise > v_room then
    raise exception 'only % paise of this bill can still be refunded', v_room
      using errcode = 'invalid_parameter_value', hint = 'exceeds_paid';
  end if;

  if p_payment_id is not null and not exists (
    select 1 from payments p
    where p.id = p_payment_id and p.invoice_id = p_invoice_id and p.status = 'verified'
  ) then
    raise exception 'that payment is not a verified payment of this bill'
      using errcode = 'invalid_parameter_value', hint = 'payment_mismatch';
  end if;

  v_ref := 'REF-' || to_char(now(), 'YYYYMMDD') || '-'
           || lpad(app.next_document_number(inv.restaurant_id, null, 'refund')::text, 5, '0');

  insert into refunds (restaurant_id, branch_id, invoice_id, payment_id, refund_reference,
                       amount_paise, is_partial, method, status, reason, requested_by)
  values (inv.restaurant_id, inv.branch_id, p_invoice_id, p_payment_id, v_ref,
          p_amount_paise, p_amount_paise < inv.paid_paise, p_method, 'pending',
          trim(p_reason), v_staff)
  returning id into v_id;

  -- The ceiling, as for discounts: an owner has none, anyone else needs one
  -- to have been set at all and must stay inside it.
  select * into me from staff where id = v_staff;
  if me.role <> 'owner'
     and (me.max_refund_paise is null or p_amount_paise > me.max_refund_paise)
  then
    v_approval := app.raise_approval_request(
      inv.restaurant_id, inv.branch_id, 'refund_over_limit', v_staff, trim(p_reason),
      'refunds', v_id, p_amount_paise,
      jsonb_build_object('invoice_number', inv.invoice_number, 'method', p_method,
                         'refund_reference', v_ref),
      'Refund approval — ' || inv.invoice_number);
    update refunds set approval_request_id = v_approval where id = v_id;
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (inv.restaurant_id, inv.branch_id, 'branch', inv.branch_id, 'refund.requested',
          'refunds', v_id,
          jsonb_build_object('invoice_number', inv.invoice_number, 'amount_paise', p_amount_paise));

  return jsonb_build_object(
    'refund_id',           v_id,
    'refund_reference',    v_ref,
    'amount_paise',        p_amount_paise,
    'needs_approval',      v_approval is not null,
    'approval_request_id', v_approval);
end;
$$;

-- ---------------------------------------------------------------------
-- complete_refund (module 42) — the money actually leaves. Separate from the
-- request because somebody has to hand over cash or make the transfer, and
-- the settlement reference is what ties this row to that act.
-- ---------------------------------------------------------------------
create or replace function complete_refund(
  p_refund_id  uuid,
  p_settlement text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  rf      record;
  inv     record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into rf from refunds where id = p_refund_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'no_data_found';
  end if;
  select * into inv from invoices where id = rf.invoice_id;
  perform app.require_session_access(inv.session_id, 'payment.refund');

  if rf.status = 'completed' then
    return jsonb_build_object('refund_id', rf.id, 'already', true);
  end if;
  if rf.status in ('rejected', 'failed') then
    raise exception 'this refund was % and cannot be paid out', rf.status
      using errcode = 'invalid_parameter_value', hint = 'not_payable';
  end if;

  -- A refund that went to the owner is not payable until the owner says so.
  if rf.approval_request_id is not null and not exists (
    select 1 from approval_requests a
    where a.id = rf.approval_request_id and a.status = 'approved'
  ) then
    raise exception 'this refund is waiting on the owner'
      using errcode = 'insufficient_privilege', hint = 'awaiting_approval';
  end if;

  update refunds
     set status = 'completed',
         approved_by = coalesce(approved_by, v_staff),
         approved_at = coalesce(approved_at, now()),
         completed_at = now(),
         settlement_reference = nullif(trim(coalesce(p_settlement, '')), '')
   where id = p_refund_id;

  -- refunds has an after-trigger that recalculates the invoice, so
  -- refunded_paise and the status follow from this update rather than from
  -- anything written here.
  if rf.payment_id is not null then
    update payments set status = case
      when rf.amount_paise >= amount_paise then 'refunded' else 'partially_refunded' end
     where id = rf.payment_id;
  end if;

  select * into inv from invoices where id = rf.invoice_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select rf.restaurant_id, rf.branch_id, scope.kind, scope.id, 'refund.completed',
         'refunds', rf.id,
         jsonb_build_object('refund_reference', rf.refund_reference,
                            'amount_paise', rf.amount_paise)
  from (values ('branch', rf.branch_id), ('session', inv.session_id)) as scope(kind, id);

  return jsonb_build_object(
    'refund_id',             rf.id,
    'amount_paise',          rf.amount_paise,
    'invoice_refunded_paise', inv.refunded_paise,
    'invoice_status',        inv.status,
    'already',               false);
end;
$$;

-- ---------------------------------------------------------------------
-- reject_refund (module 42)
-- ---------------------------------------------------------------------
create or replace function reject_refund(
  p_refund_id uuid,
  p_reason    text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  rf      record;
  inv     record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then
    raise exception 'a reason is required to reject a refund'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into rf from refunds where id = p_refund_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'no_data_found';
  end if;
  select * into inv from invoices where id = rf.invoice_id;
  perform app.require_session_access(inv.session_id, 'payment.refund');

  if rf.status = 'completed' then
    raise exception 'this refund has already been paid out'
      using errcode = 'invalid_parameter_value', hint = 'already_paid';
  end if;

  update refunds set status = 'rejected', rejection_reason = trim(p_reason)
   where id = p_refund_id;

  return jsonb_build_object('refund_id', rf.id, 'status', 'rejected');
end;
$$;

-- ---------------------------------------------------------------------
-- raise_payment_dispute (module 42)
--
-- Open to the guest as well as to staff: "I paid and it still says unpaid"
-- is the common case, and the person who knows is the one holding the phone.
-- ---------------------------------------------------------------------
create or replace function raise_payment_dispute(
  p_invoice_id  uuid,
  p_kind        text,
  p_description text,
  p_payment_id  uuid default null,
  p_amount_paise bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv      record;
  acc      record;
  v_id     uuid;
  v_raiser text;
begin
  if coalesce(length(trim(p_description)), 0) < 5 then
    raise exception 'please describe the problem'
      using errcode = 'invalid_parameter_value', hint = 'description_required';
  end if;

  select * into inv from invoices where id = p_invoice_id;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  select * into acc from app.require_session_access(inv.session_id, null);

  if p_payment_id is not null and not exists (
    select 1 from payments p where p.id = p_payment_id and p.invoice_id = p_invoice_id
  ) then
    raise exception 'that payment does not belong to this bill'
      using errcode = 'invalid_parameter_value', hint = 'payment_mismatch';
  end if;

  v_raiser := case
    when not acc.is_staff then 'customer'
    when app.current_staff_role() in ('manager', 'owner') then 'manager'
    when app.current_staff_role() = 'cashier' then 'cashier'
    when app.current_staff_role() = 'waiter' then 'waiter'
    else 'system'
  end;

  insert into payment_disputes (restaurant_id, branch_id, invoice_id, payment_id, session_id,
                                kind, description, disputed_amount_paise,
                                raised_by, raised_by_staff_id)
  values (inv.restaurant_id, inv.branch_id, p_invoice_id, p_payment_id, inv.session_id,
          p_kind, trim(p_description), p_amount_paise,
          v_raiser, acc.staff_id)
  returning id into v_id;

  insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                             event_key, title, body, priority,
                             subject_table, subject_id, payload)
  select inv.restaurant_id, inv.branch_id, inv.session_id, s.id,
         'payment.disputed', 'Payment dispute — ' || inv.invoice_number,
         trim(p_description), 1, 'payment_disputes', v_id,
         jsonb_build_object('table_number', inv.table_label_snapshot,
                            'bill_amount', to_char(inv.total_paise / 100.0, 'FM9999999990.00'),
                            'payment_reference', coalesce(p_payment_id::text, ''))
  from staff s
  where s.restaurant_id = inv.restaurant_id
    and s.role in ('manager', 'owner')
    and s.is_active
    and s.branch_id is not distinct from inv.branch_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (inv.restaurant_id, inv.branch_id, 'branch', inv.branch_id, 'payment.disputed',
          'payment_disputes', v_id, jsonb_build_object('kind', p_kind));

  return jsonb_build_object('dispute_id', v_id, 'kind', p_kind, 'status', 'open');
end;
$$;

-- ---------------------------------------------------------------------
-- resolve_payment_dispute (module 42)
-- ---------------------------------------------------------------------
create or replace function resolve_payment_dispute(
  p_dispute_id uuid,
  p_outcome    text,
  p_resolution text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  d       record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_outcome not in ('resolved', 'rejected', 'escalated', 'investigating') then
    raise exception 'unknown outcome %', p_outcome
      using errcode = 'invalid_parameter_value', hint = 'bad_outcome';
  end if;
  if p_outcome in ('resolved', 'rejected')
     and coalesce(length(trim(p_resolution)), 0) < 5 then
    raise exception 'say what was decided and why'
      using errcode = 'invalid_parameter_value', hint = 'resolution_required';
  end if;

  select * into d from payment_disputes where id = p_dispute_id for update;
  if not found then
    raise exception 'dispute not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(d.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('payment.resolve_dispute') then
    raise exception 'you are not permitted to resolve disputes'
      using errcode = 'insufficient_privilege', hint = 'payment.resolve_dispute';
  end if;
  if d.status in ('resolved', 'rejected') then
    return jsonb_build_object('dispute_id', d.id, 'already', true, 'status', d.status);
  end if;

  update payment_disputes
     set status = p_outcome,
         resolution = nullif(trim(coalesce(p_resolution, '')), ''),
         resolved_by = case when p_outcome in ('resolved', 'rejected') then v_staff end,
         resolved_at = case when p_outcome in ('resolved', 'rejected') then now() end,
         assigned_to = coalesce(assigned_to, v_staff)
   where id = p_dispute_id;

  return jsonb_build_object('dispute_id', d.id, 'status', p_outcome, 'already', false);
end;
$$;

-- ---------------------------------------------------------------------
-- raise_complaint (module 44)
--
-- A guest can raise one from their own phone, so this accepts a dining
-- session caller as well as staff.
-- ---------------------------------------------------------------------
create or replace function raise_complaint(
  p_session_id    uuid,
  p_kind          text,
  p_description   text,
  p_severity      smallint default 2,
  p_order_item_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  acc     record;
  ds      record;
  v_id    uuid;
  v_ref   text;
  v_src   text;
begin
  if coalesce(length(trim(p_description)), 0) < 5 then
    raise exception 'please describe what went wrong'
      using errcode = 'invalid_parameter_value', hint = 'description_required';
  end if;

  select * into acc from app.require_session_access(p_session_id, null);
  select * into ds from dining_sessions where id = p_session_id;

  if p_order_item_id is not null and not exists (
    select 1 from order_items oi where oi.id = p_order_item_id and oi.session_id = p_session_id
  ) then
    raise exception 'that item is not on this table’s order'
      using errcode = 'invalid_parameter_value', hint = 'item_mismatch';
  end if;

  v_src := case
    when not acc.is_staff then 'customer'
    when app.current_staff_role() in ('manager', 'owner') then 'manager'
    else 'waiter'
  end;

  v_ref := 'CMP-' || to_char(now(), 'YYYYMMDD') || '-'
           || lpad(app.next_document_number(ds.restaurant_id, null, 'complaint')::text, 4, '0');

  insert into complaints (restaurant_id, branch_id, session_id, table_id, customer_id,
                          order_item_id, reference, kind, severity, source, description)
  values (ds.restaurant_id, ds.branch_id, p_session_id, ds.table_id, ds.customer_id,
          p_order_item_id, v_ref, p_kind, greatest(1, least(4, p_severity)),
          v_src, trim(p_description))
  returning id into v_id;

  -- Severity 1 is the one that needs an owner as well as a manager; the rest
  -- are a manager's to handle.
  insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                             event_key, title, body, priority,
                             subject_table, subject_id, payload)
  select ds.restaurant_id, ds.branch_id, p_session_id, s.id,
         'complaint.raised',
         'Complaint ' || v_ref || ' · table ' || t.label,
         trim(p_description), 1, 'complaints', v_id,
         jsonb_build_object('table_number', t.label, 'complaint_type', p_kind)
  from staff s
  cross join restaurant_tables t
  where t.id = ds.table_id
    and s.restaurant_id = ds.restaurant_id
    and s.is_active
    and (s.branch_id is not distinct from ds.branch_id or s.role = 'owner')
    and (s.role = 'manager' or (s.role = 'owner' and greatest(1, least(4, p_severity)) = 1));

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ds.restaurant_id, ds.branch_id, 'branch', ds.branch_id, 'complaint.raised',
          'complaints', v_id, jsonb_build_object('reference', v_ref, 'kind', p_kind));

  return jsonb_build_object('complaint_id', v_id, 'reference', v_ref, 'status', 'open');
end;
$$;

-- ---------------------------------------------------------------------
-- resolve_complaint (module 44)
--
-- What was done about it is recorded in money as well as words, because
-- complaints.recovery_cost_paise is what module 44's reporting adds up. This
-- function records the cost of the recovery; it does not apply the discount
-- itself, which is apply_bill_discount's job and has its own ceiling.
-- ---------------------------------------------------------------------
create or replace function resolve_complaint(
  p_complaint_id   uuid,
  p_resolution     text,
  p_discount_paise bigint default 0,
  p_complimentary_paise bigint default 0,
  p_replacement    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  c       record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_resolution)), 0) < 5 then
    raise exception 'say what was done about it'
      using errcode = 'invalid_parameter_value', hint = 'resolution_required';
  end if;

  select * into c from complaints where id = p_complaint_id for update;
  if not found then
    raise exception 'complaint not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(c.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('ops.resolve_complaints') then
    raise exception 'you are not permitted to resolve complaints'
      using errcode = 'insufficient_privilege', hint = 'ops.resolve_complaints';
  end if;
  if c.status in ('resolved', 'closed') then
    return jsonb_build_object('complaint_id', c.id, 'already', true);
  end if;

  update complaints
     set status = 'resolved',
         resolution = trim(p_resolution),
         resolved_by = v_staff,
         resolved_at = now(),
         assigned_to = coalesce(assigned_to, v_staff),
         discount_given_paise = greatest(0, coalesce(p_discount_paise, 0)),
         complimentary_paise = greatest(0, coalesce(p_complimentary_paise, 0)),
         replacement_ordered = coalesce(p_replacement, false)
   where id = p_complaint_id;

  select * into c from complaints where id = p_complaint_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (c.restaurant_id, c.branch_id, 'branch', c.branch_id, 'complaint.raised',
          'complaints', c.id,
          jsonb_build_object('reference', c.reference, 'status', 'resolved'));

  return jsonb_build_object(
    'complaint_id',        c.id,
    'reference',           c.reference,
    'recovery_cost_paise', c.recovery_cost_paise,
    'already',             false);
end;
$$;

-- ---------------------------------------------------------------------
-- decide_approval (module 47)
--
-- Records the owner's decision and tells the person who asked.
--
-- It deliberately does not carry out what was approved, with one exception.
-- A refund already has an approval state of its own — its row sits 'pending'
-- until complete_refund pays it out, and that function checks this request —
-- so approving one needs nothing further here. A discount, a cancellation or
-- a reopen has no such holding row: approving it only clears the way, and the
-- person who asked re-runs their action. Making this function reach back into
-- four other flows would put the rules in two places, and the second copy is
-- the one that goes stale.
-- ---------------------------------------------------------------------
create or replace function decide_approval(
  p_request_id uuid,
  p_approve    boolean,
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ar      record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('approval.decide') then
    raise exception 'you are not permitted to decide approvals'
      using errcode = 'insufficient_privilege', hint = 'approval.decide';
  end if;
  if not p_approve and coalesce(length(trim(coalesce(p_reason, ''))), 0) < 3 then
    raise exception 'a reason is required to reject a request'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into ar from approval_requests where id = p_request_id for update;
  if not found then
    raise exception 'approval request not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(ar.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;

  if ar.status <> 'pending' then
    return jsonb_build_object('request_id', ar.id, 'status', ar.status, 'already', true);
  end if;
  -- An expired request is not decided late; the floor has moved on, and the
  -- asker is told to ask again rather than being handed a stale yes.
  --
  -- Returned rather than raised: raising would roll back the very update that
  -- marks it expired, leaving it pending for the next caller to trip over.
  if ar.expires_at <= now() then
    update approval_requests set status = 'expired' where id = p_request_id;
    return jsonb_build_object(
      'request_id', ar.id,
      'status',     'expired',
      'expired_at', ar.expires_at,
      'already',    true);
  end if;

  update approval_requests
     set status = case when p_approve then 'approved' else 'rejected' end::app.approval_status,
         decided_by = v_staff,
         decided_at = now(),
         decision_reason = nullif(trim(coalesce(p_reason, '')), '')
   where id = p_request_id;

  -- Rejecting a refund closes its holding row too, so it cannot sit 'pending'
  -- against the invoice's refundable room for ever.
  if not p_approve and ar.request_type = 'refund_over_limit' and ar.subject_table = 'refunds' then
    update refunds
       set status = 'rejected',
           rejection_reason = coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'not approved')
     where id = ar.subject_id and status = 'pending';
  end if;

  insert into notifications (restaurant_id, branch_id, recipient_staff_id, event_key,
                             title, body, priority, subject_table, subject_id, payload)
  values (ar.restaurant_id, ar.branch_id, ar.requested_by, 'approval.requested',
          case when p_approve then 'Approved' else 'Not approved' end
            || ' — ' || replace(ar.request_type, '_', ' '),
          coalesce(nullif(trim(coalesce(p_reason, '')), ''), ar.reason),
          2, 'approval_requests', ar.id,
          jsonb_build_object('request_type', ar.request_type,
                             'decision', case when p_approve then 'approved' else 'rejected' end));

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ar.restaurant_id, ar.branch_id, 'branch', ar.branch_id, 'approval.decided',
          'approval_requests', ar.id,
          jsonb_build_object('decision', case when p_approve then 'approved' else 'rejected' end,
                             'request_type', ar.request_type));

  return jsonb_build_object(
    'request_id',   ar.id,
    'status',       case when p_approve then 'approved' else 'rejected' end,
    'request_type', ar.request_type,
    'subject_table', ar.subject_table,
    'subject_id',   ar.subject_id,
    'acts_on_its_own', ar.request_type = 'refund_over_limit',
    'already',      false);
end;
$$;

-- ---------------------------------------------------------------------
-- Execute rights. Guests reach only the two they raise themselves.
-- ---------------------------------------------------------------------
revoke all on function cancel_order_item(uuid, text) from public;
grant execute on function cancel_order_item(uuid, text) to authenticated;

revoke all on function cancel_order(uuid, text) from public;
grant execute on function cancel_order(uuid, text) to authenticated;

revoke all on function void_invoice(uuid, text) from public;
grant execute on function void_invoice(uuid, text) to authenticated;

revoke all on function reopen_invoice(uuid, text) from public;
grant execute on function reopen_invoice(uuid, text) to authenticated;

revoke all on function reissue_invoice(uuid) from public;
grant execute on function reissue_invoice(uuid) to authenticated;

revoke all on function request_refund(uuid, bigint, text, text, uuid) from public;
grant execute on function request_refund(uuid, bigint, text, text, uuid) to authenticated;

revoke all on function complete_refund(uuid, text) from public;
grant execute on function complete_refund(uuid, text) to authenticated;

revoke all on function reject_refund(uuid, text) from public;
grant execute on function reject_refund(uuid, text) to authenticated;

revoke all on function raise_payment_dispute(uuid, text, text, uuid, bigint) from public;
grant execute on function raise_payment_dispute(uuid, text, text, uuid, bigint) to anon, authenticated;

revoke all on function resolve_payment_dispute(uuid, text, text) from public;
grant execute on function resolve_payment_dispute(uuid, text, text) to authenticated;

revoke all on function raise_complaint(uuid, text, text, smallint, uuid) from public;
grant execute on function raise_complaint(uuid, text, text, smallint, uuid) to anon, authenticated;

revoke all on function resolve_complaint(uuid, text, bigint, bigint, boolean) from public;
grant execute on function resolve_complaint(uuid, text, bigint, bigint, boolean) to authenticated;

revoke all on function decide_approval(uuid, boolean, text) from public;
grant execute on function decide_approval(uuid, boolean, text) to authenticated;


-- ---------------------------------------------------------------------
-- The refunds table carried trg_refunds_sync_invoice, pointed at
-- app.sync_payment_totals — which reads new.split_id. refunds has no such
-- column, so the first refund ever written raised
-- 'record "new" has no field "split_id"'. It had never fired because nothing
-- inserted a refund until this migration gave it a way in.
--
-- A refund has no split to settle; it only moves the invoice's totals.
-- ---------------------------------------------------------------------
create or replace function app.sync_refund_totals()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
begin
  perform app.recalculate_invoice(coalesce(new.invoice_id, old.invoice_id));
  return null;
end;
$$;

drop trigger if exists trg_refunds_sync_invoice on refunds;
create trigger trg_refunds_sync_invoice
  after insert or update of status, amount_paise or delete on refunds
  for each row execute function app.sync_refund_totals();
