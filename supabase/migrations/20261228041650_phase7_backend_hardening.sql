-- Phase 7: additive, development-only backend changes. No data cleanup.
-- These SELECT policies use precisely the same JWT-derived bill group as
-- app.customer_scope(), but an uncorrelated subquery can be evaluated once.
-- Other policies, write permissions, staff policies, and service grants stay put.
alter policy orders_customer_select on public.orders using
  (session_id in (select app.sessions_in_bill_group((select app.current_dining_session_id()))));
alter policy order_items_customer_select on public.order_items using
  (session_id in (select app.sessions_in_bill_group((select app.current_dining_session_id()))));
alter policy service_requests_customer_select on public.service_requests using
  (session_id in (select app.sessions_in_bill_group((select app.current_dining_session_id()))));
alter policy payments_customer_select on public.payments using
  (session_id in (select app.sessions_in_bill_group((select app.current_dining_session_id()))));

-- Narrow indexes for known report range predicates; no blanket advisor changes
-- or index deletion. Existing session/order indexes continue to serve snapshots.
create index if not exists order_items_branch_created_phase7_idx on public.order_items(branch_id, created_at);
create index if not exists order_items_branch_served_phase7_idx on public.order_items(branch_id, served_at)
  where served_at is not null and served_by is not null;
create index if not exists service_requests_branch_requested_phase7_idx on public.service_requests(branch_id, requested_at)
  where assigned_waiter_id is not null;
create index if not exists dining_sessions_branch_opened_phase7_idx on public.dining_sessions(branch_id, opened_at);
alter function app.website_text_is_safe(text) set search_path = pg_catalog;

create or replace function public.guest_session_snapshot()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  with scoped as materialized (
    select app.sessions_in_bill_group(app.current_dining_session_id()) as session_id
  )
  select case when app.current_dining_session_id() is null then null
    else jsonb_build_object(
      'version', public.guest_session_version(),
      'server_now', statement_timestamp(),
      -- Use the immutable invoice membership, not a table label or a
      -- caller-provided invoice ID. All joins still obey guest RLS.
      'receipt_token', (
        select rc.public_token
        from public.invoice_sessions ins
        join public.invoices i on i.id = ins.invoice_id
        join public.receipts rc on rc.invoice_id = i.id
        where ins.session_id = app.current_dining_session_id()
          and i.status = 'paid' and i.balance_paise = 0
          and (rc.expires_at is null or rc.expires_at > now())
        order by rc.issued_at desc, rc.id desc limit 1
      ),
      'orders', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.sequence_in_session, o.id)
        from (
          select r.id, r.order_number, r.sequence_in_session, r.status,
                 r.placed_at, r.promised_minutes,
                 coalesce(r.estimated_ready_at, r.placed_at + make_interval(mins => r.promised_minutes)) as estimated_ready_at,
                 coalesce((
                   select jsonb_agg(to_jsonb(i) order by i.id)
                   from (
                     select id, item_name_snapshot, variant_name_snapshot,
                            quantity, status, line_total_paise
                     from public.order_items
                     where order_id = r.id
                   ) i
                 ), '[]'::jsonb) as order_items
          from public.orders r
          where r.session_id in (select session_id from scoped)
        ) o
      ), '[]'::jsonb),
      'preview', (
        select to_jsonb(b) from (
          select session_id, table_label, session_status, bill_requested_at,
                 total_items, served_items, outstanding_items, billing_eligible,
                 gross_paise, estimated_tax_paise, estimated_total_paise,
                 invoice_id, invoice_number, invoice_status,
                 invoice_total_paise, invoice_balance_paise
          from public.v_session_bill_preview
          where session_id = app.current_dining_session_id()
        ) b
      ),
      'requests', coalesce((
        select jsonb_agg(to_jsonb(s) order by s.requested_at, s.id)
        from (
          select id, type_label_snapshot as type_label, status, requested_at
          from public.service_requests
          where session_id in (select session_id from scoped)
            and status in ('open', 'acknowledged', 'escalated')
        ) s
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(to_jsonb(p) - 'created_at' order by p.created_at desc, p.id)
        from (
          select id, method, status, amount_paise, payment_reference,
                 upi_intent_url, upi_payee_snapshot, claimed_at, claimed_utr,
                 rejection_reason, created_at
          from public.payments
          where session_id in (select session_id from scoped)
        ) p
      ), '[]'::jsonb)
    ) end;
$$;

revoke all on function public.guest_session_snapshot() from public, authenticated, service_role;
grant execute on function public.guest_session_snapshot() to anon;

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
     and oi.created_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and oi.created_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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
     and oi.created_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and oi.created_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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
     and o.placed_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and o.placed_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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
       and oi.served_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and oi.served_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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
       and sr.requested_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and sr.requested_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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
       and ds.opened_at >= (p_from::timestamp at time zone 'UTC') - interval '1 day'
     and ds.opened_at < ((p_to + 1)::timestamp at time zone 'UTC') + interval '1 day'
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

-- One consistent, invoker/RLS report read in place of seven HTTP requests.
-- The existing individual RPCs and views still remain available to all old clients.
create function public.report_dashboard_phase7(p_from date, p_to date, p_branch uuid default null)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public, app
as $$
  with panels as (
    select jsonb_build_object(
      'daily', coalesce((select jsonb_agg(to_jsonb(q) order by q.business_date)
        from (select * from public.v_daily_sales where business_date between p_from and p_to
        and (p_branch is null or branch_id = p_branch) order by business_date limit 1001) q), '[]'::jsonb),
      'collections', coalesce((select jsonb_agg(to_jsonb(q))
        from (select * from public.v_daily_collections where business_date between p_from and p_to
        and (p_branch is null or branch_id = p_branch) limit 1001) q), '[]'::jsonb),
      'items', coalesce((select jsonb_agg(to_jsonb(q) order by q.revenue_paise desc)
        from (select * from public.report_items(p_from,p_to,p_branch) limit 1001) q), '[]'::jsonb),
      'categories', coalesce((select jsonb_agg(to_jsonb(q) order by q.revenue_paise desc)
        from (select * from public.report_categories(p_from,p_to,p_branch) limit 1001) q), '[]'::jsonb),
      'busy', coalesce((select jsonb_agg(to_jsonb(q) order by q.day_of_week,q.hour_of_day)
        from (select * from public.report_busy(p_from,p_to,p_branch) limit 1001) q), '[]'::jsonb),
      'staff', coalesce((select jsonb_agg(to_jsonb(q) order by q.revenue_served_paise desc)
        from (select * from public.report_staff(p_from,p_to,p_branch) limit 1001) q), '[]'::jsonb),
      'tables', coalesce((select jsonb_agg(to_jsonb(q) order by q.items_revenue_paise desc)
        from (select * from public.report_tables(p_from,p_to,p_branch) limit 1001) q), '[]'::jsonb)
    ) as data
  )
  -- Oversized panels use the previous endpoints and their normal API row caps.
  select case when exists (select 1 from jsonb_each(panels.data) p
    where jsonb_array_length(p.value) > 1000) then null else panels.data end
  from panels;
$$;
revoke all on function public.report_dashboard_phase7(date,date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.report_dashboard_phase7(date,date,uuid) to authenticated;

-- Lease only Phase 7 claims, so legacy sending rows are never blindly replayed.
-- An interrupted delivery may be retried after five minutes while still fresh.
-- A lost acknowledgement can produce a duplicate; native ID deduplication and
-- browser notification tags help, but exactly-once external delivery is impossible.
alter table public.notification_deliveries add column if not exists phase7_claimed_at timestamptz;
create index if not exists notification_deliveries_phase7_lease_idx
  on public.notification_deliveries(phase7_claimed_at)
  where channel='web_push' and status='sending' and phase7_claimed_at is not null;

create function public.claim_push_batch_phase7(p_limit integer default 4)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, app
as $$
declare v_batch jsonb; v_result jsonb;
begin
  update public.notification_deliveries d
     set status = case when d.attempt < 4 and n.created_at > now()-interval '10 minutes'
                       and (n.expires_at is null or n.expires_at > now())
                       and n.read_at is null and n.acknowledged_at is null and n.dismissed_at is null
                       then 'queued' else 'skipped' end,
         phase7_claimed_at = null, error_code='lease_expired',
         error_detail='Previous push worker did not acknowledge its lease'
    from public.notifications n
   where n.id=d.notification_id and d.channel='web_push' and d.status='sending'
     and d.phase7_claimed_at < now()-interval '5 minutes';
  v_batch := public.claim_push_batch(greatest(1,least(coalesce(p_limit,4),4)));
  with items as (select value as item from jsonb_array_elements(v_batch)),
  leased as (
    update public.notification_deliveries d set phase7_claimed_at=now()
    from items i where d.id=(i.item->>'delivery_id')::bigint
      and d.channel='web_push' and d.status='sending'
    returning d.id,d.attempt
  )
  select coalesce(jsonb_agg(i.item || jsonb_build_object('claim_attempt',l.attempt)), '[]'::jsonb)
    into v_result from items i join leased l on l.id=(i.item->>'delivery_id')::bigint;
  return v_result;
end;
$$;
revoke all on function public.claim_push_batch_phase7(integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_push_batch_phase7(integer) to service_role;

create function public.record_push_result_phase7(p_delivery_id bigint,p_claim_attempt integer,
  p_sent integer,p_error_code text,p_error_detail text,p_gone uuid[],p_succeeded uuid[],p_failed uuid[])
returns boolean language plpgsql security definer set search_path = pg_catalog, public, app
as $$
begin
  perform 1 from public.notification_deliveries d where d.id=p_delivery_id and d.channel='web_push'
    and d.status='sending' and d.attempt=p_claim_attempt and d.phase7_claimed_at is not null for update;
  if not found then return false; end if;
  perform public.record_push_result(p_delivery_id,p_sent,p_error_code,p_error_detail,p_gone,p_succeeded);
  if cardinality(p_failed)>0 then perform public.record_push_failures(p_failed); end if;
  update public.notification_deliveries set phase7_claimed_at=null where id=p_delivery_id;
  return true;
end;
$$;
revoke all on function public.record_push_result_phase7(bigint,integer,integer,text,text,uuid[],uuid[],uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.record_push_result_phase7(bigint,integer,integer,text,text,uuid[],uuid[],uuid[]) to service_role;
