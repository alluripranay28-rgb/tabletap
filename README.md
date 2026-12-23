# TableTap

A multi-tenant restaurant operations platform: QR self-ordering, kitchen display,
waiter service, billing, UPI and cash payments, and the back office around them.

This repository currently holds **the complete data model and the transactional
core, with working screens over most of it**. The database is the finished
part: 114 tables, 434 row-level security policies, 68 migrations and 87
client-callable entry points over 153 functions of our own, exercised end to
end by 284 tests. The whole service
loop works: a guest can scan, order, track, ask for
things, request the bill and pay; a kitchen can cook; a waiter can serve, answer,
collect and hand over; a cashier can issue, charge, verify and collect; a
manager can move, join and separate tables, reassign waiters, stop service,
discount, comp, resolve complaints and put a bill right afterwards; and an owner
decides what goes over a ceiling. A job runner does the work that happens on a
clock: reminders and escalation, the WhatsApp sender, subscription billing. The
menu, staff and their permissions, spending limits, bookings, stock, expenses,
settings, support, and the platform's own onboarding, plan building and
feature overrides all have working screens, as do printers and the print
agents that drive them, WhatsApp connection and campaigns, offers, coupons
and loyalty points, deliveries and wastage, the waitlist, and pushing settled
bills to the restaurant's own POS. Reports and analytics cover takings,
dishes, categories, peak hours, staff and tables over any date range, each
exporting to CSV. What is still missing: the drag-and-drop floor-plan editor
— table positions are stored and read but nothing writes them (16) — and
push notifications, which have a table of subscriptions and no sender at all
(62). [docs/MODULE-MAP.md](docs/MODULE-MAP.md) says
exactly which of the 71 requirements are implemented and which are not, and
[docs/DEPLOY.md](docs/DEPLOY.md) is the runbook — including the three things
that fail *silently* if you skip them.

**Nothing here has run against a live Supabase project.** The schema is
verified by applying every migration to Postgres-in-WebAssembly and exercising
it with 192 behavioural tests; the apps are verified by types, lint and a
production build. That is real assurance about the logic and none at all about
the hosting.

## Getting started

```bash
npm install
```

Verify the schema and run the behavioural tests — no Docker, no Supabase project,
no network. Both run a real Postgres compiled to WebAssembly:

```bash
npm run db:check
```

To run the app you need a Supabase project:

```bash
cp apps/web/.env.example apps/web/.env.local   # then fill it in
npx supabase db push                           # apply supabase/migrations
npx supabase db reset                          # or: migrations + supabase/seed.sql
npm run dev
```

The seeded restaurant is **Spice Garden**, Indiranagar, with eight tables whose
QR codes resolve to `/t/SG001IND` … `/t/SG008IND`.

Staff accounts are seeded without `auth_user_id`, because `supabase db reset`
cannot create auth users. Invite each person through Supabase Auth, then link
them:

```sql
update staff set auth_user_id = '<auth.users.id>' where employee_code = 'WTR-01';
```

## Layout

```
supabase/
  migrations/      45 ordered SQL files — the whole schema, policies and RPCs
  seed.sql         development data (never applied to production)
  tests/           local-only stubs so migrations run on a stock Postgres
scripts/
  verify-schema.mjs  applies every migration to PGlite; fails on any table without RLS
  test-flow.mjs      192 behavioural tests over the full dining flow
apps/web/          Next.js 16 app: guest ordering + all staff dashboards
apps/worker/       The job runner: the sweeps on a clock, and the WhatsApp sender
packages/shared/   money, permission keys, event keys — shared with future clients
docs/              architecture, the 71-module map, deployment, what to build next
Dockerfile         the web app, standalone output, non-root
Dockerfile.worker  the job runner
```

## The three things worth knowing before reading the code

**Money is paise.** `bigint`, everywhere, never a float. Rates are basis points.
`packages/shared/src/money.ts` mirrors the database's truncation exactly, so an
on-screen total cannot disagree with a printed bill.

**Authorisation is in the database, not the app.** Every table has RLS. Every
privileged action checks a named permission with `app.staff_can()`. The web app's
permission checks only decide what to render; deleting them would change nothing
about what a request can do.

**A payment is a request until a human verifies it.** Creating a payment row
means "we generated a QR and asked for money". Only a cashier who has seen the
bank credit can set `verified`, and the function that does it requires the
transaction reference. Nothing a guest can call reaches that state — see
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#payments).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run db:verify` | Applies all migrations to PGlite; asserts every public table has RLS and that the guest path has exactly the privileges it needs |
| `npm run db:test` | 192 end-to-end tests: scan → order → kitchen → serve → bill → pay → clean |
| `npm run db:check` | Both of the above |
| `npm run dev` | Next.js dev server |
| `npm run build` | Production build |
| `npm run typecheck` | `tsc --noEmit` across the web app and the worker |
| `npm run lint` | ESLint, including `react-hooks/exhaustive-deps` |
| `npm run worker` | The job runner, resident. Needs `apps/worker/.env` |
| `npm run worker:once` | A single pass of every sweep, for a cron entry or a scheduled function |

## Docs

| Document | What it covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Every decision and its cost: tenancy, RLS, guest tokens, money, payments, realtime, audit, and what is deliberately absent |
| [docs/MODULE-MAP.md](docs/MODULE-MAP.md) | All 71 requirements with an honest status and a file reference each |
| [docs/BUILD-ORDER.md](docs/BUILD-ORDER.md) | What to build next, in order, and what not to build yet |
