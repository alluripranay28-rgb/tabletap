-- =====================================================================
-- 0026 — Floor controls
--
-- The manager's floor plan needs three things the schema had policies for
-- but no entry point: pausing ordering, posting an announcement, and moving
-- a table to another waiter.
--
-- Why these are functions rather than updates:
--
-- `branches_manage_update` in 0020 permits an update when the caller holds
-- config.branding OR ops.pause_ordering OR config.geofence. Row-level
-- security is evaluated per row, not per column, so that one policy cannot
-- distinguish "may rebrand" from "may stop the restaurant taking orders" —
-- which are plainly different authorities. Column privileges can, so the
-- emergency columns are revoked from the client roles below and these
-- SECURITY DEFINER functions become the only way in, each checking the one
-- permission that actually applies.
--
-- Modules: 12, 16, 38, 43
-- =====================================================================

-- ---------------------------------------------------------------------
-- A reassignment is its own event. notifications.event_key is a foreign key
-- into notification_events, so a key that is not registered here is not a
-- missing label — it is an insert that fails.
--
-- Not folded into table.transferred: that one moves guests to another table
-- and the waiter usually goes with them. This moves the table to another
-- waiter and the guests do not move at all.
-- ---------------------------------------------------------------------
insert into notification_events (key, label, target_roles, default_priority, placeholders, category)
values ('table.assigned', 'Table assigned to you', '{waiter}', 1,
        '{table_number,waiter_name}', 'service')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Pausing and resuming ordering (module 43).
-- ---------------------------------------------------------------------
create or replace function set_ordering_pause(
  p_branch_id uuid,
  p_paused    boolean,
  p_reason    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  br      record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('ops.pause_ordering') then
    raise exception 'you are not permitted to pause ordering'
      using errcode = 'insufficient_privilege', hint = 'ops.pause_ordering';
  end if;

  select * into br from branches where id = p_branch_id for update;
  if not found then
    raise exception 'branch not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(p_branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;

  -- Stopping a restaurant from taking orders is the kind of act that gets
  -- argued about afterwards, so it cannot be done silently.
  if p_paused and coalesce(length(trim(p_reason)), 0) < 5 then
    raise exception 'a reason of at least five characters is required to pause ordering'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  if br.ordering_paused = p_paused then
    return jsonb_build_object('branch_id', p_branch_id, 'ordering_paused', p_paused, 'already', true);
  end if;

  update branches
     set ordering_paused        = p_paused,
         ordering_paused_reason = case when p_paused then trim(p_reason) else null end,
         ordering_paused_at     = case when p_paused then now() else null end,
         ordering_paused_by     = case when p_paused then v_staff else null end
   where id = p_branch_id;

  -- Every open table is told, so a guest mid-cart finds out before they try
  -- to order rather than after.
  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select br.restaurant_id, p_branch_id, 'session', ds.id,
         case when p_paused then 'ordering.paused' else 'ordering.resumed' end,
         'branches', p_branch_id,
         jsonb_build_object('ordering_paused', p_paused, 'reason', trim(p_reason))
  from dining_sessions ds
  where ds.branch_id = p_branch_id and ds.status = 'open';

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (br.restaurant_id, p_branch_id, 'branch', p_branch_id,
          case when p_paused then 'ordering.paused' else 'ordering.resumed' end,
          'branches', p_branch_id,
          jsonb_build_object('ordering_paused', p_paused, 'reason', trim(p_reason)));

  return jsonb_build_object(
    'branch_id',       p_branch_id,
    'ordering_paused', p_paused,
    'reason',          case when p_paused then trim(p_reason) else null end,
    'already',         false);
end;
$$;

comment on function set_ordering_pause is
  'Module 43 emergency stop. Requires ops.pause_ordering specifically, which
   the branches update policy cannot enforce on its own: RLS is per row, and
   that policy also admits config.branding and config.geofence holders.';

-- ---------------------------------------------------------------------
-- The customer-facing announcement (module 43).
-- ---------------------------------------------------------------------
create or replace function set_customer_announcement(
  p_branch_id uuid,
  p_message   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  br      record;
  v_text  text := nullif(trim(coalesce(p_message, '')), '');
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('ops.announce') then
    raise exception 'you are not permitted to post announcements'
      using errcode = 'insufficient_privilege', hint = 'ops.announce';
  end if;

  select * into br from branches where id = p_branch_id for update;
  if not found then
    raise exception 'branch not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(p_branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;
  if v_text is not null and length(v_text) > 280 then
    raise exception 'an announcement is at most 280 characters'
      using errcode = 'invalid_parameter_value', hint = 'too_long';
  end if;

  update branches set customer_announcement = v_text where id = p_branch_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select br.restaurant_id, p_branch_id, 'session', ds.id, 'announcement.posted',
         'branches', p_branch_id, jsonb_build_object('announcement', v_text)
  from dining_sessions ds
  where ds.branch_id = p_branch_id and ds.status = 'open';

  return jsonb_build_object('branch_id', p_branch_id, 'announcement', v_text, 'cleared', v_text is null);
end;
$$;

-- ---------------------------------------------------------------------
-- Moving a table to another waiter (modules 12, 38).
-- ---------------------------------------------------------------------
create or replace function assign_table_waiter(
  p_session_id uuid,
  p_waiter_id  uuid,
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ds       record;
  tbl      record;
  v_staff  uuid := app.current_staff_id();
  v_before uuid;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  -- Deliberately not available to waiters: holding this would let one waiter
  -- take over another's tables and, through it, their service requests, which
  -- module 13 forbids. Claiming an unassigned table by serving first needs no
  -- permission and is handled in mark_item_served.
  if not app.staff_can('table.assign_waiter') then
    raise exception 'you are not permitted to reassign tables'
      using errcode = 'insufficient_privilege', hint = 'table.assign_waiter';
  end if;

  select * into ds from dining_sessions where id = p_session_id for update;
  if not found then
    raise exception 'dining session not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(ds.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;
  if ds.status not in ('open', 'billing') then
    raise exception 'this table is % and cannot be reassigned', ds.status
      using errcode = 'invalid_parameter_value', hint = 'session_not_live';
  end if;

  if not exists (
    select 1 from staff s
    where s.id = p_waiter_id
      and s.restaurant_id = ds.restaurant_id
      and s.branch_id is not distinct from ds.branch_id
      and s.role = 'waiter'
      and s.is_active
      and s.is_on_duty
  ) then
    raise exception 'the chosen waiter is not on duty in this branch'
      using errcode = 'invalid_parameter_value', hint = 'waiter_unavailable';
  end if;

  v_before := ds.primary_waiter_id;
  if v_before = p_waiter_id then
    return jsonb_build_object('session_id', p_session_id, 'waiter_id', p_waiter_id, 'already', true);
  end if;

  select * into tbl from restaurant_tables where id = ds.table_id;

  update dining_sessions set primary_waiter_id = p_waiter_id where id = p_session_id;
  update restaurant_tables set default_waiter_id = p_waiter_id where id = ds.table_id;

  -- The previous holder is recorded on the row, so the assignment history
  -- reads as a chain rather than a set of unrelated claims.
  update waiter_assignments set unassigned_at = now()
   where session_id = p_session_id and unassigned_at is null;

  insert into waiter_assignments (restaurant_id, branch_id, session_id, waiter_id,
                                  previous_waiter_id, assignment_mode, assigned_by,
                                  reason, is_primary)
  values (ds.restaurant_id, ds.branch_id, p_session_id, p_waiter_id,
          v_before, 'manual', v_staff, p_reason, true);

  -- Open service requests follow the table: leaving them with the previous
  -- waiter would make them unanswerable, since resolve_service_request only
  -- accepts the assigned waiter.
  update service_requests
     set assigned_waiter_id = p_waiter_id
   where session_id = p_session_id and status in ('open', 'acknowledged');

  insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
                             event_key, title, body, subject_table, subject_id, payload)
  values (ds.restaurant_id, ds.branch_id, p_session_id, p_waiter_id,
          'table.assigned', 'Table ' || tbl.label || ' is yours',
          coalesce(p_reason, 'Assigned by a manager'),
          'dining_sessions', p_session_id,
          jsonb_build_object('table_label', tbl.label));

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ds.restaurant_id, ds.branch_id, 'branch', ds.branch_id, 'table.assigned',
          'dining_sessions', p_session_id,
          jsonb_build_object('table_label', tbl.label, 'waiter_id', p_waiter_id));

  insert into audit_logs (restaurant_id, branch_id, actor_kind, actor_staff_id,
                          action, entity_table, entity_id, table_label, session_id,
                          previous_value, updated_value, changed_fields, reason)
  values (ds.restaurant_id, ds.branch_id, 'staff', v_staff,
          'table.assign_waiter', 'dining_sessions', p_session_id, tbl.label, p_session_id,
          jsonb_build_object('primary_waiter_id', v_before),
          jsonb_build_object('primary_waiter_id', p_waiter_id),
          array['primary_waiter_id'], p_reason);

  return jsonb_build_object(
    'session_id',       p_session_id,
    'waiter_id',        p_waiter_id,
    'previous_waiter_id', v_before,
    'already',          false);
end;
$$;

-- ---------------------------------------------------------------------
-- Execute rights, following the convention every other RPC uses: revoke the
-- default PUBLIC grant, then name the roles. All three are staff-only — a
-- guest has no business pausing a restaurant or moving a waiter.
-- ---------------------------------------------------------------------
revoke all on function set_ordering_pause(uuid, boolean, text) from public;
grant execute on function set_ordering_pause(uuid, boolean, text) to authenticated;

revoke all on function set_customer_announcement(uuid, text) from public;
grant execute on function set_customer_announcement(uuid, text) to authenticated;

revoke all on function assign_table_waiter(uuid, uuid, text) from public;
grant execute on function assign_table_waiter(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Close the column-level hole the OR'd branches policy leaves open.
-- The functions above are SECURITY DEFINER and run as the owner, so they
-- are unaffected; a direct PostgREST update on these columns is not.
-- ---------------------------------------------------------------------
-- A column-level revoke is silently useless while the role still holds
-- table-level UPDATE, which 0025 grants: the table privilege covers every
-- column and is what PostgREST's update is checked against. So the table
-- grant goes, and the remaining columns are granted back by name.
do $$
declare
  v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'branches'
    and column_name not in ('ordering_paused', 'ordering_paused_reason',
                            'ordering_paused_at', 'ordering_paused_by',
                            'customer_announcement');

  execute 'revoke update on branches from anon, authenticated';
  execute format('grant update (%s) on branches to authenticated', v_cols);
  -- anon gets nothing back: a guest has never had any reason to write a branch.
end;
$$;

-- ---------------------------------------------------------------------
-- Record why ordering was paused, not merely that it was (module 70).
-- app.audit_row reads a reason from the row it is auditing; branches keeps
-- it under its own name, which the original list did not know about.
-- ---------------------------------------------------------------------
create or replace function app.audit_row()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_prefix      text := coalesce(tg_argv[0], tg_table_name);
  v_action      text;
  v_old         jsonb;
  v_new         jsonb;
  v_changed     text[];
  v_restaurant  uuid;
  v_branch      uuid;
  v_entity_id   uuid;
  v_amount      bigint;
  v_session     uuid;
  v_staff       uuid := app.current_staff_id();
begin
  v_action := v_prefix || '.' || lower(tg_op);

  if tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    v_new := null;
  elsif tg_op = 'INSERT' then
    v_old := null;
    v_new := to_jsonb(new);
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    select array_agg(key order by key) into v_changed
    from jsonb_each(v_new) n
    where n.value is distinct from (v_old -> n.key);

    -- Nothing of substance changed (e.g. only updated_at moved): skip.
    if v_changed is null or v_changed = array['updated_at'] then
      return null;
    end if;
  end if;

  v_restaurant := nullif(coalesce(v_new, v_old) ->> 'restaurant_id', '')::uuid;
  v_branch     := nullif(coalesce(v_new, v_old) ->> 'branch_id', '')::uuid;
  v_entity_id  := nullif(coalesce(v_new, v_old) ->> 'id', '')::uuid;
  v_session    := nullif(coalesce(v_new, v_old) ->> 'session_id', '')::uuid;
  v_amount     := nullif(coalesce(
                    coalesce(v_new, v_old) ->> 'amount_paise',
                    coalesce(v_new, v_old) ->> 'total_paise'), '')::bigint;

  insert into audit_logs (
    restaurant_id, branch_id, actor_kind, actor_staff_id, actor_auth_user_id,
    action, entity_table, entity_id, session_id, amount_paise,
    previous_value, updated_value, changed_fields, reason
  ) values (
    v_restaurant, v_branch,
    case when v_staff is not null then 'staff'
         when app.is_platform_admin() then 'platform_admin'
         when app.current_dining_session_id() is not null then 'customer'
         else 'system' end,
    v_staff, auth.uid(),
    v_action, tg_table_name, v_entity_id, v_session, v_amount,
    v_old, v_new, v_changed,
    coalesce(
      coalesce(v_new, v_old) ->> 'reason',
      coalesce(v_new, v_old) ->> 'cancel_reason',
      coalesce(v_new, v_old) ->> 'void_reason',
      coalesce(v_new, v_old) ->> 'rejection_reason',
      -- Why the restaurant stopped taking orders is exactly the kind of
      -- thing module 70 wants on the record.
      coalesce(v_new, v_old) ->> 'ordering_paused_reason')
  );

  return null;
end;
$$;
