# Public website performance (development branch)

Baseline: Google PageSpeed Insights, 26 December 2026, public homepage:
mobile 90, desktop 100; mobile LCP 2.4 s, CLS 0.169, TBT 0 ms.
The report attributes the mobile layout shift to the existing guest-welcome
hero image (700 × 1500). Target: mobile Lighthouse performance at least 95,
CLS at most 0.1, no functionality or final layout changes.

## Changes

- The existing public hero image reserves the same 14rem-wide (mobile) /
  253.87px-wide (desktop) space before bytes arrive, with priority loading
  and responsive variants. Its original responsive max-height is unchanged.
- Existing public brand images have responsive, webp-optimised 10:7 variants
  using Next's existing self-hosted image optimizer and disk cache. The
  configuration restricts optimisation to the configured HTTPS Supabase
  website-media bucket, hero path and brand WebP paths. No private media,
  arbitrary origins, redirects, local IPs or SVG optimisation. Responses
  and disk cache are bounded; no new paid image service.
- Other CMS images, user-supplied URLs, SVGs and animated GIFs remain direct
  images, preserving their display and animation. If the hero is replaced
  by another CMS asset it retains the previous dynamic sizing rather than
  assuming the built-in screenshot's aspect ratio. Update the built-in
  asset by using a new/versioned URL, not overwriting the known dimensions.
- Publication data is memoised only within the same React server request,
  avoiding duplicate metadata/page reads while preserving publication,
  maintenance mode, indexing and authenticated redirect semantics.
- One shared viewport observer keeps the original reveal timing and reduced
  motion behavior, avoiding a compositor hint on every offscreen card.
  Essential CSS and framework browser support are unchanged.

## Checks and release gate

Run `npm run test:performance`, `npm run test:security`, `npm run lint`,
`npm run typecheck` and `npm run build` using placeholder CI variables.
The CI browser check uses synthetic CMS content, delays the hero response and
checks its pre/post geometry on 320px, 390px and desktop; checks disabled
signup, FAQ, direct CMS/GIF URLs, robots metadata and blocked arbitrary
image origins. Requests are isolated from production. The test does not
measure actual upstream media or image encoding throughput.

Before any live deployment, review CI, smoke-test the actual image optimizer
on an isolated staging server and run Lighthouse for initial mobile and
desktop loads (three runs, median score), verify cold and warm image requests,
hero geometry, scroll animation, CMS publishing and staff redirects. A
95+ score is a target, not a guaranteed or measured live result of this branch.
No index/SEO setting has been changed. No database migrations, worker,
WhatsApp, payment, QR or production deployment changes.
