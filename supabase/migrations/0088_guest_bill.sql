-- 0088 — the guest asks for the bill and gets it, not a queue position
--
-- Before this, "Request bill" put a card in front of a cashier and left
-- the guest looking at a spinner until somebody walked over and issued
-- the invoice. The guest now gets the invoice and the two ways to pay on
-- their own screen the moment they ask, and a cashier is called only once
-- money has moved — which is the point at which there is something for a
-- cashier to accept.
--
-- Both functions are copied from 0023 and changed in one place each; the
-- rest is byte-for-byte that file's, so a reader can diff them.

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
  -- A guest of this table may now issue their own invoice, because the
  -- bill they ask for is generated on their own screen rather than by a
  -- cashier walking over. They can invent nothing by doing so: every line,
  -- price and tax is derived from the session's own served items below,
  -- issued_by is left null, and the override that forgives unserved items
  -- stays staff-only. The claim check is the same one that lets them
  -- order at all, so it is this table's guest, not any passer-by.
  if v_staff is null then
    if p_override_reason is not null then
      raise exception 'only staff may override the unserved-items check'
        using errcode = 'insufficient_privilege';
    end if;
    perform app.require_session_access(p_session_id);
  else
    perform app.require_session_access(p_session_id, 'bill.generate');
  end if;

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

-- anon, because the guest at the table is not signed in. The guard inside
-- is what limits this, not the grant: without the session claim the first
-- statement refuses.
revoke all on function issue_invoice(uuid, text) from public;
grant execute on function issue_invoice(uuid, text) to anon, authenticated;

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
  v_invoice   jsonb;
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

  -- No cashier notification here any more. Asking for the bill now issues
  -- it on the guest's own screen with the two ways to pay, so there is
  -- nothing for a cashier to do until money has actually moved — and
  -- payment itself already calls them: record_cash_payment raises
  -- payment.cash_requested and a UPI claim raises payment.verify_upi.
  -- A table that asks and then does not pay is still visible to staff:
  -- restaurant_tables.state is billing_pending and the floor plan reads it.
  select issue_invoice(p_session_id) into v_invoice;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (ds.restaurant_id, ds.branch_id, 'branch', ds.branch_id, 'bill.requested',
     'dining_sessions', p_session_id, jsonb_build_object('table_label', tbl.label)),
    (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'bill.requested',
     'dining_sessions', p_session_id, '{}'::jsonb);

  return jsonb_build_object('session_id', p_session_id, 'already_requested', false,
                            'notified_waiter_id', v_waiter,
                            'invoice', v_invoice);
end;
$$;

revoke all on function request_bill(uuid) from public;
grant execute on function request_bill(uuid) to anon, authenticated;

comment on function request_bill(uuid) is
  'Modules 21 and 22: asking for the bill issues it on the spot and leaves the cashier uncalled until a payment is claimed.';
