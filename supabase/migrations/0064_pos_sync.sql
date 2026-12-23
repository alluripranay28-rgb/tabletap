-- 0064 — pushing finished bills to the restaurant's own POS.
--
-- pos_integrations and pos_sync_records have had a schema since 0015 and
-- nothing has ever written to either.
--
-- The premise of module 52 is that TableTap is not replacing the POS the
-- restaurant already paid for. The accountant works in Petpooja or Posist or
-- a spreadsheet, GST returns are filed from it, and what the owner wants is
-- for a bill settled at the table to turn up there without anybody retyping
-- it at midnight.
--
-- WHY A TRIGGER AND NOT AN EDIT TO issue_invoice
--
-- A bill reaches 'paid' down several paths — cash confirmed at the counter,
-- a UPI payment verified, a split settled, a subscription invoice settled —
-- and more will be added. Hooking each one means the next one forgets. The
-- state change itself is the event, so that is what is watched.
--
-- WHY THE PAYLOAD IS FROZEN AT QUEUE TIME
--
-- It is built from the invoice as it stands the moment it is settled,
-- because that is the bill the guest was actually given and the figure the
-- POS must agree with. If the row were read again at send time, a void or a
-- reopen in between would silently rewrite history on its way out.

create or replace function app.pos_payload(p_invoice_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'app'
as $function$
  select jsonb_build_object(
    'invoice_number', i.invoice_number,
    'status',         i.status,
    'revision',       i.revision,
    'table',          i.table_label_snapshot,
    'guests',         i.guest_count,
    'gstin',          i.gstin_snapshot,
    'settled_at',     coalesce(i.settled_at, i.issued_at),
    -- Paise throughout, as everywhere else here. A vendor that wants rupees
    -- divides by 100 at its own edge; this end does not guess.
    'gross_paise',    i.gross_paise,
    'discount_paise', i.item_discount_paise + i.bill_discount_paise,
    'taxable_paise',  i.taxable_paise,
    'tax_paise',      i.tax_paise,
    'service_charge_paise', i.service_charge_paise,
    'rounding_paise', i.rounding_paise,
    'total_paise',    i.total_paise,
    'paid_paise',     i.paid_paise,
    'prices_include_tax', i.prices_include_tax,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'description',  l.description,
        'hsn_code',     l.hsn_code,
        'quantity',     l.quantity,
        'unit_price_paise', l.unit_price_paise,
        'discount_paise',   l.discount_paise,
        'taxable_paise',    l.taxable_paise,
        'tax_rate_bp',      l.tax_rate_bp,
        'tax_paise',        l.tax_paise,
        'total_paise',      l.total_paise,
        'complimentary',    l.is_complimentary
      ) order by l.sort_order)
      from invoice_lines l where l.invoice_id = i.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('method', p.method, 'amount_paise', p.amount_paise)
             order by p.created_at)
      -- Money that actually landed. 'requested', 'awaiting_verification',
      -- 'rejected' and 'cancelled' never reached the till; a refunded
      -- payment did, and the refund is its own record.
      from payments p where p.invoice_id = i.id
       and p.status in ('verified', 'refunded', 'partially_refunded')
    ), '[]'::jsonb)
  )
  from invoices i where i.id = p_invoice_id;
$function$;

create or replace function app.queue_pos_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'app'
as $function$
declare v_payload jsonb; n integer := 0;
begin
  -- Only the transitions a POS cares about, and only once each.
  if new.status not in ('paid', 'void') or new.status = old.status then
    return new;
  end if;

  v_payload := app.pos_payload(new.id);

  insert into pos_sync_records (restaurant_id, integration_id, invoice_id, direction,
                                status, request_payload)
  select new.restaurant_id, pi.id, new.id, 'push',
         -- 'manual' means nobody has connected anything. The record is still
         -- written: an owner who exports once a week needs the backlog, and
         -- a row marked pending that nothing will send would read as a
         -- broken connection rather than an honest to-do list.
         case when pi.mode = 'manual' then 'skipped' else 'pending' end,
         v_payload || jsonb_build_object('event', new.status)
    from pos_integrations pi
   where pi.restaurant_id = new.restaurant_id
     and pi.is_enabled
     and (pi.branch_id is null or pi.branch_id = new.branch_id);
  get diagnostics n = row_count;

  return new;
end;
$function$;

drop trigger if exists trg_queue_pos_sync on invoices;
create trigger trg_queue_pos_sync
after update of status on invoices
for each row execute function app.queue_pos_sync();

-- A claim lease. pos_sync_records has no in-flight status — its states are
-- pending, synced, failed, skipped, conflict — so without this a second
-- worker takes a row the first is still sending, and a bill lands twice in
-- somebody's accounts. A duplicate bill is worse than a late one.
--
-- A lease rather than a status, because a status is a trap: a worker that
-- dies mid-send leaves the row marked in-flight for ever and the bill never
-- arrives. A lease that has run out is simply claimable again.
alter table pos_sync_records add column if not exists claimed_at timestamptz;

-- The worker's end: claim exclusively, report back.
create or replace function public.claim_pos_sync(p_limit integer default 20)
returns table (record_id uuid, integration_id uuid, vendor text, mode text,
               base_url text, config jsonb, invoice_id uuid, request_payload jsonb,
               attempt smallint)
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
begin
  return query
  with mine as (
    select r.id from pos_sync_records r
      join pos_integrations pi on pi.id = r.integration_id
     where r.status = 'pending'
       and r.attempt < 5
       -- Free, or leased to a worker that has not come back within two
       -- minutes and is presumed gone.
       and (r.claimed_at is null or r.claimed_at < now() - interval '2 minutes')
       and pi.is_enabled
       and pi.mode in ('api_push', 'webhook')
     order by r.created_at
     limit greatest(coalesce(p_limit, 20), 1)
     for update of r skip locked
  )
  update pos_sync_records r
     set attempt = r.attempt + 1, claimed_at = now()
    from mine
    join pos_integrations pi2 on true
   where r.id = mine.id
     and pi2.id = r.integration_id
  returning r.id, pi2.id, pi2.vendor, pi2.mode, pi2.base_url, pi2.config,
            r.invoice_id, r.request_payload, r.attempt;
end;
$function$;

create or replace function public.report_pos_sync(
  p_record_id uuid,
  p_ok        boolean,
  p_external_reference text default null,
  p_response  jsonb default null,
  p_error_code text default null,
  p_error_detail text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare r record;
begin
  select * into r from pos_sync_records where id = p_record_id for update;
  if not found then
    raise exception 'no such sync record' using errcode = 'no_data_found';
  end if;

  if p_ok then
    update pos_sync_records
       set status = 'synced', synced_at = now(), external_reference = p_external_reference,
           response_payload = p_response, error_code = null, error_detail = null
     where id = p_record_id;
    update pos_integrations
       set status = 'ok', last_sync_at = now(), consecutive_failures = 0,
           last_error_code = null, last_error_detail = null, updated_at = now()
     where id = r.integration_id;
    return jsonb_build_object('ok', true);
  end if;

  update pos_sync_records
     set status = case when r.attempt >= 5 then 'failed' else 'pending' end,
         -- Released at once: the next attempt should not wait out a lease
         -- held by a worker that has already reported back.
         claimed_at = null,
         response_payload = p_response, error_code = p_error_code, error_detail = p_error_detail
   where id = p_record_id;

  -- An integration is 'degraded' while it is still retrying and 'error' once
  -- it has given up, so a screen can tell "slow" from "broken" without
  -- counting rows.
  update pos_integrations
     set consecutive_failures = consecutive_failures + 1,
         status = case when consecutive_failures + 1 >= 3 then 'error' else 'degraded' end,
         last_error_code = p_error_code, last_error_detail = p_error_detail,
         updated_at = now()
   where id = r.integration_id;

  return jsonb_build_object('ok', false, 'retrying', r.attempt < 5);
end;
$function$;

create or replace function public.retry_pos_sync(p_record_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; r record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('config.integrations') then
    raise exception 'you are not allowed to manage integrations'
      using errcode = 'insufficient_privilege';
  end if;
  select * into r from pos_sync_records
   where id = p_record_id and restaurant_id = cs.restaurant_id for update;
  if not found then
    raise exception 'no such sync record' using errcode = 'no_data_found';
  end if;
  if r.status = 'synced' then
    return jsonb_build_object('queued', false,
      'reason', 'That bill has already reached the POS.');
  end if;

  -- The attempt count goes back to zero, because a person deciding to try
  -- again after fixing the credentials is not the fifth automatic retry of a
  -- broken one.
  update pos_sync_records set status = 'pending', attempt = 0, claimed_at = null,
                              error_code = null, error_detail = null
   where id = p_record_id;
  return jsonb_build_object('queued', true);
end;
$function$;

-- What the owner, or their accountant, exports. This is the mode that works
-- with no vendor account at all, and in practice it is what most restaurants
-- use: one row per bill, the figures their POS import expects.
create or replace function public.export_pos_rows(
  p_from date,
  p_to   date,
  p_branch_id uuid default null
) returns table (invoice_number text, settled_at timestamptz, table_label text,
                 guests smallint, gross_paise bigint, discount_paise bigint,
                 taxable_paise bigint, tax_paise bigint, service_charge_paise bigint,
                 total_paise bigint, status text, methods text)
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('reports.financial') then
    raise exception 'you are not allowed to export financial data'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  select i.invoice_number, coalesce(i.settled_at, i.issued_at), i.table_label_snapshot,
         i.guest_count, i.gross_paise,
         i.item_discount_paise + i.bill_discount_paise,
         i.taxable_paise, i.tax_paise, i.service_charge_paise, i.total_paise,
         i.status::text,
         coalesce((select string_agg(distinct p.method::text, '+')
                     from payments p
                    where p.invoice_id = i.id
                      and p.status in ('verified', 'refunded', 'partially_refunded')), '')
    from invoices i
   where i.restaurant_id = cs.restaurant_id
     and (p_branch_id is null or i.branch_id = p_branch_id)
     -- The owner's own branch scope still applies: a branch manager exports
     -- their branch, not the chain.
     and (cs.branch_id is null or i.branch_id = cs.branch_id)
     and i.status in ('paid', 'partially_paid', 'void')
     and coalesce(i.settled_at, i.issued_at) >= p_from
     and coalesce(i.settled_at, i.issued_at) < (p_to + 1)
   order by coalesce(i.settled_at, i.issued_at);
end;
$function$;

create or replace view v_pos_integrations
with (security_invoker = true) as
select pi.*,
       (select count(*) from pos_sync_records r
         where r.integration_id = pi.id and r.status = 'pending')::integer as pending,
       (select count(*) from pos_sync_records r
         where r.integration_id = pi.id and r.status = 'failed')::integer as failed,
       (select count(*) from pos_sync_records r
         where r.integration_id = pi.id and r.status = 'skipped')::integer as awaiting_export,
       (select count(*) from pos_sync_records r
         where r.integration_id = pi.id and r.status = 'synced')::integer as synced
  from pos_integrations pi;

revoke all on function app.pos_payload(uuid) from public;
revoke all on function app.queue_pos_sync() from public;
revoke all on function public.claim_pos_sync(integer) from public;
revoke all on function public.report_pos_sync(uuid, boolean, text, jsonb, text, text) from public;
revoke all on function public.retry_pos_sync(uuid) from public;
revoke all on function public.export_pos_rows(date, date, uuid) from public;
grant execute on function public.claim_pos_sync(integer) to service_role;
grant execute on function public.report_pos_sync(uuid, boolean, text, jsonb, text, text) to service_role;
grant execute on function public.retry_pos_sync(uuid) to authenticated;
grant execute on function public.export_pos_rows(date, date, uuid) to authenticated;
grant select on v_pos_integrations to authenticated;
