-- 0076 — shifts and the end of the day (module 49).
--
-- 0012 built shifts, cash_movements and daily_closings and left a note on
-- the last one that decides the shape of all of this: "A snapshot, not a
-- view: the numbers are frozen at closing time and must not change if
-- someone later reopens a bill." A restaurant that closed its books on
-- Tuesday and finds a different Tuesday on Thursday has no books.
--
-- 0023's request_cash_payment already files each cash collection against
-- the branch's open shift, so the drawer has been attributable all along
-- with nothing able to open a shift to attribute it to.
--
-- WHAT THE DRAWER SHOULD HOLD
--
--   opening float
--   + cash actually received (what was counted at the table, not what was
--     due — a guest handing over 500 for a 470 bill leaves 500 in the
--     drawer and 30 in their hand, and only one of those is ours)
--   + money put in     (float top-ups)
--   - money taken out  (bank drops, petty cash, refunds paid in cash)
--
-- Counted minus expected is the variance, which 0012 generates. A variance
-- past a threshold raises a cash_discrepancy approval — a request_type
-- 0004 has had since the beginning and nothing has ever raised. The shift
-- still closes: holding the drawer open until an owner wakes up helps
-- nobody, and the record of the discrepancy is what matters.

-- What a shift's drawer should hold right now. A view rather than a
-- function so the cashier's screen can watch it during service, and so the
-- closing arithmetic and the screen's arithmetic cannot drift apart.
create or replace view v_shift_cash
with (security_invoker = true)
as
select
  s.id                      as shift_id,
  s.restaurant_id,
  s.branch_id,
  s.shift_date,
  s.label,
  s.status,
  s.opened_at,
  s.opening_cash_paise,
  coalesce(c.collected_paise, 0)  as cash_collected_paise,
  coalesce(c.collection_count, 0) as collection_count,
  coalesce(m.in_paise, 0)         as paid_in_paise,
  coalesce(m.out_paise, 0)        as paid_out_paise,
  s.opening_cash_paise
    + coalesce(c.collected_paise, 0)
    + coalesce(m.in_paise, 0)
    - coalesce(m.out_paise, 0)    as expected_cash_paise,
  s.counted_cash_paise,
  s.variance_paise,
  s.variance_reason,
  s.closed_at
from shifts s
left join lateral (
  -- amount_received, not amount_due: see the header.
  select sum(cc.amount_received_paise) as collected_paise, count(*) as collection_count
    from cash_collections cc
   where cc.shift_id = s.id and cc.status = 'collected'
) c on true
left join lateral (
  select sum(cm.amount_paise) filter (where cm.direction = 'in')  as in_paise,
         sum(cm.amount_paise) filter (where cm.direction = 'out') as out_paise
    from cash_movements cm
   where cm.shift_id = s.id
) m on true;

comment on view v_shift_cash is
  'Module 49: what a shift''s drawer should hold, from its float, its cash collections and its movements.';

create or replace function public.open_shift(
  p_branch_id    uuid,
  p_label        text default null,
  p_opening_cash bigint default 0
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_id uuid; v_open uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('ops.manage_shift') then
    raise exception 'you are not allowed to open a shift'
      using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from branches b
                  where b.id = p_branch_id and b.restaurant_id = cs.restaurant_id) then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  if coalesce(p_opening_cash, 0) < 0 then
    raise exception 'an opening float cannot be negative'
      using errcode = 'invalid_parameter_value';
  end if;

  -- 0012 has a unique index for this. Catching it here means the cashier
  -- gets told which shift is already open instead of a constraint name.
  select id into v_open from shifts
   where branch_id = p_branch_id and status in ('open', 'closing');
  if v_open is not null then
    return jsonb_build_object('shift_id', v_open, 'already_open', true);
  end if;

  insert into shifts (restaurant_id, branch_id, shift_date, label,
                      opened_by, opening_cash_paise)
  values (cs.restaurant_id, p_branch_id,
          (now() at time zone (select timezone from branches where id = p_branch_id))::date,
          p_label, cs.staff_id, coalesce(p_opening_cash, 0))
  returning id into v_id;

  return jsonb_build_object('shift_id', v_id, 'already_open', false);
end;
$function$;

create or replace function public.record_cash_movement(
  p_shift_id  uuid,
  p_direction text,
  p_kind      text,
  p_amount    bigint,
  p_reason    text,
  p_reference text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; sh record; v_id uuid; v_position record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('ops.manage_shift') then
    raise exception 'you are not allowed to move cash'
      using errcode = 'insufficient_privilege';
  end if;
  select * into sh from shifts where id = p_shift_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such shift' using errcode = 'no_data_found';
  end if;
  if sh.status = 'closed' then
    raise exception 'this shift is closed; its cash cannot change'
      using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(p_amount, 0) <= 0 then
    raise exception 'an amount must be more than nothing'
      using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    -- Every movement needs one. An unexplained hundred rupees out of the
    -- drawer is the thing this table exists to prevent.
    raise exception 'say what this movement is for'
      using errcode = 'invalid_parameter_value';
  end if;

  if p_direction = 'out' then
    select * into v_position from v_shift_cash where shift_id = p_shift_id;
    if v_position.expected_cash_paise < p_amount then
      raise exception 'the drawer should only hold %, so % cannot come out of it',
        round(v_position.expected_cash_paise / 100.0, 2), round(p_amount / 100.0, 2)
        using errcode = 'invalid_parameter_value';
    end if;
  end if;

  insert into cash_movements (restaurant_id, branch_id, shift_id, direction, kind,
                              amount_paise, reason, reference, performed_by)
  values (sh.restaurant_id, sh.branch_id, p_shift_id, p_direction, p_kind,
          p_amount, trim(p_reason), p_reference, cs.staff_id)
  returning id into v_id;

  select * into v_position from v_shift_cash where shift_id = p_shift_id;
  return jsonb_build_object('movement_id', v_id,
                            'expected_cash_paise', v_position.expected_cash_paise);
end;
$function$;

create or replace function public.close_shift(
  p_shift_id     uuid,
  p_counted_cash bigint,
  p_reason       text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs        record;
  sh        record;
  pos       record;
  v_var     bigint;
  v_approval uuid;
  -- Fifty rupees. Small enough that a real miscount is noticed, large
  -- enough that rounding a hundred cash bills does not summon the owner.
  v_threshold constant bigint := 5000;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('ops.manage_shift') then
    raise exception 'you are not allowed to close a shift'
      using errcode = 'insufficient_privilege';
  end if;
  select * into sh from shifts where id = p_shift_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such shift' using errcode = 'no_data_found';
  end if;
  if sh.status = 'closed' then
    return jsonb_build_object('shift_id', p_shift_id, 'already_closed', true,
                              'variance_paise', sh.variance_paise);
  end if;
  if p_counted_cash is null or p_counted_cash < 0 then
    raise exception 'count the drawer before closing it'
      using errcode = 'invalid_parameter_value';
  end if;

  select * into pos from v_shift_cash where shift_id = p_shift_id;
  v_var := p_counted_cash - pos.expected_cash_paise;

  -- A variance needs an explanation before it needs an approval. Asking for
  -- one at the moment of counting gets a real answer; asking tomorrow gets
  -- "not sure".
  if v_var <> 0 and coalesce(trim(p_reason), '') = '' then
    raise exception 'the drawer is % off; say why before closing',
      round(abs(v_var) / 100.0, 2)
      using errcode = 'invalid_parameter_value', hint = 'variance_needs_a_reason';
  end if;

  if abs(v_var) >= v_threshold then
    v_approval := app.raise_approval_request(
      sh.restaurant_id, sh.branch_id, 'cash_discrepancy', cs.staff_id,
      coalesce(trim(p_reason), 'unexplained'), 'shifts', p_shift_id, abs(v_var),
      jsonb_build_object('counted_paise', p_counted_cash,
                         'expected_paise', pos.expected_cash_paise,
                         'variance_paise', v_var),
      'Cash discrepancy of ' || round(abs(v_var) / 100.0, 2) ||
        ' on the ' || coalesce(sh.label, 'day') || ' shift');
  end if;

  update shifts
     set status = 'closed',
         closed_by = cs.staff_id,
         closed_at = now(),
         counted_cash_paise = p_counted_cash,
         expected_cash_paise = pos.expected_cash_paise,
         variance_reason = nullif(trim(p_reason), ''),
         approval_request_id = coalesce(v_approval, approval_request_id)
   where id = p_shift_id;

  return jsonb_build_object(
    'shift_id', p_shift_id,
    'expected_cash_paise', pos.expected_cash_paise,
    'counted_cash_paise', p_counted_cash,
    'variance_paise', v_var,
    'approval_request_id', v_approval);
end;
$function$;

-- ---------------------------------------------------------------------
-- The end of the day.
-- ---------------------------------------------------------------------

-- What is standing in the way, and what the day came to. Read before
-- closing, and read again by close_day itself so the screen and the
-- snapshot cannot disagree.
create or replace function public.day_close_preview(
  p_branch_id uuid,
  p_date      date default null
) returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; b record; v_date date; v_out jsonb;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('reports.view') then
    raise exception 'you are not allowed to see the day''s figures'
      using errcode = 'insufficient_privilege';
  end if;
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  -- The restaurant's own date, not the server's: a bill settled at half
  -- past midnight in Bengaluru belongs to the night that is ending.
  v_date := coalesce(p_date, (now() at time zone b.timezone)::date);

  select jsonb_build_object(
    'branch_id', p_branch_id,
    'business_date', v_date,
    'already_closed', exists (select 1 from daily_closings
                               where branch_id = p_branch_id and business_date = v_date),
    'sales', (
      select jsonb_build_object(
        'gross_paise', coalesce(sum(i.gross_paise), 0),
        'discounts_paise', coalesce(sum(i.item_discount_paise + i.bill_discount_paise), 0),
        'complimentary_paise', coalesce(sum(i.complimentary_paise), 0),
        'tax_paise', coalesce(sum(i.tax_paise), 0),
        'service_charge_paise', coalesce(sum(i.service_charge_paise), 0),
        'net_paise', coalesce(sum(i.total_paise), 0),
        'invoices', count(*))
        from invoices i
       where i.branch_id = p_branch_id and i.voided_at is null
         and (i.issued_at at time zone b.timezone)::date = v_date),
    'collections', (
      select jsonb_build_object(
        'upi_paise', coalesce(sum(p.amount_paise) filter (where p.method = 'upi'), 0),
        'cash_paise', coalesce(sum(p.amount_paise) filter (where p.method = 'cash'), 0),
        'other_paise', coalesce(sum(p.amount_paise)
                        filter (where p.method not in ('upi','cash')), 0))
        from payments p
       -- 'verified' is this schema's word for money that landed, and
       -- verified_at is when it landed. payments has no created_at: a
       -- payment row exists from the moment a QR is generated, and that
       -- is not a collection.
       where p.branch_id = p_branch_id and p.status = 'verified'
         and (p.verified_at at time zone b.timezone)::date = v_date),
    'covers', (
      select coalesce(sum(ds.guest_count), 0) from dining_sessions ds
       where ds.branch_id = p_branch_id
         and (ds.opened_at at time zone b.timezone)::date = v_date),
    -- Everything below is a reason not to close yet.
    'blockers', jsonb_build_object(
      -- 'billing' counts too: the bill is printed but the guests are still
      -- at the table and the money is still outside the till.
      'open_sessions', (select count(*) from dining_sessions ds
                         where ds.branch_id = p_branch_id
                           and ds.status in ('open','billing')),
      'unpaid_invoices', (select count(*) from invoices i
                           where i.branch_id = p_branch_id and i.voided_at is null
                             and i.balance_paise > 0
                             and (i.issued_at at time zone b.timezone)::date = v_date),
      'unpaid_amount_paise', (select coalesce(sum(i.balance_paise), 0) from invoices i
                               where i.branch_id = p_branch_id and i.voided_at is null
                                 and i.balance_paise > 0
                                 and (i.issued_at at time zone b.timezone)::date = v_date),
      'open_shifts', (select count(*) from shifts s
                       where s.branch_id = p_branch_id and s.status in ('open','closing')),
      'pending_verifications', (select count(*) from payments p
                                 where p.branch_id = p_branch_id
                                   and p.status = 'awaiting_verification'),
      'unresolved_complaints', (select count(*) from complaints c
                                 where c.branch_id = p_branch_id
                                   -- A rejected complaint has been dealt
                                   -- with; it is not hanging over the day.
                                   and c.status not in ('resolved','closed','rejected')))
  ) into v_out;

  return v_out;
end;
$function$;

create or replace function public.close_day(
  p_branch_id    uuid,
  p_date         date default null,
  p_force_reason text default null,
  p_notes        text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs       record;
  b        record;
  v_date   date;
  pre      jsonb;
  blockers jsonb;
  v_blocked boolean;
  v_variance bigint;
  v_id     uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('ops.daily_closing') then
    raise exception 'you are not allowed to close the day'
      using errcode = 'insufficient_privilege';
  end if;
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  v_date := coalesce(p_date, (now() at time zone b.timezone)::date);

  if exists (select 1 from daily_closings
              where branch_id = p_branch_id and business_date = v_date) then
    -- The snapshot is the point. Closing twice would either overwrite the
    -- frozen numbers or quietly do nothing, and both are worse than saying so.
    raise exception 'this day is already closed'
      using errcode = 'unique_violation', hint = 'day_already_closed';
  end if;

  -- The same function the screen read, so the snapshot cannot disagree with
  -- what the person was looking at when they pressed the button.
  pre := public.day_close_preview(p_branch_id, v_date);
  blockers := pre -> 'blockers';
  v_blocked := (blockers ->> 'open_sessions')::int > 0
            or (blockers ->> 'unpaid_invoices')::int > 0
            or (blockers ->> 'open_shifts')::int > 0
            or (blockers ->> 'pending_verifications')::int > 0;

  if v_blocked and coalesce(trim(p_force_reason), '') = '' then
    raise exception 'the day is not finished: % open tables, % unpaid bills, % open shifts, % claims to verify',
      blockers ->> 'open_sessions', blockers ->> 'unpaid_invoices',
      blockers ->> 'open_shifts', blockers ->> 'pending_verifications'
      using errcode = 'invalid_parameter_value', hint = 'day_not_finished';
  end if;

  select coalesce(sum(s.variance_paise), 0) into v_variance
    from shifts s
   where s.branch_id = p_branch_id and s.shift_date = v_date and s.status = 'closed';

  insert into daily_closings (
    restaurant_id, branch_id, business_date,
    gross_sales_paise, discounts_paise, complimentary_paise, tax_paise,
    service_charge_paise, net_sales_paise,
    upi_collected_paise, cash_collected_paise, other_collected_paise,
    orders_count, covers_count, average_order_paise,
    open_sessions_count, unpaid_invoices_count, unpaid_amount_paise,
    unresolved_complaints_count, pending_verifications_count,
    cash_variance_paise, closed_by, forced_close, force_reason, notes
  ) values (
    cs.restaurant_id, p_branch_id, v_date,
    (pre -> 'sales' ->> 'gross_paise')::bigint,
    (pre -> 'sales' ->> 'discounts_paise')::bigint,
    (pre -> 'sales' ->> 'complimentary_paise')::bigint,
    (pre -> 'sales' ->> 'tax_paise')::bigint,
    (pre -> 'sales' ->> 'service_charge_paise')::bigint,
    (pre -> 'sales' ->> 'net_paise')::bigint,
    (pre -> 'collections' ->> 'upi_paise')::bigint,
    (pre -> 'collections' ->> 'cash_paise')::bigint,
    (pre -> 'collections' ->> 'other_paise')::bigint,
    (pre -> 'sales' ->> 'invoices')::int,
    (pre ->> 'covers')::int,
    case when (pre -> 'sales' ->> 'invoices')::int > 0
         then (pre -> 'sales' ->> 'net_paise')::bigint / (pre -> 'sales' ->> 'invoices')::int
         else 0 end,
    (blockers ->> 'open_sessions')::int,
    (blockers ->> 'unpaid_invoices')::int,
    (blockers ->> 'unpaid_amount_paise')::bigint,
    (blockers ->> 'unresolved_complaints')::int,
    (blockers ->> 'pending_verifications')::int,
    v_variance, cs.staff_id,
    v_blocked, nullif(trim(p_force_reason), ''), p_notes
  ) returning id into v_id;

  return jsonb_build_object('closing_id', v_id, 'business_date', v_date,
                            'forced', v_blocked,
                            'net_sales_paise', (pre -> 'sales' ->> 'net_paise')::bigint,
                            'cash_variance_paise', v_variance);
end;
$function$;

grant select on v_shift_cash to authenticated;
revoke all on function public.open_shift(uuid, text, bigint) from public;
revoke all on function public.record_cash_movement(uuid, text, text, bigint, text, text) from public;
revoke all on function public.close_shift(uuid, bigint, text) from public;
revoke all on function public.day_close_preview(uuid, date) from public;
revoke all on function public.close_day(uuid, date, text, text) from public;
grant execute on function public.open_shift(uuid, text, bigint) to authenticated;
grant execute on function public.record_cash_movement(uuid, text, text, bigint, text, text) to authenticated;
grant execute on function public.close_shift(uuid, bigint, text) to authenticated;
grant execute on function public.day_close_preview(uuid, date) to authenticated;
grant execute on function public.close_day(uuid, date, text, text) to authenticated;
