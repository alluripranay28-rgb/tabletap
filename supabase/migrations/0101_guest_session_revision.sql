-- A cheap committed session revision avoids aggregating entire bills just
-- to discover whether something changed. Scope comes from the signed JWT.
-- Increment per actual session row mutation, rather than max(event.id):
-- sequence allocation order is not transaction commit order.
create table app.guest_session_revision (
  session_id uuid primary key references public.dining_sessions(id) on delete cascade,
  revision bigint not null default 1
);
revoke all on app.guest_session_revision from public, anon, authenticated;

create function app.bump_guest_session_revision(p_session_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
begin
  -- Do not recreate rows during a cascade from a deleted session.
  insert into app.guest_session_revision(session_id)
  select id from public.dining_sessions where id = p_session_id
  on conflict(session_id) do update set revision = guest_session_revision.revision + 1;
end
$$;

create function app.guest_session_child_changed()
returns trigger language plpgsql security definer
set search_path = pg_catalog, app
as $$
begin
  if tg_op <> 'DELETE' then perform app.bump_guest_session_revision(new.session_id); end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.session_id is distinct from new.session_id) then
    perform app.bump_guest_session_revision(old.session_id);
  end if;
  return null;
end
$$;

-- These are the source relations the guest snapshot reads. This also
-- catches changes that did not emit an event (e.g. administrative corrections).
do $$
declare relation text;
begin
  foreach relation in array array['orders','order_items','service_requests','payments','invoices','invoice_sessions'] loop
    execute format('create trigger guest_revision_child after insert or update or delete on public.%I for each row execute function app.guest_session_child_changed()', relation);
  end loop;
end
$$;

create function app.guest_session_parent_changed()
returns trigger language plpgsql security definer
set search_path = pg_catalog, app
as $$
begin
  perform app.bump_guest_session_revision(new.id);
  -- Merge/unmerge can change membership without a legacy session event.
  -- An own-session invalidation is safe even when former peers unmerge.
  if tg_op = 'UPDATE' and old.session_group_id is distinct from new.session_group_id then
    begin
      perform realtime.send(jsonb_build_object('id', 0, 'event_uid', gen_random_uuid(),
        'event_key', 'session.changed'), 'event', 'session:' || new.id::text, true);
    exception when others then null; end;
  end if;
  return null;
end
$$;
create trigger guest_revision_parent after insert or update of status, session_group_id,
  table_id, bill_requested_at, billing_override_by on public.dining_sessions
for each row execute function app.guest_session_parent_changed();

-- Broadcast only a content-free invalidation to each *currently* merged
-- peer's own private topic. Do not widen its RLS policy or leak payloads.
create function app.broadcast_merged_guest_invalidation()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
declare peer uuid;
begin
  if new.scope <> 'session' or new.scope_id is null then return null; end if;
  for peer in
    select ds.id from public.dining_sessions ds
    join public.dining_sessions source on source.id = new.scope_id
    where source.session_group_id is not null
      and ds.session_group_id = source.session_group_id
      and ds.id <> source.id and ds.restaurant_id = source.restaurant_id
      and ds.branch_id = source.branch_id
  loop
    begin
      perform realtime.send(jsonb_build_object('id', new.id, 'event_uid', new.event_uid,
        'event_key', 'session.changed'), 'event', 'session:' || peer::text, true);
    exception when others then null; end;
  end loop;
  return null;
end
$$;
create trigger guest_merged_invalidations after insert on public.realtime_events
for each row execute function app.broadcast_merged_guest_invalidation();

-- Include group membership and table label in the opaque version; a split,
-- transfer or rename invalidates the snapshot even with no orders.
create function public.guest_session_version()
returns text language sql stable security definer
set search_path = pg_catalog, public, app
as $$
  select md5(string_agg(ds.id::text || ':' || coalesce(gr.revision, 0)::text
    || ':' || t.label, '|' order by ds.id))
  from public.dining_sessions ds
  join public.restaurant_tables t on t.id = ds.table_id
  left join app.guest_session_revision gr on gr.session_id = ds.id
  where ds.id in (select app.sessions_in_bill_group(app.current_dining_session_id()));
$$;

revoke all on function app.bump_guest_session_revision(uuid),
  app.guest_session_child_changed(), app.guest_session_parent_changed(),
  app.broadcast_merged_guest_invalidation() from public, anon, authenticated;
revoke all on function public.guest_session_version() from public, authenticated, service_role;
grant execute on function public.guest_session_version() to anon;

-- The version and snapshot are read in the same SQL statement.
-- Combine the guest screen's four read-only requests into one consistent
-- statement. SECURITY INVOKER preserves the existing guest RLS policies,
-- including merged bill groups; the session comes from the signed JWT, not
-- an arbitrary caller-supplied UUID. Do not grant staff/public access.
create or replace function public.guest_session_snapshot()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  select case when app.current_dining_session_id() is null then null
    else jsonb_build_object(
      'version', public.guest_session_version(),
      'orders', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.sequence_in_session, o.id)
        from (
          select r.id, r.order_number, r.sequence_in_session, r.status,
                 r.placed_at, r.promised_minutes,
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
          where app.customer_scope(r.session_id)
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
          where app.customer_scope(session_id)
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
          where app.customer_scope(session_id)
        ) p
      ), '[]'::jsonb)
    ) end;
$$;

revoke all on function public.guest_session_snapshot() from public, authenticated, service_role;
grant execute on function public.guest_session_snapshot() to anon;
