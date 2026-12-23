-- 0060 — stock coming in, and stock thrown away.
--
-- The two ends of inventory that were never wired. Stock has only ever gone
-- down, by recipe, when a dish was served: consume_stock_for_order_item has
-- been running since 0016. Nothing put stock back, and nothing recorded a
-- crate of tomatoes going off. So every ingredient's balance has been
-- drifting toward minus infinity, and the low-stock warning on the inventory
-- screen has been measuring that drift rather than the shelf.
--
-- Neither function touches ingredients.stock_quantity. A trigger on
-- stock_movements already applies quantity_delta and fills balance_after,
-- so writing the balance here as well would count every purchase twice.
-- The movement is the record; the balance is derived from it.
--
-- Both convert units. An ingredient is stocked in one unit and may be bought
-- in another — flour tracked in grams, bought by the kilo — and the factors
-- in units_of_measure are the same ones the recipe path uses. Without the
-- conversion, buying 5 kg of a gram-tracked ingredient adds 5 grams.

create or replace function public.record_purchase(
  p_branch_id      uuid,
  p_items          jsonb,
  p_supplier_id    uuid    default null,
  p_invoice_number text    default null,
  p_purchased_on   date    default current_date,
  p_tax_paise      bigint  default 0,
  p_notes          text    default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs          record;
  it          record;
  v_purchase  uuid;
  v_item      uuid;
  v_subtotal  bigint := 0;
  v_line      bigint;
  v_number    text;
  v_seq       integer;
  v_qty_stock numeric;
  v_cost_stock bigint;
  v_lines     integer := 0;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('inventory.manage') then
    raise exception 'you are not allowed to record purchases'
      using errcode = 'insufficient_privilege';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'a purchase needs at least one line'
      using errcode = 'invalid_parameter_value';
  end if;

  -- A per-branch running number, taken under a lock so two deliveries
  -- booked at once cannot collide on the unique index.
  perform 1 from purchases where branch_id = p_branch_id for update;
  select coalesce(max(substring(purchase_number from '[0-9]+$')::integer), 0) + 1
    into v_seq
    from purchases
   where branch_id = p_branch_id
     and purchase_number ~ ('^PO-' || to_char(p_purchased_on, 'YYYYMM') || '-[0-9]+$');
  v_number := 'PO-' || to_char(p_purchased_on, 'YYYYMM') || '-' || lpad(v_seq::text, 4, '0');

  insert into purchases (restaurant_id, branch_id, supplier_id, purchase_number,
                         invoice_number, purchased_on, tax_paise, status, notes, recorded_by)
  values (cs.restaurant_id, p_branch_id, p_supplier_id, v_number,
          nullif(btrim(p_invoice_number), ''), p_purchased_on, greatest(coalesce(p_tax_paise, 0), 0),
          'received', nullif(btrim(p_notes), ''), cs.staff_id)
  returning id into v_purchase;

  for it in
    select (e->>'ingredient_id')::uuid    as ingredient_id,
           (e->>'quantity')::numeric      as quantity,
            e->>'unit_code'               as unit_code,
           (e->>'unit_cost_paise')::bigint as unit_cost_paise
      from jsonb_array_elements(p_items) e
  loop
    if it.quantity is null or it.quantity <= 0 then
      raise exception 'a purchase line needs a quantity above zero'
        using errcode = 'invalid_parameter_value';
    end if;
    if it.unit_cost_paise is null or it.unit_cost_paise < 0 then
      raise exception 'a purchase line needs a cost'
        using errcode = 'invalid_parameter_value';
    end if;

    -- The ingredient must be this restaurant's. Tenant isolation here is not
    -- left to RLS: these functions are SECURITY DEFINER and so bypass it.
    if not exists (select 1 from ingredients
                    where id = it.ingredient_id and restaurant_id = cs.restaurant_id) then
      raise exception 'no such ingredient' using errcode = 'no_data_found';
    end if;

    v_lines := v_lines + 1;

    -- total_paise is a generated column (quantity * unit_cost_paise). It is
    -- not ours to write, and reading it back rather than recomputing it is
    -- how the line total and the invoice total cannot disagree.
    insert into purchase_items (purchase_id, ingredient_id, quantity, unit_code,
                                unit_cost_paise)
    values (v_purchase, it.ingredient_id, it.quantity, it.unit_code, it.unit_cost_paise)
    returning id, total_paise into v_item, v_line;

    v_subtotal := v_subtotal + v_line;

    -- Into the ingredient's own unit, by the same factors the recipe path uses.
    select it.quantity * (um_p.to_base_factor / um_s.to_base_factor),
           (it.unit_cost_paise * (um_s.to_base_factor / um_p.to_base_factor))::bigint
      into v_qty_stock, v_cost_stock
      from ingredients i
      join units_of_measure um_s on um_s.code = i.unit_code
      join units_of_measure um_p on um_p.code = it.unit_code
     where i.id = it.ingredient_id;

    if v_qty_stock is null then
      raise exception 'cannot convert % into the stock unit', it.unit_code
        using errcode = 'invalid_parameter_value';
    end if;

    insert into stock_movements (restaurant_id, branch_id, ingredient_id, kind,
                                 quantity_delta, unit_cost_paise, purchase_item_id,
                                 reason, performed_by)
    values (cs.restaurant_id, p_branch_id, it.ingredient_id, 'purchase',
            v_qty_stock, v_cost_stock, v_item, 'goods received', cs.staff_id);

    -- A weighted average, not the latest price. What a kilo on the shelf is
    -- worth is what was paid for the stock that is actually there, which is
    -- the figure wastage below is valued at. Computed from the balance BEFORE
    -- this delivery, which the trigger has already added, so it is backed out.
    update ingredients i
       set last_purchase_paise = v_cost_stock,
           avg_cost_paise = case
             when greatest(i.stock_quantity - v_qty_stock, 0) + v_qty_stock = 0
               then v_cost_stock
             else ((greatest(i.stock_quantity - v_qty_stock, 0) * coalesce(i.avg_cost_paise, v_cost_stock)
                    + v_qty_stock * v_cost_stock)
                   / (greatest(i.stock_quantity - v_qty_stock, 0) + v_qty_stock))::bigint
           end,
           updated_at = now()
     where i.id = it.ingredient_id;
  end loop;

  update purchases
     set subtotal_paise = v_subtotal,
         total_paise    = v_subtotal + greatest(coalesce(p_tax_paise, 0), 0)
   where id = v_purchase;

  return jsonb_build_object('recorded', true, 'purchase_id', v_purchase,
                            'purchase_number', v_number, 'lines', v_lines,
                            'total_paise', v_subtotal + greatest(coalesce(p_tax_paise, 0), 0));
end;
$function$;

create or replace function public.record_wastage(
  p_branch_id    uuid,
  p_ingredient_id uuid,
  p_quantity     numeric,
  p_unit_code    text,
  p_kind         text,
  p_reason       text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs          record;
  v_qty_stock numeric;
  v_avg       bigint;
  v_value     bigint;
  v_id        uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('inventory.manage') then
    raise exception 'you are not allowed to record wastage'
      using errcode = 'insufficient_privilege';
  end if;

  if p_quantity is null or p_quantity <= 0 then
    raise exception 'how much was wasted?' using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    -- Wastage without a reason is just a number going down, and the point of
    -- recording it is to be able to ask why later.
    raise exception 'wastage needs a reason' using errcode = 'invalid_parameter_value';
  end if;

  select p_quantity * (um_w.to_base_factor / um_s.to_base_factor),
         coalesce(i.avg_cost_paise, i.last_purchase_paise, 0)
    into v_qty_stock, v_avg
    from ingredients i
    join units_of_measure um_s on um_s.code = i.unit_code
    join units_of_measure um_w on um_w.code = p_unit_code
   where i.id = p_ingredient_id and i.restaurant_id = cs.restaurant_id;

  if v_qty_stock is null then
    raise exception 'no such ingredient, or % cannot be converted to its unit', p_unit_code
      using errcode = 'invalid_parameter_value';
  end if;

  v_value := (v_qty_stock * v_avg)::bigint;

  insert into wastage_records (restaurant_id, branch_id, ingredient_id, kind,
                               quantity, unit_code, value_paise, reason, recorded_by)
  values (cs.restaurant_id, p_branch_id, p_ingredient_id, p_kind,
          p_quantity, p_unit_code, v_value, btrim(p_reason), cs.staff_id)
  returning id into v_id;

  insert into stock_movements (restaurant_id, branch_id, ingredient_id, kind,
                               quantity_delta, unit_cost_paise, reason, performed_by)
  values (cs.restaurant_id, p_branch_id, p_ingredient_id, 'wastage',
          -1 * v_qty_stock, v_avg, btrim(p_reason), cs.staff_id);

  return jsonb_build_object('recorded', true, 'wastage_id', v_id, 'value_paise', v_value);
end;
$function$;

revoke all on function public.record_purchase(uuid, jsonb, uuid, text, date, bigint, text) from public;
revoke all on function public.record_wastage(uuid, uuid, numeric, text, text, text) from public;
grant execute on function public.record_purchase(uuid, jsonb, uuid, text, date, bigint, text) to authenticated;
grant execute on function public.record_wastage(uuid, uuid, numeric, text, text, text) to authenticated;
