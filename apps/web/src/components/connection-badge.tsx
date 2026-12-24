'use client';

import type { ConnectionState } from '@/lib/realtime';

/**
 * Module 64 asks for a connection status indicator. On a kitchen display
 * this matters more than it sounds: a frozen screen and a quiet screen look
 * identical, and only one of them means no orders are coming.
 */
export function ConnectionBadge({ state }: { state: ConnectionState }) {
  const map = {
    live: ['bg-ok', 'Live'],
    connecting: ['bg-warn animate-pulse', 'Connecting'],
    reconnecting: ['bg-warn animate-pulse', 'Reconnecting'],
    offline: ['bg-err', 'Offline'],
  } as const;
  const [dot, label] = map[state];

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-600">
      <span className={`size-2 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}
