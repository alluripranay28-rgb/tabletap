import { GUEST_LOCALES, guestText } from '@tabletap/shared';

/**
 * A QR code that leads nowhere.
 *
 * Shown in all three languages at once, rather than one. Every other guest
 * screen knows which restaurant it belongs to and can read that
 * restaurant's default, but this page is what a scan reaches when the code
 * matches nothing — there is no restaurant, so there is no default, and
 * guessing English would leave the guests most likely to need help unable
 * to read why nothing happened. It is four lines of text; showing all
 * three costs nothing and asks the guest to understand nothing.
 */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6 text-center">
      {GUEST_LOCALES.map((l, index) => (
        <div key={l.code} className={index === 0 ? '' : 'mt-6 border-t border-ink-100 pt-6'}>
          <h1
            className={
              index === 0
                ? 'text-lg font-semibold text-ink-900'
                : 'text-base font-medium text-ink-800'
            }
            lang={l.code}
          >
            {guestText(l.code, 'codeNotActive')}
          </h1>
          <p className="mt-2 text-sm text-ink-600" lang={l.code}>
            {guestText(l.code, 'codeNotActiveBody')}
          </p>
        </div>
      ))}
    </main>
  );
}
