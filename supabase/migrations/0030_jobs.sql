-- =====================================================================
-- 0030 — Scheduled work
--
-- Five requirements were waiting on the same absent thing: something that
-- runs on a clock. Reminders and escalations (15), the WhatsApp sender
-- (33, 34), event retention (7), subscription lifecycle and billing (58, 59),
-- and low-stock alerts (50).
--
-- The decisions live here, in SQL, not in the worker. A sweep is a function
-- that finds what is overdue and acts on it; the worker only decides when to
-- call them and carries out the one thing SQL cannot, which is an HTTP request
-- to WhatsApp. That split is what makes the behaviour testable in PGlite with
-- no network and no clock of its own: every sweep takes its cut-off from
-- now(), and the tests move rows into the past rather than waiting.
--
-- Every sweep is idempotent. Running one twice in the same minute must not
-- send two reminders, raise two invoices or trim the same rows twice, because
-- a worker that is restarted mid-run will do exactly that.
-- =====================================================================

-- ---------------------------------------------------------------------
-- What ran, when, and what it did.
--
-- Not a queue: the work is found by querying, not by rows someone enqueued.
-- This is the record a human reads when something did not happen — "the
-- sweep has not run since 3pm" is a different problem from "it ran and found
-- nothing", and without this table they look identical.
-- ---------------------------------------------------------------------
create table job_runs (
  id                bigserial primary key,
  job_name          text not null,
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  duration_ms       integer generated always as (
                      case when finished_at is null then null
                           else greatest(0, (extract(epoch from (finished_at - started_at)) * 1000)::integer)
                      end) stored,
  outcome           text not null default 'running'
                      check (outcome in ('running', 'ok', 'failed')),
  -- What the sweep touched, in its own terms: reminders sent, rows trimmed.
  affected          integer not null default 0,
  detail            jsonb,
  error_message     text
);
create index job_runs_name_idx on job_runs (job_name, started_at desc);

comment on table job_runs is
  'Module 7 and the operational honesty of 15, 33, 50, 58, 59: one row per
   sweep execution. A gap in here is the alert — a sweep that is not running
   looks exactly like a sweep with nothing to do, from every other table.';

alter table job_runs enable row level security;

-- Granted broadly and restricted by policy, as every other table in this
-- schema is. Without this an admin is refused at the privilege layer before
-- the policy is ever consulted: 0025 ran before this table existed.
grant select, insert, update, delete on job_runs to authenticated;
grant usage, select on sequence job_runs_id_seq to authenticated;

-- Only the platform can read the runner's history: it spans every tenant,
-- and a restaurant has no business seeing another's.
create policy job_runs_admin_all on job_runs
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

-- ---------------------------------------------------------------------
-- Reminders and escalation (module 15).
--
-- A service request nobody has acknowledged gets reminded, then escalated to
-- a manager, then — where the restaurant has configured one — to a final
-- role. The windows come from notification_escalation_rules where a rule
-- exists, and from the request type's own columns where it does not, because
-- requirement 13 lets each type carry its own timings.
-- ---------------------------------------------------------------------
create or replace function app.sweep_service_reminders()
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  r           record;
  v_reminded  integer := 0;
  v_escalated integer := 0;
  v_target    uuid;
begin
  for r in
    select
      sr.*,
      t.label                  as type_label,
      coalesce(er.remind_after_seconds,   t.reminder_after_seconds) as remind_after,
      coalesce(er.escalate_after_seconds, t.escalate_after_seconds) as escalate_after,
      coalesce(er.max_reminders, 3)                                 as max_reminders,
      coalesce(er.escalate_to_role, 'manager')                      as escalate_to_role,
      er.final_escalate_to_role,
      er.final_escalate_after_seconds,
      coalesce(er.is_enabled, true)                                 as rule_enabled,
      tb.label                 as table_label,
      extract(epoch from (now() - sr.requested_at))::integer         as age_seconds
    from service_requests sr
    join service_request_types t on t.id = sr.request_type_id
    join restaurant_tables tb on tb.id = sr.table_id
    left join notification_escalation_rules er
           on er.restaurant_id = sr.restaurant_id
          and er.branch_id is not distinct from sr.branch_id
          and er.event_key = 'service.requested'
    where sr.status in ('open', 'acknowledged')
    for update of sr
  loop
    if not r.rule_enabled then
      continue;
    end if;

    -- Escalation first: a request old enough to escalate should not collect
    -- another reminder on the way past.
    if r.status = 'open'
       and r.age_seconds >= r.escalate_after
       and r.escalated_at is null
    then
      -- The least-loaded person in the escalation role, so a busy manager is
      -- not handed everything.
      select s.id into v_target
      from staff s
      where s.restaurant_id = r.restaurant_id
        and s.branch_id is not distinct from r.branch_id
        and s.role = r.escalate_to_role
        and s.is_active and s.is_on_duty
      order by (select count(*) from service_requests o
                 where o.escalated_to_id = s.id and o.status in ('open', 'acknowledged')),
               s.id
      limit 1;

      if v_target is not null then
        update service_requests
           set status = 'escalated', escalated_at = now(), escalated_to_id = v_target
         where id = r.id;

        insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                                   event_key, title, body, priority,
                                   subject_table, subject_id, dedupe_key, payload)
        values (r.restaurant_id, r.branch_id, r.session_id, v_target,
                'service.unattended',
                'Unanswered: ' || r.type_label_snapshot || ' · table ' || r.table_label,
                'Waiting ' || (r.age_seconds / 60) || ' minutes with no answer.',
                1, 'service_requests', r.id,
                'service.unattended:' || r.id || ':' || v_target,
                jsonb_build_object('table_number', r.table_label,
                                   'request_type', r.type_label_snapshot,
                                   'minutes_waiting', (r.age_seconds / 60)::text,
                                   'waiter_name', coalesce(
                                     (select full_name from staff w where w.id = r.assigned_waiter_id),
                                     'nobody')));

        insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                                     subject_table, subject_id, payload)
        values (r.restaurant_id, r.branch_id, 'branch', r.branch_id, 'service.unattended',
                'service_requests', r.id,
                jsonb_build_object('minutes_waiting', r.age_seconds / 60));

        v_escalated := v_escalated + 1;
        continue;
      end if;
      -- No one in that role is on duty: fall through and keep reminding the
      -- waiter rather than silently dropping it.
    end if;

    -- A reminder, at most max_reminders of them, and never twice inside one
    -- reminder window however often the sweep runs.
    if r.status = 'open'
       and r.age_seconds >= r.remind_after
       and r.reminder_count < r.max_reminders
       and (r.last_reminder_at is null
            or now() - r.last_reminder_at >= make_interval(secs => r.remind_after))
       and r.assigned_waiter_id is not null
    then
      update service_requests
         set reminder_count = reminder_count + 1, last_reminder_at = now()
       where id = r.id;

      insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                                 event_key, title, body, priority,
                                 subject_table, subject_id, dedupe_key, payload)
      values (r.restaurant_id, r.branch_id, r.session_id, r.assigned_waiter_id,
              'service.requested',
              'Still waiting: ' || r.type_label_snapshot || ' · table ' || r.table_label,
              'Asked ' || (r.age_seconds / 60) || ' minutes ago.',
              1, 'service_requests', r.id,
              -- The reminder number is in the key, so each is its own
              -- notification and none collapses into the first.
              'service.reminder:' || r.id || ':' || (r.reminder_count + 1),
              jsonb_build_object('table_number', r.table_label,
                                 'request_type', r.type_label_snapshot,
                                 'waiter_name', (select full_name from staff w
                                                  where w.id = r.assigned_waiter_id)));
      v_reminded := v_reminded + 1;
    end if;
  end loop;

  return jsonb_build_object('reminded', v_reminded, 'escalated', v_escalated,
                            'affected', v_reminded + v_escalated);
end;
$$;

-- ---------------------------------------------------------------------
-- Event retention (module 7).
--
-- realtime_events is a ledger a reconnecting client replays from, not a
-- history anyone reads later. Once every open session is past a row, it is
-- dead weight; left alone it grows without limit and the cursor index with it.
--
-- The cut is 48 hours rather than something tighter because a client that has
-- been asleep overnight should still be able to catch up rather than being
-- told to reload, and a day of a restaurant's events is small.
-- ---------------------------------------------------------------------
create or replace function app.sweep_event_retention(p_keep_hours integer default 48)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_deleted integer;
begin
  with gone as (
    delete from realtime_events
     where occurred_at < now() - make_interval(hours => greatest(1, p_keep_hours))
    returning 1
  )
  select count(*) into v_deleted from gone;

  return jsonb_build_object('trimmed', v_deleted, 'affected', v_deleted,
                            'kept_hours', greatest(1, p_keep_hours));
end;
$$;

-- ---------------------------------------------------------------------
-- Approvals that nobody answered (module 47).
--
-- decide_approval marks one expired when an owner opens it too late, but an
-- approval nobody opens at all would sit 'pending' for ever and keep its
-- refund row holding refundable room. This is what closes them.
-- ---------------------------------------------------------------------
create or replace function app.sweep_expired_approvals()
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_expired integer;
  v_freed   integer;
begin
  with gone as (
    update approval_requests
       set status = 'expired'
     where status = 'pending' and expires_at <= now()
    returning id, request_type, subject_table, subject_id
  ),
  refunds_closed as (
    update refunds r
       set status = 'rejected',
           rejection_reason = 'the approval it was waiting on expired'
      from gone g
     where g.request_type = 'refund_over_limit'
       and g.subject_table = 'refunds'
       and r.id = g.subject_id
       and r.status = 'pending'
    returning r.id
  )
  select (select count(*) from gone), (select count(*) from refunds_closed)
    into v_expired, v_freed;

  return jsonb_build_object('expired', v_expired, 'refunds_released', v_freed,
                            'affected', v_expired);
end;
$$;

-- ---------------------------------------------------------------------
-- Low stock (module 50).
--
-- ingredients.low_stock_notified_at is the dedupe, not a key on the
-- notification: a kitchen that is out of paneer does not need telling every
-- five minutes, and stamping the ingredient means the quiet period survives
-- a notification being read, dismissed or trimmed.
--
-- It is cleared when stock goes back above the minimum, so a restock and a
-- second shortage the same day are two alerts rather than one.
-- ---------------------------------------------------------------------
create or replace function app.sweep_low_stock(p_quiet_hours integer default 24)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_raised  integer := 0;
  v_cleared integer;
begin
  with recovered as (
    update ingredients
       set low_stock_notified_at = null
     where is_active
       and low_stock_notified_at is not null
       and stock_quantity > min_stock_quantity
    returning 1
  )
  select count(*) into v_cleared from recovered;

  with low as (
    update ingredients i
       set low_stock_notified_at = now()
     where i.is_active
       and i.min_stock_quantity > 0
       and i.stock_quantity <= i.min_stock_quantity
       and (i.low_stock_notified_at is null
            or i.low_stock_notified_at < now() - make_interval(hours => greatest(1, p_quiet_hours)))
    returning i.*
  ),
  told as (
    insert into notifications (restaurant_id, branch_id, recipient_staff_id, event_key,
                               title, body, priority, subject_table, subject_id,
                               dedupe_key, payload)
    select l.restaurant_id, l.branch_id, s.id, 'stock.low',
           'Low stock: ' || l.name,
           trim(to_char(l.stock_quantity, 'FM999999990.999')) || ' ' || l.unit_code
             || ' left, minimum is ' || trim(to_char(l.min_stock_quantity, 'FM999999990.999')),
           2, 'ingredients', l.id,
           'stock.low:' || l.id || ':' || s.id || ':'
             || to_char(l.low_stock_notified_at, 'YYYYMMDDHH24MISSUS'),
           jsonb_build_object('ingredient', l.name,
                              'current_stock', trim(to_char(l.stock_quantity, 'FM999999990.999')),
                              'unit', l.unit_code)
    from low l
    join staff s
      on s.restaurant_id = l.restaurant_id
     and s.is_active
     and (s.branch_id is not distinct from l.branch_id or s.role = 'owner')
     and s.role in ('manager', 'owner', 'kitchen')
    returning 1
  )
  select count(*) into v_raised from told;

  return jsonb_build_object('alerts', v_raised, 'recovered', v_cleared, 'affected', v_raised);
end;
$$;

-- ---------------------------------------------------------------------
-- Subscription lifecycle (module 59).
--
-- The ladder a subscription walks down when nobody pays:
--
--   trialing  → trial_ends_at passes        → active (an invoice is raised)
--   active    → current_period_end passes   → past_due
--   past_due  → grace_days run out          → suspended
--
-- and back up to active the moment an invoice is settled, which
-- app.settle_subscription_invoice does rather than this sweep.
--
-- A lifetime or complimentary subscription has no period end and is left
-- alone: billing it would be the bug, not a feature.
--
-- Suspension stops at the platform boundary deliberately. It does not touch
-- the restaurant's own data, and this function does not disable ordering —
-- plan_based feature access already reads subscription status, so a suspended
-- restaurant loses its features through that one path rather than through a
-- second copy of the rule here.
-- ---------------------------------------------------------------------
create or replace function app.sweep_subscription_lifecycle()
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_activated integer;
  v_past_due  integer;
  v_suspended integer;
begin
  -- A trial that has run out becomes a paying subscription. The period it
  -- starts is the one the invoice sweep will then bill for.
  with done as (
    update subscriptions
       set status = 'active',
           current_period_start = coalesce(trial_ends_at, now()),
           current_period_end = coalesce(trial_ends_at, now()) + case billing_period
             when 'monthly'     then interval '1 month'
             when 'quarterly'   then interval '3 months'
             when 'half_yearly' then interval '6 months'
             when 'annual'      then interval '1 year'
           end
     where status = 'trialing'
       and trial_ends_at is not null
       and trial_ends_at <= now()
       and billing_period not in ('lifetime', 'complimentary')
    returning 1
  )
  select count(*) into v_activated from done;

  -- A period that has ended with an unpaid invoice against it.
  with done as (
    update subscriptions s
       set status = 'past_due',
           grace_ends_at = coalesce(s.grace_ends_at,
                                    s.current_period_end + make_interval(days => s.grace_days))
     where s.status = 'active'
       and s.current_period_end is not null
       and s.current_period_end <= now()
       and s.billing_period not in ('lifetime', 'complimentary')
       and exists (select 1 from subscription_invoices si
                    where si.subscription_id = s.id
                      and si.status in ('issued', 'partially_paid')
                      and si.due_on <= current_date)
    returning 1
  )
  select count(*) into v_past_due from done;

  -- Grace exhausted.
  with done as (
    update subscriptions
       set status = 'suspended', suspended_at = now()
     where status = 'past_due'
       and grace_ends_at is not null
       and grace_ends_at <= now()
    returning 1
  )
  select count(*) into v_suspended from done;

  return jsonb_build_object(
    'activated', v_activated,
    'past_due',  v_past_due,
    'suspended', v_suspended,
    'affected',  v_activated + v_past_due + v_suspended);
end;
$$;

-- ---------------------------------------------------------------------
-- Subscription billing (module 58).
--
-- Raises the invoice for a period that is about to start, seven days ahead so
-- a restaurant has notice rather than a surprise. The price is the negotiated
-- one where there is one, and the plan's otherwise, which is the same
-- precedence v_platform_overview reports — if these two ever disagreed, the
-- platform dashboard would be showing a number nobody is billed.
--
-- Idempotent through a uniqueness check on the period, not a timestamp: two
-- runs on the same day must not raise two invoices, and neither must a run
-- the day after a failed one.
-- ---------------------------------------------------------------------
create or replace function app.sweep_subscription_billing(p_days_ahead integer default 7)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  s          record;
  v_raised   integer := 0;
  v_price    bigint;
  v_gst      bigint;
  v_start    date;
  v_end      date;
  v_number   text;
begin
  for s in
    select sub.*, p.name as plan_name,
           p.price_monthly_paise, p.price_quarterly_paise, p.price_half_yearly_paise,
           p.price_annual_paise
    from subscriptions sub
    join plans p on p.id = sub.plan_id
    where sub.status in ('active', 'past_due', 'grace')
      and sub.billing_period not in ('lifetime', 'complimentary')
      and sub.current_period_end is not null
      and sub.current_period_end <= now() + make_interval(days => greatest(0, p_days_ahead))
      and not sub.cancel_at_period_end
    for update of sub
  loop
    v_start := (s.current_period_end)::date;
    v_end := (s.current_period_end + case s.billing_period
                when 'monthly'     then interval '1 month'
                when 'quarterly'   then interval '3 months'
                when 'half_yearly' then interval '6 months'
                when 'annual'      then interval '1 year'
              end)::date - 1;

    -- Already billed for this period: nothing to do, however often this runs.
    if exists (
      select 1 from subscription_invoices si
      where si.subscription_id = s.id
        and si.period_start = v_start
        and si.status <> 'void'
    ) then
      continue;
    end if;

    v_price := coalesce(s.negotiated_price_paise, case s.billing_period
      when 'monthly'     then s.price_monthly_paise
      when 'quarterly'   then s.price_quarterly_paise
      when 'half_yearly' then s.price_half_yearly_paise
      when 'annual'      then s.price_annual_paise
    end);

    if v_price is null then
      continue;   -- a plan with no price for this period cannot be billed
    end if;

    -- GST is added to the platform's fee, not backed out of it: a SaaS price
    -- list is quoted before tax, unlike a restaurant menu.
    v_gst := (v_price * 1800) / 10000;

    v_number := 'TT-' || to_char(now(), 'YYYYMM') || '-'
                || lpad(app.next_document_number(s.restaurant_id, null, 'saas_invoice')::text, 4, '0');

    insert into subscription_invoices (restaurant_id, subscription_id, invoice_number,
                                       issued_on, due_on, period_start, period_end,
                                       subtotal_paise, gst_rate_bp, gst_paise, total_paise,
                                       status)
    values (s.restaurant_id, s.id, v_number,
            current_date, v_start, v_start, v_end,
            v_price, 1800, v_gst, v_price + v_gst, 'issued');

    v_raised := v_raised + 1;
  end loop;

  return jsonb_build_object('invoices_raised', v_raised, 'affected', v_raised);
end;
$$;

-- ---------------------------------------------------------------------
-- Settling one, which puts a suspended restaurant back to work. Called by a
-- person (or by the platform's payment handling), not by the clock, but it
-- belongs beside the ladder it reverses.
-- ---------------------------------------------------------------------
create or replace function settle_subscription_invoice(
  p_invoice_id   uuid,
  p_amount_paise bigint,
  p_reference    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  si      record;
  v_paid  bigint;
  v_status text;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may settle a subscription invoice'
      using errcode = 'insufficient_privilege';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'a settlement must be for a positive amount'
      using errcode = 'invalid_parameter_value', hint = 'bad_amount';
  end if;

  select * into si from subscription_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'subscription invoice not found' using errcode = 'no_data_found';
  end if;

  v_paid := si.amount_paid_paise + p_amount_paise;
  if v_paid > si.total_paise then
    raise exception 'that is more than the % paise outstanding',
      si.total_paise - si.amount_paid_paise
      using errcode = 'invalid_parameter_value', hint = 'overpaid';
  end if;

  v_status := case when v_paid >= si.total_paise then 'paid' else 'partially_paid' end;

  update subscription_invoices
     set amount_paid_paise = v_paid,
         status = v_status,
         notes = coalesce(nullif(trim(coalesce(p_reference, '')), ''), notes)
   where id = p_invoice_id;

  -- Back to work, but only once nothing is outstanding: a part payment buys
  -- goodwill, not service.
  if v_status = 'paid' and not exists (
    select 1 from subscription_invoices o
    where o.subscription_id = si.subscription_id
      and o.id <> si.id
      and o.status in ('issued', 'partially_paid')
      and o.due_on <= current_date
  ) then
    update subscriptions
       set status = 'active', suspended_at = null, grace_ends_at = null,
           current_period_start = si.period_start,
           current_period_end = (si.period_end + 1)::timestamptz
     where id = si.subscription_id
       and status in ('past_due', 'grace', 'suspended');
  end if;

  return jsonb_build_object(
    'invoice_id',   si.id,
    'status',       v_status,
    'paid_paise',   v_paid,
    'outstanding_paise', si.total_paise - v_paid);
end;
$$;

revoke all on function settle_subscription_invoice(uuid, bigint, text) from public;
grant execute on function settle_subscription_invoice(uuid, bigint, text) to authenticated;

-- ---------------------------------------------------------------------
-- run_job — one sweep, logged.
--
-- The worker calls this rather than the sweeps directly, so that every run
-- leaves a row whether it worked or not. A sweep that throws is caught here:
-- one failing sweep must not stop the others, and the worker finding out from
-- an exception is worse than the table saying so, because an exception that
-- nobody is watching is lost.
--
-- Platform-admin only. These functions read and write across every tenant,
-- which is exactly what no restaurant may do.
-- ---------------------------------------------------------------------
create or replace function run_job(p_job_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_run_id  bigint;
  v_result  jsonb;
  v_error   text;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may run jobs'
      using errcode = 'insufficient_privilege';
  end if;

  insert into job_runs (job_name) values (p_job_name) returning id into v_run_id;

  begin
    v_result := case p_job_name
      when 'service_reminders'      then app.sweep_service_reminders()
      when 'event_retention'        then app.sweep_event_retention()
      when 'expired_approvals'      then app.sweep_expired_approvals()
      when 'low_stock'              then app.sweep_low_stock()
      when 'subscription_lifecycle' then app.sweep_subscription_lifecycle()
      when 'subscription_billing'   then app.sweep_subscription_billing()
    end;

    if v_result is null then
      raise exception 'unknown job %', p_job_name
        using errcode = 'invalid_parameter_value', hint = 'unknown_job';
    end if;

    update job_runs
       set finished_at = now(), outcome = 'ok',
           affected = coalesce((v_result ->> 'affected')::integer, 0),
           detail = v_result
     where id = v_run_id;

    return v_result || jsonb_build_object('run_id', v_run_id, 'outcome', 'ok');

  exception when others then
    get stacked diagnostics v_error = message_text;
    -- The log row has to survive the failure, and an exception block rolls
    -- back to its own start — so the update below is the only statement in
    -- this transaction that remains, and it is the one that matters.
    update job_runs
       set finished_at = now(), outcome = 'failed', error_message = v_error
     where id = v_run_id;
    return jsonb_build_object('run_id', v_run_id, 'outcome', 'failed', 'error', v_error);
  end;
end;
$$;

comment on function run_job is
  'The worker''s only entry point. Catches a failing sweep so one bad job does
   not stop the rest, and records every run in job_runs.';

revoke all on function run_job(text) from public;
grant execute on function run_job(text) to authenticated;

-- ---------------------------------------------------------------------
-- What the worker should run, and how often, so the schedule lives with the
-- jobs rather than in a config file beside them.
-- ---------------------------------------------------------------------
create view v_job_schedule
with (security_invoker = true)
as
select * from (values
  ('service_reminders',      30,   'Reminders and escalation for unanswered requests (15)'),
  ('expired_approvals',      300,  'Close approvals nobody answered (47)'),
  ('low_stock',              900,  'Low-stock alerts (50)'),
  ('subscription_lifecycle', 3600, 'Trial, past-due and suspension transitions (59)'),
  ('subscription_billing',   3600, 'Raise the next period''s invoice (58)'),
  ('event_retention',        3600, 'Trim the realtime ledger (7)')
) as t(job_name, every_seconds, purpose);

grant select on v_job_schedule to authenticated;
