# The brand kit

The kit arrived as `TableTap-brand-kit.zip`: logos, app icons, splash art,
social images and a one-page guide. Its own README is short and worth
keeping, because two of its sentences are warnings:

> PNG logo exports are derived from the approved raster artwork;
> transparency and dark variants are approximate. TT icons are newly
> typeset; SVG is a simple vector monogram, not a vector trace of the full
> logo. **QR graphic is decorative, not a verified scannable code.**

## The four colours

| | | Where it is |
|---|---|---|
| Navy | `#0B1F3B` | `--site-primary` — headings, buttons, the monogram's field |
| Orange | `#FF6A00` | `--site-accent` — the rule under the logo, and one mark per banner |
| Paper | `#F5F7FA` | `--site-background` — the page itself |
| Ink | `#374151` | `--site-ink` — body text, and the footer mixed down to near-black |

They live in the `branding` document of the website CMS, not in the code,
because that document is what an operator can edit. The code's fallbacks
are still the older warm set; if the document is ever emptied the page goes
back to those rather than to nothing.

## Where each file went

| Kit file | In the repository |
|---|---|
| `pwa/icon-192.png` | `apps/web/public/icon-192.png` |
| `pwa/icon-512.png` | `apps/web/public/icon-512.png` |
| `pwa/maskable-512.png` | `apps/web/public/icon-maskable-512.png` |
| `ios/apple-touch-icon.png` | `apps/web/public/apple-touch-icon.png` |
| `website/favicon.ico` | `apps/web/public/favicon.ico` |
| `social/open-graph.png` | `apps/web/src/app/opengraph-image.png` |
| `icons/tt.svg` | copied into `page.tsx` as `<Monogram />` |

The monogram is four shapes, so it is inline rather than fetched, and its
two colours are written out instead of reading `--site-primary`. That is
deliberate: the mark belongs to TableTap, and an operator who recolours
their own site must not recolour somebody else's logo. For the same reason
the header shows it only while the site is still called TableTap.

`badge-72.png` was left alone. A notification badge has to be a flat
silhouette on transparency, and the kit has no such file; the monogram
would come through as a grey square on Android.

## The twelve banners

The cards under *Why restaurants take it* and *On the floor* carry drawings
made here, from the kit's colours and nothing else — no photograph, no
stock library, no typeface. `scripts/brand/banners.mjs` is the source: run
it with an output directory and it writes the twelve WebP files, which go
to `site/brand/` in the `website-media` bucket. The feature rows already
point at those paths, so replacing an object replaces the picture.

Every banner carries the orange sweep from under the word in the logo. It
is the one mark that makes twelve different drawings one family, and it is
why none of them needs the wordmark stamped on it.

Nothing in them is typeset. The rupee is drawn as strokes, and the three
scripts on *Read in the language they think in* are abstract rows rather
than real Telugu and Devanagari letters — a banner cannot set type without
a typeface, and the kit does not ship one.

## What the kit does not cover

- **Contact details and social links.** Still empty, and still the one
  thing that has to come from you rather than be invented.
- **A notification badge.** See above.
- **Photographs of a real room.** The kit is marks and colours. If the site
  ever needs a photograph of an actual restaurant, it has to be one you own
  or have licensed; see `docs/website-photos.md` for what was there before.
- **A scannable code.** The kit's QR artwork is decorative by its own
  README. Nothing on the site presents it as a code to scan, and nothing
  should.
