-- 0073 — the floor plan editor (module 16).
--
-- restaurant_tables has carried pos_x, pos_y and shape since 0006 and
-- nothing has ever written them. v_floor_plan projects them; floor-board.tsx
-- reads them and draws a grid anyway, with a comment saying why: an accurate
-- scatter of boxes is worse than a scannable grid until somebody has
-- actually drawn the room. This is the somebody.
--
-- THE COORDINATE SPACE IS 0..1000 ON BOTH AXES, AND IT IS NOT PIXELS.
--
-- A floor plan outlives the device it was drawn on. Storing pixels would
-- mean a plan laid out on a 27-inch monitor is unreadable on the phone the
-- manager actually carries, and a plan drawn on the phone is a postage stamp
-- in the corner of the monitor. Abstract units scale to whatever is
-- rendering. 1000 rather than 1.0 because numeric(7,2) then gives two
-- decimal places of real resolution, and because a round number is easier
-- to reason about when reading rows by hand.
--
-- Out-of-range coordinates RAISE rather than clamp. A clamp would quietly
-- pile every bad table on an edge and leave the manager to work out why;
-- nothing a person does in the editor can produce one, so a value outside
-- the space is a bug in the caller and should say so.
--
-- WHY AN RPC, WHEN THE MENU EDITOR WRITES ITS TABLES DIRECTLY
--
-- 0020 already gates restaurant_tables on table.manage, so a plain UPDATE
-- would be allowed and an RPC usually just restates the policy. Two things
-- make this different. Laying out a room is ONE action over many rows, and a
-- half-saved floor — six tables moved, nine not — is worse than no save at
-- all. And an UPDATE broad enough to carry positions is broad enough to
-- carry `state` or `seats` with them; this function can only write the three
-- columns it names.

create or replace function public.save_floor_layout(
  p_branch_id uuid,
  p_tables    jsonb
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs      record;
  elem    jsonb;
  v_id    uuid;
  v_x     numeric;
  v_y     numeric;
  v_shape text;
  v_count integer := 0;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to change the floor plan'
      using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from branches b
                  where b.id = p_branch_id and b.restaurant_id = cs.restaurant_id) then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  if jsonb_typeof(p_tables) <> 'array' then
    raise exception 'the layout must be an array of tables'
      using errcode = 'invalid_parameter_value';
  end if;

  for elem in select * from jsonb_array_elements(p_tables)
  loop
    v_id    := (elem ->> 'id')::uuid;
    v_x     := (elem ->> 'x')::numeric;
    v_y     := (elem ->> 'y')::numeric;
    v_shape := elem ->> 'shape';

    if v_x is null or v_y is null then
      raise exception 'table % has no position', v_id
        using errcode = 'invalid_parameter_value';
    end if;
    if v_x < 0 or v_x > 1000 or v_y < 0 or v_y > 1000 then
      raise exception 'table % is outside the floor: %, %', v_id, v_x, v_y
        using errcode = 'invalid_parameter_value';
    end if;

    update restaurant_tables
       set pos_x = round(v_x, 2),
           pos_y = round(v_y, 2),
           shape = coalesce(v_shape, shape),
           updated_at = now()
     where id = v_id
       and branch_id = p_branch_id
       and restaurant_id = cs.restaurant_id;

    if not found then
      -- Naming the table rather than skipping it: a layout that silently
      -- drops a row the caller thought it saved is the worst outcome here,
      -- because the editor would show the move and the floor would not.
      raise exception 'table % is not on this branch', v_id
        using errcode = 'no_data_found';
    end if;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('saved', v_count);
end;
$function$;

-- Start again. Setting the positions back to null is what returns the floor
-- board to its grid, so this is "undo the plan", not "delete the tables".
create or replace function public.clear_floor_layout(p_branch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_count integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.manage') then
    raise exception 'you are not allowed to change the floor plan'
      using errcode = 'insufficient_privilege';
  end if;

  update restaurant_tables
     set pos_x = null, pos_y = null, updated_at = now()
   where branch_id = p_branch_id
     and restaurant_id = cs.restaurant_id
     and (pos_x is not null or pos_y is not null);
  get diagnostics v_count = row_count;
  return jsonb_build_object('cleared', v_count);
end;
$function$;

revoke all on function public.save_floor_layout(uuid, jsonb) from public;
revoke all on function public.clear_floor_layout(uuid) from public;
grant execute on function public.save_floor_layout(uuid, jsonb) to authenticated;
grant execute on function public.clear_floor_layout(uuid) to authenticated;
