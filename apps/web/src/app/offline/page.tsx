export const dynamic = 'force-static';

/**
 * What the service worker shows when the network could not answer (module 64).
 *
 * It says the one thing that is true and useful, and nothing that is not:
 * this device cannot reach the restaurant's data right now. No cached
 * orders, no last-known table states, no "working offline" — see sw.js for
 * why none of that exists.
 */
export default function Offline() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-4 p-8 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon-192.png" alt="" className="h-16 w-16 rounded-2xl" />
      <h1 className="text-[22px] font-bold text-ink-900">No connection</h1>
      <p className="text-sm text-ink-600">
        This device cannot reach TableTap right now. Orders, tables and bills
        are deliberately not stored on the device — what you would be shown
        could be minutes out of date, and the floor moves faster than that.
      </p>
      <p className="text-sm text-ink-600">
        Check the wifi and try again. Nothing has been lost.
      </p>
      {/* A real anchor, not next/link, and deliberately so: this page is
          being served by the service worker because the network failed, and
          the whole point of the button is to ask the network again. A
          client-side navigation would be handled by a router that never
          reloaded, so the button would appear to do nothing. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a
        href="/"
        className="rounded-xl bg-ink-900 px-4 py-2 text-sm font-medium text-ink-50"
      >Try again</a>
    </main>
  );
}
