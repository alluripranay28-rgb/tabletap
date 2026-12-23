-- =====================================================================
-- 0021_views.sql
-- Read models for the dashboards and reports.
--
-- Every view is created WITH (security_invoker = true). Without it a view
-- runs with its owner's rights and would quietly bypass all of 0020 —
-- the single easiest way to leak one restaurant's data to another.
-- Modules: 9, 10, 16, 37, 38, 45, 48, 61, 66
-- =====================================================================

-- ---------------------------------------------------------------------
-- Floor plan (module 16)
-- ---------------------------------------------------------------------
create view v_floor_plan with (security_invoker = true) as
select
  t.id                        as table_id,
  t.restaurant_id,
  t.branch_id,
  t.label,
  t.zone,
  t.seats,
  t.state,
  t.pos_x, t.pos_y, t.shape,
  t.ordering_disabled,
  s.id                        as session_id,
  s.status                    as session_status,
  s.opened_at,
  s.guest_count,
  s.session_group_id,
  s.bill_requested_at,
  w.id                        as waiter_id,
  w.full_name                 as waiter_name,
  w.is_on_duty                as waiter_on_duty,
  -- Live money on the table, before any invoice exists.
  coalesce(oi.running_total_paise, 0)   as running_total_paise,
  coalesce(oi.items_total, 0)           as items_total,
  coalesce(oi.items_outstanding, 0)     as items_outstanding,
  r.id                        as reservation_id,
  r.guest_name                as reserved_for_name,
  r.reserved_for,
  c.id                        as cleaning_task_id,
  c.status                    as cleaning_status,
  case when s.opened_at is null then null
       else (extract(epoch from (now() - s.opened_at)) / 60)::integer end as occupied_minutes
from restaurant_tables t
left join dining_sessions s
       on s.id = t.current_session_id
      and s.status in ('open','billing','settled')
left join staff w on w.id = s.primary_waiter_id
left join lateral (
  select
    sum(i.line_total_paise) filter (where i.status <> 'cancelled' and not i.is_complimentary)
                                                              as running_total_paise,
    count(*) filter (where i.status <> 'cancelled')            as items_total,
    count(*) filter (where i.status not in ('served','cancelled')) as items_outstanding
  from order_items i
  where i.session_id = s.id
) oi on true
left join lateral (
  select rr.id, rr.guest_name, rr.reserved_for
  from reservations rr
  where rr.table_id = t.id
    and rr.status in ('pending','confirmed')
    and rr.reserved_for between now() - interval '30 minutes' and now() + interval '4 hours'
  order by rr.reserved_for
  limit 1
) r on true
left join lateral (
  select cc.id, cc.status
  from table_cleaning_tasks cc
  where cc.table_id = t.id and cc.status in ('pending','in_progress')
  order by cc.requested_at desc
  limit 1
) c on true
where t.is_active;

comment on view v_floor_plan is 'Module 16 floor plan: one row per table with live occupancy, waiter, running total and cleaning state.';

-- ---------------------------------------------------------------------
-- Kitchen queue (module 9)
-- ---------------------------------------------------------------------
create view v_kitchen_queue with (security_invoker = true) as
select
  oi.id                       as order_item_id,
  oi.restaurant_id,
  oi.branch_id,
  oi.session_id,
  oi.order_id,
  o.order_number,
  o.sequence_in_session,
  o.is_priority,
  o.placed_at,
  t.label                     as table_label,
  ks.id                       as station_id,
  ks.name                     as station_name,
  oi.item_name_snapshot,
  oi.variant_name_snapshot,
  oi.quantity,
  oi.cooking_instructions,
  oi.status,
  oi.prep_minutes,
  oi.is_complimentary,
  string_agg(oa.addon_name_snapshot, ', ' order by oa.addon_name_snapshot) as addons,
  -- Minutes since the order was placed, and how far past the promise it is.
  (extract(epoch from (now() - o.placed_at)) / 60)::integer           as age_minutes,
  greatest(0, (extract(epoch from (now() - o.placed_at)) / 60)::integer
              - (oi.prep_minutes + coalesce(b.prep_time_padding_min, 0)))
                                                                      as minutes_overdue,
  o.sequence_in_session > 1   as is_additional_order
from order_items oi
join orders o   on o.id = oi.order_id
join restaurant_tables t on t.id = o.table_id
join branches b on b.id = oi.branch_id
left join kitchen_stations ks on ks.id = oi.station_id
left join order_item_addons oa on oa.order_item_id = oi.id
where oi.status in ('pending','accepted','preparing','ready')
group by oi.id, o.id, t.label, ks.id, ks.name, b.prep_time_padding_min;

-- ---------------------------------------------------------------------
-- Waiter worklist (module 10). Only what this waiter is responsible for.
-- ---------------------------------------------------------------------
create view v_waiter_worklist with (security_invoker = true) as
select
  'food_ready'::text          as task_kind,
  oi.id                       as task_id,
  oi.restaurant_id, oi.branch_id, oi.session_id,
  t.label                     as table_label,
  oi.item_name_snapshot       as summary,
  null::bigint                as amount_paise,
  1                           as priority,
  oi.ready_at                 as since,
  ds.primary_waiter_id        as waiter_id
from order_items oi
join dining_sessions ds on ds.id = oi.session_id
join restaurant_tables t on t.id = ds.table_id
where oi.status = 'ready'

union all
select
  'service_request', sr.id, sr.restaurant_id, sr.branch_id, sr.session_id,
  t.label, sr.type_label_snapshot, null::bigint, sr.priority, sr.requested_at,
  coalesce(sr.escalated_to_id, sr.assigned_waiter_id)
from service_requests sr
join restaurant_tables t on t.id = sr.table_id
where sr.status in ('open','acknowledged')

union all
-- amount_paise rather than a formatted string: money is formatted once, in
-- the application, with Indian digit grouping. A view that renders rupees
-- into text forces every reader to parse them back out.
select
  'cash_collection', cc.id, cc.restaurant_id, cc.branch_id, cc.session_id,
  t.label, 'Collect cash', cc.amount_due_paise, 1, cc.requested_at,
  cc.assigned_waiter_id
from cash_collections cc
join dining_sessions ds on ds.id = cc.session_id
join restaurant_tables t on t.id = ds.table_id
where cc.status = 'requested'

union all
select
  'table_cleaning', ct.id, ct.restaurant_id, ct.branch_id, ct.session_id,
  t.label, 'Clean table', null::bigint, 2, ct.requested_at, ct.assigned_waiter_id
from table_cleaning_tasks ct
join restaurant_tables t on t.id = ct.table_id
where ct.status in ('pending','in_progress');

-- ---------------------------------------------------------------------
-- Bill preview (modules 20, 21, 22). What the customer sees before an
-- invoice exists, including the billing gate's reasoning.
-- ---------------------------------------------------------------------
create view v_session_bill_preview with (security_invoker = true) as
select
  ds.id                       as session_id,
  ds.restaurant_id,
  ds.branch_id,
  ds.session_group_id,
  t.label                     as table_label,
  ds.status                   as session_status,
  ds.bill_requested_at,
  g.total_items,
  g.served_items,
  g.outstanding_items,
  g.eligible                  as billing_eligible,
  coalesce(sums.gross_paise, 0)         as gross_paise,
  coalesce(sums.complimentary_paise, 0) as complimentary_paise,
  coalesce(sums.tax_paise, 0)           as estimated_tax_paise,
  coalesce(sums.gross_paise, 0) + coalesce(sums.tax_paise, 0) as estimated_total_paise,
  inv.id                      as invoice_id,
  inv.invoice_number,
  inv.status                  as invoice_status,
  inv.total_paise             as invoice_total_paise,
  inv.balance_paise           as invoice_balance_paise
from dining_sessions ds
join restaurant_tables t on t.id = ds.table_id
cross join lateral app.session_billing_eligible(ds.id) g
left join lateral (
  select
    sum(oi.line_total_paise) filter (where not oi.is_complimentary)      as gross_paise,
    sum(oi.line_total_paise) filter (where oi.is_complimentary)          as complimentary_paise,
    sum((oi.line_total_paise * oi.tax_rate_bp) / 10000)
      filter (where not oi.is_complimentary)                            as tax_paise
  from order_items oi
  where oi.session_id in (select app.sessions_in_bill_group(ds.id))
    and oi.status <> 'cancelled'
) sums on true
left join lateral (
  select i.* from invoices i
  where i.session_id = ds.id
    and i.status in ('draft','issued','partially_paid','reopened','paid')
  order by i.created_at desc limit 1
) inv on true;

-- ---------------------------------------------------------------------
-- Cashier queue (module 45)
-- ---------------------------------------------------------------------
create view v_cashier_queue with (security_invoker = true) as
select
  i.id                        as invoice_id,
  i.restaurant_id, i.branch_id, i.session_id,
  i.invoice_number,
  i.table_label_snapshot      as table_label,
  i.status,
  i.total_paise,
  i.paid_paise,
  i.balance_paise,
  i.issued_at,
  ds.bill_requested_at,
  (select count(*) from payments p
    where p.invoice_id = i.id and p.status = 'awaiting_verification') as pending_verifications,
  (select count(*) from cash_collections cc
    where cc.invoice_id = i.id and cc.status = 'requested')           as pending_cash_requests,
  (select count(*) from invoice_splits s
    where s.invoice_id = i.id and s.status <> 'paid' and s.status <> 'cancelled') as open_splits
from invoices i
join dining_sessions ds on ds.id = i.session_id
where i.status in ('draft','issued','partially_paid','reopened');

-- ---------------------------------------------------------------------
-- Daily sales (modules 37, 49, 66). One row per branch per business date.
-- ---------------------------------------------------------------------
create view v_daily_sales with (security_invoker = true) as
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
from invoices i
join branches b on b.id = i.branch_id
where i.issued_at is not null and i.status <> 'void'
group by i.restaurant_id, i.branch_id, (i.issued_at at time zone b.timezone)::date;

-- Collections split by method, which v_daily_sales cannot show because an
-- invoice may be settled by several methods at once.
create view v_daily_collections with (security_invoker = true) as
select
  p.restaurant_id,
  p.branch_id,
  (p.verified_at at time zone b.timezone)::date  as business_date,
  p.method,
  count(*)                                       as payment_count,
  sum(p.amount_paise)                            as collected_paise
from payments p
join branches b on b.id = p.branch_id
where p.status = 'verified'
group by p.restaurant_id, p.branch_id, (p.verified_at at time zone b.timezone)::date, p.method;

-- ---------------------------------------------------------------------
-- Item performance (modules 37, 66)
-- ---------------------------------------------------------------------
create view v_item_performance with (security_invoker = true) as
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
group by oi.restaurant_id, oi.branch_id, oi.item_id, oi.item_name_snapshot;

-- ---------------------------------------------------------------------
-- Staff performance (module 48)
-- ---------------------------------------------------------------------
create view v_staff_performance with (security_invoker = true) as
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
where s.is_active;

-- ---------------------------------------------------------------------
-- WhatsApp connection status, credential-free (modules 31, 61).
-- The base table's ciphertext columns are not projected here, so this view
-- is what dashboards read and no screen can surface a token.
-- ---------------------------------------------------------------------
create view v_whatsapp_status with (security_invoker = true) as
select
  c.id, c.restaurant_id, c.branch_id, c.provider,
  c.display_phone_number, c.business_name,
  c.connection_status, c.last_verified_at, c.last_error_code,
  c.quality_rating, c.messaging_limit_tier,
  c.token_expires_at,
  (c.access_token_ciphertext is not null) as has_token,
  s.automation_enabled,
  s.paused_by_admin,
  (select count(*) from whatsapp_messages m
    where m.connection_id = c.id and m.status = 'failed'
      and m.queued_at > now() - interval '24 hours')        as failed_last_24h,
  (select count(*) from whatsapp_messages m
    where m.connection_id = c.id and m.status in ('sent','delivered','read')
      and m.queued_at > now() - interval '24 hours')        as sent_last_24h
from whatsapp_connections c
left join whatsapp_settings s on s.restaurant_id = c.restaurant_id;

-- ---------------------------------------------------------------------
-- Platform overview (module 54)
-- ---------------------------------------------------------------------
create view v_platform_overview with (security_invoker = true) as
select
  r.id                        as restaurant_id,
  r.name,
  r.slug,
  r.is_active,
  r.created_at                as onboarded_at,
  sub.status                  as subscription_status,
  p.name                      as plan_name,
  sub.billing_period,
  coalesce(sub.negotiated_price_paise,
           case sub.billing_period
             when 'monthly'     then p.price_monthly_paise
             when 'quarterly'   then p.price_quarterly_paise
             when 'half_yearly' then p.price_half_yearly_paise
             when 'annual'      then p.price_annual_paise
             when 'lifetime'    then p.price_lifetime_paise
           end)               as period_price_paise,
  sub.trial_ends_at,
  sub.current_period_end,
  (select count(*) from branches b where b.restaurant_id = r.id and b.is_active) as branch_count,
  (select count(*) from restaurant_tables t where t.restaurant_id = r.id and t.is_active) as table_count,
  (select count(*) from staff st where st.restaurant_id = r.id and st.is_active) as staff_count,
  (select count(*) from orders o where o.restaurant_id = r.id
     and o.placed_at > now() - interval '30 days')          as orders_last_30d,
  (select coalesce(sum(si.total_paise - si.amount_paid_paise), 0)
     from subscription_invoices si
    where si.restaurant_id = r.id and si.status in ('issued','partially_paid')) as outstanding_saas_paise
from restaurants r
left join subscriptions sub
       on sub.restaurant_id = r.id
      and sub.status in ('trialing','active','past_due','grace')
left join plans p on p.id = sub.plan_id;
