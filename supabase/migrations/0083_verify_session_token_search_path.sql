-- 0083_verify_session_token_search_path.sql
--
-- Finishes 0081. The `public.verify_session_token` wrapper it added was the one
-- function in this schema left with a mutable search_path, which the Supabase
-- linter duly reported as `function_search_path_mutable` the moment 0081 went
-- in -- the only new warning either 0080 or 0081 produced.
--
-- 0044_advisor_hygiene.sql pinned the search_path of every function that
-- predated it, for the reason that applies here too: a function that resolves
-- `app.verify_session_token` through whatever search_path its caller happens to
-- be carrying can be pointed at a different function of that name. The wrapper
-- is `security invoker` and granted to `service_role` alone, so the caller is
-- already trusted and nothing is known to be exploitable through it. It is
-- pinned because every other function here is, and a lint that is clean except
-- for one entry stops being read.
--
-- Written as an `alter function`, in the same form 0044 uses, so the body and
-- the grants 0081 set are left exactly as they are.

alter function public.verify_session_token(uuid, text) set search_path = public, app;
