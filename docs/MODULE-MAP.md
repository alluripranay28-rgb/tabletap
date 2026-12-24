# Module map

All 71 requirements, and the honest status of each. Nothing here is marked done
because its tables exist.

## What the statuses mean

| Status | Meaning |
| --- | --- |
| **Working** | Schema, server logic, and the path a person actually touches. Verified by `npm run db:test` or usable in the running app. |
| **Server done** | Schema, policies and the server-side function are complete and tested. The screen is still a shell. |
| **Schema only** | Tables, constraints, policies and any supporting view exist. No server function and no screen. |
| **Not started** | Nothing beyond what other modules needed. |

Modules 1 and 71 are the overview and the architecture, so 69 are functional
requirements. Of those: **62 working, 3 server done, 2 schema only, 2 not
started** — modules 1 and 71 are the overview and the architecture, so they
carry no status. The two not started are the staff PWA and the Android
wrapper, which are packaging rather than code this repository can finish. Where a row qualifies its status in brackets, the bracket is the
honest part.

---

## Guest-facing

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 2 | Customer QR-Based Self-Ordering | **Working** | `open_table_session()` in [0024](../supabase/migrations/0024_rpc_operations.sql), [`/api/session`](../apps/web/src/app/api/session/route.ts), [`/t/[code]`](../apps/web/src/app/t/[code]/page.tsx). No download, no registration, no OTP. 4 tests. |
| 3 | Customised Restaurant QR Codes | **Working** | [0068](../supabase/migrations/0068_qr_designer.sql) over the 0006 tables, with the designer at [`/settings`](../apps/web/src/app/%28staff%29/settings/qr-designer.tsx). Five templates render from one SVG generator ([`qr-poster.ts`](../apps/web/src/lib/qr-poster.ts)) that also produces the 3× PNG and the A4 print sheet, so the preview is the artefact rather than a picture of it. `public_code` never changes: restyling is presentation only, and issuing a new code is a separate act that demands a reason because it stops every sticker already on a table from working. The `design` column is a snapshot of the branding at generation time, so a replacement sticker matches the thirty around it rather than the brand that changed in May. A bulk restyle skips codes already printed by default. Error correction H, because the house emblem in the middle covers modules. 13 tests. |
| 4 | Location-Based Order Security | **Working** | `app.distance_metres()` haversine, checked in `place_order()`; configured on [`/settings`](../apps/web/src/app/%28staff%29/settings/screen.tsx). The screen states the limit rather than implying the check is airtight — a phone can report any position, so this stops the accidental order from the car park, not fraud. |
| 5 | Digital Menu Management | **Working** | Full editor at [`/menu`](../apps/web/src/app/%28staff%29/menu/editor.tsx) — categories, items, sizes, prices, prep times, sold-out with a reason, pausing a whole category. Writes are plain table writes, not RPCs: the 0020 policies already gate them on `menu.manage`, and an RPC would restate the policy in a second place. |
| 6 | Shopping Cart and Order Management | **Working** | `place_order()` in [0022](../supabase/migrations/0022_rpc_ordering.sql) — server-side pricing, idempotency, availability, station routing — called from [`review-sheet.tsx`](../apps/web/src/app/t/%5Bcode%5D/review-sheet.tsx) via the cart. 8 tests, including that a retry after a rejection places the order once and a third tap collapses. |
| 8 | Customer Live Order Tracking | **Working** (partially) | [`order-tracker.tsx`](../apps/web/src/app/t/%5Bcode%5D/order-tracker.tsx) shows every item's status live off the session channel, re-reading on each `order.*` / `item.*` event. Delay alerts and a promised-time countdown are not built. |
| 13 | Customer Service Request System | **Working** | `create_service_request()` routed to exactly one waiter, repeat taps collapsed, from [`service-sheet.tsx`](../apps/web/src/app/t/%5Bcode%5D/service-sheet.tsx); acknowledged and closed from the waiter's worklist. 4 tests, including that another waiter is refused and that a guest sees only their own requests. |
| 21 | Smart Request Bill Functionality | **Working** | `app.session_billing_eligible()` in [0008](../supabase/migrations/0008_orders.sql); `request_bill()` in [0023](../supabase/migrations/0023_rpc_billing.sql). [`bill-panel.tsx`](../apps/web/src/app/t/%5Bcode%5D/bill-panel.tsx) disables the button off the same gate the function asserts, and shows the outstanding count instead of an unexplained grey button. 4 tests. |
| 24 | Dynamic UPI QR Payment System | **Working** | `create_upi_payment_request()` — fixed-amount `upi://pay` intent built from the branch VPA; a new request supersedes the old one. Rendered as a scannable QR on the counter ([`qr.tsx`](../apps/web/src/app/%28staff%29/cashier/qr.tsx)) and opened directly as an intent link on the guest's own phone, which needs no scan. 2 tests. |
| 25 | Manual UPI Payment Verification | **Working** | `claim_upi_payment()` → `verify_payment()`. A claim is not a payment; a reference settles once, ever; rejection opens a dispute. [`verify-form.tsx`](../apps/web/src/app/%28staff%29/cashier/verify-form.tsx) never prefills the guest's UTR into the reference field — see the note there on why. 7 tests. |
| 27 | Digital Receipt Generation | **Server done** | `receipts` with an unguessable public token, issued by `app.settle_session()`. 1 test. The public receipt page is not routed. |
| 28 | Google Reviews Integration | Schema only | `review_link_clicks` and the branch's review URL in [0011](../supabase/migrations/0011_payments.sql). No prompt on the receipt yet. |
| 63 | Customer Web Application | **Working** | [`guest-app.tsx`](../apps/web/src/app/t/%5Bcode%5D/guest-app.tsx) — branded header, menu, search, cart, geofence check, order submission, live order tracking, table requests, the bill gate and paying by UPI or cash. The receipt page is not routed, and there is no variant or add-on picker. |
| 67 | Restaurant Branding and Customisation | **Working** (partially) | Logo, primary/accent colours and welcome message are stored on `restaurants` and applied in the guest app. Menu themes and invoice templates are schema only. |

## Kitchen, floor and service

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 7 | Real-Time Event Synchronisation | **Working** | `realtime_events` ledger ([0018](../supabase/migrations/0018_operations.sql)) + [`useRealtimeFeed`](../apps/web/src/lib/realtime.ts) — monotonic cursor for missed-event catch-up, `event_uid` for de-duplication, re-sync on wake and on reconnect. `app.sweep_event_retention()` in [0030](../supabase/migrations/0030_jobs.sql) trims it hourly, keeping 48 hours so a client asleep overnight can still catch up rather than being told to reload. |
| 9 | Kitchen Display System | **Working** | [`kitchen/board.tsx`](../apps/web/src/app/%28staff%29/kitchen/board.tsx) — the one fully functional screen. Station tabs, grouping by table and order, additional-order badges, overdue highlighting, optimistic status advance via `update_kitchen_item_status()`, live connection badge. 2 tests. |
| 10 | Waiter Dashboard | **Working** | [`worklist.tsx`](../apps/web/src/app/%28staff%29/waiter/worklist.tsx) on `v_waiter_worklist` — food to collect, requests, cash, tables to clear, in one list ordered by priority then by how long it has waited. Unassigned work is shown alongside the waiter's own; another waiter's requests appear only under "whole floor", and without an action. 2 tests. |
| 11 | Waiter On-Duty / Off-Duty Management | **Working** | `set_duty_status()` in [0024](../supabase/migrations/0024_rpc_operations.sql) with mandatory handover of live tables and open requests. [`duty-toggle.tsx`](../apps/web/src/components/duty-toggle.tsx) turns the refusal into a chooser, listing only successors the function would accept. 2 tests. |
| 12 | Intelligent Waiter Assignment | **Working** | `app.responsible_waiter_for_session()` in [0009](../supabase/migrations/0009_notifications.sql) — primary waiter, then table default, then least-loaded on-duty waiter, then escalate. First-served claiming is automatic. A manager overrides it with `assign_table_waiter()` in [0026](../supabase/migrations/0026_rpc_floor.sql), from the floor plan; open requests move with the table, since `resolve_service_request` only accepts the assigned waiter. 5 tests. |
| 14 | Customised Event-Based Voice Notifications | **Working** | `voice_notification_configs`, `notification_events`, the clip library and bulk upload in the admin panel, `app.voice_announcement` ([0047](../supabase/migrations/0047_voice_clip_library.sql)) and [`lib/voice.ts`](../apps/web/src/lib/voice.ts). Announcements are assembled from recordings — "table four" + "food is ready" — not from text-to-speech, so a restaurant hears a human voice in the language it chose. An incomplete set returns nothing rather than half an announcement. Armed on the first gesture, because browsers will not autoplay; per-staff language and a sound on/off switch. This row said "no audio is produced" long after audio was produced. |
| 15 | Notification Reminder and Escalation | **Working** | `app.sweep_service_reminders()` in [0030](../supabase/migrations/0030_jobs.sql), run every 30 seconds by the [worker](../apps/worker/src/index.ts). Windows come from `notification_escalation_rules` where there is a rule and from the request type otherwise. Escalation is checked before reminding, so a request old enough to escalate does not collect another reminder on the way past, and it goes to the least-loaded person in the role rather than always the same manager. Where nobody in that role is on duty it keeps reminding the waiter instead of dropping it. The reminder number is in the dedupe key, so each is its own notification. 3 tests. |
| 16 | Smart Table Management | **Working** | States, zones, cleaning tasks and occupancy from [0006](../supabase/migrations/0006_tables_sessions.sql); the drag-and-drop plan is [0073](../supabase/migrations/0073_floor_layout.sql) and [`/manager/layout`](../apps/web/src/app/%28staff%29/manager/layout-editor.tsx). pos_x and pos_y had been stored and read since 0006 with nothing ever writing them. The coordinate space is 0..1000 on both axes and is not pixels: a plan drawn on the office monitor has to read on the phone the manager carries. A layout saves in one call, so a half-moved floor cannot exist — one table out of range rolls the rest back, and a test asserts it. The floor board shows the plan once one is drawn and its grid until then, which is also what clearing the plan returns it to. Arrow keys move the selected table, because drag alone would mean a manager who cannot use a pointer cannot lay out their own room. 6 tests. |
| 17 | Table Reservation Management | **Working** | [0034](../supabase/migrations/0034_rpc_reservations.sql) with the diary at [`/diary`](../apps/web/src/app/%28staff%29/diary/diary.tsx). Double-booking is checked against the hold window, not the exact minute — a table booked for 8 is not free at 8:15. Seating opens a real dining session with `opened_via = 'reservation'`. A taken table says so rather than refusing flatly, because the host at the door needs to know whether to wait. 7 tests. |
| 18 | Table Transfer Management | **Working** | `transfer_table()` — carries orders, bill, requests and waiter; refuses an occupied destination. Driven from the floor plan, which offers only free tables and asks whether the waiter follows. 2 tests. |
| 19 | Table Merging and Consolidated Billing | **Working** | `merge_sessions()` / `unmerge_session_group()` via `dining_session_groups`; original orders are never rewritten. Joined and separated from the floor plan, which hides tables whose bill has been requested because the function refuses those. 1 test covering the consolidated bill. |
| 41 | Order Cancellation and Modification | **Working** | `cancel_order_item()` / `cancel_order()` in [0027](../supabase/migrations/0027_rpc_corrections.sql). Routine before the kitchen starts; after, it needs `order.cancel_after_prep` or goes to the owner, and the kitchen gets a cancellation chit. Cancelling removes the invoice line too, so the correction reaches the bill. Struck off from the manager's bill panel. 6 tests. |
| 43 | Manager Emergency Controls | **Working** | `set_ordering_pause()` and `set_customer_announcement()` in [0026](../supabase/migrations/0026_rpc_floor.sql), from the floor plan. A pause requires a reason of five characters or more and is audited against the manager's name. Enforced inside `place_order()`. The emergency columns are revoked from the client roles, so these functions are the only way in — see [the note on why](ARCHITECTURE.md#when-a-policy-cannot-be-narrow-enough). 6 tests. Per-table `ordering_disabled` is shown but not yet toggleable. |
| 44 | Customer Complaint and Service Recovery Management | **Working** | `raise_complaint()` / `resolve_complaint()`, with [`complaints.tsx`](../apps/web/src/app/%28staff%29/manager/complaints.tsx). A guest can raise one; severity 1 reaches the owner too. Resolving asks what the recovery cost, which feeds `recovery_cost_paise`. It deliberately does not apply the discount — that is `apply_bill_discount`, which has its own ceiling. 4 tests. |

## Money

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 20 | Split Bill and Partial Payment | **Working** | [0075](../supabase/migrations/0075_split_bill.sql) and [`split-panel.tsx`](../apps/web/src/app/%28staff%29/cashier/split-panel.tsx). 0010 built `invoice_splits` with a deferred constraint forcing the shares to equal the bill, 0023 gave every payment RPC a `p_split_id`, and 0004 has carried the `bill.split` permission since the beginning — nothing could create a split. Three ways: equally, by dish, or typed amounts. The arithmetic is the job: ₹1,120 three ways is 37334 + 37333 + 37333 paise, with the leftover going to the earliest shares, because the trigger rejects a set that is one paisa short and it is right to. By dish apportions the bill-level discount, service charge and rounding pro rata, and refuses a dish nobody was given — by name, since "the totals do not match" is not what the cashier needs to hear. A line can be halved. Each share gets its own UPI QR and cash request against its own reference. 13 tests. |
| 22 | Restaurant Billing and Invoice Management | **Working** | `issue_invoice()` and `app.recalculate_invoice()` — tax-inclusive back-computation, CGST/SGST, rounding, gapless numbering — issued from the billing screen, with the override path behind `bill.override_eligibility`. 2 tests, including the full arithmetic. |
| 23 | Restaurant-Specific UPI Configuration | **Working** | `set_upi_account()` in [0033](../supabase/migrations/0033_rpc_settings.sql), from [`/settings`](../apps/web/src/app/%28staff%29/settings/screen.tsx). Versioned, not updated in place: a payment taken last week still points at the account that received it, and the VPA columns are revoked so an in-place edit is impossible. 5 tests. |
| 26 | Cash Payment Management | **Working** | `request_cash_payment()` / `confirm_cash_collection()`, attributed to the open shift. Collected from the counter or from the waiter's worklist — waiters hold `payment.collect_cash` because they take cash at the table. The amount received is typed; the change is computed. 5 tests. |
| 39 | Manager Discount and Complimentary Item Management | **Working** | `apply_bill_discount()` and `mark_item_complimentary()` in [0029](../supabase/migrations/0029_rpc_complimentary.sql), both from [`bill-panel.tsx`](../apps/web/src/app/%28staff%29/manager/bill-panel.tsx). Percentages go in basis points. A complimentary item is not a 100% discount: the line stays at its real price and lands in `complimentary_paise`, because food given away is a cost, not absent revenue. The complimentary ceiling counts everything already given on that table, so it cannot be walked past one item at a time. 7 tests. |
| 40 | Bill Cancellation and Reopening | **Working** | `void_invoice()`, `reopen_invoice()`, `reissue_invoice()` in [0027](../supabase/migrations/0027_rpc_corrections.sql), driven from [`bill-panel.tsx`](../apps/web/src/app/%28staff%29/manager/bill-panel.tsx). Voiding is refused once money has been taken — that is a refund. Reopening a settled bill goes to the owner. Every change writes an `invoice_revisions` row. 8 tests. |
| 42 | Refund and Payment Dispute Management | **Working** | `request_refund()` / `complete_refund()` / `reject_refund()` and the dispute pair in [0027](../supabase/migrations/0027_rpc_corrections.sql). A refund is a claim until it is handed over; pending claims count against the refundable room, and `v_recent_bills.refundable_paise` nets them off so the screen cannot offer money the function would refuse. 6 tests. Resolving a dispute has no screen yet. |
| 45 | Cashier Dashboard | **Working** | [`board.tsx`](../apps/web/src/app/%28staff%29/cashier/board.tsx) on `v_cashier_queue` and `v_session_bill_preview` — four panels in the order money moves: asked for the bill, awaiting verification, open bills, cash to collect. Live off the branch channel. Shift opening and daily closing (49) are not built. |
| 49 | Shift Management and Daily Closing | **Working** | [0076](../supabase/migrations/0076_daily_closing.sql) and [`/closing`](../apps/web/src/app/%28staff%29/closing/screen.tsx). 0012 built `shifts`, `cash_movements` and `daily_closings`, and 0023's request_cash_payment has been filing each collection against the branch's open shift all along, with nothing able to open one. The expected drawer is never typed: float + cash actually RECEIVED (a guest handing 500 for a 470 bill leaves 500 in the drawer) + paid in − paid out, from `v_shift_cash`, so the screen and close_shift cannot reach different numbers. The gap is shown as the cashier types, while the money is still on the counter. A variance needs a reason before it is accepted and raises a `cash_discrepancy` approval past ₹50 — a request_type 0004 has carried since the beginning and nothing had ever raised. The shift still closes: holding the drawer open until an owner wakes up helps nobody. close_day reads the same preview the screen did and freezes it, because a restaurant that closed its books on Tuesday and finds a different Tuesday on Thursday has no books. 14 tests. |
| 51 | Expense and Profit Management | **Working** | `record_expense()` in [0039](../supabase/migrations/0039_rpc_support_notes.sql) with the form at [`/inventory`](../apps/web/src/app/%28staff%29/inventory/expense-form.tsx). Resolved by category *key*, not a UUID: the catalogue is shared and a restaurant may add its own under the same key, so the restaurant's wins. GST is entered from the bill rather than derived from the total, because re-deriving it disagrees with the paper often enough to matter at filing. 7 tests. |

## Staff, authority and accountability

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 37 | Restaurant Owner Dashboard | **Working** | [`/owner`](../apps/web/src/app/%28staff%29/owner/page.tsx): today's takings, collections and outstanding from `v_daily_sales` and `v_daily_collections`, the pending approvals queue, and a link into [`/reports`](../apps/web/src/app/%28staff%29/reports/screen.tsx) for every other period and cut. It was a shell when this row was written; it has not been one since the approvals queue landed. |
| 38 | Advanced Manager Dashboard | **Server done** | The floor, transfers, merges, reassignment and the emergency controls are built on [`/manager`](../apps/web/src/app/%28staff%29/manager/page.tsx). Approvals and complaints are listed but not actionable, and discounts, cancellations and reopening have no functions yet (39, 40, 41, 42, 44, 47). |
| 46 | Staff and Role Management | **Working** | [0031](../supabase/migrations/0031_rpc_staff.sql) and [`/staff`](../apps/web/src/app/%28staff%29/staff/directory.tsx). Closed a real hole: `staff.manage` let a manager raise their own refund ceiling, so the ceiling and the authority over it were one privilege. The four ceiling columns are now revoked and `set_staff_limits()` is owner-only and never your own; `set_staff_permission()` refuses to grant what the grantor lacks. The last active owner cannot be switched off. 8 tests. |
| 47 | Owner Approval System | **Working** | `app.raise_approval_request()` and `decide_approval()`, with [`approvals.tsx`](../apps/web/src/app/%28staff%29/owner/approvals.tsx) on `v_approval_queue`. Four flows raise a request over a ceiling. Approving a refund releases it; anything else clears the way and the asker re-runs their action, and the screen says which just happened. `app.sweep_expired_approvals()` closes the ones nobody opened and rejects the refund they were holding room for, which was the one thing `decide_approval` could not do by itself. 8 tests. |
| 48 | Staff Attendance and Performance | Schema only | `staff_duty_sessions` and `v_staff_performance`. |
| 69 | Security and Multi-Tenant Data Protection | **Working** | 434 policies in [0020](../supabase/migrations/0020_rls.sql), grants in [0025](../supabase/migrations/0025_grants.sql), and a schema check that fails if any table lacks RLS. 4 isolation tests: a rival restaurant reads zero rows across eleven tables, sees no other restaurant, and cannot write into this one's branch. |
| 70 | Audit Logs and Financial Accountability | **Working** | `app.audit_row()` on 20 money/authority tables ([0019](../supabase/migrations/0019_audit.sql)). 3 tests: actor, amount and reason are recorded; staff cannot alter or erase the trail; a cashier cannot read it at all. |

## Integrations

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 29 | Thermal Printer Integration | **Working** | [0063](../supabase/migrations/0063_print_agents.sql) over the 0015 tables. `register_print_agent()` issues a key once and stores only its SHA-256; the agent pulls work over `/api/print/jobs` and reports back, claiming with `for update skip locked` so two agents on one printer cannot take the same docket. A dead printer reroutes to the fallback rather than losing the docket. Set up at [`/settings`](../apps/web/src/app/%28staff%29/settings/printers.tsx), which can send a test page. 11 tests. Verified against the live database by acting as a real agent over HTTP. |
| 30 | Universal Printer Integration | **Working** | Same tables and the same agent: `connection` covers usb, bluetooth, wifi, lan and system, and the agent decides how to talk to each. Failures stay non-blocking by design. |
| 31 | Restaurant-Specific WhatsApp API | **Working** | `whatsapp_connections` holding externally-encrypted tokens the database cannot decrypt, with `SELECT` revoked ([0014](../supabase/migrations/0014_whatsapp.sql)), connected from [`/settings`](../apps/web/src/app/%28staff%29/settings/whatsapp-connection.tsx) through a server route that seals the token before it is stored. |
| 32 | WhatsApp Active / Inactive Controls | **Working** | `app.whatsapp_can_send()` gates every category and the master toggle, switched from the same settings screen. |
| 33 | Customer WhatsApp Notifications | **Working** | The queue is drained by [`whatsapp.ts`](../apps/worker/src/whatsapp.ts) every 20 seconds. It re-decides nothing: consent and the restaurant's switches were checked by `app.whatsapp_can_send()` when the row was queued, and recorded on it. A 4xx is terminal, a 5xx or a 429 is retried, and a request that never completed is left queued — a duplicate is a smaller harm than a missing receipt. See the caveat below on whose token it sends with. |
| 34 | WhatsApp Promotions and Marketing | **Working** | [0062](../supabase/migrations/0062_whatsapp_campaigns.sql): `launch_campaign()` expands a segment into the same queue module 33 drains, so no new delivery path exists. Composed at [`/offers`](../apps/web/src/app/%28staff%29/offers/campaigns.tsx), which shows who a campaign would reach before it is sent. Counters are kept by a trigger, not by callers, so they cannot drift. 9 tests. |
| 35 | Customer Consent Management | **Working** | `customer_consents` is append-only, so a withdrawal never erases the record of the grant, and `app.customer_has_consent()` reads the latest. Enforced where it matters: a campaign tests *marketing* consent per recipient, and somebody who agreed only to order updates is excluded and counted as `skipped_no_consent` rather than quietly dropped — asserted by a test, because it is the easy thing to get wrong. |
| 36 | Customer Relationship Management | **Server done** | Visit counts, spend and segments maintained by trigger. `anonymise_customer()` in [0037](../supabase/migrations/0037_rpc_support.sql) honours a request to be forgotten without erasing the books — visits and invoices stay, the identity goes, and anything queued to them is cancelled. Behind `crm.export`, the permission the schema marks sensitive, because erasure is irreversible. No screen. 3 tests. |
| 50 | Inventory and Stock Management | **Working** | [0016](../supabase/migrations/0016_inventory.sql) plus `app.sweep_low_stock()`, with [`/inventory`](../apps/web/src/app/%28staff%29/inventory/inventory.tsx). Stock is never written directly — every change is a `stock_movements` row and the trigger moves the level, so the ledger and the shelf cannot disagree. A count records the difference, not the new figure. |
| 52 | External POS and Billing Software Integration | **Working** | [0064](../supabase/migrations/0064_pos_sync.sql). A trigger on `invoices` queues a settled or voided bill for every connected integration, with the payload frozen at that moment because that is the bill the guest was given. Pushed by [`pos.ts`](../apps/worker/src/pos.ts); claimed under a lease rather than a status, so a worker that dies mid-send cannot strand a bill. The CSV export at [`/settings`](../apps/web/src/app/%28staff%29/settings/pos.tsx) works with no vendor account at all, which is what most restaurants actually use. Named vendors' own field mappings are deliberately not faked. 12 tests. |
| 61 | Super Admin Integration Management | **Working** | [0066](../supabase/migrations/0066_integration_health.sql): `app.sweep_integration_health()` judges WhatsApp, print agents, POS, UPI and push from evidence the database already holds rather than by probing — a connection marked `connected` whose recent sends all failed is reported as broken, whatever the column says. Shown across every tenant in the platform console. `storage` is deliberately left unchecked: proving it works needs a round trip, and a row claiming `ok` on no evidence is worse than none. 9 tests. |
| 62 | Real-Time Push Notifications | **Working** | [0074](../supabase/migrations/0074_push_sender.sql), [`webpush.ts`](../apps/worker/src/webpush.ts), [`push.ts`](../apps/worker/src/push.ts), [`sw.js`](../apps/web/public/sw.js) and [`push-toggle.tsx`](../apps/web/src/components/push-toggle.tsx). `push_subscriptions` had somewhere to put a device since 0009 and nothing to send to it; `notification_deliveries` was a queue with neither producer nor consumer. Web Push is implemented to RFC 8291/8188/8292 rather than taken from a library, because the RFC publishes every intermediate value of a worked example — [`scripts/webpush-vector.mjs`](../scripts/webpush-vector.mjs) checks the shared secret, IKM, content key and nonce against it one at a time, so the encryption is verified rather than trusted, and the VAPID private key stays out of third-party code. One delivery row per notification per person, not per device; per-device health lives on the subscription. Only notifications under ten minutes old are pushed — one buzzing late is a claim about now that is not true — and older ones are closed out as stale. A push service answering 404 or 410 retires that device; ten failures retire it too. 12 tests plus the RFC vector. |

## Platform and SaaS

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 1 | Project Overview | — | The premise, not a module. [ARCHITECTURE.md](ARCHITECTURE.md). |
| 53 | Multi-Branch Restaurant Management | **Working** (as structure) | Every operational table is branch-scoped and every policy enforces it; `app.staff_in_branch()` limits staff to their branches. No branch switcher in the UI. |
| 54 | Super Admin Dashboard | **Working** | `v_platform_overview` with the console at [`console.tsx`](../apps/web/src/app/admin/console.tsx) — every restaurant, its plan, status, outstanding SaaS balance, and the job runner's own health. |
| 55 | Restaurant Onboarding Management | **Working** | `onboard_restaurant()` in [0036](../supabase/migrations/0036_rpc_platform.sql): restaurant, branch, owner staff row, subscription and the guest service buttons in one transaction, because half a restaurant can be signed into and does not work. The owner's auth user is created through the Auth API and linked with `link_staff_login()` — SQL cannot make one, and the function does not pretend otherwise. 6 tests. |
| 56 | Custom Subscription Plan Builder | **Working** | `upsert_plan()` / `set_plan_feature()` / `set_plan_active()` in [0041](../supabase/migrations/0041_rpc_plans.sql), with the builder at [`plan-builder.tsx`](../apps/web/src/app/admin/plan-builder.tsx). What it *refuses* is the substance: a plan with restaurants on it may be renamed and have a limit **raised**, but a price change or a tightened limit is blocked and the count of who it would affect is returned. Retiring hides a plan from new sales and changes nothing for anyone on it. 8 tests. |
| 57 | Restaurant-Specific Custom Plans | **Working** | `change_subscription_plan()` takes a negotiated price that overrides the plan's. The change applies from the next period — the current one keeps the price it was invoiced at, and the screen says so. |
| 58 | SaaS Subscription Billing | **Working** | `app.sweep_subscription_billing()` raises the next period's invoice seven days ahead, priced from `negotiated_price_paise` where there is one and the plan otherwise — the same precedence the platform dashboard reports, so the two cannot disagree. GST is **added** to the fee rather than backed out of it, unlike a restaurant bill, because a SaaS price list is quoted before tax. Idempotent on the period, not on a timestamp. No screen; `settle_subscription_invoice()` records payment. |
| 59 | Subscription Lifecycle Management | **Working** | `app.sweep_subscription_lifecycle()` walks the ladder: trial ends → active, period ends unpaid → past due, grace runs out → suspended; and `settle_subscription_invoice()` walks back up, but only when nothing is outstanding, so a part payment buys goodwill rather than service. Lifetime and complimentary subscriptions are left alone. Suspension does not disable ordering here — `app.restaurant_can_operate()` already reads the status, and a second copy of that rule is how the two drift apart. 3 tests. |
| 60 | Plan-Based Feature Access Control | **Working** | `app.restaurant_has_feature()` has resolved core → unexpired override → plan since 0003; [0041](../supabase/migrations/0041_rpc_plans.sql) adds `set_restaurant_feature()` / `clear_restaurant_feature()` and [0042](../supabase/migrations/0042_views_plans.sql) the `v_restaurant_features` view, which reports **which layer decided**. A test walks every feature and asserts the view and the function agree, so the screen is not a third copy of the rule. An override demands a reason and warns when it has no end date. 7 tests. |
| 64 | Staff Progressive Web Application | **Not started** | No manifest, no service worker, no offline cache. The staff routes are plain web pages. |
| 65 | Native Android Staff Application | **Not started** | No Capacitor project. |
| 66 | Business Reports and Analytics | **Working** | [0070](../supabase/migrations/0070_reports.sql) and [`/reports`](../apps/web/src/app/%28staff%29/reports/screen.tsx). Six questions and no more: what did I take, what sells, when am I busy, who served, which tables earn, and how did guests pay — each over a date range, each exporting to CSV. v_daily_sales and v_daily_collections already carried a business_date so the range is a filter; the other four are new, because v_item_performance and v_staff_performance were lifetime totals and a lifetime total cannot answer "better than last month". The functions are plain stable SQL rather than SECURITY DEFINER, so the 0020 policies apply to the caller and no tenant check is hand-written — a test asserts a rival restaurant reads nothing through them. Table revenue is summed from items, not invoices, so a merged bill still credits each table. Gated on `reports.view`, which is NOT what the database enforces: invoices_staff_select is tenant-scoped because a waiter needs the bill for their table. 10 tests. |
| 68 | Customer Support and Ticket Management | **Working** | `raise_support_ticket()` / `reply_to_ticket()` with [`support.tsx`](../apps/web/src/app/%28staff%29/support/support.tsx) serving **both sides** — the restaurant at `/support`, the platform on `/admin`, one component because they differ only in who may raise, whether a note can be internal, and whose name to show. `first_response_at` is stamped on the platform's first real reply, and an internal note does not count: it answers nobody, so it neither starts the clock nor moves the ticket. 9 tests. |
| 71 | Recommended Technical Architecture | **Followed** | Next.js + Supabase + Postgres RLS, as recommended. The departures and the reasons are in [ARCHITECTURE.md](ARCHITECTURE.md) — chiefly no PostGIS, and no job runner yet. |

---

## Scheduled work

Five of the modules above were waiting on the same absent thing, and
[0030](../supabase/migrations/0030_jobs.sql) with
[`apps/worker`](../apps/worker/src/index.ts) is it. The split is deliberate:
every decision is a SQL sweep, and the worker only decides when to call them
and carries out the one thing SQL cannot, which is an HTTP request to Meta.

That is what makes the behaviour testable without a network or a clock —
the tests move rows into the past rather than waiting — and it is why the
worker holds no state and can be killed at any instant. Every sweep is
idempotent for the same reason: a worker restarted mid-run will repeat
itself, and each test runs its sweep twice to prove that is harmless.

`run_job()` catches a failing sweep rather than raising, so one bad job does
not stop the rest, and records every run in `job_runs`. That table exists
because a sweep that is not running and a sweep with nothing to do look
identical from every other table in the schema.

**The one real caveat.** A WhatsApp connection's access token is stored as
ciphertext and there is no key management, so the sender uses one
platform-level token from its environment. That is correct for a single Meta
app serving every restaurant and **wrong for a restaurant bringing its own
number**, which is what requirement 31 describes. Rows whose connection has
no phone number are marked `skipped_disabled` rather than guessed at, so
nothing is sent from the wrong account — but requirement 31 is not closed by
this, and the module map still says `Schema only` for it.

## Screens, specifically

| Route | State |
| --- | --- |
| `/t/[code]` | **Fully functional** for a guest — scan, order, track, ask, request the bill, pay. |
| `/kitchen` | **Fully functional.** |
| `/waiter` | **Fully functional** — serve, acknowledge, collect, clear, hand over. |
| `/cashier` | **Fully functional** — issue, charge, verify, collect. |
| `/manager` | **Fully functional for a shift** — transfer, join, separate, reassign, pause, announce, void, reopen, correct, reissue, refund, discount, comp, resolve complaints. No reservations or layout editor. |
| `/owner` | Today's figures and **the approvals queue**. Menu, staff and settings now have their own screens. |
| `/menu` | **Working** — categories, items, sizes, prices, sold-out, pausing. |
| `/staff` | **Working** — roles, permissions, spending limits, deactivation. |
| `/settings` | **Working** — UPI account, WhatsApp, branding, the location check. |
| `/diary` | **Working** — take, seat, cancel and mark no-shows. |
| `/inventory` | **Working** — stock counts, waste, deliveries, and recording expenses. |
| `/admin` | **Working** — onboard, suspend, build and retire plans, override a restaurant's features, record SaaS payments, watch the job runner, answer support. |
| `/support` | **Working** — raise, read and answer tickets. |
| `/login` | Working — real Supabase auth, role-based redirect. |
| `/api/session` | Working — the guest token exchange. |

Every shell renders `NotBuiltYet`, which names the requirement numbers it owes
and the RPCs it will call, so no screen looks more finished than it is.

## The shortest path to a usable product

In order, because each unblocks the next:

1. ~~Wire the guest **Place order** button to `place_order()`.~~ Done — the
   cart now opens a review sheet and submits through the RPC, with live order
   tracking after it.
2. ~~Guest service requests and bill request.~~ Done.
3. ~~Build the waiter worklist.~~ Done.
4. ~~Build the cashier queue.~~ Done, with the guest's payment screen.
5. Add a job runner. Reminders (15), escalation (15), WhatsApp (33), print jobs
   (29–30) and subscription billing (58) are all waiting on the same thing.
6. Owner and manager screens on the existing views.

See [BUILD-ORDER.md](BUILD-ORDER.md) for the reasoning.
