-- =====================================================================
-- 0029 — Complimentary items
--
-- The other half of module 39. The schema had everything for it —
-- order_items.is_complimentary with its reason and its author, a
-- bill.complimentary permission, a max_complimentary_paise ceiling on staff,
-- and 'complimentary' in invoice_discounts.kind — and no way in.
--
-- A complimentary item is not a 100% discount. The line stays on the bill at
-- its real price so the guest can see what was given, and
-- app.recalculate_invoice counts it under complimentary_paise rather than
-- gross, which is what the owner's margin reporting needs: food given away is
-- a cost, not an absence of revenue.
--
-- Module: 39
-- =====================================================================

create or replace function mark_item_complimentary(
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
  me         record;
  v_staff    uuid := app.current_staff_id();
  v_lock     record;
  v_approval uuid;
  v_given    bigint;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then
    raise exception 'a reason of at least five characters is required'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into it from order_items where id = p_item_id for update;
  if not found then
    raise exception 'order item not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(it.session_id, 'bill.complimentary');

  if it.is_complimentary then
    return jsonb_build_object('item_id', it.id, 'already', true);
  end if;
  if it.status = 'cancelled' then
    raise exception 'a cancelled item cannot be given away'
      using errcode = 'invalid_parameter_value', hint = 'cancelled';
  end if;

  -- Same rule as cancelling: once the bill is issued the guest has seen a
  -- total, and changing it means reopening it first.
  select * into v_lock from app.session_bill_locked(it.session_id);
  if v_lock.locked then
    raise exception 'the bill is % — reopen it before changing what is on it', v_lock.invoice_status
      using errcode = 'invalid_parameter_value', hint = 'bill_locked';
  end if;

  -- The ceiling counts what this person has already given away on this table,
  -- not just the item in hand: four free starters are four free starters
  -- however they were rung in.
  select coalesce(sum(oi.line_total_paise), 0) into v_given
  from order_items oi
  where oi.session_id = it.session_id
    and oi.is_complimentary
    and oi.complimentary_by = v_staff
    and oi.status <> 'cancelled';

  select * into me from staff where id = v_staff;
  if me.role <> 'owner'
     and (me.max_complimentary_paise is null
          or v_given + it.line_total_paise > me.max_complimentary_paise)
  then
    v_approval := app.raise_approval_request(
      it.restaurant_id, it.branch_id, 'complimentary_over_limit', v_staff, trim(p_reason),
      'order_items', it.id, it.line_total_paise,
      jsonb_build_object('item', it.item_name_snapshot,
                         'already_given_paise', v_given),
      'Complimentary — ' || it.item_name_snapshot);
    return jsonb_build_object(
      'applied',             false,
      'approval_request_id', v_approval,
      'item_id',             it.id,
      'amount_paise',        it.line_total_paise,
      'reason',              'over what you may give away on this table; sent to the owner');
  end if;

  update order_items
     set is_complimentary = true,
         complimentary_reason = trim(p_reason),
         complimentary_by = v_staff
   where id = p_item_id;

  -- The invoice line follows, so the bill shows it as given rather than
  -- charged. recalculate_invoice then moves it from gross to complimentary.
  if v_lock.invoice_id is not null then
    update invoice_lines
       set is_complimentary = true
     where invoice_id = v_lock.invoice_id and order_item_id = it.id;

    insert into invoice_discounts (restaurant_id, branch_id, invoice_id, invoice_line_id,
                                   kind, amount_paise, reason, applied_by,
                                   required_approval, approval_request_id)
    select it.restaurant_id, it.branch_id, v_lock.invoice_id, l.id,
           'complimentary', it.line_total_paise, trim(p_reason), v_staff,
           false, null
    from invoice_lines l
    where l.invoice_id = v_lock.invoice_id and l.order_item_id = it.id;

    perform app.record_invoice_revision(
      v_lock.invoice_id, 'discount_added',
      jsonb_build_object('kind', 'complimentary', 'item', it.item_name_snapshot,
                         'amount_paise', it.line_total_paise),
      trim(p_reason), v_staff);

    perform app.recalculate_invoice(v_lock.invoice_id);
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select it.restaurant_id, it.branch_id, scope.kind, scope.id, 'invoice.discounted',
         'order_items', it.id,
         jsonb_build_object('item', it.item_name_snapshot,
                            'complimentary', true,
                            'amount_paise', it.line_total_paise)
  from (values ('branch', it.branch_id), ('session', it.session_id)) as scope(kind, id);

  return jsonb_build_object(
    'applied',      true,
    'item_id',      it.id,
    'amount_paise', it.line_total_paise,
    'given_total_paise', v_given + it.line_total_paise);
end;
$$;

comment on function mark_item_complimentary is
  'Module 39. The ceiling counts everything this person has already given away
   on the table, so it cannot be walked past one item at a time.';

revoke all on function mark_item_complimentary(uuid, text) from public;
grant execute on function mark_item_complimentary(uuid, text) to authenticated;
