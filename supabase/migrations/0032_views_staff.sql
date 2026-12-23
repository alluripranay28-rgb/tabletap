-- =====================================================================
-- 0032 — What the staff screen reads
-- =====================================================================

-- ---------------------------------------------------------------------
-- The directory, with each person's effective permissions resolved the same
-- way app.staff_can() resolves them: override first, role default second,
-- and an owner holds everything.
--
-- Resolved here rather than in the screen so the two can never disagree.
-- A screen that computed this itself would be a second copy of the rule.
-- ---------------------------------------------------------------------
create view v_staff_directory
with (security_invoker = true)
as
select
  s.id                as staff_id,
  s.restaurant_id,
  s.branch_id,
  b.name              as branch_name,
  s.full_name,
  s.role,
  s.phone,
  s.email,
  s.employee_code,
  s.is_active,
  s.is_on_duty,
  s.duty_started_at,
  s.last_seen_at,
  s.auth_user_id is not null  as can_sign_in,
  s.max_discount_bp,
  s.max_discount_paise,
  s.max_complimentary_paise,
  s.max_refund_paise,

  -- Live tables, because this is what blocks a deactivation.
  (select count(*) from dining_sessions ds
    where ds.primary_waiter_id = s.id
      and ds.status in ('open', 'billing')) as live_tables,

  case when s.role = 'owner' then
    (select array_agg(p.key order by p.key) from permissions p)
  else
    (select coalesce(array_agg(k order by k), '{}'::text[]) from (
       select rdp.permission_key as k
       from role_default_permissions rdp
       where rdp.role = s.role
         and not exists (select 1 from staff_permission_overrides o
                          where o.staff_id = s.id
                            and o.permission_key = rdp.permission_key
                            and not o.is_granted)
       union
       select o.permission_key
       from staff_permission_overrides o
       where o.staff_id = s.id and o.is_granted
     ) resolved)
  end as permissions,

  -- Shown separately so the screen can mark which are deliberate departures
  -- from the role rather than just listing the result.
  (select coalesce(jsonb_object_agg(o.permission_key, o.is_granted), '{}'::jsonb)
     from staff_permission_overrides o where o.staff_id = s.id) as overrides

from staff s
left join branches b on b.id = s.branch_id;

grant select on v_staff_directory to authenticated;

comment on view v_staff_directory is
  'Requirement 46. Effective permissions are resolved here, by the same rule
   app.staff_can() uses, so a screen never computes authority for itself.';
