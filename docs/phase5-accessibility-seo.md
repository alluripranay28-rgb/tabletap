# Phase 5 — accessibility and public SEO

Scope: public marketing homepage and published legal pages. Preserve QR, order
tracking, receipt workflow, staff routes, branding, feature flags and signup
state. No migration, paid service, deployment, or WhatsApp change.

- Journey is a real ordered list even with animations enabled; the reveal
  element itself is the list item. Motion, layout and reduced motion remain.
- Keyboard skip link, focus ring, focus-reveal and no-script fallback; muted
  text and footer contrast strengthened without changing layout or brand colors.
- Canonical, search description fallback, Open Graph and Twitter metadata.
- Public crawl policy and sitemap include only current published homepage and
  legal pages when the existing CMS SEO indexing switch is on, with maintenance
  and unpublished content fail-closed. Staff, admin, guest tokens, API and
  account routes retain noindex/no-follow via default metadata and headers.
  Robots directives are not authorization: existing authentication and RLS
  remain the actual privacy boundary.
- The website canonical origin is the verified public host mytabletap.tech,
  separate from staff/guest application configuration.
- CI tests the existing opt-out, private-route headers, list semantics,
  keyboard skip link, no-JS fallback, QR, realtime, and mobile behavior.
  Lighthouse uses an isolated anonymous public publication copy and simulates
  the CMS SEO indexing opt-in in memory; it never changes production settings.
  Three mobile navigations require median performance >=95, every accessibility
  and SEO score >=95, and CLS <=0.1. This is a lab benchmark, not real-user data.

Release note: SEO's crawlability score is only expected to reach 95+ in the
indexing-enabled preview. Do not change the production CMS indexing switch
without approval to make the public homepage discoverable. Production remains
untouched for Phase 5.
