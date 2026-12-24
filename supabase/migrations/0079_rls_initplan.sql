-- 0079 — three policies that called auth.uid() once per row.
--
-- Found by Supabase's performance linter against the live project while
-- going through the deployment guide, not by anything the test suite can
-- see: under PGlite these policies are correct and fast, because correctness
-- is all PGlite is asked about and the tables there hold six rows.
--
-- A bare auth.uid() in a policy is re-evaluated for every row the planner
-- examines. Wrapped in a scalar subquery it becomes an InitPlan: evaluated
-- once, then compared. The policies mean exactly the same thing either way,
-- which is why this is safe to do mechanically — and why it is worth doing
-- before the staff table has a few hundred rows in it rather than after.
--
-- Only three policies in the whole schema had this shape. The rest already
-- went through app.current_staff(), which is itself called once.

-- A staff member editing their own row. The only one of the three on a table
-- that will ever be large.
drop policy if exists staff_self_update on staff;
create policy staff_self_update on staff
  for update to public
  using (auth_user_id = (select auth.uid()))
  with check (
    auth_user_id = (select auth.uid())
    and role = app.current_staff_role()
    and restaurant_id = app.current_restaurant_id()
    and branch_id is not distinct from app.current_branch_id()
    -- The ceiling columns stay exactly as they are. A staff member may edit
    -- their own name; they may not raise their own discount limit.
    and max_discount_bp    is not distinct from (select s.max_discount_bp    from staff s where s.id = app.current_staff_id())
    and max_discount_paise is not distinct from (select s.max_discount_paise from staff s where s.id = app.current_staff_id())
    and max_refund_paise   is not distinct from (select s.max_refund_paise   from staff s where s.id = app.current_staff_id())
    and is_active
  );

drop policy if exists platform_admins_self_read on platform_admins;
create policy platform_admins_self_read on platform_admins
  for select to public
  using (auth_user_id = (select auth.uid()));

drop policy if exists app_releases_staff_read on app_releases;
create policy app_releases_staff_read on app_releases
  for select to public
  using (is_published and (select auth.uid()) is not null);
