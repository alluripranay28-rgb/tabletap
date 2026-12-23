'use client';

import { useState } from 'react';
import type { BranchControls } from './types';

/**
 * Module 43. Pausing is deliberately awkward: a reason is required, and the
 * function refuses without one, so the field is not decoration. Resuming is
 * one tap, because nobody should have to explain why they want the restaurant
 * working again.
 */
export function EmergencyControls({
  branch,
  canPause,
  canAnnounce,
  busy,
  error,
  onPause,
  onAnnounce,
}: {
  branch: BranchControls;
  canPause: boolean;
  canAnnounce: boolean;
  busy: boolean;
  error: string | null;
  onPause: (paused: boolean, reason: string) => void;
  onAnnounce: (message: string | null) => void;
}) {
  const [reason, setReason] = useState('');
  const [announcement, setAnnouncement] = useState(branch.customer_announcement ?? '');

  const announcementChanged = (branch.customer_announcement ?? '') !== announcement.trim();

  return (
    <div className="space-y-4">
      {branch.ordering_paused ? (
        <div className="rounded-xl bg-rose-50 p-4 ring-1 ring-rose-200">
          <p className="text-sm font-semibold text-rose-900">Ordering is paused</p>
          {branch.ordering_paused_reason && (
            <p className="mt-0.5 text-sm text-rose-800">{branch.ordering_paused_reason}</p>
          )}
          <p className="mt-1 text-xs text-rose-700">
            Guests can still see the menu and their bill. New orders are refused.
          </p>
          {canPause && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onPause(false, '')}
              className="mt-3 rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? 'Resuming…' : 'Resume ordering'}
            </button>
          )}
        </div>
      ) : (
        canPause && (
          <div className="rounded-xl bg-ink-50 p-4 ring-1 ring-ink-200">
            <label htmlFor="pause-reason" className="text-sm font-medium text-ink-900">
              Stop taking orders
            </label>
            <p className="mt-0.5 text-xs text-ink-600">
              The kitchen keeps what it already has. A reason is required and is recorded against
              your name.
            </p>
            <div className="mt-2 flex gap-2">
              <input
                id="pause-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Kitchen overloaded"
                className="min-w-0 flex-1 rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
              />
              <button
                type="button"
                disabled={busy || reason.trim().length < 5}
                onClick={() => onPause(true, reason.trim())}
                className="shrink-0 rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
              >
                {busy ? 'Pausing…' : 'Pause'}
              </button>
            </div>
          </div>
        )
      )}

      {canAnnounce && (
        <div>
          <label htmlFor="announcement" className="text-sm font-medium text-ink-900">
            Message on every table&rsquo;s screen
          </label>
          <textarea
            id="announcement"
            rows={2}
            maxLength={280}
            value={announcement}
            onChange={(e) => setAnnouncement(e.target.value)}
            placeholder="The kitchen is running about 20 minutes behind. Thank you for bearing with us."
            className="mt-1 w-full resize-none rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
          />
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !announcementChanged}
              onClick={() => onAnnounce(announcement.trim() || null)}
              className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
            >
              {announcement.trim() ? 'Post' : 'Clear'}
            </button>
            <span className="text-xs text-ink-500">{announcement.length}/280</span>
          </div>
        </div>
      )}

      {!canPause && !canAnnounce && (
        <p className="text-sm text-ink-600">
          Pausing ordering and posting announcements need <code>ops.pause_ordering</code> and{' '}
          <code>ops.announce</code>.
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200">
          {error}
        </p>
      )}
    </div>
  );
}
