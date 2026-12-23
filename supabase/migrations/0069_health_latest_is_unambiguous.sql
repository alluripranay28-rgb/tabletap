-- 0069 — make "the latest health check" mean one specific row.
--
-- v_integration_health picks the newest check per kind and subject with
-- `distinct on (...) order by ..., checked_at desc`. When two checks for the
-- same subject carry the same checked_at, that ORDER BY does not decide
-- between them and Postgres is free to return either. The view then shows an
-- arbitrary one of the two, which in practice means it can show the OLDER
-- verdict — an integration reported broken after it was fixed, or the
-- reverse.
--
-- Found as a flaky test: a case that ran two sweeps in quick succession
-- failed roughly one run in three, reading the first sweep's `error` where
-- the second had written `degraded`. The tempting dismissal — real sweeps are
-- five minutes apart, so this cannot happen in production — is the reasoning
-- that leaves a bug in place until the day something calls the sweep twice.
--
-- The table already has a bigserial id, which is monotonic by insertion, so
-- the tiebreaker costs nothing: last row inserted wins.
-- The column list and its order are 0066's exactly: `create or replace view`
-- refuses to rename or reorder columns, and the fix is in the ORDER BY.
create or replace view v_integration_health
with (security_invoker = true) as
select distinct on (h.integration_kind, h.subject_id)
       h.restaurant_id, h.branch_id, h.integration_kind, h.subject_id,
       h.status, h.detail, h.latency_ms, h.checked_at
  from integration_health_checks h
 order by h.integration_kind, h.subject_id, h.checked_at desc, h.id desc;

grant select on v_integration_health to authenticated;
