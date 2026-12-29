# Phase 7 — backend performance and security hardening

Development-only changes based on main 55e48e604e98a969c83ac293538951d58b7c89fa.
No production migrations, deployment, WhatsApp activation or paid services are required.

## Changes
- Four hot guest SELECT policies use a session-scope set rather than per-row scope checks. The guest snapshot materializes its bill group and preserves its fields and anonymous permission.
- Four targeted branch/timestamp indexes and indexable report date bounds retain exact business-timezone filtering. Report permissions and financial masking remain in the existing invoker queries.
- The reports screen normally requests all seven panels in one RPC instead of seven HTTP requests. On RPC failure or an oversized panel it uses the existing requests. No visual changes.
- Worker outbound POS and browser push requests resolve and pin a public IP, reject private/reserved addresses and redirects, limit time (15 seconds) and response size (64 KiB POS, 4 KiB push). Browser push accepts known HTTPS provider hosts only; POS public HTTP remains supported for compatibility.
- Push delivery is bounded to four notifications and eight device requests per notification at a time. Five-minute leases recover fresh interrupted Phase 7 claims; stale acknowledgements are rejected. Existing claim functions remain available. Delivery and failure recording are atomic. Lost acknowledgements can still lead to duplicate external delivery; this is not exactly-once semantics.
- Native FCM OAuth exchanges share a credential-specific in-process token cache. Function search path pinned for website text validation.
- No staff password policy, WhatsApp settings, QR URL, UI markup, restaurant data or existing production-only legacy RPC removed or altered.

## Release gates
- Run GitHub CI with the committed dependency lockfile, then staging verification of all migrations and role/RLS, QR, realtime, reports, mobile and Android/browser voice/print.
- Compare staged query plans and latency (especially guest snapshot and five reports) with the baseline under representative traffic. Index benefits and production latency are not yet measured.
- Review actual browser push provider hostnames (without exposing subscription URLs); verify POS integrations use public, nonredirecting endpoints, or the existing local print agent for LAN endpoints. Test all supported platforms before release.
- Apply migration before starting the new worker; avoid running old and new workers concurrently for the cutover. Back up the schema and release; roll back the app/worker first if needed. Do not replay legacy sending records blindly.
- Review production PostgREST row cap and test large reports. Monitor query timings, queue backlog, retry/duplicate rate, worker errors and database index size.

## Deferred intentionally
No broad index/policy cleanup: advisor findings require individual plans and permission tests. Legacy production QR RPC compatibility and hosted Auth protections require separate verification; process-local rate limits remain. No password expiration or format changes; easy staff passwords remain supported. No POS idle polling interval change, because it could change delivery latency. No production or physical-device test claimed.
