'use client';

import { useState } from 'react';
import { useLocale } from './locale';
import type { GuestStringKey } from '@tabletap/shared';
import { Sheet } from '@/components/sheet';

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
    <Sheet title={t('askForSomething')} closeLabel={t('back')} onClose={onClose} error={error}>

        {open.length > 0 && (
          <ul className="border-b border-ink-100 pb-3">
            {open.map((request) => (
              <li key={request.id} className="flex items-baseline justify-between gap-3 py-1 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink-800">{request.type_label}</span>
                <span className="shrink-0 text-xs font-medium text-ok">
                  {statusLabel(request.status, t)}
                </span>
              </li>
            ))}
          </ul>
        )}

        <div>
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

        <ul className="grid grid-cols-2 gap-2">
          {types.map((type) => (
            <li key={type.id}>
              <button
                type="button"
                disabled={busyTypeId !== null}
                onClick={() => onRequest(type, note)}
                className="w-full rounded-xl border border-ink-200 surface px-3 py-4 text-sm font-medium text-ink-900 transition disabled:opacity-50"
              >
                {busyTypeId === type.id ? t('asking') : own(type.label, type.label_translations)}
              </button>
            </li>
          ))}
        </ul>

        {!types.length && (
          <p className="text-sm text-ink-500">
            This restaurant has not set up table requests. Please catch your server&rsquo;s eye.
          </p>
        )}
      
    </Sheet>
  );
}

/** As order-tracker: an index lookup does not narrow, so this does it once. */
function statusLabel(status: string, t: (key: GuestStringKey) => string): string {
  const key = STATUS_LABEL[status];
  return key ? t(key) : status;
}
