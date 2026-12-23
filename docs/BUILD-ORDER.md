# Build order

What to build next, and why in this order. The constraint throughout is that
most remaining work is blocked by one of three things: a button that isn't
wired, a process that doesn't exist, or a program that lives outside this repo.

---

## Phase 1 — Close the loop the guest already starts

A guest can scan, browse a branded menu, build a cart, have their location
checked, place the order, and watch each item move through the kitchen.

1. ~~**Wire "Review order" → `place_order()`.**~~ **Done.** The cart opens a
   review sheet; one `client_request_id` is minted per cart and spent only on
   success, so a retry after a rejection collapses into one order. The guest's
   own browser calls the RPC under its scoped session JWT.
2. ~~**Guest order tracking.**~~ **Done for item status** — the tracker
   re-reads the session's orders on every `order.*` / `item.*` event. Still
   missing from requirement 8: a promised-time countdown and the delay alert
   `order.delayed` already exists for.
3. ~~**"Call waiter" and "Request bill".**~~ **Done.** The sheet creates one
   request for one waiter, and the bill button reads `billing_eligible` from
   `v_session_bill_preview` — the same expression `request_bill()` asserts —
   and names the outstanding items rather than greying out silently.
4. ~~**Paying.**~~ **Done**, with the cashier queue. The guest opens their UPI
   app from a pinned intent link, enters the UTR, and a cashier confirms the
   credit against the bank before anything is marked paid.
5. **Variant and add-on selection.** The cart sends only `item_id` and
   `quantity`; `place_order` resolves the default variant. An item with a Half
   and a Full the guest cannot choose between is a real menu limitation, and
   the RPC already accepts `variant_id` and `addon_ids`.

A table can now order, be cooked for, be served, ask for anything and ask for
the bill without a staff screen existing. What it cannot do is pay, because
nobody can issue the invoice yet — that is phase 2.

## Phase 2 — The rest of the counter

Everything a shift actually does now works end to end, putting it right
afterwards included. What is left here is one RPC nobody has written:
split-bill creation.

4. ~~**Waiter worklist.**~~ **Done**, with the handover dialog `set_duty_status()`
   demands when a waiter with live tables goes off duty.
5. ~~**Cashier queue.**~~ **Done.** Four panels in the order money moves, live
   off the branch channel; the cash pair now has tests too.
6. **Split-bill creation.** The only piece of requirement 20 missing is an RPC
   that writes `invoice_splits`; the deferred sum constraint and every payment
   path already accept splits.

## Phase 3 — The job runner

Five requirements are waiting on the same absent thing, which is why it is one
phase rather than five.

7. ~~**A worker process.**~~ Done:
   [0030](../supabase/migrations/0030_jobs.sql) holds six sweeps, [0066](../supabase/migrations/0066_integration_health.sql)
   adds a seventh, and [`apps/worker`](../apps/worker/src/index.ts) calls
   them on the intervals `v_job_schedule` publishes — which is why the
   seventh needed no change to the worker at all. Reminders and escalation (15), the WhatsApp
   sender (33, 34), event retention (7), subscription lifecycle and billing
   (58, 59) and low-stock alerts (50) all run, and expired approvals (47)
   came with them — `decide_approval` could mark one expired when an owner
   opened it late, but nothing closed the ones nobody opened at all.

   The decisions stayed in SQL rather than moving into the worker, which is
   what lets the test suite exercise them with no network and no clock. The
   worker's own share is the HTTP request to Meta or the POS and the choice
   of when to call each sweep.

   **None of it ran until much later, and the suite could not see that.**
   The worker was first actually started against the live project while
   module 61 was being built, and two things stopped it dead: `@tabletap/shared`
   imported its siblings without a file extension, which Next.js resolves
   through its bundler and Node's ESM resolver does not, so the process died
   on its first import; and once it started, `run_job` refused every sweep,
   because it asked `app.is_platform_admin()`, which reads `auth.uid()`, and
   the worker is the service role and has none. `job_runs` holding zero rows
   was the only evidence, and nobody had looked. Fixed in
   [0067](../supabase/migrations/0067_worker_can_run_jobs.sql) by making the
   GRANT the gate. The lesson is the one this file keeps repeating in other
   forms: a passing suite says the SQL is right, not that anything is
   calling it.

   **What this did not close:** a restaurant that brings its own WhatsApp
   number (31). Connection tokens are stored encrypted and there is no key
   management, so the sender uses one platform token. Messages for a
   connection with no phone number are skipped rather than sent from the
   wrong account.

## Phase 4 — What is left on the dashboards

The operational screens are done. Requirements 40, 41, 42, 43, 47 and the floor
plan all have working screens, and the owner's figures are on `/owner`. What
remains is configuration, which is mostly CRUD and is the largest single piece
of work in the project.

8. ~~**Discounts, complimentary items and complaint recovery on `/manager`.**~~
   Done, and with them requirement 39's missing half: `mark_item_complimentary`
   in [0029](../supabase/migrations/0029_rpc_complimentary.sql). **Every
   operational function in the project now has a screen.**
9. ~~**The menu editor** (5).~~ Done — categories, items, sizes, prices,
   prep times, sold-out with a reason, pausing a whole category. Add-ons and
   station routing are in the schema and not yet on the screen.
10. ~~**Staff and role management** (46).~~ Done, and it closed a real
    authority hole on the way: `staff.manage` let a manager raise their own
    refund ceiling, which made every ceiling decorative. The columns are now
    revoked and the limits are owner-only.
11. ~~**Settings** — payments and UPI (23), branding (67), the location check
    (4).~~ Done. **Still shells:** printers (29, 30), voice (14), the WhatsApp
    connection itself (31) and the QR designer (3).
12. ~~**Super admin** (54, 55, 57, 58, 59).~~ Done — onboarding in one
    transaction, suspension with a reason, plan changes that do not rewrite
    the period already invoiced, and recording SaaS payments. **Still
    missing:** integration monitoring (61) — WhatsApp and printer connection
    health across every restaurant.
13. ~~**Recording an expense** (51).~~ Done.
14. ~~**A support screen** (68).~~ Done, both sides, and it closed a gap of
    its own: `is_internal` had a restrictive policy keeping internal notes
    from the restaurant, and nothing could set the flag — the policy guarded
    a value that did not exist.
15. ~~**The plan builder** (56) and **per-restaurant feature overrides**
    (60).~~ Done. The builder's substance turned out to be what it refuses:
    a plan with restaurants on it cannot be repriced or have a limit
    tightened, because both are silent changes to terms people already
    agreed to. Overrides are the valve instead — per restaurant, with a
    reason and, by preference, an end date.

## Phase 4.5 — Before real orders

Not features. [DEPLOY.md](DEPLOY.md) is the runbook; these are the three that
fail *silently* and so are worth repeating:

- **Realtime has to be enabled per table** in the Supabase dashboard. Without
  it every screen works and simply never updates.
- **`NEXT_PUBLIC_APP_URL` is baked into printed QR codes.** Changing it later
  invalidates every code already on a table.
- **The worker must actually be running.** Six sweeps do nothing without it,
  and the only place that shows is the admin console's "Scheduled work" panel.

## Phase 5 — Outside this repo

These cannot be finished here, and each is a program of its own.

12. **Desktop print agent** (29, 30) — polls `print_jobs`, renders ESC/POS,
    reports back. Authenticates as a `print_agent` row. Failures must stay
    silent to the dining room.
13. **Voice notifications** (14) — the configs model every parameter; the player
    needs a user gesture to unlock autoplay, and will not work reliably on iOS.
    Web push is the documented fallback.
14. **Web push sender** (62) — FCM credentials, a service worker, and the
    delivery tracking that `notification_deliveries` already models.
15. **Staff PWA** (64) — manifest, service worker, offline shell. Worth doing
    before 65.
16. **Capacitor Android app** (65) — wraps the PWA, adds background push.
17. **POS integration** (52) — per-vendor, and only worth building against a
    real customer's system.

---

## Things to decide before they become expensive

- **Where encryption keys live.** `whatsapp_connections` and `pos_integrations`
  store ciphertext the database cannot decrypt. The KMS is assumed, not chosen.
  Everything in phase 3's WhatsApp work depends on that choice.
- **Who runs the worker.** A Supabase Edge Function on a cron is simplest; a
  long-lived Node service is better for the print queue's latency. Mixing both
  means two deployment stories.
- **Reservation holds.** `hold_until` is maintained by a trigger, but nothing
  expires a stale hold. That needs either the worker or a query-time filter, and
  the choice affects whether the exclusion constraint keeps working as intended.
- **Realtime fan-out cost.** Every guest subscribes to their own session's
  channel. That is correct and cheap per table, but a 200-table chain branch
  wants measuring before it is promised.

## What not to build yet

- **Any caching layer.** The views are plain and the indexes are in place;
  nothing here has been shown to be slow.
- **An offline-first ordering path.** The geofence check already requires a live
  location fix, so offline ordering is not coherent as a feature.
- **IGST.** `invoice_taxes` models it; a restaurant serving food in its own
  dining room never needs it.
