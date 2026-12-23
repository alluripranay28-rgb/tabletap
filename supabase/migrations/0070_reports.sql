-- 0070 — business reports (module 66).
--
-- v_daily_sales and v_daily_collections already carry a business_date, so a
-- date range is a filter the screen can apply and nothing new is needed for
-- them. The other four questions an owner asks have no date dimension at
-- all: v_item_performance and v_staff_performance are lifetime totals, and
-- "when am I busy" and "which tables earn" were never asked.
--
-- A lifetime total cannot answer "is this dish selling better than last
-- month", which is the only version of the question worth asking.
--
-- NOT security definer, deliberately. These are plain stable SQL functions,
-- so they run as the caller and the 0020 policies apply to every table they
-- touch — one restaurant cannot read another's through them, and no tenant
-- check has to be written by hand and kept right. A definer function here
-- would be re-implementing RLS in six places.
--
-- Both ends of the range are inclusive, because an owner asking for the 1st
-- to the 31st means the 31st.
--
-- Business date, not UTC date: a bill settled at 00:30 belongs to the night
-- before, and the branch's own timezone is what decides that. Every report
-- here uses the same expression as v_daily_sales for exactly that reason.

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
   where (oi.created_at at time zone b.timezone)::date between p_from and p_to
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
     where (oi.created_at at time zone b.timezone)::date between p_from and p_to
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
   where (o.placed_at at time zone b.timezone)::date between p_from and p_to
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
     where oi.served_by is not null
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
     where sr.assigned_waiter_id is not null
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
   where (p_branch is null or s.branch_id = p_branch or s.branch_id is null)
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
     where (ds.opened_at at time zone b.timezone)::date between p_from and p_to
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

revoke all on function public.report_items(date, date, uuid) from public;
revoke all on function public.report_categories(date, date, uuid) from public;
revoke all on function public.report_busy(date, date, uuid) from public;
revoke all on function public.report_staff(date, date, uuid) from public;
revoke all on function public.report_tables(date, date, uuid) from public;
grant execute on function public.report_items(date, date, uuid) to authenticated;
grant execute on function public.report_categories(date, date, uuid) to authenticated;
grant execute on function public.report_busy(date, date, uuid) to authenticated;
grant execute on function public.report_staff(date, date, uuid) to authenticated;
grant execute on function public.report_tables(date, date, uuid) to authenticated;
