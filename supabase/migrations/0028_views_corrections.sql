-- =====================================================================
-- 0028 — Views for the correction screens
--
-- Two reads the manager's and owner's screens need and the existing views
-- cannot give them. v_cashier_queue stops at bills that are still open,
-- because a cashier only cares about those; correcting a bill means reaching
-- the settled ones too.
--
-- Modules: 38, 40, 42, 47
-- =====================================================================

-- ---------------------------------------------------------------------
-- Bills a manager might have to correct (modules 40, 42).
--
-- Scoped to the branch's own business day rather than "recent": a day is
-- what a manager reconciles, and the cut has to be the branch's midnight,
-- not the server's.
-- ---------------------------------------------------------------------
create view v_recent_bills with (security_invoker = true) as
select
  i.id                        as invoice_id,
  i.restaurant_id,
  i.branch_id,
  i.session_id,
  i.invoice_number,
  i.table_label_snapshot      as table_label,
  i.status,
  i.total_paise,
  i.paid_paise,
  i.refunded_paise,
  i.balance_paise,
  i.issued_at,
  i.settled_at,
  i.voided_at,
  i.void_reason,
  i.reopened_at,
  i.reopen_reason,
  ds.status                   as session_status,
  (select count(*) from invoice_lines l where l.invoice_id = i.id)        as line_count,
  (select coalesce(sum(r.amount_paise), 0) from refunds r
    where r.invoice_id = i.id and r.status in ('pending', 'approved'))    as refunds_pending_paise,
  (select count(*) from refunds r
    where r.invoice_id = i.id and r.status = 'pending')                   as refunds_pending,
  (select count(*) from payment_disputes d
    where d.invoice_id = i.id and d.status in ('open', 'investigating'))  as disputes_open,
  -- What is still refundable, so a screen never offers more than the
  -- function will accept. Pending claims are already counted against it.
  greatest(0, i.paid_paise - (
    select coalesce(sum(r.amount_paise), 0) from refunds r
    where r.invoice_id = i.id and r.status in ('pending', 'approved', 'completed')
  ))                                                                     as refundable_paise
from invoices i
join dining_sessions ds on ds.id = i.session_id
join branches b on b.id = i.branch_id
where coalesce(i.issued_at, i.created_at) at time zone b.timezone
      >= (now() at time zone b.timezone)::date;

comment on view v_recent_bills is
  'Modules 40 and 42: today''s bills in every state, with how much of each is
   still refundable. refundable_paise already nets off pending refund claims,
   so a screen built on it cannot offer money request_refund() would refuse.';

-- ---------------------------------------------------------------------
-- The approval queue (module 47).
--
-- Joined to the asker because a decision without a name attached is not one
-- an owner can make: "a ₹400 discount" is a different question from "a ₹400
-- discount, from the manager who asked for three yesterday".
-- ---------------------------------------------------------------------
create view v_approval_queue with (security_invoker = true) as
select
  a.id                        as request_id,
  a.restaurant_id,
  a.branch_id,
  a.request_type,
  a.status,
  a.reason,
  a.amount_paise,
  a.subject_table,
  a.subject_id,
  a.current_value,
  a.proposed_value,
  a.requested_at,
  a.expires_at,
  a.expires_at <= now()       as is_expired,
  a.decided_at,
  a.decision_reason,
  s.id                        as requested_by_id,
  s.full_name                 as requested_by_name,
  s.role                      as requested_by_role,
  d.full_name                 as decided_by_name,
  -- Enough of the subject to recognise it without a second query.
  case a.subject_table
    when 'invoices'    then (select i.invoice_number || ' · table ' || i.table_label_snapshot
                               from invoices i where i.id = a.subject_id)
    when 'refunds'     then (select r.refund_reference from refunds r where r.id = a.subject_id)
    when 'order_items' then (select oi.item_name_snapshot
                               from order_items oi where oi.id = a.subject_id)
  end                         as subject_label,
  -- How long the owner has left. Negative once it has lapsed, which the
  -- screen shows rather than hiding the row.
  (extract(epoch from (a.expires_at - now())) / 60)::integer as minutes_left
from approval_requests a
join staff s on s.id = a.requested_by
left join staff d on d.id = a.decided_by;

comment on view v_approval_queue is
  'Module 47. Every request with who asked, what it is about and how long is
   left on it. An expired request is shown as expired rather than dropped:
   an owner should see that something lapsed while they were not looking.';

grant select on v_recent_bills, v_approval_queue to authenticated;

-- ---------------------------------------------------------------------
-- Narrow who may read an approval request.
--
-- The generated policy in 0020 scopes approval_requests to the branch like
-- any other table, which means every waiter and cashier can read every
-- discount and refund their colleagues have asked for. That is nobody's
-- business but the asker's and the owner's.
--
-- The asker is kept in, deliberately: a waiter who asked to cancel a dish
-- after prep has to be able to see what came of it, and requirement 47 is a
-- request-and-answer flow, not a one-way submission.
-- ---------------------------------------------------------------------
drop policy if exists approval_requests_staff_select on approval_requests;

create policy approval_requests_staff_select on approval_requests
  for select to public
  using (
    app.tenant_scope(restaurant_id, branch_id)
    and (
      requested_by = app.current_staff_id()
      or app.staff_can('approval.decide')
    )
  );
