-- =====================================================================
-- 0035 — The diary, inventory and expense screens' reads
-- =====================================================================

-- Today's and tomorrow's bookings, with whether the table is free right now.
create view v_reservation_diary
with (security_invoker = true)
as
select
  r.id                as reservation_id,
  r.restaurant_id,
  r.branch_id,
  r.reference,
  r.guest_name,
  r.guest_phone,
  r.guest_count,
  r.reserved_for,
  r.hold_until,
  r.status,
  r.occasion,
  r.special_requirements,
  r.table_id,
  t.label             as table_label,
  t.seats             as table_seats,
  r.seated_session_id,

  -- The two things a host asks before seating: is it late, and is the table
  -- actually free this minute.
  greatest(0, (extract(epoch from (now() - r.reserved_for)) / 60)::integer) as minutes_late,
  r.hold_until < now() as hold_expired,
  case
    when r.table_id is null then null
    else not exists (select 1 from dining_sessions ds
                      where ds.table_id = r.table_id
                        and ds.status in ('open', 'billing', 'settled'))
  end as table_free_now

from reservations r
left join restaurant_tables t on t.id = r.table_id
where r.reserved_for >= date_trunc('day', now())
  and r.reserved_for < date_trunc('day', now()) + interval '2 days';

grant select on v_reservation_diary to authenticated;

-- ---------------------------------------------------------------------
-- Stock, with the shortage and the cost on one row so the inventory screen
-- does not have to work out either.
-- ---------------------------------------------------------------------
create view v_stock_levels
with (security_invoker = true)
as
select
  i.id                as ingredient_id,
  i.restaurant_id,
  i.branch_id,
  i.name,
  i.category,
  i.unit_code,
  i.stock_quantity,
  i.min_stock_quantity,
  i.reorder_quantity,
  i.avg_cost_paise,
  i.low_stock_notified_at,
  s.name              as supplier_name,

  i.stock_quantity <= i.min_stock_quantity and i.min_stock_quantity > 0 as is_low,
  greatest(0, i.min_stock_quantity - i.stock_quantity)                  as short_by,
  -- Money sitting on the shelf, which is what an owner asks at closing.
  (i.stock_quantity * i.avg_cost_paise)::bigint                         as stock_value_paise

from ingredients i
left join suppliers s on s.id = i.default_supplier_id
where i.is_active;

grant select on v_stock_levels to authenticated;

-- ---------------------------------------------------------------------
-- Spending by category and month, for the expenses screen.
--
-- `expenses` has no payment status: an expense row is something that was
-- spent, and an unpaid supplier bill lives in `purchases` instead. So this
-- summarises what went out, and the screen asks purchases about what is owed.
-- ---------------------------------------------------------------------
create view v_expense_summary
with (security_invoker = true)
as
select
  e.restaurant_id,
  e.branch_id,
  c.label                                  as category,
  c.nature                                 as category_nature,
  date_trunc('month', e.expense_date)::date as month,
  count(*)::integer                        as entries,
  sum(e.amount_paise)::bigint              as total_paise,
  sum(e.tax_paise)::bigint                 as tax_paise,
  count(*) filter (where e.is_recurring)::integer as recurring_entries
from expenses e
join expense_categories c on c.id = e.category_id
group by e.restaurant_id, e.branch_id, c.label, c.nature, date_trunc('month', e.expense_date);

grant select on v_expense_summary to authenticated;
