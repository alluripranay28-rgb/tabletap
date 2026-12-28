-- Staff panels listen to a shared private branch channel. Existing service
-- actions publish session-only events and cash requests may publish none.
-- Invalidate the branch worklist once when a task appears, changes status,
-- or changes assignee. No guest notes, payment details or extra subscriptions.
create or replace function app.broadcast_waiter_task_change()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, app
as $function$
declare
  v_key text;
begin
  if tg_op = 'UPDATE' then
    if new.status is not distinct from old.status
       and new.assigned_waiter_id is not distinct from old.assigned_waiter_id
       and (to_jsonb(new)->>'escalated_to_id') is not distinct from (to_jsonb(old)->>'escalated_to_id') then
      return null;
    end if;
  end if;
  v_key := case tg_table_name
    when 'service_requests' then 'service.worklist_changed'
    when 'cash_collections' then 'payment.worklist_changed'
    when 'table_cleaning_tasks' then 'table.worklist_changed'
    else null end;
  if v_key is null then return null; end if;
  insert into public.realtime_events(restaurant_id,branch_id,scope,scope_id,event_key,subject_table,subject_id,payload)
  values(new.restaurant_id,new.branch_id,'branch',new.branch_id,v_key,tg_table_name,new.id,'{}'::jsonb);
  return null;
end;
$function$;
revoke execute on function app.broadcast_waiter_task_change() from public, anon, authenticated;
drop trigger if exists waiter_task_change on public.service_requests;
create trigger waiter_task_change after insert or update of status, assigned_waiter_id, escalated_to_id on public.service_requests
for each row execute function app.broadcast_waiter_task_change();
drop trigger if exists waiter_task_change on public.cash_collections;
create trigger waiter_task_change after insert or update of status, assigned_waiter_id on public.cash_collections
for each row execute function app.broadcast_waiter_task_change();
drop trigger if exists waiter_task_change on public.table_cleaning_tasks;
create trigger waiter_task_change after insert or update of status, assigned_waiter_id on public.table_cleaning_tasks
for each row execute function app.broadcast_waiter_task_change();
