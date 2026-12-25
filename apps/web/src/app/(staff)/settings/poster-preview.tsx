'use client';

import { posterSvg } from '@/lib/qr-poster';

/**
 * The on-screen artefact, in a component of its own so it can be loaded with
 * `ssr: false`.
 *
 * The address the QR encodes is the origin this app is actually served from,
 * and only the browser knows it. The first attempt read it during render
 * behind a `typeof window` branch, which made the server's HTML and the
 * browser's first render disagree — React reported the hydration mismatch and
 * was right to, because the server's paint carried a QR encoding the wrong
 * URL. The second attempt set it from an effect, which works but asks React
 * to render once and then correct itself.
 *
 * Not rendering on the server at all is the honest version: there is nothing
 * for the server to draw, so it draws nothing.
 *
 * Reading the origin rather than taking it from configuration means a sticker
 * printed from a staging deploy carries the staging URL — visibly wrong on
 * the sticker, rather than silently pointing at production.
 */
export default function PosterPreview({
  code, tableLabel, restaurantName, primary, accent, caption, template,
}: {
  code: string;
  tableLabel: string;
  restaurantName: string;
  primary: string;
  accent: string;
  caption: string | null;
  template: string;
}) {
  const svg = posterSvg({
    url: `${window.location.origin}/t/${code}`,
    tableLabel, restaurantName, primary, accent, caption, template,
  });
  return (
    // The generator writes width="600" height="849" on the SVG, which is
    // what the printer needs and what a narrow screen cannot give. Without
    // these two the poster held the whole settings page at 600px and
    // everything beside it was pushed off a phone — found while looking at
    // something else on a 544px pane.
    <div
      className="overflow-hidden rounded-xl border border-ink-200 [&_svg]:h-auto [&_svg]:w-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
