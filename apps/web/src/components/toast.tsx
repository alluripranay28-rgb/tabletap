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
/**
 * `good` is for the moments worth looking up from the table for — the one
 * the kitchen has just called ready. It gets the ok colour and a two-note
 * chime instead of one, because a guest waiting for food should be able to
 * tell "ready" from "we heard you" without reading.
 */
export type Tone = 'plain' | 'good';

type Shout = { message: string; tone: Tone; at: number };
type Listener = (shout: Shout) => void;

const listeners = new Set<Listener>();

/**
 * A short chime, synthesised rather than downloaded.
 *
 * A guest's first visit to this page already pays for the menu, its photos
 * and the fonts; two notes of a sine wave are a few lines of code and no
 * bytes over the wire, and they cannot 404 on a slow 3G connection in a
 * restaurant basement.
 *
 * Everything here is inside a try: a browser that blocks audio until a
 * gesture, a device with no audio output, and Safari's older prefixed
 * constructor all end the same way — no sound, and a toast that still
 * appears. A silent notification is a small loss; an exception thrown
 * through a realtime callback would take the whole screen.
 */
function chime(tone: Tone) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    // Blocked until the guest has touched the page. They have: they
    // ordered. If it is still suspended, resume and carry on silently.
    void ctx.resume?.();
    const notes = tone === 'good' ? [660, 880] : [520];
    notes.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      const start = ctx.currentTime + i * 0.13;
      // Shaped, not switched: a square-edged gate on a sine wave clicks.
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.26);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    setTimeout(() => void ctx.close?.(), 900);
  } catch {
    // Silent is fine. The toast is the notification; the chime is a hint.
  }
}

/** Say one short thing, from anywhere on the client. */
export function toast(message: string, tone: Tone = 'plain') {
  // `at` makes two identical messages two toasts: "Order ready" twice in a
  // row is two events, and a key on the text alone would animate once.
  const shout: Shout = { message, tone, at: Date.now() };
  for (const l of listeners) l(shout);
  chime(tone);
}

/**
 * Where a toast appears. Mounted once in a layout, never per screen.
 *
 * `role="status"` rather than `alert`: a confirmation is polite, and a
 * screen reader should finish the sentence it is on before reading it.
 * The reference clears it after 3200ms and so does this.
 */
export function ToastHost() {
  const [shout, setShout] = useState<Shout | null>(null);

  useEffect(() => {
    const listener: Listener = (s) => setShout(s);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  useEffect(() => {
    if (shout === null) return;
    // Restarted on every new message, so a second toast gets its own full
    // time rather than inheriting what was left of the first one's.
    const id = setTimeout(() => setShout(null), shout.tone === 'good' ? 4200 : 3200);
    return () => clearTimeout(id);
  }, [shout]);

  if (shout === null) return null;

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
        key={shout.at}
        role="status"
        className="animate-toast w-max max-w-[92vw] rounded-[10px] border px-4 py-2.5 text-sm font-medium"
        style={{
          background: 'var(--surface, #292524)',
          color: 'var(--text, #FFFFFF)',
          borderColor: shout.tone === 'good' ? 'var(--color-ok)' : 'var(--accent, #F59E0B)',
        }}
      >
        {shout.message}
      </div>
    </div>
  );
}
