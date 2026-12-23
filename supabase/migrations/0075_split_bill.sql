-- 0075 — splitting a bill (module 20).
--
-- 0010 built invoice_splits, invoice_split_lines, a unique payment_reference
-- per split and a DEFERRABLE constraint trigger that refuses any split set
-- which does not add up to the invoice. 0023 gave create_upi_payment_request
-- and request_cash_payment a p_split_id, so a split can be paid the moment
-- it exists. The permission key bill.split has been in 0004 since the
-- beginning. Every piece was there except the one that makes a split.
--
-- THE ARITHMETIC IS THE WHOLE JOB
--
-- A bill of ₹1,000 split three ways is not ₹333.33 three times. In paise it
-- is 100000/3 = 33333 with 1 left over, and the trigger from 0010 will
-- reject 99999 against 100000 — correctly, because that one paisa is real
-- money that somebody has to pay. The remainder goes to the earliest splits,
-- a paisa each, so the set adds up exactly and the difference between
-- guests is never more than a paisa.
--
-- By items is harder. invoice_lines.total_paise covers the dish and its
-- tax, but the invoice also carries a bill-level discount, a service charge
-- and a rounding adjustment, none of which belong to any one line. Those are
-- apportioned across the splits in proportion to what each is carrying, and
-- the last split absorbs whatever is left after integer division — again so
-- the set is exact rather than nearly right.
--
-- A line may be shared: share_bp lets "we will halve the biryani" be two
-- splits at 5000 each. What is NOT allowed is a line that adds up to less
-- than the whole, because the missing share is money nobody is being asked
-- for, and the trigger would reject the set with a message about totals
-- rather than about the dish somebody forgot.

create or replace function public.split_invoice(
  p_invoice_id uuid,
  p_strategy   text,
  p_ways       integer default null,
  p_parts      jsonb   default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs            record;
  inv           record;
  v_count       integer;
  v_base        bigint;
  v_remainder   bigint;
  v_assigned    bigint := 0;
  v_lines_total bigint;
  v_adjust      bigint;
  v_amount      bigint;
  v_part        jsonb;
  v_idx         integer := 0;
  v_split_id    uuid;
  v_line        jsonb;
  v_bad         text;
  v_result      jsonb;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('bill.split') then
    raise exception 'you are not allowed to split a bill'
      using errcode = 'insufficient_privilege';
  end if;

  select * into inv from invoices
   where id = p_invoice_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such invoice' using errcode = 'no_data_found';
  end if;
  if inv.voided_at is not null then
    raise exception 'a voided bill cannot be split' using errcode = 'invalid_parameter_value';
  end if;
  if inv.status = 'draft' then
    raise exception 'issue the bill before splitting it'
      using errcode = 'invalid_parameter_value',
            hint = 'a draft still changes; splits of it would not add up for long';
  end if;
  -- Money already taken against the bill as a whole has no split to belong
  -- to, so the set could never balance. Paid splits are a different matter
  -- and are refused further down, by name.
  if inv.paid_paise > 0 and not exists (
       select 1 from invoice_splits where invoice_id = p_invoice_id and status <> 'cancelled') then
    raise exception 'this bill has already been part paid; reopen it before splitting'
      using errcode = 'invalid_parameter_value';
  end if;
  if exists (select 1 from invoice_splits
              where invoice_id = p_invoice_id and status <> 'cancelled' and paid_paise > 0) then
    raise exception 'one of these splits has already been paid; cancel it first'
      using errcode = 'invalid_parameter_value';
  end if;

  -- Re-splitting replaces the previous arrangement. Deleting rather than
  -- cancelling, because nothing has been paid against them and a cancelled
  -- row that nobody ever owed is noise in the bill's history.
  delete from invoice_splits where invoice_id = p_invoice_id;

  if p_strategy = 'equal' then
    v_count := p_ways;
    if coalesce(v_count, 0) < 2 then
      raise exception 'an equal split needs at least two ways'
        using errcode = 'invalid_parameter_value';
    end if;
    v_base := inv.total_paise / v_count;
    v_remainder := inv.total_paise - (v_base * v_count);
    if v_base = 0 then
      raise exception 'this bill is too small to split % ways', v_count
        using errcode = 'invalid_parameter_value';
    end if;

    for v_idx in 1 .. v_count loop
      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              coalesce(p_parts -> (v_idx - 1) ->> 'label', 'Guest ' || v_idx),
              'equal',
              -- The earliest splits carry the leftover paise.
              v_base + case when v_idx <= v_remainder then 1 else 0 end,
              inv.invoice_number || '-' || v_idx, cs.staff_id);
    end loop;

  elsif p_strategy = 'custom' then
    if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) < 2 then
      raise exception 'a custom split needs at least two amounts'
        using errcode = 'invalid_parameter_value';
    end if;
    for v_part in select * from jsonb_array_elements(p_parts) loop
      v_idx := v_idx + 1;
      v_amount := (v_part ->> 'amount_paise')::bigint;
      if coalesce(v_amount, 0) <= 0 then
        raise exception 'every share must be more than nothing'
          using errcode = 'invalid_parameter_value';
      end if;
      v_assigned := v_assigned + v_amount;
      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              coalesce(v_part ->> 'label', 'Guest ' || v_idx), 'custom', v_amount,
              inv.invoice_number || '-' || v_idx, cs.staff_id);
    end loop;
    -- Said plainly here, in rupees, rather than left to the trigger's
    -- message about paise: this one is a person mistyping, not a bug.
    if v_assigned <> inv.total_paise then
      raise exception 'the shares add up to %, but the bill is %',
        round(v_assigned / 100.0, 2), round(inv.total_paise / 100.0, 2)
        using errcode = 'invalid_parameter_value', hint = 'invoice_splits_must_balance';
    end if;

  elsif p_strategy = 'by_items' then
    if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) < 2 then
      raise exception 'splitting by items needs at least two people'
        using errcode = 'invalid_parameter_value';
    end if;

    -- Every line must be accounted for, in whole. A line left out, or
    -- shared 50/30, is money nobody is being asked to pay.
    select string_agg(l.description, ', ') into v_bad
      from invoice_lines l
      left join (
        select (ln ->> 'line_id')::uuid as line_id,
               sum(coalesce((ln ->> 'share_bp')::integer, 10000)) as bp
          from jsonb_array_elements(p_parts) part,
               jsonb_array_elements(part -> 'lines') ln
         group by 1
      ) a on a.line_id = l.id
     where l.invoice_id = p_invoice_id
       and coalesce(a.bp, 0) <> 10000;
    if v_bad is not null then
      raise exception 'these are not fully shared out: %', v_bad
        using errcode = 'invalid_parameter_value';
    end if;

    -- What each person's dishes come to, before the bill-level figures.
    create temp table if not exists _split_scratch (
      idx integer, label text, lines jsonb, lines_total bigint) on commit drop;
    delete from _split_scratch;

    for v_part in select * from jsonb_array_elements(p_parts) loop
      v_idx := v_idx + 1;
      select coalesce(sum(l.total_paise * coalesce((ln ->> 'share_bp')::integer, 10000) / 10000), 0)
        into v_lines_total
        from jsonb_array_elements(v_part -> 'lines') ln
        join invoice_lines l on l.id = (ln ->> 'line_id')::uuid
       where l.invoice_id = p_invoice_id;
      insert into _split_scratch values (v_idx, coalesce(v_part ->> 'label', 'Guest ' || v_idx),
                                         v_part -> 'lines', v_lines_total);
    end loop;

    select coalesce(sum(lines_total), 0) into v_lines_total from _split_scratch;
    if v_lines_total = 0 then
      raise exception 'none of these people were given anything'
        using errcode = 'invalid_parameter_value';
    end if;
    -- The bill-level discount, the service charge and the rounding: nobody's
    -- dish, everybody's share.
    v_adjust := inv.total_paise - v_lines_total;

    v_count := (select count(*) from _split_scratch);
    for v_part in select to_jsonb(s) from _split_scratch s order by s.idx loop
      v_idx := (v_part ->> 'idx')::integer;
      if v_idx = v_count then
        -- The last one takes what is left, so the set is exact rather than
        -- a few paise short of the bill.
        v_amount := inv.total_paise - v_assigned;
      else
        v_amount := (v_part ->> 'lines_total')::bigint
                  + (v_adjust * (v_part ->> 'lines_total')::bigint) / v_lines_total;
      end if;
      v_assigned := v_assigned + v_amount;

      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              v_part ->> 'label', 'by_items', v_amount,
              inv.invoice_number || '-' || v_idx, cs.staff_id)
      returning id into v_split_id;

      for v_line in select * from jsonb_array_elements(v_part -> 'lines') loop
        insert into invoice_split_lines (split_id, invoice_line_id, share_bp)
        values (v_split_id, (v_line ->> 'line_id')::uuid,
                coalesce((v_line ->> 'share_bp')::integer, 10000));
      end loop;
    end loop;

  else
    raise exception 'unknown way to split a bill: %', p_strategy
      using errcode = 'invalid_parameter_value';
  end if;

  select jsonb_build_object(
           'invoice_id', p_invoice_id,
           'strategy', p_strategy,
           'splits', jsonb_agg(jsonb_build_object(
             'id', s.id, 'split_number', s.split_number, 'label', s.label,
             'amount_paise', s.amount_paise, 'payment_reference', s.payment_reference)
             order by s.split_number))
    into v_result
    from invoice_splits s where s.invoice_id = p_invoice_id and s.status <> 'cancelled';

  -- No explicit audit call here. 0019 audits by trigger, on the tables it
  -- names, and inventing a write_audit() that does not exist to log a table
  -- that is not on that list would be two mistakes rather than one. If
  -- splits should be audited, that belongs in 0019's list, not in this
  -- function's body.
  return v_result;
end;
$function$;

-- Undo. The bill goes back to being one bill.
create or replace function public.clear_invoice_splits(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_n integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('bill.split') then
    raise exception 'you are not allowed to split a bill'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from invoice_splits
              where invoice_id = p_invoice_id and status <> 'cancelled' and paid_paise > 0) then
    raise exception 'one of these splits has already been paid'
      using errcode = 'invalid_parameter_value';
  end if;
  delete from invoice_splits s
   where s.invoice_id = p_invoice_id
     and exists (select 1 from invoices i
                  where i.id = s.invoice_id and i.restaurant_id = cs.restaurant_id);
  get diagnostics v_n = row_count;
  return jsonb_build_object('cleared', v_n);
end;
$function$;

-- What the panel reads: one row per split with what is still owed on it.
create or replace view v_invoice_splits
with (security_invoker = true)
as
select
  s.id                as split_id,
  s.invoice_id,
  s.restaurant_id,
  s.branch_id,
  i.invoice_number,
  i.session_id,
  s.split_number,
  s.label,
  s.strategy,
  s.amount_paise,
  s.paid_paise,
  s.balance_paise,
  s.status,
  s.payment_reference,
  (select coalesce(jsonb_agg(jsonb_build_object(
            'description', l.description, 'share_bp', sl.share_bp)
            order by l.sort_order), '[]'::jsonb)
     from invoice_split_lines sl
     join invoice_lines l on l.id = sl.invoice_line_id
    where sl.split_id = s.id) as lines
from invoice_splits s
join invoices i on i.id = s.invoice_id
where s.status <> 'cancelled';

comment on view v_invoice_splits is
  'Module 20: one row per live split of a bill, with its share of the lines.';

grant select on v_invoice_splits to authenticated;
revoke all on function public.split_invoice(uuid, text, integer, jsonb) from public;
revoke all on function public.clear_invoice_splits(uuid) from public;
grant execute on function public.split_invoice(uuid, text, integer, jsonb) to authenticated;
grant execute on function public.clear_invoice_splits(uuid) to authenticated;
