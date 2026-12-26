# Scalability branch — staging verification and rollout

Base: 97d2d48. This branch changes no layout, theme, order-write RPC,
payment-write RPC or live configuration. Do not apply migrations or deploy
to production without explicit approval.

## Changes
- One guest snapshot RPC (security invoker, JWT-derived scope, exact selected
  fields, same RLS including merged bill groups).
- 40 ms burst coalescing and single-flight reads for guest, kitchen, waiter,
  cashier. One trailing read if a change arrives mid-read.
- Cursor-based, paginated ledger recovery, with one snapshot after recovery
  for the four operational screens; guest uses authoritative snapshots only.
  Existing private topics and staff voice dispatch remain intact. A snapshot
  repairs screen state even where a delayed transaction commits a lower
  sequence ID after a replay checkpoint; historical voice delivery is not
  an exactly-once guarantee.
- Idle guest sockets deferred until order tracking or live table work. A
  visible idle guest checks the snapshot every 15 seconds, with wake/online
  checks; another phone's first activity may take up to that interval to
  be discovered. Active table work remains realtime.
- Public menu categories/items/variants and shared image URLs cached in
  process (128 version-keyed entries, 5 min eviction). Every QR scan checks
  the database revision; failed reads are not cached. QR validity, branding,
  hours, ordering pause and all operational data remain uncached. Server-side
  pricing/availability checks are unchanged. A warm scan performs six reads
  instead of seven; a cold scan performs eight.
- Push fallback and live worker drain share one in-flight operation, with
  duration logging; outbound WhatsApp sender defaults off unless an explicit
  WHATSAPP_ENABLED=true is supplied. Do NOT supply it for staging or production
  while messaging is disabled.

## Staging only
1. Use a separate Supabase project or local database; do not reuse production
   secrets, tenants, payment accounts, or messaging connections.
2. Run npm ci, npm run db:check, npm run typecheck, npm run lint and npm run build
   with staging/placeholder public variables. Apply outstanding migrations through 0103 only to the
   isolated test database before deploying the branch to staging.
3. Verify guest welcome, menu, cart, simultaneous scans, order, order progress,
   request service, kitchen, waiter, cashier, bill, mock payment (no real
   money), reconnect after >500 events, two independent tenants and merged
   tables. Confirm no deliveries go to live WhatsApp.
4. Run progressive read-pressure stages via scripts/load/staging-read.js (k6
   installed separately, free). The fixture is never committed: JSON with
   environment="staging", appOrigin, supabaseOrigin, anonKey and restaurants
   array of 45 guest {jwt, code} and 10 staff {jwt, role} objects each.
   Role is kitchen/waiter/cashier/owner. Use isolated signed identities;
   do not use service-role keys. Set STAGING_APP_ORIGIN,
   STAGING_SUPABASE_ORIGIN, APPROVED_STAGING_ONLY=YES, FIXTURE and RESTAURANTS
   (10, 25, 50, 100, 130), explicitly one stage at a time. Verify the origins
   independently before every run. These are read-only HTTP pressure tests,
   not a websocket/concurrent order/payment simulation.
5. Full scenario validation still needs staging seeded fixtures and actual
   browser/realtime workload. Track p95 API <500 ms, realtime <1s, errors
   <0.1%, sustained CPU <70%, no lost/duplicate orders or payments. Stop
   on any tenant breach, duplicate write or sustained threshold failure.
   Capacity and savings remain estimates until measured.
6. Role-specific server broadcast topics, CDN/image transcoding, historical
   report aggregation and full end-to-end distributed flow benchmarks are
   follow-up work; do not change private authorization or paid service plans
   for them without verified constraints.

## Rollback
Revert the application commit on the development branch. The additive SQL
functions/triggers are not required by main; only remove them using a separate
reviewed migration after all clients on the new code are off. Do not
automatically roll back schema in a live service.

## Phase 2 — realtime reliability and connection cost
- Migrations 0100 and 0101 are additive and must be tested in isolation before
  any rollout. Device-specific hashed refresh credentials expire after six
  hours and are removed on session closure; access JWTs retain their normal
  expiry. The refresh secret is kept in a session-specific HttpOnly cookie,
  and the old explicit-token API path is retained for legacy clients.
- One stable guest client uses early jittered JWT renewal, single-flight
  and temporary failure backoff; it never silently opens another table to
  renew. Guest cart and order idempotency state are unchanged.
- Visible idle guests check an opaque session revision every 7–15 seconds;
  active guests reconcile every 30–45 seconds. Snapshots run only after
  revision changes, events or failed checks. Hidden/offline tabs defer checks.
  Revision triggers add write work; measure that trade-off on staging.
- Merge peers receive content-free invalidations on their own private topic.
  Existing topic authorization and bill-group access rules are unchanged.
- Staff share channels with tracked teardown and jittered reconnects. Snapshot
  panels coalesce reads and reconcile every 45–60 seconds while visible.
  Voice/event consumers checkpoint on first entry, replay up to four pages
  per slice with an overlapping 1,000-ID window, and reconcile authoritative
  state. Very late commits outside the overlap may miss a historical audio
  alert; the current state is recovered by snapshots. No exactly-once audio
  or locked-phone socket guarantee is claimed.
- Stage-test long meals, multiple devices, merge/split, network disconnect,
  browser wake, repeated events, voice playback and all staff roles. The local
  SQL harness cannot simulate the hosted Realtime socket or actual browser
  cookie behavior. No production migration, deployment or plan upgrade.

## QR menu loading — Phase 2 follow-up
- Migration 0102 adds a service-role-only, read-only QR snapshot RPC. It
  resolves tenant/branch/table from the QR itself and returns only the
  existing guest fields. QR validity, restaurant activation, table/branch
  controls, service types, branding and the revision are read live.
- Warm scan: 1 database request instead of 6. Cold scan: 2 instead of 8;
  concurrent cold scans in one process share the full menu load per
  restaurant/revision. This excludes the unchanged session-opening write.
  Counts describe the normal successful path, not latency measurements.
- A full snapshot supplies the menu and version in the same statement.
  If a menu, QR or tenant changes during a cold load, discard that cache
  result and independently retry each caller's own QR with a full snapshot.
  Failed queries are not treated as a valid empty menu.
- Public menu cache holds one version per restaurant (128 entries, five
  minutes) with LRU eviction. Operational context is never cached.
- No client/UI changes, no new dependencies, no paid transformations,
  no WhatsApp changes. Menu ordering uses existing sort_order with a
  deterministic ID tie-break; variants use their configured sort_order.
- Staging must apply 0100–0102 after prior migrations, verify QR menu
  equivalence across branches, refresh after menu edits, multi-device
  scans and actual browser timings. Do not apply to production without
  approval. The original guest write RPCs remain authoritative.

## Customer live tracking
- Migration 0103 extends the existing guest-only snapshot with server time
  and the effective ready estimate (original placed_at + promised_minutes,
  or the explicit staff ETA override). It adds an authenticated ETA-only
  RPC checked against the existing kitchen permission/branch scope. The
  action is audited, bumps the existing revision and broadcasts to the
  existing private topics; it never advances order/item status or changes
  money. Kitchen's optional Adjust ETA uses minutes remaining from now.
- Five stages are derived from actual non-cancelled item statuses, including
  partially ready orders. Existing direct accept-to-preparing workflow is
  unchanged; Accepted can be completed immediately. Timer at zero is
  informational only. Each order has its own absolute deadline.
- Original themed tracking card, localized EN/TE/HI copy, small inline
  illustration animated via CSS, pausing when hidden/offscreen or reduced
  motion. One visible-only second timer for all active orders and no extra
  polling. Server time uses an approximate half-RTT clock correction;
  reconnection and wake snapshots resynchronize it.
- Apply 0103 only in isolated staging first; verify kitchen accept/ready,
  waiter serve, two independent orders, ETA adjustment, refresh, reduced
  motion and existing guest/billing controls. No production or WhatsApp
  changes.
