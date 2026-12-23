-- =====================================================================
-- 0031 — Staff administration (requirement 46), and the hole in it
--
-- The generated policy in 0020 lets anyone holding `staff.manage` write to
-- `staff`. For names, phone numbers and roles that is right. For the four
-- ceiling columns it is not:
--
--   max_discount_bp, max_discount_paise, max_complimentary_paise,
--   max_refund_paise
--
-- Those columns are the entire approval system. A manager with `staff.manage`
-- could set their own max_refund_paise to a billion and never need an owner
-- again — the ceiling and the authority to change the ceiling were the same
-- privilege, which makes the ceiling decorative.
--
-- Two separate things fix it, because RLS alone cannot: a policy is per-row
-- and says nothing about which columns a row's writer may touch. So the
-- ceiling columns are revoked at the privilege layer, and the only way to
-- change one is an RPC that refuses to let anyone raise their own.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Take the ceiling columns out of reach of a direct update.
--
-- A column-level revoke is silently useless while the role holds a
-- table-level UPDATE, so the table grant goes first and the remaining
-- columns are granted back by name. The same shape as 0026's branches fix,
-- and for the same reason.
-- ---------------------------------------------------------------------
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'staff'
    and column_name not in ('max_discount_bp', 'max_discount_paise',
                            'max_complimentary_paise', 'max_refund_paise');

  execute 'revoke update on staff from anon, authenticated';
  execute format('grant update (%s) on staff to authenticated', v_cols);
end;
$$;

-- ---------------------------------------------------------------------
-- set_staff_limits — the only way a ceiling changes.
--
-- Owner-only, and never your own. An owner has no ceiling of their own to
-- raise (app.staff_can short-circuits on the role), so "never your own" is
-- about the case that matters: an owner is also the person who would be
-- tempted to grant a second owner-equivalent set of limits quietly.
-- ---------------------------------------------------------------------
create or replace function set_staff_limits(
  p_staff_id                uuid,
  p_max_discount_bp         integer default null,
  p_max_discount_paise      bigint  default null,
  p_max_complimentary_paise bigint  default null,
  p_max_refund_paise        bigint  default null,
  p_reason                  text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs      record;
  subject record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'not signed in as staff' using errcode = 'insufficient_privilege';
  end if;
  if cs.role <> 'owner' then
    raise exception 'only an owner may set spending limits'
      using errcode = 'insufficient_privilege', hint = 'owner_only';
  end if;

  select * into subject from staff where id = p_staff_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such staff member here' using errcode = 'no_data_found';
  end if;

  if subject.id = cs.staff_id then
    raise exception 'you cannot set your own limits'
      using errcode = 'invalid_parameter_value', hint = 'self';
  end if;

  update staff
     set max_discount_bp         = p_max_discount_bp,
         max_discount_paise      = p_max_discount_paise,
         max_complimentary_paise = p_max_complimentary_paise,
         max_refund_paise        = p_max_refund_paise
   where id = p_staff_id;

  -- Worth its own audit line rather than relying on the row trigger: a
  -- ceiling change is the thing an auditor asks about after a large refund,
  -- and the reason is only ever supplied here.
  insert into audit_logs (restaurant_id, branch_id, actor_staff_id, action,
                          entity_table, entity_id, updated_value, reason)
  values (cs.restaurant_id, subject.branch_id, cs.staff_id, 'staff.limits_set',
          'staff', p_staff_id,
          jsonb_build_object('max_discount_bp', p_max_discount_bp,
                             'max_discount_paise', p_max_discount_paise,
                             'max_complimentary_paise', p_max_complimentary_paise,
                             'max_refund_paise', p_max_refund_paise),
          nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object('staff_id', p_staff_id, 'set', true);
end;
$$;

-- ---------------------------------------------------------------------
-- set_staff_permission — grant, revoke, or fall back to the role default.
--
-- The rule that matters: you cannot grant a permission you do not hold
-- yourself. Without it `staff.manage` is the only permission anyone needs,
-- because it can be used to grant all the others.
-- ---------------------------------------------------------------------
create or replace function set_staff_permission(
  p_staff_id   uuid,
  p_permission text,
  p_state      text,          -- 'grant' | 'revoke' | 'default'
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs      record;
  subject record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'not signed in as staff' using errcode = 'insufficient_privilege';
  end if;
  if not app.staff_can('staff.manage') then
    raise exception 'you are not allowed to manage staff'
      using errcode = 'insufficient_privilege';
  end if;
  if p_state not in ('grant', 'revoke', 'default') then
    raise exception 'state must be grant, revoke or default'
      using errcode = 'invalid_parameter_value';
  end if;
  if not exists (select 1 from permissions where key = p_permission) then
    raise exception 'no such permission: %', p_permission
      using errcode = 'invalid_parameter_value', hint = 'unknown_permission';
  end if;

  select * into subject from staff where id = p_staff_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such staff member here' using errcode = 'no_data_found';
  end if;

  if subject.role = 'owner' then
    raise exception 'an owner holds every permission by role; there is nothing to override'
      using errcode = 'invalid_parameter_value', hint = 'owner';
  end if;

  -- No escalation: granting what you do not hold would make staff.manage a
  -- master key.
  if p_state = 'grant' and not app.staff_can(p_permission) then
    raise exception 'you cannot grant % because you do not hold it yourself', p_permission
      using errcode = 'insufficient_privilege', hint = 'escalation';
  end if;

  if p_state = 'default' then
    delete from staff_permission_overrides
     where staff_id = p_staff_id and permission_key = p_permission;
  else
    insert into staff_permission_overrides (staff_id, permission_key, is_granted,
                                            granted_by, reason)
    values (p_staff_id, p_permission, p_state = 'grant', cs.staff_id,
            nullif(trim(coalesce(p_reason, '')), ''))
    on conflict (staff_id, permission_key) do update
      set is_granted = excluded.is_granted,
          granted_by = excluded.granted_by,
          reason     = excluded.reason;
  end if;

  insert into audit_logs (restaurant_id, branch_id, actor_staff_id, action,
                          entity_table, entity_id, updated_value, reason)
  values (cs.restaurant_id, subject.branch_id, cs.staff_id, 'staff.permission_set',
          'staff_permission_overrides', p_staff_id,
          jsonb_build_object('permission', p_permission, 'state', p_state),
          nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object('staff_id', p_staff_id, 'permission', p_permission,
                            'state', p_state);
end;
$$;

-- ---------------------------------------------------------------------
-- set_staff_active — deactivation, with the two guards that matter.
--
-- Someone who is deactivated mid-shift still holds tables; their work has to
-- go somewhere first, which is what end_duty_with_handover is for. And a
-- restaurant with no active owner cannot approve anything ever again, so the
-- last one cannot be switched off.
-- ---------------------------------------------------------------------
create or replace function set_staff_active(
  p_staff_id uuid,
  p_active   boolean,
  p_reason   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs      record;
  subject record;
  v_live  integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('staff.manage') then
    raise exception 'you are not allowed to manage staff'
      using errcode = 'insufficient_privilege';
  end if;

  select * into subject from staff where id = p_staff_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such staff member here' using errcode = 'no_data_found';
  end if;
  if subject.id = cs.staff_id then
    raise exception 'you cannot deactivate yourself'
      using errcode = 'invalid_parameter_value', hint = 'self';
  end if;

  if not p_active then
    if subject.role = 'owner' and (
      select count(*) from staff
      where restaurant_id = cs.restaurant_id and role = 'owner' and is_active
    ) <= 1 then
      raise exception 'this is the only active owner — nobody would be left to approve anything'
        using errcode = 'invalid_parameter_value', hint = 'last_owner';
    end if;

    select count(*) into v_live
    from dining_sessions ds
    where ds.primary_waiter_id = p_staff_id
      and ds.status in ('open', 'billing');

    if v_live > 0 then
      return jsonb_build_object(
        'staff_id', p_staff_id, 'deactivated', false, 'blocked', 'holds_live_tables',
        'live_tables', v_live,
        'message', format('%s is still holding %s live table(s). Hand them over first.',
                          subject.full_name, v_live));
    end if;
  end if;

  update staff
     set is_active = p_active,
         deactivated_at = case when p_active then null else now() end,
         is_on_duty = case when p_active then is_on_duty else false end
   where id = p_staff_id;

  insert into audit_logs (restaurant_id, branch_id, actor_staff_id, action,
                          entity_table, entity_id, updated_value, reason)
  values (cs.restaurant_id, subject.branch_id, cs.staff_id,
          case when p_active then 'staff.reactivated' else 'staff.deactivated' end,
          'staff', p_staff_id, jsonb_build_object('is_active', p_active),
          nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object('staff_id', p_staff_id, 'deactivated', not p_active);
end;
$$;

revoke all on function set_staff_limits(uuid, integer, bigint, bigint, bigint, text) from public;
revoke all on function set_staff_permission(uuid, text, text, text) from public;
revoke all on function set_staff_active(uuid, boolean, text) from public;
grant execute on function set_staff_limits(uuid, integer, bigint, bigint, bigint, text) to authenticated;
grant execute on function set_staff_permission(uuid, text, text, text) to authenticated;
grant execute on function set_staff_active(uuid, boolean, text) to authenticated;
