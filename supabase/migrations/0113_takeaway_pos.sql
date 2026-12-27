-- Standalone counter orders do not create dining sessions or physical tables.
create table public.takeaway_orders (
 id uuid primary key default gen_random_uuid(),
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 branch_id uuid not null references public.branches(id) on delete cascade,
 request_id uuid not null,
 ticket_number text not null,
 status text not null default 'pending' check(status in ('pending','preparing','ready','picked_up','rejected')),
 items jsonb not null check(jsonb_typeof(items)='array'),
 restaurant_name text not null, address text, gstin text,
 gross_paise bigint not null check(gross_paise>=0),
 tax_paise bigint not null check(tax_paise>=0),
 total_paise bigint not null check(total_paise>0),
 paid_at timestamptz, payment_method app.payment_method,
 upi_vpa text, upi_payee text,
 created_at timestamptz not null default now(),
 created_by uuid references public.staff(id) on delete set null,
 updated_at timestamptz not null default now(),
 updated_by uuid references public.staff(id) on delete set null,
 rejection_reason text,
 unique(branch_id,request_id), unique(branch_id,ticket_number),
 check ((paid_at is null)=(payment_method is null)),
 check (status <> 'picked_up' or paid_at is not null),
 check (status <> 'rejected' or (paid_at is null and rejection_reason is not null))
);
create index takeaway_active_idx on public.takeaway_orders(branch_id,created_at) where status in ('pending','preparing','ready');
create index takeaway_sales_idx on public.takeaway_orders(branch_id,created_at);
create table public.takeaway_payments (
 order_id uuid primary key references public.takeaway_orders(id) on delete cascade,
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 branch_id uuid not null references public.branches(id) on delete cascade,
 method app.payment_method not null check(method in ('upi','cash','card')),
 amount_paise bigint not null check(amount_paise>0),
 bank_reference text,
 cash_received_paise bigint,
 shift_id uuid references public.shifts(id) on delete restrict,
 verified_by uuid references public.staff(id) on delete set null,
 verified_at timestamptz not null default now(),
 check ((method='cash' and shift_id is not null and cash_received_paise is not null and cash_received_paise>=amount_paise and bank_reference is null)
 or (method<>'cash' and bank_reference is not null and cash_received_paise is null and shift_id is null))
);
create unique index takeaway_payment_reference_idx on public.takeaway_payments(restaurant_id,upper(bank_reference)) where bank_reference is not null;
create index takeaway_payment_day_idx on public.takeaway_payments(branch_id,verified_at);
alter table public.takeaway_orders enable row level security;
alter table public.takeaway_payments enable row level security;
revoke all on public.takeaway_orders,public.takeaway_payments from anon,authenticated;
grant select on public.takeaway_orders,public.takeaway_payments to authenticated;
create policy takeaway_order_read on public.takeaway_orders for select to authenticated using (
 app.tenant_scope(restaurant_id,branch_id) and (app.staff_can('bill.generate') or app.staff_can('order.update_kitchen') or app.staff_can('reports.view')));
create policy takeaway_payment_read on public.takeaway_payments for select to authenticated using (
 app.tenant_scope(restaurant_id,branch_id) and (app.staff_can('bill.generate') or app.staff_can('reports.view')));

-- A shared reference guard prevents a bank credit from paying both a dine-in
-- and a takeaway bill. The advisory lock serializes the two distinct ledgers.
create function app.takeaway_reference_guard() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,app as $$
begin
 if new.bank_reference is null then return new; end if;
 if tg_table_name='payments' then
   if new.status<>'verified' or new.method not in ('upi','card') then return new; end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended(new.restaurant_id::text||':'||upper(new.bank_reference),0));
 if tg_table_name='payments' then
   if exists(select 1 from public.takeaway_payments t where t.restaurant_id=new.restaurant_id and upper(t.bank_reference)=upper(new.bank_reference)) then
     raise exception 'Bank reference already recorded for takeaway' using errcode='unique_violation';
   end if;
 else
   if exists(select 1 from public.payments p where p.restaurant_id=new.restaurant_id and p.status='verified' and upper(p.bank_reference)=upper(new.bank_reference)) then
     raise exception 'Bank reference already recorded for dine-in' using errcode='unique_violation';
   end if;
 end if;
 return new;
end $$;
revoke all on function app.takeaway_reference_guard() from public,anon,authenticated;
create trigger takeaway_reference_check before insert or update of bank_reference on public.takeaway_payments for each row execute function app.takeaway_reference_guard();
create trigger dine_in_takeaway_reference_check before insert or update of status,bank_reference on public.payments for each row execute function app.takeaway_reference_guard();

create function app.takeaway_actor(p_branch uuid,p_permission text) returns uuid
language plpgsql stable security definer set search_path=pg_catalog,public,app as $$
declare actor uuid:=app.current_staff_id();
begin
 if actor is null or not app.staff_in_branch(p_branch) or not app.staff_can(p_permission) then
   raise exception 'Not permitted for takeaway branch or permission %',p_permission using errcode='insufficient_privilege';
 end if;
 return actor;
end $$;
create function app.takeaway_event(o public.takeaway_orders,k text) returns void language sql security definer
set search_path=pg_catalog,public,app as $$
 insert into public.realtime_events(restaurant_id,branch_id,scope,scope_id,event_key,subject_table,subject_id,payload)
 values(o.restaurant_id,o.branch_id,'branch',o.branch_id,k,'takeaway_orders',o.id,jsonb_build_object('ticket_number',o.ticket_number,'status',o.status));
$$;
revoke all on function app.takeaway_actor(uuid,text),app.takeaway_event(public.takeaway_orders,text) from public,anon,authenticated;

create function public.create_takeaway_order(p_branch_id uuid,p_request_id uuid,p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,app as $$
declare actor uuid:=app.takeaway_actor(p_branch_id,'bill.generate'); b record; r record; cfg record;
 o public.takeaway_orders; e jsonb; mi record; v record; aid uuid; a record; g record;
 q int; unit bigint; addons bigint; gross bigint; tax bigint; rate int; lines jsonb:='[]'; names text[];
 sum_gross bigint:=0; sum_tax bigint:=0; sum_total bigint:=0; n int;
begin
 if p_request_id is null or p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 50 or octet_length(p_items::text)>65536 then
   raise exception 'Invalid takeaway cart';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_branch_id::text||':takeaway:'||p_request_id::text,0));
 select * into o from public.takeaway_orders where branch_id=p_branch_id and request_id=p_request_id;
 if found then return to_jsonb(o); end if;
 select * into b from public.branches where id=p_branch_id for update;
 if not found or b.ordering_paused then raise exception 'Branch ordering is paused'; end if;
 if exists(select 1 from public.daily_closings where branch_id=b.id and business_date=(now() at time zone b.timezone)::date) then raise exception 'Business day is closed'; end if;
 select * into r from public.restaurants where id=b.restaurant_id;
 select * into cfg from public.upi_configs where branch_id=b.id and is_current and upi_enabled;
 for e in select value from jsonb_array_elements(p_items) loop
   q:=(e->>'quantity')::int;
   if q is null or q not between 1 and 99 then raise exception 'Invalid quantity'; end if;
   select i.* into mi from public.menu_items i join public.menu_categories c on c.id=i.category_id
    where i.id=(e->>'item_id')::uuid and i.restaurant_id=b.restaurant_id and c.restaurant_id=b.restaurant_id
      and (i.branch_id is null or i.branch_id=b.id) and (c.branch_id is null or c.branch_id=b.id)
      and i.is_active and i.is_available and c.is_active and not c.is_paused
      and (i.unavailable_until is null or i.unavailable_until<=now());
   if not found then raise exception 'Menu item unavailable for this branch'; end if;
   if app.item_orderable_now(mi.id) is not true then raise exception 'Menu item unavailable now'; end if;
   -- Combos have a separate composition/stock model: fail closed rather than misprice.
   if exists(select 1 from public.combo_components where combo_item_id=mi.id) then raise exception 'Combo items are not supported in takeaway yet'; end if;
   unit:=mi.base_price_paise;
   if nullif(e->>'variant_id','') is not null then
     select * into v from public.menu_item_variants where id=(e->>'variant_id')::uuid and item_id=mi.id and restaurant_id=b.restaurant_id and is_available;
     if not found then raise exception 'Variant unavailable'; end if;
   else
     select * into v from public.menu_item_variants where item_id=mi.id and is_default and is_available;
     if not found and exists(select 1 from public.menu_item_variants where item_id=mi.id) then raise exception 'Select an available variant'; end if;
   end if;
   if v.id is not null then unit:=v.price_paise; end if;
   addons:=0; names:='{}';
   if jsonb_typeof(coalesce(e->'addon_ids','[]'))<>'array' or jsonb_array_length(coalesce(e->'addon_ids','[]'))>30 then raise exception 'Invalid add-ons'; end if;
   if (select count(*)<>count(distinct value) from jsonb_array_elements_text(coalesce(e->'addon_ids','[]'))) then raise exception 'Duplicate add-on'; end if;
   for aid in select value::uuid from jsonb_array_elements_text(coalesce(e->'addon_ids','[]')) loop
     select ad.* into a from public.addons ad join public.menu_item_addon_groups mag on mag.group_id=ad.group_id
       join public.addon_groups ag on ag.id=ad.group_id where ad.id=aid and mag.item_id=mi.id and ad.restaurant_id=b.restaurant_id and ag.is_active and ad.is_available;
     if not found then raise exception 'Invalid add-on'; end if;
     addons:=addons+a.price_paise; names:=array_append(names,a.name);
   end loop;
   for g in select ag.*,mag.is_required from public.menu_item_addon_groups mag join public.addon_groups ag on ag.id=mag.group_id where mag.item_id=mi.id and ag.is_active loop
     select count(*) into n from public.addons ad where ad.group_id=g.id and ad.id in(select value::uuid from jsonb_array_elements_text(coalesce(e->'addon_ids','[]')));
     if n<greatest(g.min_select,case when g.is_required then 1 else 0 end) or (g.max_select is not null and n>g.max_select) then raise exception 'Add-on selection does not meet group requirements'; end if;
   end loop;
   gross:=(unit+addons)*q; rate:=coalesce(mi.tax_rate_bp,b.default_tax_rate_bp,0);
   tax:=case when b.prices_include_tax then gross*rate/(10000+rate) else gross*rate/10000 end;
   sum_gross:=sum_gross+gross; sum_tax:=sum_tax+tax; sum_total:=sum_total+gross+case when b.prices_include_tax then 0 else tax end;
   lines:=lines||jsonb_build_array(jsonb_build_object('item_id',mi.id,'name',mi.name,'variant',v.name,'addons',names,
    'quantity',q,'unit_paise',unit+addons,'gross_paise',gross,'tax_paise',tax,'tax_rate_bp',rate,
    'total_paise',gross+case when b.prices_include_tax then 0 else tax end,'instructions',left(e->>'instructions',250),'hsn',mi.hsn_code));
 end loop;
 if sum_total<=0 or sum_total>100000000 then raise exception 'Invalid takeaway total'; end if;
 insert into public.takeaway_orders(restaurant_id,branch_id,request_id,ticket_number,items,restaurant_name,address,gstin,gross_paise,tax_paise,total_paise,created_by,upi_vpa,upi_payee)
 values(b.restaurant_id,b.id,p_request_id,'TA-'||app.next_document_number(b.restaurant_id,b.id,'order')::text,lines,r.name,
 concat_ws(', ',b.address_line1,b.address_line2,b.city,b.state,b.postal_code),coalesce(b.gstin,r.gstin),sum_gross,sum_tax,sum_total,actor,cfg.upi_vpa,cfg.payee_name)
 returning * into o;
 perform app.takeaway_event(o,'order.takeaway_placed');
 return to_jsonb(o);
end $$;

create function public.transition_takeaway(p_order_id uuid,p_status text,p_reason text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,app as $$
declare o public.takeaway_orders; actor uuid;
begin
 select * into o from public.takeaway_orders where id=p_order_id for update;
 if not found then raise exception 'Takeaway ticket not found'; end if;
 actor:=app.takeaway_actor(o.branch_id,case when p_status='picked_up' then 'bill.generate' else 'order.update_kitchen' end);
 if o.status=p_status then return to_jsonb(o); end if;
 if not ((o.status='pending' and p_status='preparing') or (o.status='preparing' and p_status='ready')
     or (o.status='ready' and p_status='picked_up' and o.paid_at is not null)
     or (o.status in ('pending','preparing') and p_status='rejected' and o.paid_at is null and length(trim(coalesce(p_reason,''))) between 3 and 250)) then
   raise exception 'Invalid transition; paid orders cannot be rejected and pickup requires payment';
 end if;
 update public.takeaway_orders set status=p_status,updated_at=now(),updated_by=actor,
 rejection_reason=case when p_status='rejected' then trim(p_reason) else null end where id=o.id returning * into o;
 perform app.takeaway_event(o,'order.takeaway_status'); return to_jsonb(o);
end $$;

create function public.pay_takeaway(p_order_id uuid,p_expected_paise bigint,p_method text,p_reference text default null,p_received_paise bigint default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,app as $$
declare o public.takeaway_orders; actor uuid; sh uuid; ref text; br record; prior record;
begin
 select * into o from public.takeaway_orders where id=p_order_id for update;
 if not found then raise exception 'Takeaway ticket not found'; end if;
 actor:=app.takeaway_actor(o.branch_id,'bill.generate');
 perform app.takeaway_actor(o.branch_id,case when p_method='upi' then 'payment.verify_upi' else 'payment.collect_cash' end);
 if p_method is null or p_method not in ('upi','cash','card') or p_expected_paise is distinct from o.total_paise then raise exception 'Invalid method or amount changed'; end if;
 ref:=case when p_method='card' then 'CARD:'||upper(trim(p_reference)) when p_method='upi' then upper(trim(p_reference)) else null end;
 if o.paid_at is not null then
   select * into prior from public.takeaway_payments where order_id=o.id;
   if prior.method::text=p_method and prior.bank_reference is not distinct from ref and prior.cash_received_paise is not distinct from p_received_paise then return to_jsonb(o); end if;
   raise exception 'Takeaway already paid';
 end if;
 -- Pay at ready/pickup, avoiding the need to refund food rejected during preparation.
 if o.status<>'ready' then raise exception 'Takeaway must be ready before collecting payment'; end if;
 select * into br from public.branches where id=o.branch_id for update;
 if exists(select 1 from public.daily_closings where branch_id=br.id and business_date=(now() at time zone br.timezone)::date) then raise exception 'Business day is closed'; end if;
 if p_method='cash' then
   if p_received_paise is null or p_received_paise<o.total_paise or p_received_paise>100000000 then raise exception 'Invalid cash received'; end if;
   select id into sh from public.shifts where branch_id=o.branch_id and status='open' for update;
   if not found then raise exception 'Open the cash shift before collecting takeaway cash'; end if;
 else
   if p_received_paise is not null or p_reference is null or length(trim(p_reference)) not between 4 and 80 or upper(trim(p_reference)) !~ '^[A-Z0-9][A-Z0-9 ._:/-]*$' then raise exception 'Enter verified bank or terminal reference'; end if;
   if p_method='upi' and o.upi_vpa is null then raise exception 'UPI is not configured'; end if;
 end if;
 insert into public.takeaway_payments(order_id,restaurant_id,branch_id,method,amount_paise,bank_reference,cash_received_paise,shift_id,verified_by)
 values(o.id,o.restaurant_id,o.branch_id,p_method::app.payment_method,o.total_paise,ref,p_received_paise,sh,actor);
 update public.takeaway_orders set paid_at=now(),payment_method=p_method::app.payment_method,updated_at=now(),updated_by=actor where id=o.id returning * into o;
 perform app.takeaway_event(o,'payment.takeaway_verified'); return to_jsonb(o);
end $$;
revoke all on function public.create_takeaway_order(uuid,uuid,jsonb),public.transition_takeaway(uuid,text,text),public.pay_takeaway(uuid,bigint,text,text,bigint) from public,anon;
grant execute on function public.create_takeaway_order(uuid,uuid,jsonb),public.transition_takeaway(uuid,text,text),public.pay_takeaway(uuid,bigint,text,text,bigint) to authenticated;

-- Combined accounting; existing views retain their column contracts.
create or replace view v_daily_sales with (security_invoker = true) as
with ledger as (
 select restaurant_id,branch_id,issued_at,status::text status,gross_paise,item_discount_paise,bill_discount_paise,complimentary_paise,tax_paise,service_charge_paise,total_paise,paid_paise,refunded_paise,balance_paise from invoices
 union all
 select restaurant_id,branch_id,created_at,case when paid_at is null then 'issued' else 'paid' end,gross_paise,0::bigint,0::bigint,0::bigint,tax_paise,0::bigint,total_paise,case when paid_at is null then 0 else total_paise end,0::bigint,case when paid_at is null then total_paise else 0 end from takeaway_orders where status<>'rejected'
)
select
  i.restaurant_id,
  i.branch_id,
  (i.issued_at at time zone b.timezone)::date            as business_date,
  count(*) filter (where i.status = 'paid')              as paid_invoices,
  count(*)                                               as invoices,
  sum(i.gross_paise)                                     as gross_paise,
  sum(i.item_discount_paise + i.bill_discount_paise)     as discounts_paise,
  sum(i.complimentary_paise)                             as complimentary_paise,
  sum(i.tax_paise)                                       as tax_paise,
  sum(i.service_charge_paise)                            as service_charge_paise,
  sum(i.total_paise)                                     as total_paise,
  sum(i.paid_paise)                                      as collected_paise,
  sum(i.refunded_paise)                                  as refunded_paise,
  sum(i.balance_paise) filter (where i.status in ('issued','partially_paid','reopened'))
                                                         as outstanding_paise,
  case when count(*) filter (where i.status = 'paid') > 0
       then sum(i.total_paise) filter (where i.status = 'paid')
            / count(*) filter (where i.status = 'paid')
       else 0 end                                        as average_order_paise
from ledger i
join branches b on b.id = i.branch_id
where i.issued_at is not null and i.status <> 'void'
group by i.restaurant_id, i.branch_id, (i.issued_at at time zone b.timezone)::date;

create or replace view v_daily_collections with (security_invoker = true) as
with ledger as (
 select restaurant_id,branch_id,verified_at,method,amount_paise from payments where status='verified'
 union all select restaurant_id,branch_id,verified_at,method,amount_paise from takeaway_payments
)
select
  p.restaurant_id,
  p.branch_id,
  (p.verified_at at time zone b.timezone)::date  as business_date,
  p.method,
  count(*)                                       as payment_count,
  sum(p.amount_paise)                            as collected_paise
from ledger p
join branches b on b.id = p.branch_id
group by p.restaurant_id, p.branch_id, (p.verified_at at time zone b.timezone)::date, p.method;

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
  select sum(x.amount_received_paise) as collected_paise, count(*) as collection_count
    from (
      select cc.amount_received_paise from cash_collections cc where cc.shift_id=s.id and cc.status='collected'
      union all select t.amount_paise from takeaway_payments t where t.shift_id=s.id and t.method='cash'
    ) x
) c on true
left join lateral (
  select sum(cm.amount_paise) filter (where cm.direction = 'in')  as in_paise,
         sum(cm.amount_paise) filter (where cm.direction = 'out') as out_paise
    from cash_movements cm
   where cm.shift_id = s.id
) m on true;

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
  select * into sh from shifts where id = p_shift_id and restaurant_id = cs.restaurant_id for update;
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
        from (select restaurant_id,branch_id,gross_paise,item_discount_paise,bill_discount_paise,complimentary_paise,tax_paise,service_charge_paise,total_paise,voided_at,issued_at from invoices
        union all select restaurant_id,branch_id,gross_paise,0::bigint,0::bigint,0::bigint,tax_paise,0::bigint,total_paise,null::timestamptz,created_at from takeaway_orders where status<>'rejected') i
       where i.branch_id = p_branch_id and i.voided_at is null
         and (i.issued_at at time zone b.timezone)::date = v_date),
    'collections', (
      select jsonb_build_object(
        'upi_paise', coalesce(sum(p.amount_paise) filter (where p.method = 'upi'), 0),
        'cash_paise', coalesce(sum(p.amount_paise) filter (where p.method = 'cash'), 0),
        'other_paise', coalesce(sum(p.amount_paise)
                        filter (where p.method not in ('upi','cash')), 0))
        from (select branch_id,method,amount_paise,status::text,verified_at from payments
        union all select branch_id,method,amount_paise,'verified'::text,verified_at from takeaway_payments) p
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
                             and (i.issued_at at time zone b.timezone)::date = v_date) + (select count(*) from takeaway_orders t where t.branch_id=p_branch_id and t.status not in ('rejected','picked_up') and t.paid_at is null),
      'unpaid_amount_paise', (select coalesce(sum(i.balance_paise), 0) from invoices i
                               where i.branch_id = p_branch_id and i.voided_at is null
                                 and i.balance_paise > 0
                                 and (i.issued_at at time zone b.timezone)::date = v_date) + (select coalesce(sum(t.total_paise),0) from takeaway_orders t where t.branch_id=p_branch_id and t.status not in ('rejected','picked_up') and t.paid_at is null),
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
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id for update;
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
