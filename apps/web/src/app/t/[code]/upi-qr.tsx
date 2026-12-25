'use client';

import { qrSvg } from '@/lib/qr-poster';

/**
 * The same UPI payload as the button, as a code to scan.
 *
 * The button was the only way to pay, on the reasoning that the guest is
 * already holding the phone that would scan it. That is true of most
 * guests and not of the ones who need this most: a table where one person
 * pays for everybody scans from a second phone, some Android launchers do
 * nothing at all with a upi:// link, and a guest on a tablet has no UPI
 * app to open. For them the button is a dead end and the code is the whole
 * payment.
 *
 * It carries the same amount and the same payee as the link, because it is
 * built from that link and not assembled again here. Two ways to pay that
 * could disagree about the amount would be worse than one.
 */
export default function UpiQr({ url, label }: { url: string; label: string }) {
  return (
    <figure className="mt-3 flex flex-col items-center">
      <div
        className="w-40 max-w-full overflow-hidden rounded-lg border border-ink-200 bg-white p-1.5 [&_svg]:h-auto [&_svg]:w-full"
        dangerouslySetInnerHTML={{ __html: qrSvg(url) }}
      />
      <figcaption className="mt-1.5 text-center text-xs text-ink-500">{label}</figcaption>
    </figure>
  );
}
