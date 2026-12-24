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
`jpqdsybyovomkaisrlmp`, in `ap-south-1` (Mumbai), Postgres 17.12. All 72
migrations are applied and recorded. It currently holds 114 tables, 27 views,
434 policies, 76 triggers, 325 indexes and 185 functions of our own, 107 of
them callable by a client.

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
   `public` were callable by `anon`, against a design that grants 9. Each
   fails closed on its own authorisation check, which is why this was
   hardening and not an incident — but 0045 restores the grant list, so that
   claim does not have to hold for all 277 forever.

Supabase's own linter then reported one view running as its owner
(`v_job_schedule`, the only one of 22 missing `security_invoker`) and eight
`app` functions with an unpinned `search_path`; 0044 fixes both and records
why the remaining three findings were deliberately left. Neither role holds
`CREATE` on any schema, so the unpinned paths were never exploitable.

Expect the first deployExpect the first deploy
to surface environment problems the test suite structurally cannot:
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

Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. **Run exactly one.** The
sweeps are idempotent, so a second is harmless to the data, but it would
double every WhatsApp send attempt.

Without it, five modules look complete in the database and do nothing:
reminders and escalation (15), WhatsApp (33, 34), event retention (7),
subscription lifecycle and billing (58, 59), low-stock alerts (50) — plus
expired approvals (47). The admin console's "Scheduled work" panel reads
`job_runs` and says "No job has ever run" when this is not deployed, which is
the one place that failure is visible.

`npm run worker:once` is a single pass of every sweep, for a cron entry or a
Supabase scheduled function instead of a resident process.

## 5 · Realtime

The staff screens subscribe to Postgres changes. In the Supabase dashboard,
enable Realtime on at least `orders`, `order_items`, `service_requests`,
`dining_sessions`, `restaurant_tables`, `invoices`, `payments` and
`realtime_events`. **Without this the screens still work and simply never
update** — the most confusing possible failure, because nothing errors.

## What is deliberately not here

- **No CDN or image hosting.** Menu images are URLs; nothing uploads.
- **No payment gateway.** UPI verification is manual by design (requirement
  25): the cashier confirms the UTR against their own bank app. There is no
  automatic settlement, and the system never claims a payment arrived.
- **No printer bridge.** `print_jobs` fills up and nothing drains it until the
  desktop agent of requirements 29–30 exists.
- **No push sender.** `push_subscriptions` is populated and nothing sends.
- **No backups configured here.** Supabase's own backups are the answer, and
  the retention your plan gives you is the retention you have. Check it before
  taking real orders.

## A sensible first-day order

1. Apply migrations; run the three privilege checks above.
2. Enable Realtime on the tables listed.
3. Onboard one restaurant, create the owner's auth user, link it.
4. Sign in as the owner. Add a menu category and two items (`/menu`), one
   waiter (`/staff`), the UPI account (`/settings`).
5. Print one QR for one table and scan it with a real phone, standing in the
   restaurant — this exercises the geofence, the token exchange and the
   policies in one go, and it is the single most informative thing you can do.
6. Place an order, cook it, serve it, bill it, pay it.
7. Start the worker and confirm the admin console's "Scheduled work" panel
   shows runs.
