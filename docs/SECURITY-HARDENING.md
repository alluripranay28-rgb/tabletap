# Phase 3 — security hardening (development only)

- Temporary staff passwords now use `crypto.randomInt` over 32 unambiguous
  characters, 15 independent picks in three groups (75 bits). The manager's
  existing one-time handover and staff login remain unchanged. Successful
  hire/reset responses are explicitly private/no-store. Existing passwords
  are not reset automatically. Mandatory rotation/expiry and MFA are separate
  policy decisions because they affect the login workflow.
- Login return destinations must be relative same-origin paths; unsafe or
  malformed destinations fall back to the existing role-based home.
- Guest session POST accepts JSON up to 4 KiB, including streamed requests.
  Invalid QR code format, party size, UUID, ambiguous or malformed token
  requests are rejected before the privileged RPC. Cross-site browser writes
  are rejected. Valid printed codes, cookie renewal, explicit legacy token
  renewal and no-login access remain supported.
- Rate limits (per Node process, fixed 60-second windows): 3,600 incoming
  attempts; 1,200 scans total, 60 per QR code; 2,400 renewals total, 120 per
  session. Responses use 429, Retry-After and no-store. No IP headers
  supplied by a caller are trusted and no credential is used as a key.
  These are conservative starting limits, not measured capacity. A targeted
  flood can exhaust a table's budget; sustained or distributed abuse needs
  measured ingress controls. Do not claim global or restart-persistent
  limits. Independently tune limits on disposable staging and, before a
  multi-instance deployment, use a shared limiter or verified trusted ingress.
- Migration 0104 revokes direct legacy opening from anon/authenticated/PUBLIC;
  the server retains access. Current web guest scans use the server endpoint;
  explicitly verify any independently deployed legacy/native clients before
  applying the migration. Existing device credentials and legacy explicit
  renewal remain intact. No order/payment/session data, QR codes or RLS
  policies are modified.
- Verify in a disposable local stack: `npm run db:check`, lint, typecheck,
  build; CI also exercises real HTTP session route and real private Realtime.
  No production tests, secrets, migrations or WhatsApp calls.
- Only after explicit deployment approval: verify independently deployed
  clients, take a backup, reconcile migration history, apply 0104 via the
  existing manual procedure, deploy web and smoke-test. If rolling back,
  retain the revoked grant when possible; restoring browser execute reopens
  the bypass and must be an explicit security-reviewed rollback.
