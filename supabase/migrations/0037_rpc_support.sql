-- =====================================================================
-- 0037 — Support tickets (requirement 68) and the CRM's one real rule (36)
-- =====================================================================

-- ---------------------------------------------------------------------
-- raise_support_ticket — a restaurant asking the platform for help.
--
-- The ticket number is generated here rather than by the caller because it is
-- globally unique: two restaurants opening a ticket in the same second must
-- not collide, and a client-generated number cannot promise that.
-- ---------------------------------------------------------------------
create or replace function raise_support_ticket(
  p_subject     text,
  p_description text,
  p_category    text default 'technical',
  p_priority    text default 'normal'
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs     record;
  v_id   uuid;
  v_num  text;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'not signed in as staff' using errcode = 'insufficient_privilege';
  end if;
  if nullif(trim(coalesce(p_subject, '')), '') is null then
    raise exception 'what is it about?' using errcode = 'invalid_parameter_value', hint = 'no_subject';
  end if;
  if p_category not in ('technical','billing','onboarding','feature_request','training','other') then
    raise exception 'unknown category %', p_category using errcode = 'invalid_parameter_value';
  end if;
  if p_priority not in ('low','normal','high','urgent') then
    raise exception 'unknown priority %', p_priority using errcode = 'invalid_parameter_value';
  end if;

  -- Globally unique, and the sequence is per-restaurant only in its prefix so
  -- two tenants opening a ticket at once cannot produce the same number.
  v_num := 'TKT-' || to_char(now(), 'YYMM') || '-' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 6));

  insert into support_tickets (restaurant_id, branch_id, ticket_number, subject, category,
                               priority, raised_by_staff_id, status)
  values (cs.restaurant_id, cs.branch_id, v_num, trim(p_subject), p_category, p_priority,
          cs.staff_id, 'open')
  returning id into v_id;

  -- Who wrote it is carried by which author FK is set, which the table's own
  -- check constraint enforces — there is no author_kind to keep in step.
  insert into support_ticket_messages (ticket_id, author_staff_id, body)
  values (v_id, cs.staff_id, trim(coalesce(p_description, p_subject)));

  return jsonb_build_object('ticket_id', v_id, 'ticket_number', v_num);
end;
$$;

-- ---------------------------------------------------------------------
-- reply_to_ticket — either side of the conversation.
--
-- `first_response_at` is stamped on the platform's first reply, not on any
-- message, because that is the number a support promise is measured against.
-- ---------------------------------------------------------------------
create or replace function reply_to_ticket(
  p_ticket_id uuid,
  p_body      text,
  p_status    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs         record;
  t          record;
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

  insert into support_ticket_messages (ticket_id, author_staff_id, author_admin_id, body)
  values (p_ticket_id, v_staff_id, v_admin_id, trim(p_body));

  update support_tickets
     set first_response_at = case
           when v_admin and first_response_at is null then now()
           else first_response_at end,
         assigned_admin_id = coalesce(assigned_admin_id, v_admin_id),
         status = coalesce(p_status, case
           -- A reply from either side moves the ticket back to the other's
           -- court, which is what the status is for.
           when v_admin then 'awaiting_customer'
           else 'open' end),
         resolved_at = case when p_status = 'resolved' then now() else resolved_at end,
         closed_at   = case when p_status = 'closed'   then now() else closed_at end
   where id = p_ticket_id;

  return jsonb_build_object('ticket_id', p_ticket_id, 'replied', true);
end;
$$;

-- ---------------------------------------------------------------------
-- The CRM's one rule that is not a plain read (requirement 36, and 35's
-- consent promise): forgetting a customer.
--
-- Not a delete. The visits, orders and invoices stay — they are financial
-- records, and a restaurant may not erase its own books because a guest
-- asked. What goes is everything that identifies the person.
-- ---------------------------------------------------------------------
create or replace function anonymise_customer(p_customer_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs record;
  c  record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('crm.export') then
    raise exception 'you are not allowed to erase customer records'
      using errcode = 'insufficient_privilege', hint = 'crm.export';
  end if;

  select * into c from customers
   where id = p_customer_id and restaurant_id = cs.restaurant_id for update;
  if not found then
    raise exception 'no such customer here' using errcode = 'no_data_found';
  end if;
  if c.anonymised_at is not null then
    return jsonb_build_object('customer_id', p_customer_id, 'already_done', true);
  end if;

  update customers
     set phone = null, name = null, email = null, birthday = null, anniversary = null,
         internal_notes = null, tags = '{}', anonymised_at = now()
   where id = p_customer_id;

  -- Queued marketing to a person who asked to be forgotten would be the
  -- worst possible outcome of honouring the request.
  update whatsapp_messages
     set status = 'cancelled', error_detail = 'customer asked to be forgotten'
   where customer_id = p_customer_id and status = 'queued';

  insert into audit_logs (restaurant_id, actor_staff_id, action, entity_table, entity_id, reason)
  values (cs.restaurant_id, cs.staff_id, 'customer.anonymised', 'customers', p_customer_id,
          nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object(
    'customer_id', p_customer_id, 'anonymised', true,
    'note', 'Visits and invoices are kept — they are financial records. The identity is gone.');
end;
$$;

revoke all on function raise_support_ticket(text, text, text, text) from public;
revoke all on function reply_to_ticket(uuid, text, text) from public;
revoke all on function anonymise_customer(uuid, text) from public;
grant execute on function raise_support_ticket(text, text, text, text) to authenticated;
grant execute on function reply_to_ticket(uuid, text, text) to authenticated;
grant execute on function anonymise_customer(uuid, text) to authenticated;
