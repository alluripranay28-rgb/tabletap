-- =====================================================================
-- 0009_notifications.sql
-- Customer service requests, the notification catalogue, per-restaurant
-- voice configuration, reminder/escalation rules and push subscriptions.
-- Modules: 13, 14, 15, 62
-- =====================================================================

-- ---------------------------------------------------------------------
-- The event catalogue. Every notifiable thing in the platform has a key
-- here; voice configs, escalation rules and WhatsApp templates all point at
-- these keys rather than hard-coding strings in the application.
-- ---------------------------------------------------------------------
create table notification_events (
  key               text primary key check (key ~ '^[a-z][a-z0-9_.]{2,63}$'),
  label             text not null,
  -- Which roles this event is meaningful for. Routing still narrows to the
  -- one responsible person; this is about which dashboards may subscribe.
  target_roles      app.staff_role[] not null default '{}',
  default_priority  smallint not null default 2 check (default_priority between 1 and 4),
  -- Placeholders the message template may use, for the config UI to offer.
  placeholders      text[] not null default '{}',
  category          text not null default 'operations',
  created_at        timestamptz not null default now()
);

insert into notification_events (key, label, target_roles, default_priority, placeholders, category) values
  ('order.placed',            'New order placed',            '{kitchen}',          1, '{restaurant_name,table_number,order_number,item_count}', 'kitchen'),
  ('order.additional',        'Additional order placed',     '{kitchen}',          1, '{restaurant_name,table_number,order_number,item_count}', 'kitchen'),
  ('order.modified',          'Order modified',              '{kitchen}',          1, '{table_number,order_number,food_item}',                  'kitchen'),
  ('order.cancelled',         'Order cancelled',             '{kitchen,waiter}',   1, '{table_number,order_number,food_item}',                  'kitchen'),
  ('order.delayed',           'Order running late',          '{manager,kitchen}',  2, '{table_number,order_number,minutes_late}',               'kitchen'),
  ('item.ready',              'Food ready for pickup',       '{waiter}',           1, '{table_number,waiter_name,food_item,order_number}',      'service'),
  ('service.requested',       'Customer service request',    '{waiter}',           1, '{table_number,waiter_name,request_type}',                'service'),
  ('service.unattended',      'Service request unattended',  '{manager}',          2, '{table_number,waiter_name,request_type,minutes_waiting}','service'),
  ('bill.requested',          'Bill requested',              '{cashier,waiter}',   1, '{table_number,bill_amount,waiter_name}',                 'billing'),
  ('payment.verify_upi',      'UPI payment to verify',       '{cashier}',          1, '{table_number,bill_amount,payment_reference}',           'billing'),
  ('payment.cash_requested',  'Cash collection requested',   '{cashier,waiter}',   1, '{table_number,bill_amount,waiter_name}',                 'billing'),
  ('payment.verified',        'Payment verified',            '{waiter,manager}',   3, '{table_number,bill_amount}',                             'billing'),
  ('payment.disputed',        'Payment dispute raised',      '{manager}',          1, '{table_number,bill_amount,payment_reference}',           'billing'),
  ('table.cleaning',          'Table needs cleaning',        '{waiter}',           2, '{table_number,waiter_name}',                             'service'),
  ('table.transferred',       'Table transferred',           '{waiter,kitchen,cashier}', 2, '{from_table,to_table,waiter_name}',               'service'),
  ('complaint.raised',        'Customer complaint',          '{manager}',          1, '{table_number,complaint_type}',                          'operations'),
  ('approval.requested',      'Approval required',           '{owner}',            1, '{request_type,amount,staff_name}',                       'operations'),
  ('duty.handover_required',  'Duty handover required',      '{manager}',          2, '{waiter_name,table_count}',                              'operations'),
  ('stock.low',               'Ingredient low on stock',     '{manager}',          3, '{ingredient_name,current_stock}',                         'inventory'),
  ('reservation.due',         'Reservation arriving soon',   '{manager}',          3, '{guest_name,table_number,arrival_time}',                 'operations');

-- ---------------------------------------------------------------------
-- Service request types (module 13). Seeded per restaurant at onboarding so
-- owners can rename, reorder, disable or add their own.
-- ---------------------------------------------------------------------
create table service_request_types (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,

  key                 text not null,
  label               text not null,
  label_translations  jsonb not null default '{}'::jsonb,   -- {"hi": "...", "te": "..."}
  icon                text,
  priority            smallint not null default 2 check (priority between 1 and 4),
  -- Minutes before the responsible waiter is nudged again (module 15).
  reminder_after_seconds integer not null default 90 check (reminder_after_seconds between 15 and 3600),
  escalate_after_seconds integer not null default 300 check (escalate_after_seconds between 30 and 7200),
  is_active           boolean not null default true,
  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),

  unique (restaurant_id, branch_id, key),
  constraint service_request_types_escalation_after_reminder
    check (escalate_after_seconds > reminder_after_seconds)
);

-- ---------------------------------------------------------------------
-- Service requests (module 13). Routed to exactly one waiter — never
-- broadcast. assigned_waiter_id is the whole point of this table.
-- ---------------------------------------------------------------------
create table service_requests (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  session_id          uuid not null references dining_sessions(id) on delete cascade,
  table_id            uuid not null references restaurant_tables(id) on delete restrict,
  request_type_id     uuid not null references service_request_types(id) on delete restrict,

  type_label_snapshot text not null,
  note                text,
  status              app.service_request_status not null default 'open',
  priority            smallint not null default 2 check (priority between 1 and 4),

  -- The single responsible person. NULL only in the window between creation
  -- and routing, or after an escalation has moved it to a manager.
  assigned_waiter_id  uuid references staff(id) on delete set null,
  escalated_to_id     uuid references staff(id) on delete set null,

  requested_at        timestamptz not null default now(),
  acknowledged_at     timestamptz,
  acknowledged_by     uuid references staff(id) on delete set null,
  completed_at        timestamptz,
  completed_by        uuid references staff(id) on delete set null,
  cancelled_at        timestamptz,
  escalated_at        timestamptz,

  reminder_count      smallint not null default 0,
  last_reminder_at    timestamptz,
  -- Computed response times for module 48.
  response_seconds    integer generated always as (
                        case when acknowledged_at is null then null
                             else greatest(0, extract(epoch from (acknowledged_at - requested_at))::integer)
                        end) stored,
  resolution_seconds  integer generated always as (
                        case when completed_at is null then null
                             else greatest(0, extract(epoch from (completed_at - requested_at))::integer)
                        end) stored,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint service_requests_ack_before_complete check (
    completed_at is null or acknowledged_at is null or completed_at >= acknowledged_at
  )
);
select app.attach_updated_at('service_requests');

create index service_requests_waiter_open_idx
  on service_requests (assigned_waiter_id, requested_at)
  where status in ('open','acknowledged');
create index service_requests_session_idx on service_requests (session_id, requested_at desc);
-- The escalation worker's query: open requests past their deadline.
create index service_requests_escalation_sweep_idx
  on service_requests (branch_id, requested_at)
  where status = 'open';

-- ---------------------------------------------------------------------
-- Voice notification configuration (module 14). One row per
-- restaurant × branch × event × role, which is exactly the granularity the
-- requirement asks for: "customised voice notifications for individual
-- events and staff roles".
-- ---------------------------------------------------------------------
create table voice_notification_configs (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,
  event_key           text not null references notification_events(key) on delete cascade,
  target_role         app.staff_role not null,

  is_enabled          boolean not null default true,

  -- Template with {{placeholders}} from notification_events.placeholders.
  message_template    text not null,
  language            text not null default 'en'
                        check (language in ('en','hi','te','ta','kn','ml','mr','bn','gu')),
  voice_gender        text not null default 'female' check (voice_gender in ('male','female','neutral')),
  -- 'tts' synthesises from message_template; 'audio_file' plays the upload;
  -- 'chime' plays a short tone and relies on the on-screen notification.
  delivery_mode       text not null default 'tts'
                        check (delivery_mode in ('tts','audio_file','chime')),
  voice_id            text,                       -- provider voice identifier
  audio_url           text,
  chime_key           text,

  volume              numeric(3,2) not null default 1.00 check (volume between 0 and 1),
  speech_rate         numeric(3,2) not null default 1.00 check (speech_rate between 0.5 and 2.0),
  pitch               numeric(3,2) not null default 1.00 check (pitch between 0.5 and 2.0),
  repeat_count        smallint not null default 1 check (repeat_count between 1 and 10),
  repeat_interval_seconds integer not null default 30 check (repeat_interval_seconds between 5 and 600),

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (restaurant_id, branch_id, event_key, target_role),
  constraint voice_config_mode_has_source check (
    (delivery_mode = 'tts'        and message_template is not null) or
    (delivery_mode = 'audio_file' and audio_url is not null) or
    (delivery_mode = 'chime')
  )
);
select app.attach_updated_at('voice_notification_configs');

-- ---------------------------------------------------------------------
-- Escalation rules (module 15). Per event, per branch.
-- ---------------------------------------------------------------------
create table notification_escalation_rules (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid references branches(id) on delete cascade,
  event_key           text not null references notification_events(key) on delete cascade,

  is_enabled          boolean not null default true,
  remind_after_seconds    integer not null default 90  check (remind_after_seconds between 15 and 3600),
  max_reminders           smallint not null default 3  check (max_reminders between 0 and 20),
  escalate_after_seconds  integer not null default 300 check (escalate_after_seconds between 30 and 7200),
  escalate_to_role        app.staff_role not null default 'manager',
  -- When nobody above answers either.
  final_escalate_to_role  app.staff_role,
  final_escalate_after_seconds integer check (final_escalate_after_seconds > 0),

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (restaurant_id, branch_id, event_key),
  constraint escalation_after_reminder check (escalate_after_seconds > remind_after_seconds)
);
select app.attach_updated_at('notification_escalation_rules');

-- ---------------------------------------------------------------------
-- Notification instances. One row per thing a specific person needs to know
-- about, with acknowledgement tracking (module 15) and history (module 62).
-- ---------------------------------------------------------------------
create table notifications (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  event_key           text not null references notification_events(key),

  -- Exactly one recipient. Fan-out is many rows, not one broadcast, which is
  -- what makes "never broadcast to all waiters" (module 13) structural.
  recipient_staff_id  uuid references staff(id) on delete cascade,
  recipient_session_id uuid references dining_sessions(id) on delete cascade,

  title               text not null,
  body                text,
  priority            smallint not null default 2 check (priority between 1 and 4),

  -- What this is about, for deep links.
  subject_table       text,
  subject_id          uuid,
  session_id          uuid references dining_sessions(id) on delete cascade,
  table_id            uuid references restaurant_tables(id) on delete set null,
  deep_link           text,
  payload             jsonb not null default '{}'::jsonb,

  -- Duplicate prevention (modules 7, 15). Same key = same notification.
  dedupe_key          text,

  read_at             timestamptz,
  acknowledged_at     timestamptz,
  dismissed_at        timestamptz,
  reminder_count      smallint not null default 0,
  last_reminder_at    timestamptz,
  escalated_at        timestamptz,
  expires_at          timestamptz,

  created_at          timestamptz not null default now(),

  constraint notifications_has_recipient check (
    recipient_staff_id is not null or recipient_session_id is not null
  )
);
create index notifications_staff_unread_idx
  on notifications (recipient_staff_id, created_at desc)
  where acknowledged_at is null and dismissed_at is null;
create index notifications_session_idx
  on notifications (recipient_session_id, created_at desc);
create unique index notifications_dedupe_idx
  on notifications (restaurant_id, dedupe_key) where dedupe_key is not null;

-- Per-channel delivery attempts, so a failed voice alert is visibly distinct
-- from a delivered one and module 62's push fallback can be reasoned about.
create table notification_deliveries (
  id                  bigserial primary key,
  notification_id     uuid not null references notifications(id) on delete cascade,
  channel             app.notification_channel not null,
  status              text not null default 'queued'
                        check (status in ('queued','sent','delivered','failed','skipped')),
  attempt             smallint not null default 1,
  provider_message_id text,
  error_code          text,
  error_detail        text,
  queued_at           timestamptz not null default now(),
  sent_at             timestamptz,
  delivered_at        timestamptz
);
create index notification_deliveries_notification_idx
  on notification_deliveries (notification_id);
create index notification_deliveries_retry_idx
  on notification_deliveries (status, queued_at) where status in ('queued','failed');

-- ---------------------------------------------------------------------
-- Web push / FCM subscriptions (module 62). One row per device per staff
-- member; a waiter with a phone and a tablet has two.
-- ---------------------------------------------------------------------
create table push_subscriptions (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  staff_id            uuid not null references staff(id) on delete cascade,

  platform            text not null check (platform in ('web','android','ios')),
  -- Web Push endpoint or FCM registration token.
  endpoint            text not null,
  p256dh              text,
  auth_secret         text,
  device_label        text,
  user_agent_family   text,

  is_active           boolean not null default true,
  -- Temporary mute (module 15) without unsubscribing the device.
  muted_until         timestamptz,
  last_success_at     timestamptz,
  failure_count       smallint not null default 0,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('push_subscriptions');
create unique index push_subscriptions_endpoint_idx on push_subscriptions (endpoint);
create index push_subscriptions_staff_idx on push_subscriptions (staff_id) where is_active;

-- ---------------------------------------------------------------------
-- Who should be told about this table right now? (modules 12, 13)
--
-- Resolution order: the session's primary waiter if on duty, else the
-- table's default waiter if on duty, else the least-loaded on-duty waiter in
-- the branch, else nobody (the caller escalates to a manager).
-- ---------------------------------------------------------------------
create or replace function app.responsible_waiter_for_session(p_session_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  v_waiter uuid;
  v_branch uuid;
  v_table  uuid;
begin
  select ds.primary_waiter_id, ds.branch_id, ds.table_id
    into v_waiter, v_branch, v_table
  from dining_sessions ds where ds.id = p_session_id;

  if v_waiter is not null
     and exists (select 1 from staff where id = v_waiter and is_active and is_on_duty) then
    return v_waiter;
  end if;

  select rt.default_waiter_id into v_waiter
  from restaurant_tables rt
  where rt.id = v_table
    and rt.default_waiter_id is not null
    and exists (select 1 from staff s
                 where s.id = rt.default_waiter_id and s.is_active and s.is_on_duty);
  if v_waiter is not null then
    return v_waiter;
  end if;

  -- Least-loaded on-duty waiter: fewest live sessions, then fewest open
  -- service requests, then longest on duty (fairness over recency).
  select s.id into v_waiter
  from staff s
  where s.branch_id = v_branch
    and s.role = 'waiter'
    and s.is_active
    and s.is_on_duty
  order by
    (select count(*) from dining_sessions d
      where d.primary_waiter_id = s.id and d.status in ('open','billing','settled')),
    (select count(*) from service_requests sr
      where sr.assigned_waiter_id = s.id and sr.status in ('open','acknowledged')),
    s.duty_started_at
  limit 1;

  return v_waiter;
end;
$$;
