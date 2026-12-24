'use client';

import { useEffect, useState } from 'react';

/**
 * The reference's toast, which this app did not have.
 *
 * It carries about ninety confirmations and refusals — "Added to cart",
 * "Sent to the kitchen", "Offline mode on" — and we had nowhere to put
 * any of them. What we had instead was a notice pinned inside whichever
 * panel did the work, which says nothing at all when the thing that
 * happened belongs to another screen, and nothing a second time when the
 * panel it lives in is the one that just closed.
 *
 * Deliberately not a context provider. A toast is raised from event
 * handlers, worker callbacks and realtime subscriptions all over the app,
 * and threading a provider through every one of those is how a feature
 * like this ends up used in three places. `toast('...')` is a function
 * import; the host is mounted once per layout.
 */
type Listener = (message: string) => void;

const listeners = new Set<Listener>();

/** Say one short thing, from anywhere on the client. */
export function toast(message: string) {
  for (const l of listeners) l(message);
}

/**
 * Where a toast appears. Mounted once in a layout, never per screen.
 *
 * `role="status"` rather than `alert`: a confirmation is polite, and a
 * screen reader should finish the sentence it is on before reading it.
 * The reference clears it after 3200ms and so does this.
 */
export function ToastHost() {
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const listener: Listener = (m) => setMessage(m);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  useEffect(() => {
    if (message === null) return;
    // Restarted on every new message, so a second toast gets its own full
    // time rather than inheriting what was left of the first one's.
    const id = setTimeout(() => setMessage(null), 3200);
    return () => clearTimeout(id);
  }, [message]);

  if (message === null) return null;

  return (
    // .toast: centred on the bottom edge, above the safe area, its own
    // width rather than a bar across the screen, and never wider than
    // 92vw. z-50, one layer above the overlays, because a toast raised by
    // something inside a sheet has to be readable over it.
    //
    // Two elements, not one: the wrapper centres and the child animates.
    // Done on one element, the centring would ride on the animation, and
    // a guest who has asked their phone for less motion would get the
    // toast half its own width off to the left.
    <div
      className="pointer-events-none fixed inset-x-0 bottom-[calc(16px+env(safe-area-inset-bottom,0px))] z-50 flex justify-center px-4"
    >
      <div
        key={message}
        role="status"
        className="animate-toast w-max max-w-[92vw] rounded-[10px] border px-4 py-2.5 text-sm font-medium"
        style={{
          background: 'var(--surface, #292524)',
          color: 'var(--text, #FFFFFF)',
          borderColor: 'var(--accent, #F59E0B)',
        }}
      >
        {message}
      </div>
    </div>
  );
}
