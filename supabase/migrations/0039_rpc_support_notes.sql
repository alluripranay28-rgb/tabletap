-- =====================================================================
-- 0039 — Internal notes, and recording an expense
--
-- Two gaps the screens found.
--
-- `support_ticket_messages.is_internal` has a restrictive policy keeping it
-- from the restaurant — but nothing could ever set it, so the column and its
-- policy protected a value that did not exist. `reply_to_ticket` now takes
-- the flag, and only the platform may pass it: a restaurant writing a note
-- "internal" to itself means nothing, and letting them would make the column
-- ambiguous about whose side it is internal to.
--
-- `record_expense` exists because recording what was spent needs a category
-- resolved by key — the catalogue is shared, a restaurant may add its own,
-- and a screen passing a UUID it read from a dropdown cannot tell the two
-- apart when the same key exists in both.
-- =====================================================================

create or replace function reply_to_ticket(
  p_ticket_id uuid,
  p_body      text,
  p_status    text default null,
  p_internal  boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  t          record;
  cs         record;
  v_admin    boolean := app.is_platform_admin();
  v_admin_id uuid;
  v_staff_id uuid;
begin
  select * into t from support_tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'no such ticket' using errcode = 'no_data_found';
  end if;

  if v_admin then
    select id into v_admin_id from platform_admins where auth_user_id = auth.uid();
  else
    select * into cs from app.current_staff();
    if cs.staff_id is null or cs.restaurant_id <> t.restaurant_id then
      raise exception 'that ticket is not yours' using errcode = 'insufficient_privilege';
    end if;
    v_staff_id := cs.staff_id;
  end if;

  if nullif(trim(coalesce(p_body, '')), '') is null then
    raise exception 'an empty reply helps nobody'
      using errcode = 'invalid_parameter_value', hint = 'empty';
  end if;

  -- "Internal" means internal to the platform. A restaurant marking its own
  -- message internal would be hiding it from the only people who can help.
  if p_internal and not v_admin then
    raise exception 'only the platform can leave an internal note'
      using errcode = 'insufficient_privilege', hint = 'internal';
  end if;

  insert into support_ticket_messages (ticket_id, author_staff_id, author_admin_id,
                                       body, is_internal)
  values (p_ticket_id, v_staff_id, v_admin_id, trim(p_body), p_internal);

  -- An internal note is a note to oneself: it does not answer the customer,
  -- so it neither starts the response clock nor moves the ticket.
  if p_internal then
    update support_tickets
       set assigned_admin_id = coalesce(assigned_admin_id, v_admin_id)
     where id = p_ticket_id;
    return jsonb_build_object('ticket_id', p_ticket_id, 'replied', true, 'internal', true);
  end if;

  update support_tickets
     set first_response_at = case
           when v_admin and first_response_at is null then now()
           else first_response_at end,
         assigned_admin_id = coalesce(assigned_admin_id, v_admin_id),
         status = coalesce(p_status, case
           when v_admin then 'awaiting_customer'
           else 'open' end),
         resolved_at = case when p_status = 'resolved' then now() else resolved_at end,
         closed_at   = case when p_status = 'closed'   then now() else closed_at end
   where id = p_ticket_id;

  return jsonb_build_object('ticket_id', p_ticket_id, 'replied', true, 'internal', false);
end;
$$;

-- The old three-argument signature would otherwise still be callable and
-- would quietly keep working while the screens moved to the new one.
drop function if exists reply_to_ticket(uuid, text, text);

revoke all on function reply_to_ticket(uuid, text, text, boolean) from public;
grant execute on function reply_to_ticket(uuid, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- record_expense
-- ---------------------------------------------------------------------
create or replace function record_expense(
  p_category_key   text,
  p_amount_paise   bigint,
  p_description    text,
  p_expense_date   date default current_date,
  p_tax_paise      bigint default 0,
  p_payment_method text default null,
  p_reference      text default null,
  p_supplier_id    uuid default null,
  p_is_recurring   boolean default false,
  p_recurrence     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs       record;
  v_cat    uuid;
  v_id     uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('expense.manage') then
    raise exception 'you are not allowed to record expenses'
      using errcode = 'insufficient_privilege';
  end if;
  if cs.branch_id is null then
    raise exception 'an expense belongs to a branch, and your account is not tied to one'
      using errcode = 'invalid_parameter_value', hint = 'no_branch';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'an expense is for a positive amount'
      using errcode = 'invalid_parameter_value', hint = 'bad_amount';
  end if;
  if nullif(trim(coalesce(p_description, '')), '') is null then
    raise exception 'say what it was for — an amount with no description is useless at year end'
      using errcode = 'invalid_parameter_value', hint = 'no_description';
  end if;
  if p_tax_paise < 0 or p_tax_paise > p_amount_paise then
    raise exception 'the tax cannot be more than the expense itself'
      using errcode = 'invalid_parameter_value', hint = 'bad_tax';
  end if;
  if p_is_recurring and p_recurrence is null then
    raise exception 'how often does it recur?'
      using errcode = 'invalid_parameter_value', hint = 'no_recurrence';
  end if;

  -- The restaurant's own category wins over the shared one of the same key,
  -- which is what lets a restaurant rename "Miscellaneous" without the
  -- platform's catalogue changing underneath everyone else.
  select id into v_cat from expense_categories
   where key = p_category_key and is_active
     and restaurant_id is not distinct from cs.restaurant_id;
  if v_cat is null then
    select id into v_cat from expense_categories
     where key = p_category_key and is_active and restaurant_id is null;
  end if;
  if v_cat is null then
    raise exception 'no expense category called %', p_category_key
      using errcode = 'no_data_found', hint = 'bad_category';
  end if;

  insert into expenses (restaurant_id, branch_id, category_id, supplier_id, expense_date,
                        amount_paise, tax_paise, description, reference, payment_method,
                        is_recurring, recurrence, recorded_by)
  values (cs.restaurant_id, cs.branch_id, v_cat, p_supplier_id, p_expense_date,
          p_amount_paise, coalesce(p_tax_paise, 0), trim(p_description),
          nullif(trim(coalesce(p_reference, '')), ''), p_payment_method,
          p_is_recurring, p_recurrence, cs.staff_id)
  returning id into v_id;

  return jsonb_build_object('expense_id', v_id, 'amount_paise', p_amount_paise);
end;
$$;

revoke all on function record_expense(text, bigint, text, date, bigint, text, text, uuid, boolean, text) from public;
grant execute on function record_expense(text, bigint, text, date, bigint, text, text, uuid, boolean, text) to authenticated;
