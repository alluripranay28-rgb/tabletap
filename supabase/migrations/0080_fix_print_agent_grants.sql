-- 0080_fix_print_agent_grants.sql
--
-- Two grant defects, both found by deploying 0001-0079 from scratch onto an
-- empty project and diffing it against the live database.
--
-- 1. Three functions end up with NO grantee at all.
--
--    0063 revokes claim_print_jobs, print_agent_heartbeat and report_print_job
--    from public -- correctly, because none of them has an internal
--    authorisation check: the REVOKE *is* the authorisation. But it then grants
--    them to nobody, while print_agent_for_key beside them does get
--    `to service_role`. The print agent reaches these three through
--    /api/print/jobs and /api/print/heartbeat, which authenticate the agent's
--    API key in apps/web/src/app/api/print/_auth.ts and then call them with the
--    service client. On a clean deploy every one of those calls fails with
--    `permission denied for function`, so thermal and universal printing
--    (modules 29 and 30) is dead on arrival. The live database does not show
--    this, because there these six carry an `authenticated` grant that no
--    migration asks for -- which is the second defect.
--
-- 2. Six functions are executable by `authenticated` when they must not be.
--
--    claim_print_jobs, print_agent_heartbeat, report_print_job, claim_pos_sync,
--    report_pos_sync and print_agent_for_key take an agent id, a job id, a sync
--    record id or an API key and act on it WITHOUT checking the caller's
--    restaurant, because 0063 and 0064 withhold EXECUTE instead. Where that
--    grant leaked in, any signed-in staff user of any tenant can drain another
--    restaurant's print queue (bills and KOTs), settle or fail its print jobs,
--    claim and report its POS sync rows, forge agent heartbeats, and test
--    candidate print-agent API keys against print_agent_for_key. RLS does not
--    help: all six are SECURITY DEFINER.
--
-- This file states the intended end state for all nine print/POS functions
-- outright, so it is correct whether or not a database already drifted, and is
-- safe to re-run. No function body changes. retry_pos_sync, export_pos_rows,
-- queue_print_job and register_print_agent keep `authenticated`, because staff
-- genuinely call them and revoking would break the printer settings screen.
--
-- CORRECTION, and a caveat on the two print ones. An earlier version of this
-- comment said all four "check the caller". retry_pos_sync and export_pos_rows
-- do. queue_print_job and register_print_agent only check that the caller is
-- SOMEBODY -- `if cs.staff_id is null then raise` -- and then trust the
-- p_branch_id they are handed. Neither tests that the branch belongs to
-- app.current_staff().restaurant_id, and there is no composite
-- (restaurant_id, branch_id) foreign key anywhere in the schema to catch the
-- mismatch. So a signed-in user of restaurant A can still queue an arbitrary
-- payload onto restaurant B's printer -- queue_print_job resolves the printer
-- from p_branch_id alone and copies B's printer_id and agent_id onto a job row
-- stamped with A's restaurant_id -- and can register a print agent against B's
-- branch, receiving a live API key for it.
--
-- Keeping the grant is still right; the missing check is a body defect, not a
-- grant defect, and withholding EXECUTE would take the feature away from the
-- staff who need it. Those body checks are NOT in this file.

-- Service-role-only: the print agent and the worker reach these with the
-- service key after their own API-key or platform check.
revoke all on function public.claim_print_jobs(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_print_jobs(uuid, integer) to service_role;

revoke all on function public.print_agent_heartbeat(uuid, text, text) from public, anon, authenticated;
grant execute on function public.print_agent_heartbeat(uuid, text, text) to service_role;

revoke all on function public.report_print_job(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.report_print_job(uuid, boolean, text, text) to service_role;

revoke all on function public.print_agent_for_key(text) from public, anon, authenticated;
grant execute on function public.print_agent_for_key(text) to service_role;

revoke all on function public.claim_pos_sync(integer) from public, anon, authenticated;
grant execute on function public.claim_pos_sync(integer) to service_role;

revoke all on function public.report_pos_sync(uuid, boolean, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.report_pos_sync(uuid, boolean, text, jsonb, text, text) to service_role;

-- Staff-callable, unchanged: each of these checks the caller itself.
revoke all on function public.retry_pos_sync(uuid) from public, anon;
grant execute on function public.retry_pos_sync(uuid) to authenticated;

revoke all on function public.export_pos_rows(date, date, uuid) from public, anon;
grant execute on function public.export_pos_rows(date, date, uuid) to authenticated;

revoke all on function public.queue_print_job(uuid, text, text, text, uuid, uuid, boolean) from public, anon;
grant execute on function public.queue_print_job(uuid, text, text, text, uuid, uuid, boolean) to authenticated;

revoke all on function public.register_print_agent(uuid, text, text) from public, anon;
grant execute on function public.register_print_agent(uuid, text, text) to authenticated;
