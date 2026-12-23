-- =====================================================================
-- 0007_reservations.sql
-- Advance bookings, walk-ins and the waiting list.
-- Module: 17
-- =====================================================================

create table reservations (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  table_id            uuid references restaurant_tables(id) on delete set null,

  reference           text not null,
  guest_name          text not null,
  guest_phone         text,                        -- optional by design (module 35)
  guest_count         smallint not null check (guest_count between 1 and 60),

  reserved_for        timestamptz not null,
  -- How long the table is held past reserved_for before the booking lapses.
  hold_minutes        integer not null default 20 check (hold_minutes between 0 and 240),
  -- Maintained by trg_reservations_hold_until, not GENERATED: adding an
  -- interval to a timestamptz is only STABLE (the result depends on the
  -- session time zone), so Postgres rejects it in both a generated column and
  -- the exclusion constraint below. A plain column keeps both possible.
  hold_until          timestamptz not null,

  status              text not null default 'confirmed'
                        check (status in ('pending','confirmed','seated','completed',
                                          'cancelled','no_show','expired')),
  special_requirements text,
  occasion            text,                        -- birthday, anniversary — feeds module 34

  seated_session_id   uuid references dining_sessions(id) on delete set null,
  seated_at           timestamptz,

  created_by          uuid references staff(id),
  cancelled_by        uuid references staff(id),
  cancelled_at        timestamptz,
  cancellation_reason text,
  no_show_marked_at   timestamptz,

  source              text not null default 'manager'
                        check (source in ('manager','phone','walk_in','online')),
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  unique (restaurant_id, reference)
);
select app.attach_updated_at('reservations');

create index reservations_branch_time_idx
  on reservations (branch_id, reserved_for)
  where status in ('pending','confirmed');
create index reservations_table_idx on reservations (table_id, reserved_for)
  where status in ('pending','confirmed','seated');

-- Two live bookings may never overlap on the same table. btree_gist lets a
-- uuid equality and a time range share one exclusion constraint, so this is
-- enforced by the database rather than by a racy application check.
create or replace function app.set_reservation_hold_until()
returns trigger
language plpgsql
as $$
begin
  new.hold_until := new.reserved_for + make_interval(mins => new.hold_minutes);
  return new;
end;
$$;

create trigger trg_reservations_hold_until
  before insert or update of reserved_for, hold_minutes on reservations
  for each row execute function app.set_reservation_hold_until();

alter table reservations
  add constraint reservations_no_overlap
  exclude using gist (
    table_id with =,
    tstzrange(reserved_for, hold_until, '[)') with &&
  )
  where (status in ('pending','confirmed') and table_id is not null);

-- ---------------------------------------------------------------------
-- Waiting list for walk-ins when the floor is full.
-- ---------------------------------------------------------------------
create table waitlist_entries (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,

  guest_name          text not null,
  guest_phone         text,
  guest_count         smallint not null check (guest_count between 1 and 60),
  quoted_wait_minutes integer check (quoted_wait_minutes >= 0),

  status              text not null default 'waiting'
                        check (status in ('waiting','notified','seated','left','expired')),
  position            integer,
  joined_at           timestamptz not null default now(),
  notified_at         timestamptz,
  seated_at           timestamptz,
  seated_session_id   uuid references dining_sessions(id) on delete set null,
  left_at             timestamptz,
  notes               text,
  created_by          uuid references staff(id)
);
create index waitlist_entries_open_idx
  on waitlist_entries (branch_id, joined_at)
  where status in ('waiting','notified');
