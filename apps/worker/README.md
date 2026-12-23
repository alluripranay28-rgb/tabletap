# The job runner

Five requirements need something that runs on a clock, and until this process
exists they are schema that does nothing: reminders and escalation (15), the
WhatsApp sender (33, 34), event retention (7), subscription lifecycle and
billing (58, 59) and low-stock alerts (50). Expired approvals (47) came with
them.

```bash
cp .env.example .env     # then fill it in
npm run worker           # resident, from the repo root
npm run worker:once      # one pass of everything, for a cron entry
```

## What it is not

A queue consumer. There is no job table to pull from: each sweep is a SQL
function in [0030](../../supabase/migrations/0030_jobs.sql) that finds what is
overdue by querying for it. A missed run is made up by the next one rather
than lost, and this process holds no state worth keeping — it can be killed at
any instant, restarts clean, and two of them running at once waste work
without breaking anything.

The schedule comes from `v_job_schedule` in the database, not from a constant
here, so a sweep added in a migration is picked up on the next restart with no
deploy of its own.

## The decisions are not here

Deliberately. The worker chooses *when* to call a sweep and does the one thing
SQL cannot — the HTTP request to Meta. Everything else is in the migration,
which is what lets the test suite exercise it with no network and no clock.

The WhatsApp sender re-checks nothing about whether a message should go out.
Consent and the restaurant's own switches were decided by
`app.whatsapp_can_send()` when the row was queued, and recorded on it; a second
copy of that rule in TypeScript is the copy that would go stale.

## Known limit

A connection's WhatsApp token is stored as ciphertext and there is no key
management yet, so the sender uses one platform-level token from its
environment. That is right for a single Meta app serving every restaurant and
**wrong for a restaurant bringing its own number** (requirement 31). Messages
for a connection with no phone number are marked `skipped_disabled` rather than
sent from the wrong account.
