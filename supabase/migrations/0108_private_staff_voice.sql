-- Voice follows the durable notification recipient, never the branch feed.
-- Wake-up broadcasts contain only the notification ID; the actual message
-- is loaded under the recipient's existing notifications RLS.
create or replace function app.broadcast_staff_notification()
returns trigger language plpgsql security definer
set search_path = public, app
as $$
begin
  if new.recipient_staff_id is not null then
    begin
      perform realtime.send(jsonb_build_object('id', new.id), 'notification',
        'staff:' || new.recipient_staff_id::text, true);
    exception when others then
      -- The durable row remains available to the foreground catch-up.
      null;
    end;
  end if;
  return null;
end
$$;
revoke all on function app.broadcast_staff_notification() from public, authenticated, anon;
drop trigger if exists notifications_staff_voice on notifications;
create trigger notifications_staff_voice after insert on notifications
  for each row execute function app.broadcast_staff_notification();

drop policy if exists tabletap_staff_read_own_notifications on realtime.messages;
create policy tabletap_staff_read_own_notifications on realtime.messages
  for select to authenticated
  using (realtime.topic() = 'staff:' || app.current_staff_id()::text);

-- The QR bill flow auto-issues the invoice (0088) and stopped creating a
-- staff notification. Restore the informational cashier alert, not a manual
-- approval gate. Verified payments also need a staff recipient, rather than
-- only a guest session event. These are durable and use the same push fallback.
create or replace function app.route_staff_voice_events()
returns trigger language plpgsql security definer
set search_path = public, app
as $$
declare
  v_session uuid;
  v_label text;
  v_table uuid;
  v_waiter uuid;
begin
  if new.event_key = 'bill.requested' and new.scope = 'branch'
     and new.subject_table = 'dining_sessions' then
    v_session := new.subject_id;
  elsif new.event_key = 'payment.verified' and new.scope = 'session'
     and new.subject_table = 'payments' then
    v_session := new.scope_id;
  else
    return null;
  end if;
  select ds.table_id, t.label into v_table, v_label
    from dining_sessions ds join restaurant_tables t on t.id = ds.table_id
    where ds.id = v_session and ds.restaurant_id = new.restaurant_id
      and ds.branch_id = new.branch_id;
  if v_table is null then return null; end if;

  if new.event_key = 'bill.requested' then
    insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
      title, priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload)
    select new.restaurant_id, new.branch_id, new.event_key, s.id,
      'Bill requested — table ' || v_label, 2, new.subject_table, new.subject_id,
      v_session, v_table, '/cashier', 'bill.requested:' || v_session || ':' || s.id,
      jsonb_build_object('table_number', v_label)
    from staff s where s.restaurant_id = new.restaurant_id and s.branch_id = new.branch_id
      and s.role = 'cashier' and s.is_active and s.is_on_duty
    on conflict (restaurant_id, dedupe_key) where dedupe_key is not null do nothing;
  else
    v_waiter := app.responsible_waiter_for_session(v_session);
    insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
      title, priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload)
    select new.restaurant_id, new.branch_id, new.event_key, s.id,
      'Payment verified — table ' || v_label, 3, new.subject_table, new.subject_id,
      v_session, v_table, case when s.role = 'manager' then '/manager' else '/waiter' end,
      'payment.verified:' || new.subject_id || ':' || s.id,
      jsonb_build_object('table_number', v_label)
    from staff s where s.restaurant_id = new.restaurant_id and s.is_active
      and (s.id = v_waiter or (s.role = 'manager' and
           (s.branch_id is null or s.branch_id = new.branch_id)))
    on conflict (restaurant_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;
  return null;
end
$$;
revoke all on function app.route_staff_voice_events() from public, authenticated, anon;
drop trigger if exists realtime_events_route_staff_voice on realtime_events;
create trigger realtime_events_route_staff_voice after insert on realtime_events
  for each row execute function app.route_staff_voice_events();

-- Business events must be created by the security-definer business RPCs.
-- A browser may replay its readable ledger rows, never publish a new one.
revoke insert, update, delete on realtime_events from anon, authenticated;
