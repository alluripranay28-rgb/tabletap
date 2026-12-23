-- =====================================================================
-- 0006_tables_sessions.sql
-- Floor plan, branded QR codes and scan analytics, dining sessions, waiter
-- assignment, table transfers, merging and cleaning.
-- Modules: 3, 4, 12, 16, 18, 19
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables. `tables` is a reserved-ish word in enough tooling that the
-- explicit name is worth it.
-- ---------------------------------------------------------------------
create table restaurant_tables (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,

  label               text not null,                 -- "12", "T-4", "Terrace 2"
  zone                text,                          -- "Ground floor", "Rooftop", "AC hall"
  seats               smallint not null default 4 check (seats between 1 and 60),

  state               app.table_state not null default 'available',
  -- Current occupancy. Kept here as well as on the session because the floor
  -- plan reads it on every render and must not join to find it.
  current_session_id  uuid,
  -- Default waiter for this table; a session may override it (module 12).
  default_waiter_id   uuid references staff(id) on delete set null,

  -- Floor plan geometry for the visual layout (module 16).
  pos_x               numeric(7,2),
  pos_y               numeric(7,2),
  shape               text not null default 'square'
                        check (shape in ('square','round','rect','booth','bar')),

  is_active           boolean not null default true,
  -- Manager emergency control (module 43): stop ordering at one table.
  ordering_disabled   boolean not null default false,

  sort_order          integer not null default 100,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (branch_id, label)
);
select app.attach_updated_at('restaurant_tables');

create index restaurant_tables_branch_idx on restaurant_tables (branch_id, sort_order) where is_active;
create index restaurant_tables_state_idx on restaurant_tables (branch_id, state) where is_active;

create or replace function app.enforce_table_limit()
returns trigger
language plpgsql security definer set search_path = public, app
as $$
declare v_limit integer; v_count integer;
begin
  v_limit := app.restaurant_limit(new.restaurant_id, 'tables');
  if v_limit is null then return new; end if;
  select count(*) into v_count from restaurant_tables
   where restaurant_id = new.restaurant_id and is_active;
  if v_count >= v_limit then
    raise exception 'table limit reached for this subscription plan (% tables)', v_limit
      using errcode = 'check_violation', hint = 'plan_limit:tables';
  end if;
  return new;
end;
$$;
create trigger trg_restaurant_tables_limit
  before insert on restaurant_tables
  for each row execute function app.enforce_table_limit();

-- ---------------------------------------------------------------------
-- QR design templates (module 3). Platform templates have restaurant_id
-- NULL; owners may save their own.
-- ---------------------------------------------------------------------
create table qr_templates (
  key             text primary key,
  restaurant_id   uuid references restaurants(id) on delete cascade,
  name            text not null,
  description     text,
  preview_url     text,
  -- Layout spec consumed by the QR renderer: frame, logo slot, colour
  -- placement, caption position, standee vs sticker proportions.
  layout          jsonb not null default '{}'::jsonb,
  output_formats  text[] not null default '{png,svg,pdf}',
  is_active       boolean not null default true,
  sort_order      integer not null default 100
);

insert into qr_templates (key, name, description, sort_order) values
  ('sticker_minimal', 'Table sticker — minimal',  'Square sticker, logo above code, table number below',  10),
  ('sticker_branded', 'Table sticker — branded',  'Full-bleed brand colour frame with custom caption',    20),
  ('standee_a5',      'Standee — A5',             'Portrait tent card for A5 acrylic standees',           30),
  ('standee_tent',    'Standee — tent card',      'Double-sided folded tent card',                        40),
  ('menu_card_strip', 'Menu card strip',          'Narrow strip to paste onto an existing menu card',     50);

-- ---------------------------------------------------------------------
-- Per-table QR codes (module 3).
--
-- The crucial property: the printed artefact encodes only `public_code`,
-- which never changes. Menu edits, price changes and rebranding all resolve
-- through this row at scan time, so a sticker printed today keeps working
-- for years.
-- ---------------------------------------------------------------------
create table table_qr_codes (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  table_id            uuid not null references restaurant_tables(id) on delete cascade,

  -- Short, URL-safe, globally unique. This is what the printed QR contains.
  public_code         text not null unique
                        check (public_code ~ '^[A-Za-z0-9_-]{8,32}$'),

  template_key        text not null default 'sticker_minimal' references qr_templates(key),
  -- Snapshot of the branding used when this artefact was generated, so a
  -- reprint matches the stickers already on the tables.
  design              jsonb not null default '{}'::jsonb,
  custom_caption      text,

  is_active           boolean not null default true,
  deactivated_at      timestamptz,
  deactivated_reason  text,

  -- Scan analytics (module 3). Counters are denormalised; the event log below
  -- is the source of truth.
  scan_count          integer not null default 0,
  last_scanned_at     timestamptz,

  printed_at          timestamptz,
  generated_by        uuid references staff(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('table_qr_codes');

create index table_qr_codes_table_idx on table_qr_codes (table_id) where is_active;
-- One live QR per table keeps printed artefacts unambiguous.
create unique index table_qr_codes_one_active_idx
  on table_qr_codes (table_id) where is_active;

create table qr_scan_events (
  id                  bigserial primary key,
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  qr_code_id          uuid not null references table_qr_codes(id) on delete cascade,
  table_id            uuid not null references restaurant_tables(id) on delete cascade,
  session_id          uuid,                          -- set once a session is opened
  -- Coarse client fingerprint only. No IP, no device id: module 69 asks for
  -- privacy controls and scan analytics does not need identity.
  user_agent_family   text,
  is_returning_device boolean not null default false,
  scanned_at          timestamptz not null default now()
);
create index qr_scan_events_qr_idx on qr_scan_events (qr_code_id, scanned_at desc);
create index qr_scan_events_branch_day_idx on qr_scan_events (branch_id, scanned_at desc);

-- ---------------------------------------------------------------------
-- Table merge groups (module 19). Merging never rewrites the merged
-- sessions: it points them at a group, and the consolidated invoice is
-- issued against the group. Unmerging before settlement simply clears the
-- pointer, so every original order reference survives intact.
-- ---------------------------------------------------------------------
create table dining_session_groups (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  label               text,
  primary_session_id  uuid,                           -- FK added after dining_sessions
  merged_by           uuid references staff(id),
  merged_at           timestamptz not null default now(),
  unmerged_by         uuid references staff(id),
  unmerged_at         timestamptz,
  reason              text,
  created_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Dining sessions (module 16). Every order, request, discount and payment
-- in the system hangs off one of these.
-- ---------------------------------------------------------------------
create table dining_sessions (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  table_id                uuid not null references restaurant_tables(id) on delete restrict,

  session_code            text not null unique
                            check (session_code ~ '^[A-Za-z0-9_-]{10,40}$'),
  status                  app.session_status not null default 'open',

  -- Customer device authorisation. The raw token lives only in the guest's
  -- browser; we store a hash, so a database leak cannot be replayed to order
  -- on someone's tab.
  customer_token_hash     bytea,
  customer_token_issued_at timestamptz,

  guest_count             smallint check (guest_count between 1 and 60),

  -- Waiter responsibility (module 12). primary_waiter_id is the single
  -- accountable person; service requests route here and nowhere else.
  primary_waiter_id       uuid references staff(id) on delete set null,
  waiter_assigned_at      timestamptz,
  waiter_assignment_mode  text not null default 'unassigned'
                            check (waiter_assignment_mode in
                              ('unassigned','manual','auto','first_served')),

  session_group_id        uuid references dining_session_groups(id) on delete set null,

  -- Billing gate (module 21)
  bill_requested_at       timestamptz,
  bill_requested_by       text check (bill_requested_by is null or
                                      bill_requested_by in ('customer','waiter','cashier','manager')),
  billing_override_by     uuid references staff(id),
  billing_override_reason text,

  opened_at               timestamptz not null default now(),
  settled_at              timestamptz,
  closed_at               timestamptz,
  closed_by               uuid references staff(id),
  close_reason            text,

  -- Generated: how long the table was held. Feeds turnover reporting.
  occupancy_minutes       integer generated always as (
                            case when closed_at is null then null
                                 else greatest(0, (extract(epoch from (closed_at - opened_at)) / 60)::integer)
                            end
                          ) stored,

  -- Origin of the session, for honest analytics.
  opened_via              text not null default 'qr_scan'
                            check (opened_via in ('qr_scan','waiter','manager','reservation')),

  notes                   text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint dining_sessions_billing_override_reasoned check (
    billing_override_by is null or billing_override_reason is not null
  )
);
select app.attach_updated_at('dining_sessions');

-- A table can hold at most one live session. This single index is what makes
-- "two guests scanning the same QR" safe.
create unique index dining_sessions_one_live_per_table_idx
  on dining_sessions (table_id)
  where status in ('open','billing','settled');

create index dining_sessions_branch_live_idx
  on dining_sessions (branch_id, opened_at desc)
  where status in ('open','billing','settled');
create index dining_sessions_waiter_idx
  on dining_sessions (primary_waiter_id)
  where status in ('open','billing','settled');
create index dining_sessions_group_idx on dining_sessions (session_group_id)
  where session_group_id is not null;

alter table restaurant_tables
  add constraint restaurant_tables_current_session_fkey
  foreign key (current_session_id) references dining_sessions(id) on delete set null;
alter table dining_session_groups
  add constraint dining_session_groups_primary_fkey
  foreign key (primary_session_id) references dining_sessions(id) on delete set null;
alter table qr_scan_events
  add constraint qr_scan_events_session_fkey
  foreign key (session_id) references dining_sessions(id) on delete set null;

-- ---------------------------------------------------------------------
-- Waiter assignment history (module 12). Append-only; the live value is
-- dining_sessions.primary_waiter_id.
-- ---------------------------------------------------------------------
create table waiter_assignments (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  session_id          uuid not null references dining_sessions(id) on delete cascade,

  waiter_id           uuid not null references staff(id) on delete cascade,
  previous_waiter_id  uuid references staff(id) on delete set null,
  assignment_mode     text not null check (assignment_mode in
                        ('manual','auto','first_served','handover','escalation')),
  assigned_by         uuid references staff(id),
  reason              text,
  is_primary          boolean not null default true,
  assigned_at         timestamptz not null default now(),
  unassigned_at       timestamptz
);
create index waiter_assignments_session_idx on waiter_assignments (session_id, assigned_at desc);
create index waiter_assignments_waiter_idx on waiter_assignments (waiter_id, assigned_at desc);

-- ---------------------------------------------------------------------
-- Table transfers (module 18)
-- ---------------------------------------------------------------------
create table table_transfers (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  session_id          uuid not null references dining_sessions(id) on delete cascade,

  from_table_id       uuid not null references restaurant_tables(id) on delete restrict,
  to_table_id         uuid not null references restaurant_tables(id) on delete restrict,
  -- Whether the waiter moved with the guests or the new table's waiter took over.
  waiter_followed     boolean not null default true,
  new_waiter_id       uuid references staff(id) on delete set null,

  transferred_by      uuid not null references staff(id),
  reason              text,
  transferred_at      timestamptz not null default now(),

  constraint table_transfers_distinct check (from_table_id <> to_table_id)
);
create index table_transfers_session_idx on table_transfers (session_id, transferred_at desc);

-- ---------------------------------------------------------------------
-- Cleaning tasks (module 16). Raised automatically once a session settles.
-- ---------------------------------------------------------------------
create table table_cleaning_tasks (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  table_id            uuid not null references restaurant_tables(id) on delete cascade,
  session_id          uuid references dining_sessions(id) on delete set null,

  assigned_waiter_id  uuid references staff(id) on delete set null,
  status              text not null default 'pending'
                        check (status in ('pending','in_progress','completed','skipped')),
  requested_at        timestamptz not null default now(),
  acknowledged_at     timestamptz,
  completed_at        timestamptz,
  completed_by        uuid references staff(id),
  skipped_reason      text
);
create index table_cleaning_tasks_open_idx
  on table_cleaning_tasks (branch_id, requested_at)
  where status in ('pending','in_progress');
create index table_cleaning_tasks_waiter_idx
  on table_cleaning_tasks (assigned_waiter_id)
  where status in ('pending','in_progress');

-- ---------------------------------------------------------------------
-- Customer identity helper. Guests are not auth.users; they carry a signed
-- token whose claims land in request.jwt.claims. Policies read the session
-- id from there, which lets a guest's own browser subscribe to Realtime for
-- their table and nothing else.
-- ---------------------------------------------------------------------
create or replace function app.current_dining_session_id()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claims', true)::jsonb ->> 'dining_session_id',
      ''
    ), ''
  )::uuid;
$$;

create or replace function app.is_customer_of_session(p_session_id uuid)
returns boolean
language sql stable
as $$ select p_session_id is not null and p_session_id = app.current_dining_session_id(); $$;

-- Every session that shares a consolidated bill with this one (module 19).
-- A session with no group is its own group of one.
create or replace function app.sessions_in_bill_group(p_session_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, app
as $$
  with me as (
    select id, session_group_id from dining_sessions where id = p_session_id
  )
  select ds.id
  from dining_sessions ds, me
  where (me.session_group_id is not null and ds.session_group_id = me.session_group_id)
     or (me.session_group_id is null and ds.id = me.id);
$$;
