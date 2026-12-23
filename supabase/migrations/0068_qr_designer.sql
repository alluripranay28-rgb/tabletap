-- 0068 — the QR designer (module 3).
--
-- qr_templates has had five rows since 0006 and table_qr_codes has had a
-- design column nothing ever wrote.
--
-- TWO PROPERTIES THE SCHEMA ALREADY ASKED FOR, AND THIS KEEPS
--
-- 1. public_code never changes. 0006 says so in its own comment: the printed
--    artefact encodes only the code, so a sticker glued to a table in March
--    still works after a rebrand in October. Everything here changes how the
--    sticker LOOKS and never what it contains. Issuing a new code is a
--    separate, deliberate act — rotate_qr_code — because it throws away
--    every sticker already on a table.
--
-- 2. design is a SNAPSHOT of the branding at the moment the artefact was
--    generated, not a live read of the restaurant's current colours. That
--    reads like redundancy until a reprint: table 7's sticker peels off in
--    June, and the replacement has to match the thirty stickers around it,
--    not the brand the owner changed in May. So the snapshot is what a
--    reprint renders from, and restyling is an explicit act on explicit
--    rows.
--
-- WHAT IS NOT HERE
--
-- The rendering. An SVG is text and belongs where it can be previewed,
-- downloaded and printed — the browser. Putting a PNG encoder in Postgres to
-- produce a picture nobody can see until it is downloaded would be the wrong
-- half of the work.

create or replace function app.new_public_code()
returns text
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_code text; n integer := 0;
begin
  loop
    -- Unambiguous alphabet: no O/0, I/1/l. Somebody reads these aloud over a
    -- phone when a sticker is damaged, and types them when a camera will not
    -- focus.
    v_code := '';
    for i in 1..10 loop
      v_code := v_code || substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789',
                                 1 + floor(random() * 31)::integer, 1);
    end loop;
    exit when not exists (select 1 from table_qr_codes where public_code = v_code);
    n := n + 1;
    if n > 50 then
      raise exception 'could not find an unused code' using errcode = 'internal_error';
    end if;
  end loop;
  return v_code;
end;
$function$;

-- The branding as it stands now, frozen into a row. Called when a code is
-- first created and when somebody deliberately restyles.
create or replace function app.current_brand_snapshot(p_restaurant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'app'
as $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'primary',  r.brand_primary,
    'accent',   r.brand_accent,
    'logo_url', r.logo_url,
    'name',     r.name,
    'theme',    r.menu_theme_key
  )) from restaurants r where r.id = p_restaurant_id;
$function$;

-- Every table that has no code gets one. A restaurant does not style QR
-- codes one table at a time, and a table added next month must not be the
-- one nobody notices has no sticker.
create or replace function public.ensure_table_qr_codes(p_branch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; t record; v_made integer := 0; v_design jsonb;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to configure QR codes'
      using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from branches b
                  where b.id = p_branch_id and b.restaurant_id = cs.restaurant_id) then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;

  v_design := app.current_brand_snapshot(cs.restaurant_id);

  for t in select rt.id from restaurant_tables rt
            where rt.branch_id = p_branch_id
              and not exists (select 1 from table_qr_codes q
                               where q.table_id = rt.id and q.is_active)
            order by rt.label
  loop
    insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code,
                                design, generated_by)
    values (cs.restaurant_id, p_branch_id, t.id, app.new_public_code(),
            v_design, cs.staff_id);
    v_made := v_made + 1;
  end loop;

  return jsonb_build_object('created', v_made);
end;
$function$;

create or replace function public.set_qr_design(
  p_qr_id        uuid,
  p_template_key text default null,
  p_caption      text default null,
  p_design       jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; q record; v_redesigned boolean;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to configure QR codes'
      using errcode = 'insufficient_privilege';
  end if;
  select * into q from table_qr_codes
   where id = p_qr_id and restaurant_id = cs.restaurant_id for update;
  if not found then
    raise exception 'no such QR code' using errcode = 'no_data_found';
  end if;

  v_redesigned := (p_template_key is not null and p_template_key <> q.template_key)
                  or (p_design is not null and p_design <> '{}'::jsonb);

  update table_qr_codes
     set template_key = coalesce(p_template_key, template_key),
         custom_caption = coalesce(p_caption, custom_caption),
         -- Merged, not replaced, so changing one colour does not drop the
         -- logo out of the snapshot.
         design = design || coalesce(p_design, '{}'::jsonb),
         -- The row no longer describes the sticker on the table, so it is
         -- not a printed artefact any more. Saying so is how the screen can
         -- show what still needs printing.
         -- A null argument means "leave this alone", so it is not a change.
         -- Writing this as `p_template_key is distinct from template_key`
         -- made every caption-only edit look like a redesign, because null
         -- is distinct from everything.
         printed_at = case when v_redesigned then null else printed_at end,
         updated_at = now()
   where id = p_qr_id;

  return jsonb_build_object('updated', true, 'needs_reprint', v_redesigned);
end;
$function$;

-- Restyling a whole branch. The choice that matters is p_only_unprinted:
-- a row whose sticker is already on a table can be restyled, but then the
-- row and the thing in the room disagree until somebody prints and sticks
-- the new one. Defaulting to unprinted rows only means the common case —
-- "I changed my mind before printing" — cannot quietly invalidate forty
-- stickers.
create or replace function public.apply_qr_design(
  p_branch_id     uuid,
  p_template_key  text,
  p_caption       text default null,
  p_design        jsonb default null,
  p_only_unprinted boolean default true
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_n integer; v_snapshot jsonb;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to configure QR codes'
      using errcode = 'insufficient_privilege';
  end if;

  -- An explicit restyle is the moment the snapshot is allowed to catch up
  -- with the restaurant's current branding.
  v_snapshot := app.current_brand_snapshot(cs.restaurant_id)
                || coalesce(p_design, '{}'::jsonb);

  update table_qr_codes
     set template_key = p_template_key,
         custom_caption = coalesce(p_caption, custom_caption),
         design = v_snapshot,
         printed_at = null,
         updated_at = now()
   where restaurant_id = cs.restaurant_id
     and branch_id = p_branch_id
     and is_active
     and (not p_only_unprinted or printed_at is null);
  get diagnostics v_n = row_count;

  return jsonb_build_object('restyled', v_n, 'only_unprinted', p_only_unprinted);
end;
$function$;

-- A new code, which is a different thing entirely from a new design: every
-- sticker carrying the old one stops working the moment this is called.
create or replace function public.rotate_qr_code(p_qr_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; q record; v_new uuid; v_code text;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to configure QR codes'
      using errcode = 'insufficient_privilege';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    -- Required, because this invalidates something physical. "Why is table
    -- 7's sticker different from the rest" deserves an answer on the record.
    raise exception 'a reason is required to replace a code'
      using errcode = 'invalid_parameter_value';
  end if;

  select * into q from table_qr_codes
   where id = p_qr_id and restaurant_id = cs.restaurant_id and is_active for update;
  if not found then
    raise exception 'no such QR code' using errcode = 'no_data_found';
  end if;

  update table_qr_codes
     set is_active = false, deactivated_at = now(), deactivated_reason = btrim(p_reason),
         updated_at = now()
   where id = p_qr_id;

  v_code := app.new_public_code();
  insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code,
                              template_key, design, custom_caption, generated_by)
  values (q.restaurant_id, q.branch_id, q.table_id, v_code,
          q.template_key, q.design, q.custom_caption, cs.staff_id)
  returning id into v_new;

  -- The old row is kept, not deleted: qr_scan_events point at it, and "this
  -- code was retired in March because the sticker was photographed" is the
  -- answer to a scan from a code that no longer works.
  return jsonb_build_object('rotated', true, 'qr_id', v_new, 'public_code', v_code);
end;
$function$;

create or replace function public.mark_qr_printed(p_qr_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_n integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to configure QR codes'
      using errcode = 'insufficient_privilege';
  end if;

  update table_qr_codes set printed_at = now(), updated_at = now()
   where restaurant_id = cs.restaurant_id
     and id = any(coalesce(p_qr_ids, '{}'))
     and is_active;
  get diagnostics v_n = row_count;
  return jsonb_build_object('marked', v_n);
end;
$function$;

-- What the designer screen reads: one row per active code with the table it
-- belongs to and whether the sticker in the room is up to date.
create or replace view v_table_qr_codes
with (security_invoker = true) as
select q.id, q.restaurant_id, q.branch_id, q.table_id, q.public_code,
       q.template_key, q.design, q.custom_caption, q.scan_count, q.last_scanned_at,
       q.printed_at, q.created_at,
       t.label as table_label, t.zone, t.seats,
       (q.printed_at is null) as needs_printing
  from table_qr_codes q
  join restaurant_tables t on t.id = q.table_id
 where q.is_active;

revoke all on function app.new_public_code() from public;
revoke all on function app.current_brand_snapshot(uuid) from public;
revoke all on function public.ensure_table_qr_codes(uuid) from public;
revoke all on function public.set_qr_design(uuid, text, text, jsonb) from public;
revoke all on function public.apply_qr_design(uuid, text, text, jsonb, boolean) from public;
revoke all on function public.rotate_qr_code(uuid, text) from public;
revoke all on function public.mark_qr_printed(uuid[]) from public;
grant execute on function public.ensure_table_qr_codes(uuid) to authenticated;
grant execute on function public.set_qr_design(uuid, text, text, jsonb) to authenticated;
grant execute on function public.apply_qr_design(uuid, text, text, jsonb, boolean) to authenticated;
grant execute on function public.rotate_qr_code(uuid, text) to authenticated;
grant execute on function public.mark_qr_printed(uuid[]) to authenticated;
grant select on v_table_qr_codes to authenticated;
