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

-- Wrap the installed closing functions instead of replacing their historical
-- implementations: later migrations may add attendance or other side effects.
alter function public.close_shift(uuid,bigint,text) rename to close_shift_before_takeaway;
revoke all on function public.close_shift_before_takeaway(uuid,bigint,text) from public,anon,authenticated;
create function public.close_shift(p_shift_id uuid,p_counted_cash bigint,p_reason text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,app as $$
declare sh record;
begin
 if app.current_staff_id() is null or not app.staff_can('ops.manage_shift') then raise exception 'you are not allowed to close a shift' using errcode='insufficient_privilege'; end if;
 select * into sh from public.shifts where id=p_shift_id and restaurant_id=app.current_restaurant_id() for update;
 if not found then raise exception 'no such shift' using errcode='no_data_found'; end if;
 return public.close_shift_before_takeaway(p_shift_id,p_counted_cash,p_reason);
end $$;
revoke all on function public.close_shift(uuid,bigint,text) from public,anon;
grant execute on function public.close_shift(uuid,bigint,text) to authenticated;

alter function public.day_close_preview(uuid,date) rename to day_close_preview_before_takeaway;
revoke all on function public.day_close_preview_before_takeaway(uuid,date) from public,anon,authenticated;
create function public.day_close_preview(p_branch_id uuid,p_date date default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,app as $$
declare result jsonb; sales jsonb; collections jsonb; blockers jsonb; s record; p record; u record; b record; d date;
begin
 result:=public.day_close_preview_before_takeaway(p_branch_id,p_date);
 select * into b from public.branches where id=p_branch_id;
 d:=(result->>'business_date')::date;
 select coalesce(sum(gross_paise),0) gross,coalesce(sum(tax_paise),0) tax,coalesce(sum(total_paise),0) total,count(*) qty into s
  from public.takeaway_orders where branch_id=p_branch_id and status<>'rejected' and (created_at at time zone b.timezone)::date=d;
 select coalesce(sum(amount_paise) filter(where method='upi'),0) upi,coalesce(sum(amount_paise) filter(where method='cash'),0) cash,
 coalesce(sum(amount_paise) filter(where method='card'),0) other into p from public.takeaway_payments where branch_id=p_branch_id and (verified_at at time zone b.timezone)::date=d;
 select count(*) qty,coalesce(sum(total_paise),0) total into u from public.takeaway_orders where branch_id=p_branch_id and status not in ('rejected','picked_up') and paid_at is null;
 sales:=result->'sales'; collections:=result->'collections'; blockers:=result->'blockers';
 sales:=sales||jsonb_build_object('gross_paise',(sales->>'gross_paise')::bigint+s.gross,'tax_paise',(sales->>'tax_paise')::bigint+s.tax,'net_paise',(sales->>'net_paise')::bigint+s.total,'invoices',(sales->>'invoices')::bigint+s.qty);
 collections:=collections||jsonb_build_object('upi_paise',(collections->>'upi_paise')::bigint+p.upi,'cash_paise',(collections->>'cash_paise')::bigint+p.cash,'other_paise',(collections->>'other_paise')::bigint+p.other);
 blockers:=blockers||jsonb_build_object('unpaid_invoices',(blockers->>'unpaid_invoices')::bigint+u.qty,'unpaid_amount_paise',(blockers->>'unpaid_amount_paise')::bigint+u.total);
 return result||jsonb_build_object('sales',sales,'collections',collections,'blockers',blockers);
end $$;
revoke all on function public.day_close_preview(uuid,date) from public,anon;
grant execute on function public.day_close_preview(uuid,date) to authenticated;

alter function public.close_day(uuid,date,text,text) rename to close_day_before_takeaway;
revoke all on function public.close_day_before_takeaway(uuid,date,text,text) from public,anon,authenticated;
create function public.close_day(p_branch_id uuid,p_date date default null,p_force_reason text default null,p_notes text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,app as $$
declare b record;
begin
 if app.current_staff_id() is null or not app.staff_can('ops.daily_closing') then raise exception 'you are not allowed to close the day' using errcode='insufficient_privilege'; end if;
 select * into b from public.branches where id=p_branch_id and restaurant_id=app.current_restaurant_id() for update;
 if not found then raise exception 'no such branch' using errcode='no_data_found'; end if;
 return public.close_day_before_takeaway(p_branch_id,p_date,p_force_reason,p_notes);
end $$;
revoke all on function public.close_day(uuid,date,text,text) from public,anon;
grant execute on function public.close_day(uuid,date,text,text) to authenticated;
