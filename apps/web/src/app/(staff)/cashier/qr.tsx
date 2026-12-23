'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/**
 * The dynamic UPI QR (requirement 24).
 *
 * The payload is the intent URL the database built — `upi://pay?pa=…&am=…` —
 * with the amount and the transaction reference already pinned, so a guest
 * cannot edit the figure in their UPI app. Nothing about the payload is
 * decided here; this only renders it.
 *
 * Error correction is set to M rather than L: a counter screen gets fingerprints
 * and glare, and the payload is short enough that the extra redundancy costs
 * nothing in density.
 */
export function UpiQr({ url, size = 180 }: { url: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: size * 2 })
      .then((generated) => {
        if (!cancelled) setDataUrl(generated);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [url, size]);

  if (failed) {
    return (
      <p className="text-xs text-rose-700">
        The QR could not be drawn. Read the UPI ID out instead — the payment itself is unaffected.
      </p>
    );
  }

  return (
    <div
      className="flex items-center justify-center rounded-lg bg-white ring-1 ring-ink-200"
      style={{ width: size, height: size }}
    >
      {dataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={dataUrl} alt="UPI payment QR code" width={size} height={size} className="rounded-lg" />
      ) : (
        <span className="text-xs text-ink-400">Drawing…</span>
      )}
    </div>
  );
}
