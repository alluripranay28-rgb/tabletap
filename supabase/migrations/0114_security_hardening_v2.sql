-- Phase 6: report permission gates, existing invoker/RLS semantics, and agent-bound print reporting.
-- Only the validated server agent may report one of its own claimed jobs.
-- Lock the agent and job for the complete check + update, including fallback.
-- Old RPC remains service-only for backwards compatibility during rollout.
create function public.report_print_job_for_agent(
  p_agent_id uuid, p_job_id uuid, p_ok boolean,
  p_error_code text default null, p_error_detail text default null
) returns jsonb language plpgsql security definer
set search_path = public, app, extensions as $$
declare j record;
begin
  select pj.status into j from print_jobs pj
    join print_agents a on a.id = pj.agent_id and a.restaurant_id = pj.restaurant_id and a.branch_id = pj.branch_id
    where pj.id = p_job_id and pj.agent_id = p_agent_id and a.is_active for update of pj;
  if not found then raise exception 'unknown print job' using errcode = '42501'; end if;
  perform 1 from print_agents a where a.id = p_agent_id and a.is_active for share;
  if not found then raise exception 'unknown print job' using errcode = '42501'; end if;
  -- A repeated acknowledgement after a lost HTTP response is safe.
  if j.status = 'printed' and p_ok is true then return jsonb_build_object('ok', true); end if;
  if j.status <> 'printing' then raise exception 'print job is not claimed' using errcode = '55000'; end if;
  return public.report_print_job(p_job_id, p_ok, p_error_code, p_error_detail);
end;
$$;
revoke all on function public.report_print_job_for_agent(uuid,uuid,boolean,text,text) from public, anon, authenticated;
grant execute on function public.report_print_job_for_agent(uuid,uuid,boolean,text,text) to service_role;

-- Existing report shapes and calculation semantics remain unchanged for authorised callers.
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
  case when (select app.staff_can('reports.financial')) then sum(i.gross_paise) else null end                                     as gross_paise,
  case when (select app.staff_can('reports.financial')) then sum(i.item_discount_paise + i.bill_discount_paise) else null end     as discounts_paise,
  case when (select app.staff_can('reports.financial')) then sum(i.complimentary_paise) else null end                             as complimentary_paise,
  case when (select app.staff_can('reports.financial')) then sum(i.tax_paise) else null end                                       as tax_paise,
  sum(i.service_charge_paise)                            as service_charge_paise,
  sum(i.total_paise)                                     as total_paise,
  sum(i.paid_paise)                                      as collected_paise,
  case when (select app.staff_can('reports.financial')) then sum(i.refunded_paise) else null end                                  as refunded_paise,
  sum(i.balance_paise) filter (where i.status in ('issued','partially_paid','reopened'))
                                                         as outstanding_paise,
  case when count(*) filter (where i.status = 'paid') > 0
       then sum(i.total_paise) filter (where i.status = 'paid')
            / count(*) filter (where i.status = 'paid')
       else 0 end                                        as average_order_paise
from ledger i
join branches b on b.id = i.branch_id
where (select app.staff_can('reports.view')) and i.issued_at is not null and i.status <> 'void'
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
where (select app.staff_can('reports.view'))
group by p.restaurant_id, p.branch_id, (p.verified_at at time zone b.timezone)::date, p.method;

-- ---------------------------------------------------------------------
-- Item performance (modules 37, 66)
-- ---------------------------------------------------------------------
create or replace view v_item_performance with (security_invoker = true) as
select
  oi.restaurant_id,
  oi.branch_id,
  oi.item_id,
  oi.item_name_snapshot                                   as item_name,
  count(*)                                                as times_ordered,
  sum(oi.quantity)                                        as units_sold,
  sum(oi.line_total_paise) filter (where not oi.is_complimentary) as revenue_paise,
  count(*) filter (where oi.status = 'cancelled')         as cancelled_count,
  count(*) filter (where oi.is_complimentary)             as complimentary_count,
  -- Median would be better, but avg over a time-bounded query is what the
  -- dashboards actually chart.
  avg(extract(epoch from (oi.ready_at - oi.accepted_at)) / 60)
    filter (where oi.ready_at is not null and oi.accepted_at is not null)
                                                          as avg_prep_minutes,
  min(oi.created_at)                                      as first_ordered_at,
  max(oi.created_at)                                      as last_ordered_at
from order_items oi
where (select app.staff_can('reports.view'))
group by oi.restaurant_id, oi.branch_id, oi.item_id, oi.item_name_snapshot;

-- ---------------------------------------------------------------------
-- Staff performance (module 48)
-- ---------------------------------------------------------------------
create or replace view v_staff_performance with (security_invoker = true) as
select
  s.id                        as staff_id,
  s.restaurant_id,
  s.branch_id,
  s.full_name,
  s.role,
  s.is_on_duty,
  coalesce(duty.total_minutes, 0)        as duty_minutes_total,
  coalesce(duty.sessions_count, 0)       as duty_sessions_count,
  coalesce(served.items_served, 0)       as items_served,
  coalesce(served.tables_served, 0)      as tables_served,
  coalesce(req.requests_handled, 0)      as requests_handled,
  req.avg_response_seconds,
  req.avg_resolution_seconds,
  coalesce(req.escalated_away, 0)        as requests_escalated_away,
  coalesce(ver.payments_verified, 0)     as payments_verified,
  coalesce(cash.cash_collected_paise, 0) as cash_collected_paise
from staff s
left join lateral (
  select sum(duration_minutes) as total_minutes, count(*) as sessions_count
  from staff_duty_sessions d where d.staff_id = s.id
) duty on true
left join lateral (
  select count(*) as items_served, count(distinct oi.session_id) as tables_served
  from order_items oi where oi.served_by = s.id and oi.status = 'served'
) served on true
left join lateral (
  select count(*) filter (where sr.completed_by = s.id)      as requests_handled,
         avg(sr.response_seconds)   filter (where sr.acknowledged_by = s.id) as avg_response_seconds,
         avg(sr.resolution_seconds) filter (where sr.completed_by = s.id)    as avg_resolution_seconds,
         count(*) filter (where sr.assigned_waiter_id = s.id and sr.status = 'escalated') as escalated_away
  from service_requests sr
  where sr.assigned_waiter_id = s.id or sr.completed_by = s.id or sr.acknowledged_by = s.id
) req on true
left join lateral (
  select count(*) as payments_verified
  from payments p where p.verified_by = s.id and p.status = 'verified'
) ver on true
left join lateral (
  select sum(cc.amount_received_paise) as cash_collected_paise
  from cash_collections cc where cc.collected_by = s.id and cc.status = 'collected'
) cash on true
where (select app.staff_can('reports.view')) and s.is_active;

-- ---------------------------------------------------------------------

create or replace function public.report_items(
  p_from date, p_to date, p_branch uuid default null
) returns table (
  item_id uuid, item_name text, category_name text,
  times_ordered bigint, units_sold bigint, revenue_paise bigint,
  complimentary_count bigint, cancelled_count bigint, avg_prep_minutes numeric
)
language sql stable
set search_path to 'public', 'app'
as $function$
  select oi.item_id,
         max(oi.item_name_snapshot) as item_name,
         max(c.name)                as category_name,
         count(*)                                                   as times_ordered,
         sum(oi.quantity) filter (where oi.status <> 'cancelled')    as units_sold,
         coalesce(sum(oi.line_total_paise) filter
           (where not oi.is_complimentary and oi.status <> 'cancelled'), 0) as revenue_paise,
         count(*) filter (where oi.is_complimentary)                 as complimentary_count,
         count(*) filter (where oi.status = 'cancelled')             as cancelled_count,
         round(avg(extract(epoch from (oi.ready_at - oi.accepted_at)) / 60.0)
               filter (where oi.ready_at is not null and oi.accepted_at is not null), 1)
                                                                     as avg_prep_minutes
    from order_items oi
    join branches b on b.id = oi.branch_id
    left join menu_items mi on mi.id = oi.item_id
    left join menu_categories c on c.id = mi.category_id
   where (select app.staff_can('reports.view'))
     and (oi.created_at at time zone b.timezone)::date between p_from and p_to
     and (p_branch is null or oi.branch_id = p_branch)
   group by oi.item_id
   order by revenue_paise desc;
$function$;

create or replace function public.report_categories(
  p_from date, p_to date, p_branch uuid default null
) returns table (
  category_id uuid, category_name text,
  units_sold bigint, revenue_paise bigint, share_bp integer
)
language sql stable
set search_path to 'public', 'app'
as $function$
  with lines as (
    select mi.category_id,
           oi.quantity,
           case when oi.is_complimentary or oi.status = 'cancelled'
                then 0 else oi.line_total_paise end as revenue,
           case when oi.status = 'cancelled' then 0 else oi.quantity end as units
      from order_items oi
      join branches b on b.id = oi.branch_id
      left join menu_items mi on mi.id = oi.item_id
     where (select app.staff_can('reports.view'))
     and (oi.created_at at time zone b.timezone)::date between p_from and p_to
       and (p_branch is null or oi.branch_id = p_branch)
  ), totalled as (
    select category_id, sum(units)::bigint as units_sold, sum(revenue)::bigint as revenue_paise
      from lines group by category_id
  )
  select t.category_id,
         coalesce(c.name, 'Uncategorised') as category_name,
         t.units_sold,
         t.revenue_paise,
         -- Basis points, like every other rate in this schema, so the share
         -- survives being stored or compared without a float creeping in.
         case when sum(t.revenue_paise) over () > 0
              then round(t.revenue_paise * 10000.0 / sum(t.revenue_paise) over ())::integer
              else 0 end as share_bp
    from totalled t
    left join menu_categories c on c.id = t.category_id
   order by t.revenue_paise desc;
$function$;

-- When is the restaurant busy? Returned as one row per weekday-and-hour that
-- had an order, for the screen to pivot into a heat map. Hours with no
-- orders are absent rather than zero: a restaurant that never opens before
-- 11 should not have eleven rows of nothing every day.
create or replace function public.report_busy(
  p_from date, p_to date, p_branch uuid default null
) returns table (
  day_of_week smallint, hour_of_day smallint,
  orders bigint, covers bigint, revenue_paise bigint
)
language sql stable
set search_path to 'public', 'app'
as $function$
  select extract(isodow from (o.placed_at at time zone b.timezone))::smallint as day_of_week,
         extract(hour   from (o.placed_at at time zone b.timezone))::smallint as hour_of_day,
         count(distinct o.id)                                                 as orders,
         coalesce(sum(distinct_guests.guest_count), 0)::bigint                as covers,
         coalesce(sum(o.subtotal_paise), 0)::bigint                           as revenue_paise
    from orders o
    join branches b on b.id = o.branch_id
    left join lateral (
      -- The session's guests count once per session, not once per order:
      -- a table of four that orders three times is four covers, not twelve.
      select ds.guest_count
        from dining_sessions ds
       where ds.id = o.session_id and o.sequence_in_session = 1
    ) distinct_guests on true
   where (select app.staff_can('reports.view'))
     and (o.placed_at at time zone b.timezone)::date between p_from and p_to
     and o.status <> 'cancelled'
     and (p_branch is null or o.branch_id = p_branch)
   group by 1, 2
   order by 1, 2;
$function$;

create or replace function public.report_staff(
  p_from date, p_to date, p_branch uuid default null
) returns table (
  staff_id uuid, full_name text, role text,
  items_served bigint, tables_served bigint, revenue_served_paise bigint,
  requests_handled bigint, avg_response_seconds numeric
)
language sql stable
set search_path to 'public', 'app'
as $function$
  with served as (
    select oi.served_by as staff_id,
           count(*)                         as items_served,
           count(distinct oi.session_id)    as tables_served,
           coalesce(sum(oi.line_total_paise) filter (where not oi.is_complimentary), 0)
                                            as revenue_served_paise
      from order_items oi
      join branches b on b.id = oi.branch_id
     where (select app.staff_can('reports.view'))
       and oi.served_by is not null
       and oi.served_at is not null
       and (oi.served_at at time zone b.timezone)::date between p_from and p_to
       and (p_branch is null or oi.branch_id = p_branch)
     group by oi.served_by
  ), requests as (
    -- response_seconds is written when the request is acknowledged, so this
    -- averages the stored figure rather than recomputing it from timestamps
    -- and risking a second, slightly different definition of "response".
    select sr.assigned_waiter_id as staff_id,
           count(*) as requests_handled,
           round(avg(sr.response_seconds) filter (where sr.response_seconds is not null), 0)
             as avg_response_seconds
      from service_requests sr
      join branches b on b.id = sr.branch_id
     where (select app.staff_can('reports.view'))
       and sr.assigned_waiter_id is not null
       and (sr.requested_at at time zone b.timezone)::date between p_from and p_to
       and (p_branch is null or sr.branch_id = p_branch)
     group by sr.assigned_waiter_id
  )
  select s.id, s.full_name, s.role,
         coalesce(served.items_served, 0),
         coalesce(served.tables_served, 0),
         coalesce(served.revenue_served_paise, 0),
         coalesce(requests.requests_handled, 0),
         requests.avg_response_seconds
    from staff s
    left join served   on served.staff_id = s.id
    left join requests on requests.staff_id = s.id
   where (select app.staff_can('reports.view'))
     and (p_branch is null or s.branch_id = p_branch or s.branch_id is null)
     -- Somebody who did nothing in the period is not a row worth reading;
     -- somebody who left is not a row at all.
     and (coalesce(served.items_served, 0) > 0 or coalesce(requests.requests_handled, 0) > 0)
   order by coalesce(served.revenue_served_paise, 0) desc;
$function$;

-- Which tables earn, and how hard they work.
--
-- Revenue is summed from the items ordered at each table, NOT from the
-- invoice. A merged bill carries one invoice for several tables, so
-- attributing by invoice would credit one table with the whole party and
-- leave the others reading zero. The column is named for what it is: the
-- value of what was ordered there, before the bill's tax and discounts.
create or replace function public.report_tables(
  p_from date, p_to date, p_branch uuid default null
) returns table (
  table_id uuid, table_label text, zone text, seats smallint,
  sessions bigint, covers bigint, items_revenue_paise bigint,
  avg_occupancy_minutes numeric, revenue_per_seat_paise bigint
)
language sql stable
set search_path to 'public', 'app'
as $function$
  with sess as (
    select ds.id, ds.table_id, ds.guest_count, ds.occupancy_minutes
      from dining_sessions ds
      join branches b on b.id = ds.branch_id
     where (select app.staff_can('reports.view'))
       and (ds.opened_at at time zone b.timezone)::date between p_from and p_to
       and (p_branch is null or ds.branch_id = p_branch)
  ), money as (
    select oi.session_id,
           sum(oi.line_total_paise) filter
             (where not oi.is_complimentary and oi.status <> 'cancelled') as revenue
      from order_items oi
     where oi.session_id in (select id from sess)
     group by oi.session_id
  )
  select t.id, t.label, t.zone, t.seats,
         count(sess.id)                                        as sessions,
         coalesce(sum(sess.guest_count), 0)::bigint            as covers,
         coalesce(sum(money.revenue), 0)::bigint               as items_revenue_paise,
         round(avg(sess.occupancy_minutes) filter
           (where sess.occupancy_minutes is not null), 0)      as avg_occupancy_minutes,
         -- What a seat earned over the period. A four-seater taking the same
         -- money as a two-seater is the worse table, and only this column
         -- says so.
         case when t.seats > 0
              then (coalesce(sum(money.revenue), 0) / t.seats)::bigint
              else 0 end                                       as revenue_per_seat_paise
    from restaurant_tables t
    join sess on sess.table_id = t.id
    left join money on money.session_id = sess.id
   group by t.id, t.label, t.zone, t.seats
   order by items_revenue_paise desc;
$function$;

revoke all on function public.report_items(date, date, uuid) from public, anon;
revoke all on function public.report_categories(date, date, uuid) from public, anon;
revoke all on function public.report_busy(date, date, uuid) from public, anon;
revoke all on function public.report_staff(date, date, uuid) from public, anon;
revoke all on function public.report_tables(date, date, uuid) from public, anon;
grant execute on function public.report_items(date, date, uuid) to authenticated;
grant execute on function public.report_categories(date, date, uuid) to authenticated;
grant execute on function public.report_busy(date, date, uuid) to authenticated;
grant execute on function public.report_staff(date, date, uuid) to authenticated;
grant execute on function public.report_tables(date, date, uuid) to authenticated;
