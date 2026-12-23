-- =====================================================================
-- 0040 — What the expense and support screens read
-- =====================================================================

-- ---------------------------------------------------------------------
-- Individual expense entries, which v_expense_summary deliberately does not
-- show: the summary answers "where did the money go this month" and this
-- answers "what was that ₹4,000 on the 12th".
-- ---------------------------------------------------------------------
create view v_expense_entries
with (security_invoker = true)
as
select
  e.id                as expense_id,
  e.restaurant_id,
  e.branch_id,
  e.expense_date,
  c.key               as category_key,
  c.label             as category,
  c.nature            as category_nature,
  e.description,
  e.reference,
  e.amount_paise,
  e.tax_paise,
  e.payment_method,
  e.is_recurring,
  e.recurrence,
  s.name              as supplier_name,
  st.full_name        as recorded_by_name,
  e.created_at
from expenses e
join expense_categories c on c.id = e.category_id
left join suppliers s on s.id = e.supplier_id
left join staff st on st.id = e.recorded_by;

grant select on v_expense_entries to authenticated;

-- ---------------------------------------------------------------------
-- Tickets with the conversation's shape on the row, so neither side's screen
-- has to count messages to know whose turn it is.
--
-- `unread_from_platform` is the thing a restaurant actually wants to see: has
-- anyone answered since I last wrote. It is derived from message order rather
-- than a read receipt, because nothing tracks reads and a receipt nobody
-- writes would be worse than none.
-- ---------------------------------------------------------------------
create view v_support_tickets
with (security_invoker = true)
as
select
  t.id                as ticket_id,
  t.restaurant_id,
  r.name              as restaurant_name,
  t.branch_id,
  t.ticket_number,
  t.subject,
  t.category,
  t.priority,
  t.status,
  t.raised_by_staff_id,
  rb.full_name        as raised_by_name,
  t.assigned_admin_id,
  pa.full_name        as assigned_admin_name,
  t.first_response_at,
  t.resolved_at,
  t.closed_at,
  t.satisfaction_rating,
  t.created_at,

  (select count(*) from support_ticket_messages m
    where m.ticket_id = t.id and not m.is_internal)        as message_count,
  (select max(m.created_at) from support_ticket_messages m
    where m.ticket_id = t.id and not m.is_internal)        as last_message_at,

  -- Whose turn it is, worked out from who wrote last rather than from a
  -- status someone has to remember to set.
  (select m.author_admin_id is not null
     from support_ticket_messages m
    where m.ticket_id = t.id and not m.is_internal
    order by m.created_at desc limit 1)                    as last_reply_from_platform,

  -- How long the restaurant waited for a first answer, which is the only
  -- support number worth reporting.
  case when t.first_response_at is null then null
       else greatest(0, (extract(epoch from (t.first_response_at - t.created_at)) / 60)::integer)
  end                                                      as first_response_minutes,
  case when t.first_response_at is null
       then greatest(0, (extract(epoch from (now() - t.created_at)) / 60)::integer)
  end                                                      as waiting_minutes

from support_tickets t
join restaurants r on r.id = t.restaurant_id
left join staff rb on rb.id = t.raised_by_staff_id
left join platform_admins pa on pa.id = t.assigned_admin_id;

grant select on v_support_tickets to authenticated;

comment on view v_support_tickets is
  'Requirement 68. Whose turn it is comes from who replied last, not from a
   status a human has to keep in step.';
