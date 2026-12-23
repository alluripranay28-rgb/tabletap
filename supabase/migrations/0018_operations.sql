-- =====================================================================
-- 0018_operations.sql
-- Complaints and service recovery, external POS integration, platform
-- support tickets, integration health and the realtime event ledger.
-- Modules: 7, 44, 52, 61, 68
-- =====================================================================

-- ---------------------------------------------------------------------
-- Complaints (module 44)
-- ---------------------------------------------------------------------
create table complaints (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  session_id              uuid references dining_sessions(id) on delete set null,
  table_id                uuid references restaurant_tables(id) on delete set null,
  customer_id             uuid references customers(id) on delete set null,
  order_item_id           uuid references order_items(id) on delete set null,

  reference               text not null,
  kind                    text not null check (kind in
                            ('delayed_service','delayed_food','wrong_item','food_quality',
                             'hygiene','staff_behaviour','billing','payment','ambience','other')),
  severity                smallint not null default 2 check (severity between 1 and 4),
  source                  text not null default 'customer'
                            check (source in ('customer','waiter','manager','escalation','internal_feedback')),
  description             text not null,

  status                  text not null default 'open'
                            check (status in ('open','assigned','in_progress','resolved','closed','rejected')),
  assigned_to             uuid references staff(id) on delete set null,
  assigned_at             timestamptz,

  -- Service recovery actions taken.
  resolution              text,
  replacement_ordered     boolean not null default false,
  discount_given_paise    bigint not null default 0 check (discount_given_paise >= 0),
  complimentary_paise     bigint not null default 0 check (complimentary_paise >= 0),
  refund_id               uuid references refunds(id) on delete set null,
  -- Total cost of making it right, for module 44's recovery-cost reporting.
  recovery_cost_paise     bigint generated always as
                            (discount_given_paise + complimentary_paise) stored,

  resolved_by             uuid references staff(id) on delete set null,
  resolved_at             timestamptz,
  resolution_seconds      integer generated always as (
                            case when resolved_at is null then null
                                 else greatest(0, extract(epoch from (resolved_at - created_at))::integer)
                            end) stored,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, reference),
  constraint complaints_resolution_recorded check (
    status not in ('resolved','closed') or (resolution is not null and resolved_by is not null)
  )
);
select app.attach_updated_at('complaints');
create index complaints_open_idx
  on complaints (branch_id, created_at desc) where status in ('open','assigned','in_progress');
create index complaints_kind_idx on complaints (restaurant_id, kind, created_at desc);

-- ---------------------------------------------------------------------
-- External POS / billing software integration (module 52)
-- ---------------------------------------------------------------------
create table pos_integrations (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete cascade,

  vendor                  text not null,             -- free text: compatibility is verified per deployment
  mode                    text not null default 'manual'
                            check (mode in ('manual','csv_export','api_push','api_pull','webhook')),
  base_url                text,
  credentials_ciphertext  bytea,
  credentials_key_id      text,
  config                  jsonb not null default '{}'::jsonb,

  is_enabled              boolean not null default false,
  status                  text not null default 'not_configured'
                            check (status in ('not_configured','ok','degraded','error','disabled')),
  last_sync_at            timestamptz,
  last_error_code         text,
  last_error_detail       text,
  consecutive_failures    smallint not null default 0,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, branch_id, vendor)
);
select app.attach_updated_at('pos_integrations');

-- Maps our invoices to the external system's documents. The unique index on
-- external_reference is what prevents module 52's duplicate invoices.
create table pos_sync_records (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  integration_id          uuid not null references pos_integrations(id) on delete cascade,
  invoice_id              uuid references invoices(id) on delete set null,
  order_id                uuid references orders(id) on delete set null,

  direction               text not null check (direction in ('push','pull')),
  external_reference      text,
  status                  text not null default 'pending'
                            check (status in ('pending','synced','failed','skipped','conflict')),
  attempt                 smallint not null default 0,
  request_payload         jsonb,
  response_payload        jsonb,
  error_code              text,
  error_detail            text,
  synced_at               timestamptz,
  created_at              timestamptz not null default now()
);
create index pos_sync_records_pending_idx
  on pos_sync_records (integration_id, created_at) where status in ('pending','failed');
create unique index pos_sync_records_external_idx
  on pos_sync_records (integration_id, external_reference)
  where external_reference is not null and status = 'synced';
create unique index pos_sync_records_invoice_once_idx
  on pos_sync_records (integration_id, invoice_id)
  where invoice_id is not null and direction = 'push' and status = 'synced';

-- ---------------------------------------------------------------------
-- Integration health, for Super Admin monitoring (module 61)
-- ---------------------------------------------------------------------
create table integration_health_checks (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete cascade,
  integration_kind        text not null check (integration_kind in
                            ('whatsapp','print_agent','push','pos','upi_config','storage')),
  subject_id              uuid,
  status                  text not null check (status in ('ok','degraded','error')),
  latency_ms              integer,
  detail                  text,
  checked_at              timestamptz not null default now()
);
create index integration_health_recent_idx
  on integration_health_checks (restaurant_id, integration_kind, checked_at desc);

-- ---------------------------------------------------------------------
-- Support tickets (module 68)
-- ---------------------------------------------------------------------
create table support_tickets (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete set null,

  ticket_number           text not null unique,
  subject                 text not null,
  category                text not null default 'technical'
                            check (category in ('technical','billing','onboarding','feature_request','training','other')),
  priority                text not null default 'normal'
                            check (priority in ('low','normal','high','urgent')),
  status                  text not null default 'open'
                            check (status in ('open','awaiting_customer','in_progress','resolved','closed')),

  raised_by_staff_id      uuid references staff(id) on delete set null,
  assigned_admin_id       uuid references platform_admins(id) on delete set null,
  first_response_at       timestamptz,
  resolved_at             timestamptz,
  closed_at               timestamptz,
  satisfaction_rating     smallint check (satisfaction_rating between 1 and 5),

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
select app.attach_updated_at('support_tickets');
create index support_tickets_open_idx
  on support_tickets (status, priority, created_at) where status <> 'closed';
create index support_tickets_restaurant_idx on support_tickets (restaurant_id, created_at desc);

create table support_ticket_messages (
  id                      uuid primary key default gen_random_uuid(),
  ticket_id               uuid not null references support_tickets(id) on delete cascade,
  author_staff_id         uuid references staff(id) on delete set null,
  author_admin_id         uuid references platform_admins(id) on delete set null,
  body                    text not null,
  attachments             jsonb not null default '[]'::jsonb,
  -- Notes the restaurant never sees.
  is_internal             boolean not null default false,
  created_at              timestamptz not null default now(),

  constraint support_ticket_messages_has_author check (
    author_staff_id is not null or author_admin_id is not null
  )
);
create index support_ticket_messages_ticket_idx on support_ticket_messages (ticket_id, created_at);

-- Platform-wide announcements and status (module 68)
create table platform_announcements (
  id                      uuid primary key default gen_random_uuid(),
  title                   text not null,
  body                    text not null,
  severity                text not null default 'info'
                            check (severity in ('info','maintenance','degraded','outage','resolved')),
  starts_at               timestamptz not null default now(),
  ends_at                 timestamptz,
  -- NULL = all restaurants.
  restaurant_ids          uuid[],
  published_by_admin_id   uuid references platform_admins(id) on delete set null,
  created_at              timestamptz not null default now()
);
create index platform_announcements_live_idx on platform_announcements (starts_at desc);

-- ---------------------------------------------------------------------
-- Realtime event ledger (module 7).
--
-- Supabase Realtime delivers postgres_changes and broadcasts, but a client
-- that was offline for ninety seconds needs to catch up deterministically.
-- This append-only ledger gives every branch a monotonic cursor: a
-- reconnecting dashboard asks for everything after the last id it saw.
-- ---------------------------------------------------------------------
create table realtime_events (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  -- Channel this belongs to: 'branch', 'session', 'staff'.
  scope                   text not null check (scope in ('branch','session','staff')),
  scope_id                uuid,

  event_key               text not null,
  subject_table           text,
  subject_id              uuid,
  payload                 jsonb not null default '{}'::jsonb,

  -- Set by the publisher; lets a client discard a replayed duplicate.
  event_uid               uuid not null default gen_random_uuid(),
  occurred_at             timestamptz not null default now()
);
create index realtime_events_branch_cursor_idx on realtime_events (branch_id, id);
create index realtime_events_scope_idx on realtime_events (scope, scope_id, id);
create unique index realtime_events_uid_idx on realtime_events (event_uid);

comment on table realtime_events is
  'Module 7 missed-event recovery. Clients keep the highest id they have
   processed and request the tail on reconnect. Retention is handled by a
   scheduled job; this table is not meant to grow without bound.';
