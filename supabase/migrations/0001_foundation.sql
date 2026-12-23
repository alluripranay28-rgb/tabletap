-- =====================================================================
-- 0001_foundation.sql
-- Extensions, schemas, enums, money conventions and shared helpers.
--
-- CONVENTIONS USED THROUGHOUT THIS SCHEMA
--   * All money is stored as BIGINT in paise (1 INR = 100 paise). Never
--     float, never numeric-with-rounding-surprises. Display formatting is
--     the application's job.
--   * All tax / discount / service-charge rates are stored in basis points
--     (bp): 5% = 500 bp, 18% = 1800 bp.
--   * Every tenant-scoped table carries restaurant_id, and branch_id where
--     the row belongs to a specific branch. Both are NOT NULL wherever the
--     row cannot meaningfully exist outside a branch.
--   * Timestamps are timestamptz, defaulting to now().
--   * Soft state ("archived") is preferred over deletion for anything that
--     a financial or audit record may reference.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;
create extension if not exists btree_gist;

create schema if not exists app;
comment on schema app is 'Helper functions, enums and policy predicates. Not directly exposed over PostgREST.';

-- =====================================================================
-- Enumerated types
-- Small, stable value sets only. Anything a restaurant owner may want to
-- extend (service request kinds, expense categories, complaint types) is a
-- row in a table instead, not an enum.
-- =====================================================================

create type app.staff_role as enum (
  'owner',
  'manager',
  'cashier',
  'kitchen',
  'waiter'
);

create type app.table_state as enum (
  'available',
  'occupied',
  'reserved',
  'billing_pending',
  'cleaning_required',
  'unavailable'
);

create type app.session_status as enum (
  'open',          -- guests seated, ordering allowed
  'billing',       -- bill requested / invoice issued, ordering locked
  'settled',       -- fully paid, awaiting table cleaning
  'closed',        -- cleaned, table released
  'abandoned'      -- closed without settlement (walkout / manager close)
);

create type app.order_status as enum (
  'pending',       -- placed, not yet seen by kitchen
  'accepted',      -- kitchen acknowledged
  'preparing',
  'ready',
  'served',
  'cancelled'
);

create type app.order_item_status as enum (
  'pending',
  'accepted',
  'preparing',
  'ready',
  'served',
  'cancelled'
);

create type app.payment_method as enum (
  'upi',
  'cash',
  'card',
  'external'       -- settled in an external POS / billing system
);

create type app.payment_status as enum (
  'requested',              -- payment request + QR generated
  'awaiting_verification',  -- customer pressed "I have paid"
  'verified',
  'rejected',
  'cancelled',
  'refunded',
  'partially_refunded'
);

create type app.invoice_status as enum (
  'draft',
  'issued',
  'partially_paid',
  'paid',
  'void',
  'reopened'
);

create type app.service_request_status as enum (
  'open',
  'acknowledged',
  'completed',
  'cancelled',
  'escalated'
);

create type app.subscription_status as enum (
  'trialing',
  'active',
  'past_due',
  'grace',
  'suspended',
  'cancelled',
  'expired'
);

create type app.approval_status as enum (
  'pending',
  'approved',
  'rejected',
  'expired'
);

create type app.notification_channel as enum (
  'in_app',
  'web_push',
  'voice',
  'whatsapp',
  'print'
);

create type app.print_job_status as enum (
  'queued',
  'printing',
  'printed',
  'failed',
  'cancelled'
);

create type app.consent_kind as enum (
  'transactional',
  'marketing'
);

-- =====================================================================
-- Shared helpers
-- =====================================================================

-- Keeps updated_at honest. Attached by attach_updated_at() below.
create or replace function app.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Convenience: attach the updated_at trigger to a table.
create or replace function app.attach_updated_at(p_table regclass)
returns void
language plpgsql
as $$
begin
  execute format(
    'create trigger trg_touch_updated_at before update on %s
       for each row execute function app.touch_updated_at()',
    p_table
  );
end;
$$;

-- Great-circle distance in metres between two WGS84 points.
--
-- Deliberately not PostGIS: the only geospatial question this platform asks
-- is "is this phone within N metres of the branch?", and a haversine on two
-- double precision columns answers it exactly as well while keeping the
-- schema portable to any stock Postgres. Revisit if polygon geofences or
-- delivery-radius search ever land.
create or replace function app.distance_metres(
  lat1 double precision, lon1 double precision,
  lat2 double precision, lon2 double precision
)
returns double precision
language sql
immutable
parallel safe
as $$
  select 2 * 6371000 * asin(
    sqrt(
      power(sin(radians(lat2 - lat1) / 2), 2) +
      cos(radians(lat1)) * cos(radians(lat2)) *
      power(sin(radians(lon2 - lon1) / 2), 2)
    )
  );
$$;

-- Human-readable, per-restaurant sequential document numbers
-- (invoice numbers, order numbers, KOT numbers, ticket numbers).
-- Rows live in app.document_counters; allocation takes a row lock so two
-- concurrent transactions can never mint the same number.
create table app.document_counters (
  restaurant_id   uuid        not null,
  -- NULL means restaurant-wide numbering (order numbers, KOT numbers), as
  -- opposed to per-branch (invoice and receipt numbers). It is therefore NOT
  -- part of a primary key: that would force it NOT NULL. The unique index
  -- below enforces the same thing while allowing the NULL.
  branch_id       uuid,
  doc_kind        text        not null,
  period_key      text        not null default '',  -- e.g. '2026-12' or FY tag; '' = never resets
  next_value      bigint      not null default 1
);

create unique index document_counters_key_idx
  on app.document_counters (
    restaurant_id,
    coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    doc_kind,
    period_key
  );

comment on table app.document_counters is
  'Gapless per-tenant document numbering. branch_id NULL means restaurant-wide numbering.';

create or replace function app.next_document_number(
  p_restaurant_id uuid,
  p_branch_id     uuid,
  p_doc_kind      text,
  p_period_key    text default ''
)
returns bigint
language plpgsql
security definer
set search_path = app, public
as $$
declare
  v_next bigint;
begin
  insert into app.document_counters (restaurant_id, branch_id, doc_kind, period_key, next_value)
  values (p_restaurant_id, p_branch_id, p_doc_kind, p_period_key, 1)
  on conflict (restaurant_id,
               coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
               doc_kind, period_key) do nothing;

  update app.document_counters
     set next_value = next_value + 1
   where restaurant_id = p_restaurant_id
     and branch_id is not distinct from p_branch_id
     and doc_kind = p_doc_kind
     and period_key = p_period_key
  returning next_value - 1 into v_next;

  return v_next;
end;
$$;
