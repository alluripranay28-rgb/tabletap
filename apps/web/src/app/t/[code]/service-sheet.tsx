'use client';

import { useState } from 'react';
import { useLocale } from './locale';
import type { GuestStringKey } from '@tabletap/shared';

export type RequestType = {
  id: string;
  key: string;
  label: string;
  label_translations: Record<string, string>;
  icon: string | null;
};

export type OpenRequest = {
  id: string;
  type_label: string;
  status: string;
  requested_at: string;
};

// Keys, not sentences — see order-tracker.tsx for why.
const STATUS_LABEL: Record<string, GuestStringKey> = {
  open: 'sent',
  acknowledged: 'onTheWay',
  escalated: 'escalated',
};

/**
 * Asking for something.
 *
 * Every button here creates exactly one request for exactly one waiter —
 * create_service_request resolves who is responsible and notifies only them
 * (requirement 13). Repeat taps inside the type's reminder window collapse
 * into the existing request rather than nagging a second person, so the sheet
 * does not need to disable anything to prevent that: it reports what came
 * back instead.
 */
export function ServiceSheet({
  types,
  open,
  busyTypeId,
  error,
  onClose,
  onRequest,
}: {
  types: RequestType[];
  open: OpenRequest[];
  busyTypeId: string | null;
  error: string | null;
  onClose: () => void;
  onRequest: (type: RequestType, note: string) => void;
}) {
  const { t, own } = useLocale();
  const [note, setNote] = useState('');

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center" role="dialog" aria-modal="true" aria-label="Ask for something">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-ink-900/40" />

      <div className="relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl">
        <div className="sticky top-0 flex items-center justify-between border-b border-ink-200 bg-white px-5 py-3">
          <h2 className="text-base font-semibold text-ink-900">{t('askForSomething')}</h2>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-sm font-medium text-ink-600">{t('back')}</button>
        </div>

        {open.length > 0 && (
          <ul className="border-b border-ink-100 px-5 py-3">
            {open.map((request) => (
              <li key={request.id} className="flex items-baseline justify-between gap-3 py-1 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink-800">{request.type_label}</span>
                <span className="shrink-0 text-xs font-medium text-emerald-700">
                  {statusLabel(request.status, t)}
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className="px-5 pt-3">
          <label htmlFor="service-note" className="text-xs font-medium text-ink-700">{t('anythingToAdd')}</label>
          <input
            id="service-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={200}
            placeholder="A jug, if you have one"
            className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
          />
        </div>

        {error && (
          <p role="alert" className="mx-5 mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        <ul className="grid grid-cols-2 gap-2 px-5 py-4">
          {types.map((type) => (
            <li key={type.id}>
              <button
                type="button"
                disabled={busyTypeId !== null}
                onClick={() => onRequest(type, note)}
                className="w-full rounded-xl border border-ink-200 bg-white px-3 py-4 text-sm font-medium text-ink-900 transition disabled:opacity-50"
              >
                {busyTypeId === type.id ? t('asking') : own(type.label, type.label_translations)}
              </button>
            </li>
          ))}
        </ul>

        {!types.length && (
          <p className="px-5 pb-5 text-sm text-ink-500">
            This restaurant has not set up table requests. Please catch your server&rsquo;s eye.
          </p>
        )}
      </div>
    </div>
  );
}

/** As order-tracker: an index lookup does not narrow, so this does it once. */
function statusLabel(status: string, t: (key: GuestStringKey) => string): string {
  const key = STATUS_LABEL[status];
  return key ? t(key) : status;
}
