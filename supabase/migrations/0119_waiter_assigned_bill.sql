-- Preserve the deployed invoice implementation; permit only the responsible
-- waiter to issue a normal eligible bill, never to override eligibility.
do $migration$
declare
  d text := pg_get_functiondef('public.issue_invoice(uuid,text)'::regprocedure);
  old_guard text := $old$  else
    perform app.require_session_access(p_session_id, 'bill.generate');
  end if;$old$;
  new_guard text := $new$  elsif app.current_staff_role()::text = 'waiter'
      and p_override_reason is null
      and app.responsible_waiter_for_session(p_session_id) = v_staff then
    perform app.require_session_access(p_session_id);
  else
    perform app.require_session_access(p_session_id, 'bill.generate');
  end if;$new$;
begin
  if strpos(d, new_guard) > 0 then return; end if;
  if strpos(d, old_guard) = 0 then
    raise exception 'Unexpected issue_invoice authorization guard; refusing to overwrite';
  end if;
  execute replace(d, old_guard, new_guard);
end;
$migration$;
