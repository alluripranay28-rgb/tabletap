-- =====================================================================
-- 0033 — Settings, and the one that is not an ordinary update
--
-- Most of the settings screens are plain table writes gated by a `config.*`
-- permission: branding, WhatsApp switches, printers, voice. `upi_configs` is
-- not, because it is versioned — `is_current` and `replaced_at` exist so that
-- a payment made last Tuesday still points at the VPA that was live last
-- Tuesday.
--
-- Updating the row in place would rewrite that history: every past payment
-- would silently claim to have gone to the new account. So changing a VPA
-- closes the old row and opens a new one, and the column grants below make
-- that the only way to do it.
-- =====================================================================

-- A VPA and payee name may not be edited in place. Everything else on the row
-- (the two enable switches) may, because those say what is accepted now and
-- carry no history.
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'upi_configs'
    and column_name not in ('upi_vpa', 'payee_name', 'merchant_code',
                            'is_current', 'replaced_at');

  execute 'revoke update on upi_configs from anon, authenticated';
  execute format('grant update (%s) on upi_configs to authenticated', v_cols);
end;
$$;

-- ---------------------------------------------------------------------
-- set_upi_account — close the old row, open a new one.
-- ---------------------------------------------------------------------
create or replace function set_upi_account(
  p_branch_id     uuid,
  p_upi_vpa       text,
  p_payee_name    text,
  p_merchant_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs       record;
  v_old    record;
  v_new_id uuid;
  v_vpa    text := lower(trim(coalesce(p_upi_vpa, '')));
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('config.payments') then
    raise exception 'you are not allowed to change payment settings'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'no such branch here' using errcode = 'no_data_found';
  end if;

  -- The same shape the column check enforces, rejected here with a message a
  -- person can act on rather than a constraint violation.
  if v_vpa !~ '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$' then
    raise exception 'that does not look like a UPI ID — it should read like name@bank'
      using errcode = 'invalid_parameter_value', hint = 'bad_vpa';
  end if;
  if nullif(trim(coalesce(p_payee_name, '')), '') is null then
    raise exception 'the payee name is what the guest sees in their UPI app, so it cannot be blank'
      using errcode = 'invalid_parameter_value', hint = 'no_payee';
  end if;

  select * into v_old from upi_configs
   where branch_id = p_branch_id and is_current
   order by created_at desc limit 1;

  if found and v_old.upi_vpa = v_vpa and v_old.payee_name = trim(p_payee_name) then
    return jsonb_build_object('upi_config_id', v_old.id, 'changed', false,
                              'message', 'That is already the account in use.');
  end if;

  if found then
    update upi_configs set is_current = false, replaced_at = now() where id = v_old.id;
  end if;

  insert into upi_configs (restaurant_id, branch_id, upi_vpa, payee_name, merchant_code,
                           upi_enabled, cash_enabled, created_by)
  values (cs.restaurant_id, p_branch_id, v_vpa, trim(p_payee_name),
          nullif(trim(coalesce(p_merchant_code, '')), ''),
          coalesce(v_old.upi_enabled, true), coalesce(v_old.cash_enabled, true), cs.staff_id)
  returning id into v_new_id;

  -- Where the money goes is worth an audit line of its own.
  insert into audit_logs (restaurant_id, branch_id, actor_staff_id, action,
                          entity_table, entity_id, previous_value, updated_value)
  values (cs.restaurant_id, p_branch_id, cs.staff_id, 'upi.account_changed',
          'upi_configs', v_new_id,
          case when v_old.id is null then null
               else jsonb_build_object('upi_vpa', v_old.upi_vpa, 'payee_name', v_old.payee_name) end,
          jsonb_build_object('upi_vpa', v_vpa, 'payee_name', trim(p_payee_name)));

  return jsonb_build_object('upi_config_id', v_new_id, 'changed', true,
                            'replaced', v_old.id);
end;
$$;

revoke all on function set_upi_account(uuid, text, text, text) from public;
grant execute on function set_upi_account(uuid, text, text, text) to authenticated;

comment on function set_upi_account is
  'Requirement 23. Versioned rather than updated in place: a payment made
   last week must still point at the account that was live last week.';
