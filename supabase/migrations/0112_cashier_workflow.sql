-- Additive cashier workflow: a hold is a staff queue marker only. It never
-- changes an invoice total, payment state, or the customer's ability to pay.
alter table public.invoices add column cashier_held_at timestamptz;
alter table public.invoices add column cashier_held_by uuid references public.staff(id) on delete set null;

create function public.set_cashier_bill_hold(p_invoice_id uuid, p_hold boolean)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
declare inv record; actor uuid := app.current_staff_id();
begin
  if actor is null or p_hold is null then raise exception 'staff authentication and hold state required' using errcode='insufficient_privilege'; end if;
  select * into inv from public.invoices where id=p_invoice_id for update;
  if not found then raise exception 'invoice not found' using errcode='no_data_found'; end if;
  perform app.require_session_access(inv.session_id, 'bill.generate');
  if inv.status not in ('issued','partially_paid','reopened') then
    raise exception 'Only open issued bills can be held' using errcode='invalid_parameter_value';
  end if;
  update public.invoices set cashier_held_at=case when p_hold then coalesce(cashier_held_at,now()) else null end,
    cashier_held_by=case when p_hold then coalesce(cashier_held_by,actor) else null end where id=inv.id;
  insert into public.realtime_events(restaurant_id,branch_id,scope,scope_id,event_key,subject_table,subject_id,payload)
    values(inv.restaurant_id,inv.branch_id,'branch',inv.branch_id,'bill.hold_changed','invoices',inv.id,jsonb_build_object('held',p_hold));
  return jsonb_build_object('held',p_hold);
end;
$$;
revoke all on function public.set_cashier_bill_hold(uuid,boolean) from public,anon;
grant execute on function public.set_cashier_bill_hold(uuid,boolean) to authenticated;

-- Manual card terminal confirmation, not an online payment integration.
-- Use the existing cash collection permission (same cashier settlement trust)
-- plus tenant/session access. No caller-supplied amount can become a payment:
-- it is an optimistic check against the locked balance.
create function public.record_card_payment(p_invoice_id uuid, p_expected_paise bigint,
  p_terminal_reference text, p_split_id uuid default null)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
declare inv record; spl record; actor uuid := app.current_staff_id();
  amount_due bigint; reference text := upper(trim(p_terminal_reference)); prior record; pay_id uuid;
begin
  if actor is null then raise exception 'staff authentication required' using errcode='insufficient_privilege'; end if;
  if reference is null or char_length(reference) not between 4 and 80 or reference !~ '^[A-Z0-9][A-Z0-9 ._:/-]*$' then
    raise exception 'Enter the approved terminal transaction reference (4–80 characters)' using errcode='invalid_parameter_value';
  end if;
  select * into inv from public.invoices where id=p_invoice_id for update;
  if not found then raise exception 'invoice not found' using errcode='no_data_found'; end if;
  perform app.require_session_access(inv.session_id, 'payment.collect_cash');
  perform app.require_session_access(inv.session_id, 'bill.generate');

  select * into prior from public.payments where restaurant_id=inv.restaurant_id
    and status='verified' and upper(bank_reference)='CARD:'||reference;
  if found then
    if prior.invoice_id=inv.id and prior.split_id is not distinct from p_split_id
       and prior.method='card' and prior.amount_paise=p_expected_paise then
      return jsonb_build_object('payment_id',prior.id,'already',true,'invoice_status',inv.status,'balance_paise',inv.balance_paise);
    end if;
    raise exception 'This terminal reference has already been recorded' using errcode='unique_violation';
  end if;
  if inv.status not in ('issued','partially_paid','reopened') or inv.balance_paise<=0 then
    raise exception 'This invoice cannot take another payment' using errcode='invalid_parameter_value';
  end if;
  if p_split_id is null then
    if exists(select 1 from public.invoice_splits where invoice_id=inv.id and status<>'cancelled') then
      raise exception 'Pay the specific split instead' using errcode='invalid_parameter_value';
    end if;
    amount_due := inv.balance_paise;
  else
    select * into spl from public.invoice_splits where id=p_split_id and invoice_id=inv.id and status in ('pending','partially_paid');
    if not found then raise exception 'This split is not payable' using errcode='invalid_parameter_value'; end if;
    amount_due := spl.balance_paise;
  end if;
  if p_expected_paise is distinct from amount_due or amount_due<=0 or amount_due>inv.balance_paise then
    raise exception 'Amount changed. Recheck the bill and terminal amount' using errcode='invalid_parameter_value';
  end if;
  -- Do not cancel a potentially funded QR or cash request automatically.
  -- Existing payment request creators lock this invoice, so they cannot race
  -- us into a new payment after the balance is recorded.
  if exists(select 1 from public.payments where invoice_id=inv.id and status in ('requested','awaiting_verification'))
    or exists(select 1 from public.cash_collections where invoice_id=inv.id and status='requested') then
    raise exception 'Resolve outstanding UPI or cash requests before recording a card payment' using errcode='invalid_parameter_value';
  end if;
  insert into public.payments(restaurant_id,branch_id,session_id,invoice_id,split_id,payment_reference,
    method,status,amount_paise,verified_at,verified_by,bank_reference,verification_note)
  values(inv.restaurant_id,inv.branch_id,inv.session_id,inv.id,p_split_id,
    'CARD-'||app.next_document_number(inv.restaurant_id,inv.branch_id,'payment')::text,
    'card','verified',amount_due,now(),actor,'CARD:'||reference,'External card terminal approved')
  returning id into pay_id;
  select * into inv from public.invoices where id=p_invoice_id;
  if inv.status='paid' then perform app.settle_session(inv.session_id); end if;
  insert into public.realtime_events(restaurant_id,branch_id,scope,scope_id,event_key,subject_table,subject_id,payload)
  values (inv.restaurant_id,inv.branch_id,'session',inv.session_id,'payment.verified','payments',pay_id,
    jsonb_build_object('method','card','amount_paise',amount_due,'invoice_status',inv.status)),
    (inv.restaurant_id,inv.branch_id,'branch',inv.branch_id,'payment.verified','payments',pay_id,
    jsonb_build_object('method','card','amount_paise',amount_due,'invoice_status',inv.status));
  return jsonb_build_object('payment_id',pay_id,'already',false,'invoice_status',inv.status,'balance_paise',inv.balance_paise);
end;
$$;
revoke all on function public.record_card_payment(uuid,bigint,text,uuid) from public,anon;
grant execute on function public.record_card_payment(uuid,bigint,text,uuid) to authenticated;

create or replace view public.v_cashier_queue with (security_invoker = true) as
select
  i.id                        as invoice_id,
  i.restaurant_id, i.branch_id, i.session_id,
  i.invoice_number,
  i.table_label_snapshot      as table_label,
  i.status,
  i.total_paise,
  i.paid_paise,
  i.balance_paise,
  i.issued_at,
  ds.bill_requested_at,
  (select count(*) from payments p
    where p.invoice_id = i.id and p.status = 'awaiting_verification') as pending_verifications,
  (select count(*) from cash_collections cc
    where cc.invoice_id = i.id and cc.status = 'requested')           as pending_cash_requests,
  (select count(*) from invoice_splits s
    where s.invoice_id = i.id and s.status <> 'paid' and s.status <> 'cancelled') as open_splits,
  i.cashier_held_at
from invoices i
join dining_sessions ds on ds.id = i.session_id
where i.status in ('draft','issued','partially_paid','reopened');

