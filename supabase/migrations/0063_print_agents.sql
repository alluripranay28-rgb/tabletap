-- 0063 — print agents and the job queue.
--
-- printers, print_agents and print_jobs have had a complete schema since
-- 0015 — routing by station and category, a fallback printer, retries, a
-- reroute column — and nothing has ever written a job.
--
-- The thing that makes printing different from everything else in this
-- project: the agent is not a person and not a browser. It is a small
-- program on a PC or an Android box in the restaurant, next to the printer,
-- and it has no Supabase user. So it carries an API key, and the key is
-- handled exactly the way guest session tokens already are here — generated
-- once, shown once, and only its SHA-256 stored. A key cannot be recovered,
-- only replaced, and the table could not leak one if it were read.
--
-- Nothing in here talks to a printer. These functions put bytes in a queue
-- and record what came back; the agent does the printing.

create or replace function public.register_print_agent(
  p_branch_id uuid,
  p_name      text,
  p_platform  text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_key text; v_id uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('config.printers') then
    raise exception 'you are not allowed to set up printers'
      using errcode = 'insufficient_privilege';
  end if;
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'the agent needs a name' using errcode = 'invalid_parameter_value';
  end if;

  v_key := 'tta_' || translate(encode(gen_random_bytes(24), 'base64'), '+/=', '-_');

  insert into print_agents (restaurant_id, branch_id, name, platform,
                            api_key_hash, api_key_prefix, status)
  values (cs.restaurant_id, p_branch_id, btrim(p_name), p_platform,
          digest(v_key, 'sha256'),
          -- Enough of the key to tell two agents apart in a list, and not
          -- enough to be one.
          left(v_key, 12), 'offline')
  returning id into v_id;

  return jsonb_build_object('agent_id', v_id, 'api_key', v_key);  -- the key, once
end;
$function$;

-- Resolve an agent from its key. Used by the API routes, which hold the
-- service role: the agent itself never gets to call this.
--
-- It lives in public, not app, because PostgREST only exposes public — a
-- resolver the API route cannot reach is a resolver that rejects every key.
-- It is granted to service_role alone, so being in public costs nothing: no
-- browser, guest or staff session can call it.
create or replace function public.print_agent_for_key(p_key text)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
  select id from print_agents
   where api_key_hash = digest(p_key, 'sha256') and is_active
   limit 1;
$function$;

create or replace function public.print_agent_heartbeat(
  p_agent_id uuid,
  p_version  text default null,
  p_error    text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
begin
  update print_agents
     set status = case when p_error is null then 'online' else 'error' end,
         agent_version = coalesce(p_version, agent_version),
         last_error = p_error,
         last_heartbeat_at = now(),
         updated_at = now()
   where id = p_agent_id and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown agent');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

-- Which printer a document should go to. Kitchen tickets are routed by the
-- category of what was ordered, which is the whole reason printers carry
-- category_ids: the tandoor does not want the dessert docket.
create or replace function app.printer_for(
  p_branch_id uuid,
  p_kind      text,
  p_category_id uuid default null
) returns uuid
language sql
stable
security definer
set search_path to 'public', 'app'
as $function$
  select p.id from printers p
   where p.branch_id = p_branch_id and p.is_active
     and (p.purpose = 'both'
          or p.purpose = case when p_kind in ('kot', 'kitchen_ticket') then 'kitchen'
                              when p_kind in ('bill', 'invoice', 'receipt') then 'billing'
                              else p_kind end)
     and (p_category_id is null
          or cardinality(p.category_ids) = 0
          or p_category_id = any (p.category_ids))
   -- A printer that names this category explicitly beats a general one.
   order by (p_category_id is not null and p_category_id = any (p.category_ids)) desc,
            p.created_at
   limit 1;
$function$;

create or replace function public.queue_print_job(
  p_branch_id     uuid,
  p_document_kind text,
  p_payload       text,
  p_subject_table text default null,
  p_subject_id    uuid default null,
  p_category_id   uuid default null,
  p_is_reprint    boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_printer uuid; v_job uuid; pr record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  v_printer := app.printer_for(p_branch_id, p_document_kind, p_category_id);
  if v_printer is null then
    -- Said rather than queued into nowhere: a job with no printer would sit
    -- in the table for ever looking like a backlog.
    return jsonb_build_object('queued', false,
      'reason', 'No printer is set up for that here.');
  end if;
  select * into pr from printers where id = v_printer;

  insert into print_jobs (restaurant_id, branch_id, printer_id, agent_id, document_kind,
                          subject_table, subject_id, payload, payload_format, copies,
                          status, requested_by, is_reprint)
  values (cs.restaurant_id, p_branch_id, v_printer, pr.agent_id, p_document_kind,
          p_subject_table, p_subject_id, convert_to(p_payload, 'UTF8'), pr.technology,
          pr.copies, 'queued', cs.staff_id, p_is_reprint)
  returning id into v_job;

  return jsonb_build_object('queued', true, 'job_id', v_job, 'printer', pr.name);
end;
$function$;

-- The agent pulls work. Claiming is an UPDATE so two agents sharing a
-- printer cannot both take the same docket; skip locked means a slow claim
-- does not block a quick one.
create or replace function public.claim_print_jobs(p_agent_id uuid, p_limit integer default 10)
returns table (job_id uuid, printer_id uuid, document_kind text, payload_format text,
               copies smallint, payload text, attempt smallint)
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
begin
  return query
  with mine as (
    select j.id from print_jobs j
     where j.agent_id = p_agent_id
       and j.status = 'queued'
       and j.attempt < j.max_attempts
     order by j.queued_at
     limit greatest(coalesce(p_limit, 10), 1)
     for update skip locked
  )
  update print_jobs j
     set status = 'printing', claimed_at = now(), attempt = j.attempt + 1
    from mine
   where j.id = mine.id
  returning j.id, j.printer_id, j.document_kind, j.payload_format, j.copies,
            convert_from(j.payload, 'UTF8'), j.attempt;

  update print_agents set last_heartbeat_at = now(), status = 'online'
   where id = p_agent_id and is_active;
end;
$function$;

create or replace function public.report_print_job(
  p_job_id uuid,
  p_ok     boolean,
  p_error_code text default null,
  p_error_detail text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare j record; pr record; v_new uuid;
begin
  select * into j from print_jobs where id = p_job_id for update;
  if not found then
    raise exception 'no such print job' using errcode = 'no_data_found';
  end if;

  if p_ok then
    update print_jobs set status = 'printed', printed_at = now(),
                          error_code = null, error_detail = null
     where id = p_job_id;
    update printers set last_test_at = now(), last_test_result = 'ok', updated_at = now()
     where id = j.printer_id;
    return jsonb_build_object('ok', true);
  end if;

  -- Out of paper, printer off: try again until max_attempts, then look for
  -- the fallback the owner named. A kitchen with a dead printer is a kitchen
  -- that stops, so the docket moves rather than being lost.
  if j.attempt < j.max_attempts then
    update print_jobs set status = 'queued', error_code = p_error_code,
                          error_detail = p_error_detail
     where id = p_job_id;
    return jsonb_build_object('ok', false, 'retrying', true,
                              'attempts_left', j.max_attempts - j.attempt);
  end if;

  update print_jobs set status = 'failed', failed_at = now(),
                        error_code = p_error_code, error_detail = p_error_detail
   where id = p_job_id;
  update printers set last_test_at = now(),
                      last_test_result = coalesce(p_error_code, 'failed'), updated_at = now()
   where id = j.printer_id;

  select * into pr from printers where id = j.printer_id;
  if pr.fallback_printer_id is not null and not j.is_reprint then
    insert into print_jobs (restaurant_id, branch_id, printer_id, agent_id, document_kind,
                            subject_table, subject_id, payload, payload_format, copies,
                            status, requested_by, rerouted_from_printer_id)
    select j.restaurant_id, j.branch_id, pr.fallback_printer_id, f.agent_id, j.document_kind,
           j.subject_table, j.subject_id, j.payload, f.technology, f.copies,
           'queued', j.requested_by, j.printer_id
      from printers f where f.id = pr.fallback_printer_id
    returning id into v_new;

    insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                                 subject_table, subject_id, payload)
    values (j.restaurant_id, j.branch_id, 'branch', j.branch_id, 'printer.rerouted',
            'print_jobs', p_job_id,
            jsonb_build_object('from', pr.name, 'reason', coalesce(p_error_code, 'failed')));

    return jsonb_build_object('ok', false, 'rerouted_to', v_new);
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (j.restaurant_id, j.branch_id, 'branch', j.branch_id, 'printer.failed',
          'print_jobs', p_job_id,
          jsonb_build_object('printer', pr.name, 'reason', coalesce(p_error_code, 'failed')));

  return jsonb_build_object('ok', false, 'failed', true);
end;
$function$;

-- An agent that has stopped saying anything is not online, whatever its row
-- says. Two minutes: an agent heartbeats far more often than that.
create or replace view v_print_agents
with (security_invoker = true) as
select a.*,
       (a.last_heartbeat_at is not null
        and a.last_heartbeat_at > now() - interval '2 minutes') as is_live,
       (select count(*) from print_jobs j
         where j.agent_id = a.id and j.status = 'queued')::integer as waiting,
       (select count(*) from print_jobs j
         where j.agent_id = a.id and j.status = 'failed'
           and j.failed_at > now() - interval '24 hours')::integer as failed_today
  from print_agents a;

revoke all on function public.register_print_agent(uuid, text, text) from public;
revoke all on function public.print_agent_for_key(text) from public;
grant execute on function public.print_agent_for_key(text) to service_role;
revoke all on function public.print_agent_heartbeat(uuid, text, text) from public;
revoke all on function app.printer_for(uuid, text, uuid) from public;
revoke all on function public.queue_print_job(uuid, text, text, text, uuid, uuid, boolean) from public;
revoke all on function public.claim_print_jobs(uuid, integer) from public;
revoke all on function public.report_print_job(uuid, boolean, text, text) from public;
grant execute on function public.register_print_agent(uuid, text, text) to authenticated;
grant execute on function public.queue_print_job(uuid, text, text, text, uuid, uuid, boolean) to authenticated;
grant select on v_print_agents to authenticated;
