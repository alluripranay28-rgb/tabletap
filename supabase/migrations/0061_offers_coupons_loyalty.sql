-- 0061 — offers, coupons and loyalty points.
--
-- Three tables that have had a full schema and no way to use them. They are
-- one migration because they are one thing at the till: somebody says "I have
-- a code" or "put it on my points", and a discount lands on the bill.
--
-- Everything goes through invoice_discounts, the table every other discount
-- already uses, so recalculate_invoice, the audit trail, void, reopen and the
-- permanent record all keep working without knowing coupons exist.
--
-- A coupon does NOT go through the staff discount ceiling, and that is a
-- deliberate difference from apply_bill_discount. A ceiling exists to bound
-- what an employee may give away at their own discretion. A coupon is the
-- restaurant's own published offer with its own limits — validity window,
-- usage caps, minimum spend — set by the owner in advance. Making a cashier
-- ask an owner's permission to honour the owner's own voucher would be a
-- queue at the till for nothing.

-- What an offer is worth against a given base. Separate because three paths
-- need the identical arithmetic and must not drift.
create or replace function app.offer_discount_paise(p_offer_id uuid, p_base_paise bigint)
returns bigint
language sql
stable
security definer
set search_path to 'public', 'app'
as $function$
  select least(
    case when o.discount_kind = 'percent'
         then (p_base_paise * o.percent_bp) / 10000
         else o.flat_paise end,
    coalesce(o.max_discount_paise, 9223372036854775807),
    p_base_paise                     -- never more than what it is applied to
  )
  from offers o where o.id = p_offer_id;
$function$;

-- The part of an invoice an offer applies to: the whole taxable amount, or
-- only the lines in its categories or its items.
create or replace function app.offer_base_paise(p_offer_id uuid, p_invoice_id uuid)
returns bigint
language plpgsql
stable
security definer
set search_path to 'public', 'app'
as $function$
declare o record; v_base bigint;
begin
  select * into o from offers where id = p_offer_id;
  if not found then return 0; end if;

  if o.applies_to = 'bill' then
    select taxable_paise into v_base from invoices where id = p_invoice_id;
    return coalesce(v_base, 0);
  end if;

  -- invoice_lines carries no item_id — only order_item_id — so a scoped
  -- offer has to reach the menu item through the order.
  select coalesce(sum(il.taxable_paise), 0) into v_base
    from invoice_lines il
    join order_items oi on oi.id = il.order_item_id
    join menu_items mi on mi.id = oi.item_id
   where il.invoice_id = p_invoice_id
     and not il.is_complimentary
     and ((o.applies_to = 'category' and mi.category_id = any (o.target_category_ids))
       or (o.applies_to = 'items'    and mi.id          = any (o.target_item_ids)));
  return coalesce(v_base, 0);
end;
$function$;

-- Whether an offer may be used right now, and why not when it may not.
create or replace function app.offer_blocked_reason(p_offer_id uuid, p_customer_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'app'
as $function$
declare o record; v_used integer;
begin
  select * into o from offers where id = p_offer_id;
  if not found then return 'That offer no longer exists.'; end if;
  if not o.is_active then return 'That offer is switched off.'; end if;
  if o.starts_at is not null and now() < o.starts_at then return 'That offer has not started yet.'; end if;
  if o.ends_at   is not null and now() > o.ends_at   then return 'That offer has expired.'; end if;

  -- Day and time windows are the happy-hour case: an offer that is real but
  -- not right now.
  if not (extract(dow from now())::smallint = any (o.active_days)) then
    return 'That offer does not run today.';
  end if;
  if o.active_from is not null and o.active_to is not null then
    if not (localtime between o.active_from and o.active_to) then
      return 'That offer runs between ' || to_char(o.active_from, 'HH12:MIam')
             || ' and ' || to_char(o.active_to, 'HH12:MIam') || '.';
    end if;
  end if;

  if o.usage_limit_total is not null and o.usage_count >= o.usage_limit_total then
    return 'That offer has been fully taken up.';
  end if;

  if o.usage_limit_per_customer is not null and p_customer_id is not null then
    select count(*) into v_used from coupon_redemptions cr
      join coupons c on c.id = cr.coupon_id
     where cr.customer_id = p_customer_id and c.offer_id = p_offer_id;
    if v_used >= o.usage_limit_per_customer then
      return 'This guest has already used that offer.';
    end if;
  end if;

  return null;
end;
$function$;

-- redeem_code — a guest hands over a code. It may be a one-off coupon or the
-- public code of an offer; the person at the till does not know which and
-- should not have to.
create or replace function public.redeem_code(p_invoice_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  inv        record;
  cpn        record;
  v_offer    uuid;
  v_customer uuid;
  v_base     bigint;
  v_amount   bigint;
  v_blocked  text;
  v_staff    uuid := app.current_staff_id();
  v_discount uuid;
  v_code     text := upper(btrim(p_code));
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if v_code = '' then
    raise exception 'which code?' using errcode = 'invalid_parameter_value';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'bill.discount');

  if inv.status not in ('issued','partially_paid','reopened','draft') then
    raise exception 'invoice is % and cannot be discounted', inv.status
      using errcode = 'invalid_parameter_value';
  end if;

  select customer_id into v_customer from dining_sessions where id = inv.session_id;

  -- A code already used on this bill, twice over, is the double-click case.
  if exists (select 1 from invoice_discounts
              where invoice_id = p_invoice_id and coupon_code = v_code and reversed_at is null) then
    return jsonb_build_object('applied', false, 'reason', 'That code is already on this bill.');
  end if;

  select * into cpn from coupons
   where restaurant_id = inv.restaurant_id and upper(code) = v_code
   for update;

  if found then
    if not cpn.is_active then
      return jsonb_build_object('applied', false, 'reason', 'That code has been withdrawn.');
    end if;
    if cpn.valid_from  is not null and now() < cpn.valid_from then
      return jsonb_build_object('applied', false, 'reason', 'That code is not valid yet.');
    end if;
    if cpn.valid_until is not null and now() > cpn.valid_until then
      return jsonb_build_object('applied', false, 'reason', 'That code has expired.');
    end if;
    if cpn.redemption_count >= cpn.max_redemptions then
      return jsonb_build_object('applied', false, 'reason', 'That code has already been used.');
    end if;
    -- A coupon issued to one guest is not a voucher anyone may present.
    if cpn.customer_id is not null and cpn.customer_id is distinct from v_customer then
      return jsonb_build_object('applied', false, 'reason', 'That code belongs to a different guest.');
    end if;
    v_offer := cpn.offer_id;
    if v_offer is null then
      return jsonb_build_object('applied', false, 'reason', 'That code has no offer behind it.');
    end if;
  else
    -- Not a coupon. An offer with a public code anyone may quote.
    select id into v_offer from offers
     where restaurant_id = inv.restaurant_id and upper(code) = v_code;
    if v_offer is null then
      return jsonb_build_object('applied', false, 'reason', 'No such code.');
    end if;
  end if;

  v_blocked := app.offer_blocked_reason(v_offer, v_customer);
  if v_blocked is not null then
    return jsonb_build_object('applied', false, 'reason', v_blocked);
  end if;

  v_base := app.offer_base_paise(v_offer, p_invoice_id);

  -- Minimum spend is tested against the whole bill, not the discounted part:
  -- "spend 500" means the bill, however the offer is scoped.
  if inv.taxable_paise < (select min_order_paise from offers where id = v_offer) then
    return jsonb_build_object('applied', false,
      'reason', 'This bill is below the minimum for that offer.');
  end if;

  if v_base <= 0 then
    return jsonb_build_object('applied', false,
      'reason', 'Nothing on this bill is covered by that offer.');
  end if;

  v_amount := app.offer_discount_paise(v_offer, v_base);
  if v_amount <= 0 then
    return jsonb_build_object('applied', false, 'reason', 'That offer is worth nothing on this bill.');
  end if;

  insert into invoice_discounts (restaurant_id, branch_id, invoice_id, kind, amount_paise,
                                 offer_id, coupon_code, reason, applied_by)
  values (inv.restaurant_id, inv.branch_id, p_invoice_id, 'coupon', v_amount,
          v_offer, v_code,
          (select name from offers where id = v_offer), v_staff)
  returning id into v_discount;

  if cpn.id is not null then
    update coupons set redemption_count = redemption_count + 1 where id = cpn.id;
    insert into coupon_redemptions (restaurant_id, coupon_id, customer_id, invoice_id,
                                    session_id, discount_paise, redeemed_by)
    values (inv.restaurant_id, cpn.id, v_customer, p_invoice_id, inv.session_id, v_amount, v_staff);
  end if;
  update offers set usage_count = usage_count + 1, updated_at = now() where id = v_offer;

  perform app.recalculate_invoice(p_invoice_id);
  select * into inv from invoices where id = p_invoice_id;

  -- The same housekeeping apply_bill_discount does: a payment already asked
  -- for is now for the wrong amount.
  update payments
     set status = 'cancelled', cancelled_at = now(), superseded_at = now()
   where invoice_id = p_invoice_id and status in ('requested','awaiting_verification');

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (inv.restaurant_id, inv.branch_id, 'session', inv.session_id, 'invoice.discounted',
          'invoices', p_invoice_id,
          jsonb_build_object('amount_paise', v_amount, 'total_paise', inv.total_paise,
                             'code', v_code));

  return jsonb_build_object('applied', true, 'discount_id', v_discount,
                            'amount_paise', v_amount, 'total_paise', inv.total_paise,
                            'balance_paise', inv.balance_paise,
                            'offer_name', (select name from offers where id = v_offer));
end;
$function$;

-- A guest's points balance. There is no balance column anywhere: the balance
-- IS the transactions, so it is a view and cannot drift from its own history.
create or replace view v_loyalty_balances
with (security_invoker = true) as
select lt.restaurant_id,
       lt.customer_id,
       c.name  as customer_name,
       c.phone as customer_phone,
       sum(lt.points)::integer as points_balance,
       max(lt.created_at)      as last_activity
  from loyalty_transactions lt
  join customers c on c.id = lt.customer_id
 group by lt.restaurant_id, lt.customer_id, c.name, c.phone;

create or replace function public.redeem_loyalty_points(p_invoice_id uuid, p_points integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  inv        record;
  prog       record;
  v_customer uuid;
  v_balance  integer;
  v_amount   bigint;
  v_staff    uuid := app.current_staff_id();
  v_discount uuid;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(inv.session_id, 'bill.discount');

  if inv.status not in ('issued','partially_paid','reopened','draft') then
    raise exception 'invoice is % and cannot be discounted', inv.status
      using errcode = 'invalid_parameter_value';
  end if;

  select * into prog from loyalty_programs
   where restaurant_id = inv.restaurant_id and is_active limit 1;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'No loyalty programme is running.');
  end if;

  select customer_id into v_customer from dining_sessions where id = inv.session_id;
  if v_customer is null then
    return jsonb_build_object('applied', false,
      'reason', 'Points need a guest. Take their phone number first.');
  end if;

  select coalesce(sum(points), 0)::integer into v_balance
    from loyalty_transactions where customer_id = v_customer;

  if p_points <= 0 then
    raise exception 'how many points?' using errcode = 'invalid_parameter_value';
  end if;
  if p_points > v_balance then
    return jsonb_build_object('applied', false,
      'reason', format('They have %s points, not %s.', v_balance, p_points));
  end if;
  if p_points < prog.min_redeem_points then
    return jsonb_build_object('applied', false,
      'reason', format('At least %s points are needed to redeem.', prog.min_redeem_points));
  end if;

  v_amount := least(p_points::bigint * prog.redeem_value_paise, inv.taxable_paise + inv.tax_paise);
  if v_amount <= 0 then
    return jsonb_build_object('applied', false, 'reason', 'There is nothing left to pay.');
  end if;

  insert into invoice_discounts (restaurant_id, branch_id, invoice_id, kind, amount_paise,
                                 reason, applied_by)
  values (inv.restaurant_id, inv.branch_id, p_invoice_id, 'flat', v_amount,
          format('%s points redeemed', p_points), v_staff)
  returning id into v_discount;

  insert into loyalty_transactions (restaurant_id, customer_id, program_id, kind, points,
                                    invoice_id, reason, performed_by)
  values (inv.restaurant_id, v_customer, prog.id, 'redeem', -p_points, p_invoice_id,
          'redeemed against the bill', v_staff);

  perform app.recalculate_invoice(p_invoice_id);
  select * into inv from invoices where id = p_invoice_id;

  update payments
     set status = 'cancelled', cancelled_at = now(), superseded_at = now()
   where invoice_id = p_invoice_id and status in ('requested','awaiting_verification');

  return jsonb_build_object('applied', true, 'discount_id', v_discount,
                            'amount_paise', v_amount, 'points_left', v_balance - p_points,
                            'total_paise', inv.total_paise, 'balance_paise', inv.balance_paise);
end;
$function$;

-- Points are earned when the bill is actually paid, not when it is raised,
-- and on what the guest paid rather than what was asked for — a discounted
-- bill earns on the discounted figure.
create or replace function public.award_loyalty_points(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  inv        record;
  prog       record;
  v_customer uuid;
  v_points   integer;
  v_staff    uuid := app.current_staff_id();
begin
  select * into inv from invoices where id = p_invoice_id;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  if inv.status <> 'paid' then
    return jsonb_build_object('awarded', false, 'reason', 'That bill is not settled.');
  end if;

  select * into prog from loyalty_programs
   where restaurant_id = inv.restaurant_id and is_active limit 1;
  if not found then
    return jsonb_build_object('awarded', false, 'reason', 'No loyalty programme is running.');
  end if;

  select customer_id into v_customer from dining_sessions where id = inv.session_id;
  if v_customer is null then
    return jsonb_build_object('awarded', false, 'reason', 'No guest on that bill.');
  end if;

  -- Once per invoice. Called twice, by a retry or two cashiers, it must not
  -- pay out twice.
  if exists (select 1 from loyalty_transactions
              where invoice_id = p_invoice_id and kind = 'earn') then
    return jsonb_build_object('awarded', false, 'reason', 'Points were already given for that bill.');
  end if;

  -- earn_rate_per_rupee_cp is in hundredths of a point per rupee, and the
  -- bill is in paise: points = paise/100 rupees x rate/100.
  v_points := ((inv.total_paise * prog.earn_rate_per_rupee_cp) / 10000)::integer;
  if v_points <= 0 then
    return jsonb_build_object('awarded', false, 'reason', 'That bill is too small to earn a point.');
  end if;

  insert into loyalty_transactions (restaurant_id, customer_id, program_id, kind, points,
                                    invoice_id, reason, performed_by, expires_on)
  values (inv.restaurant_id, v_customer, prog.id, 'earn', v_points, p_invoice_id,
          'earned on the bill', v_staff,
          case when prog.points_expiry_days is not null
               then (current_date + prog.points_expiry_days) end);

  return jsonb_build_object('awarded', true, 'points', v_points);
end;
$function$;

revoke all on function app.offer_discount_paise(uuid, bigint) from public;
revoke all on function app.offer_base_paise(uuid, uuid) from public;
revoke all on function app.offer_blocked_reason(uuid, uuid) from public;
revoke all on function public.redeem_code(uuid, text) from public;
revoke all on function public.redeem_loyalty_points(uuid, integer) from public;
revoke all on function public.award_loyalty_points(uuid) from public;
grant execute on function public.redeem_code(uuid, text) to authenticated;
grant execute on function public.redeem_loyalty_points(uuid, integer) to authenticated;
grant execute on function public.award_loyalty_points(uuid) to authenticated;
grant select on v_loyalty_balances to authenticated;
