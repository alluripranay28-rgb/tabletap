# Deploying TableTap

Two processes and a Supabase project. The web app serves guests and staff; the
worker does everything that happens on a clock. Neither holds state, so both
can be restarted at any moment.

## Web push

Generate the application server's key pair once per deployment:

```
node --experimental-strip-types scripts/vapid-keygen.mjs
```

`VAPID_PRIVATE_KEY` goes to the worker's environment and nowhere else — it
is the credential that lets anything claim to be this application server.
`NEXT_PUBLIC_VAPID_PUBLIC_KEY` goes to the web app; it is public by
construction, since a browser cannot subscribe without it. Without the pair
the push sender is skipped on every pass rather than failing, and the Alerts
toggle does not appear.

## Before anything else

**This schema now runs on a live Supabase project**: `TableTap`,
`jpqdsybyovomkaisrlmp`, in `ap-south-1` (Mumbai), Postgres 17.12. All 79
migrations are applied **and recorded** — those are two different facts, and
they came apart here once; see below. It currently holds 114 tables, 30 views,
440 policies, 76 triggers, 327 indexes and 190 functions of our own, 111 of
them callable by a client and 13 of those reachable by a guest.

At the first live apply, when there were 53 migrations, the project was
checked against the PGlite build object by object — 114 tables, 23 views, 434
policies, 69 triggers, 313 indexes and 112 of our own functions on both
sides, with the 428 policy expressions hashing identically (`7ddd6837…`).
That comparison is a record of that moment, not of the counts above; the
migrations since have added views, triggers and functions. The region was
chosen over the original London project because every QR scan and Realtime
event is a round trip: ~20–40 ms from India to Mumbai against ~120–160 ms to
London, which a live kitchen display feels.

**What the first live apply found, that 192 passing tests could not.** Four
real defects, none of which were visible under PGlite because none of them is
a property of the schema — they are properties of the platform:

1. **pgcrypto lives in `extensions`, not `public`.** Four functions called
   `digest()` or `gen_random_bytes()` under `search_path = public, app`.
   `app.verify_session_token` is `language sql`, so it failed at CREATE and
   stopped the push. The other three are plpgsql, whose bodies are not
   name-resolved at creation: they would have deployed cleanly and failed on
   a real guest's first QR scan. Fixed by adding `extensions` to the path,
   which a missing schema makes a no-op under PGlite.
2. **`AND` does not short-circuit in a `WHERE` clause.** The grant assertion
   in 0025 built `format('public.%I', tablename)` for rows the schema filter
   had not yet rejected, and Supabase's planner evaluated the privilege call
   first — failing on `public.saml_providers`, an `auth` table. Now uses the
   oid form, which cannot name a missing relation.
3. **Supabase grants ALL on every public table to `anon` and
   `authenticated`.** Measured here before 0043: anon held INSERT on 119
   tables, DELETE on 119, TRUNCATE on 127. RLS still covered select, insert,
   update and delete — but **RLS does not apply to TRUNCATE at all**, so the
   only thing between a guest key and an empty `invoices` table was that
   PostgREST exposes no TRUNCATE verb. 0043 takes those back.
4. **The same default applies to functions.** 277 of the functions in
   `public` were callable by `anon`, against a design that grants 13. Each
   fails closed on its own authorisation check, which is why this was
   hardening and not an incident — but 0045 restores the grant list, so that
   claim does not have to hold for all 277 forever.

Supabase's own linter then reported one view running as its owner
(`v_job_schedule`, the only one of 22 missing `security_invoker`) and eight
`app` functions with an unpinned `search_path`; 0044 fixes both and records
why the remaining three findings were deliberately left. Neither role holds
`CREATE` on any schema, so the unpinned paths were never exploitable.

Expect the first deploy to surface environment problems the test suite structurally cannot:
connection limits, cold starts, the real cost of Realtime, and whatever your
provider does to long-lived WebSocket connections.

Three classes of failure have already been found by *asserting* against
managed Postgres rather than trusting PGlite, and they are the shape of what
to look for:

- a missing `grant usage on schema app`, without which every policy fails
  closed and nothing is visible;
- the guest role being `anon` rather than `authenticated`;
- a column-level `REVOKE` silently doing nothing while the role still held a
  table-level `UPDATE`.

`npm run db:verify` asserts all three now. It cannot assert the next one.

## 1 · The database

```bash
supabase link --project-ref <ref>
supabase db push
```

Migrations are ordered and **must be applied in order**; several later ones
patch functions defined earlier (0027 reorders an arm of
`app.recalculate_invoice`, 0031 and 0033 revoke column privileges granted in
0025). Applying them out of order produces a schema that looks complete and
behaves differently.

Then confirm the three things that fail closed and silently:

```sql
-- 1. The helper schema has to be reachable by the querying role, or every
--    policy that calls app.tenant_scope() refuses everything.
select has_schema_privilege('authenticated', 'app', 'usage'),
       has_schema_privilege('anon', 'app', 'usage');

-- 2. The guest is anon, not authenticated.
select has_function_privilege('anon', 'place_order(uuid,jsonb,text,text)', 'execute');

-- 3. The ceiling columns are out of reach of a direct update.
select has_column_privilege('authenticated', 'staff', 'max_refund_paise', 'update');  -- false
select has_column_privilege('authenticated', 'staff', 'full_name', 'update');         -- true
```

**Do not apply `supabase/seed.sql` to production.** It creates a restaurant,
staff and a dinner service. There is nothing in the file that stops you, so
this is the warning.

### Applied is not the same as recorded

`supabase_migrations.schema_migrations` is what the CLI consults to decide
what still needs running. A migration applied over a direct connection —
`psql`, a one-off script, anything that is not `supabase db push` or the
MCP's apply — changes the schema and writes nothing there. The database is
then correct and its ledger is not, and the next `supabase db push` tries to
re-run work that is already done.

That had happened here: 60 rows against 79 files. Nineteen migrations were
applied directly, and three more were recorded by the MCP under a timestamp
version (`20261223171505`) while their file is named `0058_…`, which the CLI
does not match to the file either. Both are now recorded under the version
their filename carries, one row per file, `0001` through `0081`.

Check it before every deploy, because it fails silently in the direction that
looks fine:

```sql
select count(*) from supabase_migrations.schema_migrations;
```

against `ls supabase/migrations/*.sql | wc -l`. If the ledger is short, find
which files are missing from it and insert a row per file — `version` being
the filename's leading digits — rather than re-running the SQL.

### Why 0080 exists, and what a clean deploy proved

Every migration `0001`–`0079` was applied from scratch onto an empty Supabase
project and the result compared against the live database, hash by hash:
function signatures, a byte-for-byte hash of every function body, columns,
policies, indexes and triggers. Policies (434), indexes (326), triggers (76)
and function signatures (409) matched exactly. The differences were all
grants, and they ran in both directions.

**The files were missing three grants.** `0063` revokes
`claim_print_jobs`, `print_agent_heartbeat` and `report_print_job` from
`public` — correctly, because none of the three checks its caller; withholding
`EXECUTE` *is* their authorisation — but then grants them to nobody, while
`print_agent_for_key` beside them does get `to service_role`. The print agent
reaches all four through `/api/print/jobs` and `/api/print/heartbeat` with the
service-role client. On a clean deploy every one of those calls fails with
`permission denied for function`, so thermal and universal printing (modules 29
and 30) does not work at all on a new deployment. This never showed up in the
live database, because there the same functions had picked up an
`authenticated` grant — which is the other half of the problem.

**The live database had six grants the files never ask for.**
`claim_print_jobs`, `print_agent_heartbeat`, `report_print_job`,
`claim_pos_sync`, `report_pos_sync` and `print_agent_for_key` were all
executable by `authenticated`. Each takes an agent id, a job id, a sync-record
id or an API key and acts on it without checking the caller's restaurant,
because the `REVOKE` was meant to be the gate. All six are `SECURITY DEFINER`,
so RLS does not contain them. With that grant in place any signed-in staff
user of any tenant could drain another restaurant's print queue — bills and
KOTs — settle or fail its print jobs, claim and report its POS sync rows, forge
agent heartbeats, and test candidate print-agent API keys.

`0080_fix_print_agent_grants.sql` states the intended end state for all ten
print and POS functions outright, so it is correct whether or not a given
database has drifted, and it is safe to re-run. It changes no function body.
`retry_pos_sync`, `export_pos_rows`, `queue_print_job` and
`register_print_agent` keep `authenticated` deliberately: those four do check
their caller and the staff UI calls them directly.

Verify after deploying:

```sql
-- the six that must be service-role only
select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as staff_can_call
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('claim_print_jobs','print_agent_heartbeat','report_print_job',
                    'claim_pos_sync','report_pos_sync','print_agent_for_key');
-- every row must read false
```

The lesson worth keeping: a migration that revokes a function from `public`
has taken on the job of granting it back to somebody. Nothing in a clean
apply complains when it forgets, and nothing in a drifted database complains
when it over-grants.

### Why 0081 exists: the guest entry point

The same clean deploy, once it was called over the real REST API rather than
only inspected, turned up two more faults on `/api/session` — the endpoint a
guest hits when they scan a table QR code.

**`open_table_session` was not callable by `service_role`.** 0024 grants it
`to anon, authenticated` and 0045 re-grants `to anon`, but
`apps/web/src/app/api/session/route.ts:30` builds a service-role client and
calls it at line 37. On a clean deploy the call is refused, so a guest cannot
open a table at all. Production only works because `service_role` there holds
execute on nearly every public function — the same unrequested drift that hid
the 0063 bug.

**`verify_session_token` was never reachable.** 0024 defines it as
`app.verify_session_token`, and its own comment says "The API calls this
before minting the short-lived JWT" — but PostgREST exposes only `public`, and
route.ts:63 calls `.rpc('verify_session_token')` with no schema override. The
live API answers:

```
404 PGRST202 — Could not find the function
public.verify_session_token(p_session_id, p_token) in the schema cache
```

The route destructures `{ data: ok }` without inspecting the error, so `ok` is
null, `ok !== true` holds, and that branch **always** returns
`401 invalid_session_token`. A returning guest holding a valid session token
can never resume one; the browser falls back to rescanning the QR. This is not
drift — it has never worked, in any deployment.

0081 grants the first and adds a `public.verify_session_token` wrapper for the
second. The wrapper is service-role only on purpose: `app.verify_session_token`
compares a presented token against a stored hash, so granting it to `anon`
would hand an unauthenticated caller a token-guessing oracle.

Verify over the API, not just in SQL — this pair is invisible to `has_function_privilege`
alone:

```bash
# must NOT answer 404/PGRST202; 401 permission denied is the correct answer for anon
curl -s -X POST "$SUPABASE_URL/rest/v1/rpc/verify_session_token" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
  -d '{"p_session_id":"00000000-0000-0000-0000-000000000000","p_token":"x"}'
```

Note for the test suite: `scripts/test-flow.mjs` `actAsService()` does
`reset role`, so its "service" cases run as the table **owner**, not as
`service_role`. That is why every one of these grant faults passed the tests.
A case that is meant to stand in for the server has to `set local role
service_role`.

### Why 0082 exists: eleven functions that never asked whose id it was

0080 and 0081 were about grants and placement. 0082 is about bodies, and no
grant could have replaced it: every function it touches is called by the staff
screens and legitimately needs its `authenticated` grant.

Two things make this a tenant boundary rather than a tidiness problem. The
write paths here are `SECURITY DEFINER` RPCs, so they run as the owner and RLS
— the real boundary everywhere else in this schema — never runs for them;
whatever authorisation exists has to be spelled out in the body. And there is
**no composite `(restaurant_id, branch_id)` foreign key anywhere in the
schema**: both columns reference their parents independently, so Postgres
cheerfully accepts a row whose `restaurant_id` is one tenant's and whose
`branch_id`, `table_id` or `supplier_id` is another's. Several of these
functions built exactly that row — they stamped the caller's own
`restaurant_id` onto a record otherwise pointing at a stranger.

The common mistake is `app.staff_can()`. It checks a **permission and nothing
else**; it carries no tenant binding at all. `app.staff_in_branch()`,
`app.tenant_scope()` and `app.require_session_access()` are the ones that bind.
A function that calls `staff_can()` and then trusts an id argument has
established that the caller is *somebody's* manager, not that they are this
restaurant's.

What each one allowed, worst first:

| | function | what a signed-in user of any tenant could do |
|---|---|---|
| 1 | `queue_print_job` | have any payload printed at another restaurant's counter — forged bills, forged KOTs. `app.printer_for()` resolves the printer from `p_branch_id` alone, and the insert then stamped the job with the caller's own `restaurant_id` while copying the foreign branch's `printer_id` and `agent_id`. |
| 2 | `register_print_agent` | create a `print_agents` row on another tenant's branch, and **get back a live API key** for it. |
| 3 | `seat_from_waitlist` | mark another restaurant's table occupied and open a `dining_sessions` row on it. `open_table_session` matches a live session by `table_id` with no tenant filter, so the next real guest to scan that table's QR is joined into the attacker's session: their orders and their bill. |
| 4 | `seat_reservation` | the same, by way of a booking — `p_table_id` overrides the booking's own table and was never checked. |
| 5 | `create_reservation` | book into another branch's diary. Its clash check reads `reservations` by `table_id` with no tenant filter and returns `guest_name` and `reserved_for`, so it also **leaked another restaurant's booked guest names and times**. |
| 6 | `join_waitlist` | insert a waiting party into another branch's live queue. |
| 7 | `record_purchase` | pollute another branch's inventory and cost figures, and book a delivery against a stranger's supplier. Its own comment says tenant isolation must not be left to RLS — two lines above the test it then failed to apply to `p_branch_id` and `p_supplier_id`. |
| 8 | `record_wastage` | the same for wastage and stock movements. |
| 9 | `award_loyalty_points` | **no caller authorisation of any kind.** It read `app.current_staff_id()` only to fill the audit column. Any invoice could be named and an `earn` row written into that restaurant's loyalty ledger. |
| 10 | `suggest_upsell` | read another restaurant's menu and the item co-occurrence counts behind it. |
| 11 | `record_expense` | book an expense against a stranger's supplier. |

Two smaller ones in the split-bill pair are fixed here because they are the
same mistake in miniature: `split_invoice` accepted an `invoice_line_id` that
was not on the invoice (it contributed nothing to any share, and was then
stored in `invoice_split_lines` pointing elsewhere), and
`clear_invoice_splits` ran its paid-split pre-check *before* the tenant-scoped
delete, so naming a stranger's invoice answered one bit about it.

**`suggest_upsell` was worse than the audit said, and in a way worth
remembering.** Its gate read:

```sql
if not (app.is_customer_of_session(p_session_id) or app.staff_can('order.view')) then
```

`app.is_customer_of_session` is `p_session_id is not null and p_session_id =
app.current_dining_session_id()`, which is **NULL, not false**, for a caller
holding no session claim. `not (null or false)` is null, and a plpgsql `IF` on
null does not fire — so a caller who was neither the guest nor staff fell
straight through the raise. This function is granted to `anon`. The fix wraps
the whole gate in `coalesce(..., false)`, which is the half that matters most;
adding the tenant binding alone would have left the hole open. A gate written
as `if not (<three-valued> or ...)` is a hazard anywhere it appears.

While there: `'order.view'` is **not a key in `staff_permissions`** — only
`'order.view_all'` is — so `app.staff_can('order.view')` is false for everyone
but an owner, who short-circuits to true. Among staff that arm therefore means
owners. 0082 deliberately leaves the key alone: correcting it would *widen*
access, and only the guest app calls this function
(`apps/web/src/app/t/[code]/guest-app.tsx:766`).

The fix throughout is the same existence test these functions already make for
whichever argument somebody remembered, raising with
`errcode = 'insufficient_privilege'`:

```sql
if not exists (select 1 from branches
                where id = p_branch_id and restaurant_id = cs.restaurant_id) then
  raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
end if;
```

No `GRANT` or `REVOKE` appears in 0082, by design. Nothing in it changes a
signature or a return type, so `create or replace` keeps every privilege
exactly as 0080 and the original migrations left it — check that after
deploying, because it is the thing most easily broken by a later edit:

```sql
-- all eleven must still read true; 0082 is a body change, not a privilege change
select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as staff_can_call
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('queue_print_job','register_print_agent','seat_from_waitlist',
                    'seat_reservation','create_reservation','join_waitlist',
                    'record_purchase','record_wastage','award_loyalty_points',
                    'suggest_upsell','record_expense');
```

And verify the checks themselves the only way that means anything — as
`authenticated`, with a branch that belongs to somebody else. With two
restaurants seeded, signed in as staff of A:

```sql
set local role authenticated;
set local request.jwt.claims = '{"sub":"<A owner auth uid>","role":"authenticated"}';
select queue_print_job('<B branch id>', 'bill', 'TOTAL 9,999.00');
-- ERROR: that branch is not yours
select queue_print_job('<A branch id>', 'bill', 'TOTAL 760.00');
-- {"queued": true, ...}
```

Both directions matter: a check that refuses everything would pass the first
line and break every restaurant's printing. The PGlite suite covers all
thirteen functions in `scripts/test-flow.mjs` under "tenant checks on id
arguments (0082)", with `actAs(...)` so the cases run as `authenticated` rather
than as the owner — see the note above about `actAsService()`.

## 2 · Auth

Staff sign in with Supabase Auth; a `staff` row is linked to an auth user by
`auth_user_id`. `onboard_restaurant()` creates the restaurant, its branch, the
owner's staff row, the subscription and the guest service buttons in one
transaction — but **not** the auth user, because SQL cannot make one. Create it
through the Auth API or the dashboard, then link it with
`link_staff_login(staff_id, auth_user_id)`.

Guests do not use Auth at all. A QR scan returns an opaque token whose SHA-256
hash is stored; `/api/session` exchanges it for a short-lived HS256 JWT
carrying `dining_session_id`, signed with `SUPABASE_JWT_SECRET`. If that secret
is wrong, every guest sees an empty menu and no error — the policies simply
match nothing.

## 3 · The web app

```bash
docker build \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
  --build-arg NEXT_PUBLIC_APP_URL=https://order.example.com \
  --build-arg NEXT_PUBLIC_VAPID_PUBLIC_KEY=<vapid public key> \
  -t tabletap-web .
```

`NEXT_PUBLIC_*` values are **inlined at build time**, so changing one needs a
rebuild, not a restart. They are not secrets: the anon key is designed to ship
to browsers, and RLS is what protects the data behind it.

`SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET` are runtime environment
and must never be `NEXT_PUBLIC_`. The service role key bypasses RLS entirely —
anything holding it can read every restaurant's data.

`NEXT_PUBLIC_APP_URL` becomes the QR payload prefix. Printed QR codes carry it
permanently, so **changing it later invalidates every code already on a
table**. Decide the final domain before printing anything.

`/api/health` is a readiness probe: it touches the database and returns 503
when it cannot, which is correct for "should this container get a guest".

## 4 · The worker

```bash
docker build -f Dockerfile.worker -t tabletap-worker .
```

### The worker's names are not the web app's

The worker wants `SUPABASE_URL`; the web app wants
`NEXT_PUBLIC_SUPABASE_URL`. The value is identical — it is the project's
address, not a secret — so an environment set up for the web app used to look
complete and start nothing. **Both names are now accepted for the URL**, and
whichever is present is used.

The service role key is accepted under its own name only. A key that ever
appears under a `NEXT_PUBLIC_` name has been compiled into a browser bundle
and must be rotated, so there is deliberately no fallback for it.

If neither URL name is set the worker still refuses to start, and says so:

```
Error: SUPABASE_URL is not set — see apps/worker/.env.example.
(NEXT_PUBLIC_SUPABASE_URL is accepted in its place; neither was found.)
```

**The worker loads env files itself.** `npm run worker` and
`npm run worker:once` pass Node's `--env-file-if-exists` for
`apps/worker/.env` and then the repository-root `.env.local`, so a developer
exports nothing by hand. Two properties of that, both verified rather than
assumed:

- **A missing file is fine.** It prints `.env not found. Continuing without
  it.` and carries on, so a container that injects its environment directly
  needs no file at all.
- **The real environment wins.** A variable set in the process environment is
  never overridden by one in a file, so a stale `.env` left inside an image
  cannot quietly replace the environment a deployment injected.

There is deliberately **no `apps/worker/.env` in this repository**: the root
`.env.local` is the single place a secret lives locally, and copying the
service role key into a second file to satisfy a second process is how a
secret ends up committed. Both files, and `.env` at any depth, are ignored by
git — checked with `git check-ignore`, not by reading the patterns.

**Node 22.6 or newer**, declared in `engines`. `--env-file-if-exists` needs
20.12 and `--experimental-strip-types` needs 22.6, so the latter sets the
floor. The Docker images are on Node 24.

`apps/worker/.env.example` is the full list and is kept current. Only the
first row below is required; everything else degrades rather than fails:

| Variable | Without it |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | the worker will not start |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | push is skipped each pass; queued notifications simply sit |
| `WHATSAPP_API_BASE`, `WHATSAPP_ACCESS_TOKEN` | WhatsApp is skipped and says so on startup |
| `PUSH_BATCH`, `WHATSAPP_BATCH` | sensible defaults (50, 25) |

The VAPID pair must be **the same pair** the web app was built with. The
worker signs with the private key, the browser subscribed with the public
one, and a mismatch is rejected by the push service per message — visible
only in `notification_deliveries.error_code`.

**Run exactly one.** The sweeps are idempotent, so a second is harmless to
the data, but it would double every WhatsApp send attempt.

Without it, several modules look complete in the database and do nothing:
reminders and escalation (15), WhatsApp (33, 34), push (62), event retention
(7), subscription lifecycle and billing (58, 59), low-stock alerts (50),
expired approvals (47), integration health (61) and the duty-session sweep
(48). The admin console's "Scheduled work" panel reads `job_runs` and says
"No job has ever run" when this is not deployed, which is the one place that
failure is visible.

`npm run worker:once` is a single pass of every sweep, for a cron entry or a
Supabase scheduled function instead of a resident process. It is also how to
check the worker before leaving it running:

```bash
npm run worker:once   # exit 0, and a line per job
```

A healthy pass names every job on startup, says whether the optional senders
are on, and records one `job_runs` row per sweep:

```sql
select job_name, outcome, affected from job_runs order by id desc limit 10;
```

Every row should read `ok`. A pass verified against the live project this way
ran all nine jobs at `ok` with exit 0, `integration_health` the only one with
work to do. `outcome = 'failed'` carries the reason in `error_message`; the
worker records it and keeps going rather than exiting, so a failing sweep is
visible only here and in the admin console.

A pass is safe to run against a quiet system, but it is not inert: it can
send push and WhatsApp. Before running one anywhere real, check there is
nothing queued you did not mean to release:

```sql
select (select count(*) from notification_deliveries
         where channel = 'web_push' and status in ('queued','sending')) as push,
       (select count(*) from whatsapp_messages
         where status in ('queued','pending'))                          as whatsapp;
```

## 5 · The installable staff app

The staff screens register `/sw.js` and ship a manifest, so a tablet can
install TableTap to its home screen. Two things this needs from a
deployment:

- **HTTPS.** A service worker is refused on plain HTTP everywhere but
  `localhost`, and with it go push and installability. Nothing errors
  visibly: the Alerts toggle and the Install button simply never appear.
- **`public/` must be served.** The Dockerfile copies it; a different
  deployment that serves only `.next` would 404 `/sw.js` and every icon.

The worker caches build assets and an offline notice, and deliberately
caches no page, no API response and no Supabase read — a kitchen screen
showing a stale order is worse than one that says it is offline. So there is
nothing to purge on deploy; a version bump in `sw.js` drops the old caches on
activate.

## 6 · Realtime

The staff screens subscribe to Postgres changes. In the Supabase dashboard,
enable Realtime on at least `orders`, `order_items`, `service_requests`,
`dining_sessions`, `restaurant_tables`, `invoices`, `payments` and
`realtime_events`. **Without this the screens still work and simply never
update** — the most confusing possible failure, because nothing errors.

## What the Supabase linters will say

Run them after deploying; these are the findings to expect and not chase:

- **13 `SECURITY DEFINER` functions callable by `anon`.** This is the guest
  API — `open_table_session`, `place_order`, `request_bill`,
  `receipt_by_token` and nine more. A guest has no account by design, and
  each function authorises inside its own body. Anything beyond those 13
  would be a real finding; the list is worth diffing after a schema change.
- **~106 the same, for `authenticated`.** The staff API.
- **1695 `multiple_permissive_policies`.** Inherent: most tables carry a
  separate staff, guest and service-role policy, and the linter counts every
  table × role × command combination.
- **275 unindexed foreign keys and 59 unused indexes.** On a database with no
  production traffic, "unused" means nothing yet. Revisit once there is real
  load rather than adding 275 indexes that slow every write.
- **`app.document_counters` has no primary key.** It has a unique index, but
  on an expression — `coalesce(branch_id, …)`, because a restaurant-wide
  counter has no branch — and the linter does not count that as a key. The
  table is in `app`, which PostgREST does not expose.
- **`pg_trgm` and `btree_gist` in `public`.** Moving them means dropping and
  rebuilding the indexes that depend on them. Left deliberately.

One finding **is** worth acting on, and is a dashboard setting rather than
anything in this repository: **leaked password protection is off**. Turning
it on checks new staff passwords against HaveIBeenPwned. Authentication →
Policies.

## What is deliberately not here

- **No CDN or image hosting.** Menu images are URLs; nothing uploads.
- **No payment gateway.** UPI verification is manual by design (requirement
  25): the cashier confirms the UTR against their own bank app. There is no
  automatic settlement, and the system never claims a payment arrived.
- **No printer agent program.** The server half of requirements 29–30 is
  built: `register_print_agent()` issues a key, and an agent claims and
  reports jobs over its own endpoints. What does not exist is the small
  program that runs on a PC in the restaurant and talks to the printer. Until
  somebody runs one, `print_jobs` fills up.
- **WhatsApp settings screen is knowingly broken.** Settings → WhatsApp fails
  for every staff user with `permission denied for table whatsapp_connections`.
  `0025_grants.sql` revokes SELECT on that table so the access-token ciphertext
  can never be read from a screen, and staff are meant to read status through
  `v_whatsapp_status` — but that view is `security_invoker = true`, so it
  checks the caller's own privileges on the base table and therefore conveys
  no access at all. The owner decided on 24 Dec 2026 to leave it: WhatsApp is
  not in use. **Fix it before turning WhatsApp on**, by making
  `v_whatsapp_status` the one deliberate `security_invoker = false` view with
  `where app.is_platform_admin() or c.restaurant_id = app.current_restaurant_id()`
  in its body, or by replacing it with a `SECURITY DEFINER` RPC that does its
  own tenant check. Nothing else depends on it; ordering, billing and payments
  are untouched.
- **No backups configured here.** Supabase's own backups are the answer, and
  the retention your plan gives you is the retention you have. Check it before
  taking real orders.

## A sensible first-day order

1. Generate the VAPID pair. The public half is a **build** argument for the
   web image; both halves are runtime environment for the worker. Getting
   this wrong is silent — see §4.
2. Apply migrations; run the three privilege checks above.
3. Enable Realtime on the tables listed.
4. Turn on leaked password protection (Authentication → Policies).
5. Onboard one restaurant, create the owner's auth user, link it.
6. Sign in as the owner. Add a menu category and two items (`/menu`), one
   waiter (`/staff`), the UPI account (`/settings`), and — if the restaurant
   wants review prompts — the Google review link (`/settings`).
7. Print one QR for one table and scan it with a real phone, standing in the
   restaurant — this exercises the geofence, the token exchange and the
   policies in one go, and it is still the single most informative thing you
   can do.
8. Place an order, cook it, serve it, bill it, pay it. Open the receipt link
   the guest gets.
9. Run `npm run worker:once` and confirm exit 0 with a `job_runs` row per
   job, then start the resident worker and confirm the admin console's
   "Scheduled work" panel shows runs.
10. On a staff tablet, over HTTPS, check that **Install** and **Alerts**
    appear in the header. If either is missing, the service worker did not
    register — the usual cause is HTTP, the other is `public/` not being
    served.
11. Open the drawer at the end of the night (`/closing`) and close the day.
    This is the first thing that will be done wrong in production if nobody
    has done it once in practice.
