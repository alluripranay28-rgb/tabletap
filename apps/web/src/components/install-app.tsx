'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Registers the service worker, and offers to install the app (module 64).
 *
 * REGISTRATION MOVED HERE from the push toggle, which until now was the only
 * thing that registered /sw.js. That meant a tablet never offered push got no
 * service worker at all — and without one the browser will not offer to
 * install the app either, however correct the manifest is.
 *
 * THE PROMPT IS NOT SHOWN UNPROMPTED. The browser fires beforeinstallprompt
 * whenever it feels like it, often seconds after load, and a bar that appears
 * over a waiter's worklist mid-service is an interruption during the one
 * activity this app exists to speed up. The event is captured and kept; a
 * small button appears in the header, and the real prompt opens only when
 * somebody presses it.
 *
 * iOS has no beforeinstallprompt at all. Safari installs only through Share →
 * Add to Home Screen, so there the button explains that instead of pretending
 * to do it.
 */

type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

const isIos = () =>
  typeof navigator !== 'undefined' &&
  /iphone|ipad|ipod/i.test(navigator.userAgent) &&
  !/crios|fxios/i.test(navigator.userAgent);

const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true);

/**
 * Both of these are facts about the browser, not state of ours, so they are
 * read through useSyncExternalStore rather than copied into state by an
 * effect. That also settles the hydration question properly: the server
 * snapshot is false, so the server and the first client render agree, and
 * React re-renders once with the real answer.
 */
const subscribeDisplayMode = (onChange: () => void) => {
  if (typeof window === 'undefined') return () => {};
  const mq = window.matchMedia('(display-mode: standalone)');
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
};
const noSubscribe = () => () => {};

export function InstallApp() {
  const [event, setEvent] = useState<InstallEvent | null>(null);
  // Only ever set by the appinstalled event or by a successful prompt.
  const [justInstalled, setJustInstalled] = useState(false);
  const [showIosHelp, setShowIosHelp] = useState(false);

  const standalone = useSyncExternalStore(subscribeDisplayMode, isStandalone, () => false);
  const ios = useSyncExternalStore(noSubscribe, isIos, () => false);
  const installed = standalone || justInstalled;

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      // Registered on every staff page load, not only when push is turned on.
      void navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const onPrompt = (e: Event) => {
      // Keeping the event is what lets the prompt open later, on a real
      // press, instead of whenever the browser chose to fire it.
      e.preventDefault();
      setEvent(e as InstallEvent);
    };
    const onInstalled = () => { setJustInstalled(true); setEvent(null); };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!event) return;
    await event.prompt();
    const { outcome } = await event.userChoice;
    // The event is single-use whatever they chose. Offering the same dead
    // event again would be a button that silently does nothing.
    setEvent(null);
    if (outcome === 'accepted') setJustInstalled(true);
  }, [event]);

  if (installed) return null;

  if (ios && !event) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIosHelp((v) => !v)}
          className="rounded-lg border border-ink-300 px-2 py-1 text-xs text-ink-600"
        >Download app</button>
        {showIosHelp && (
          <span className="text-xs text-ink-500">
            Share → Add to Home Screen
          </span>
        )}
      </>
    );
  }

  if (!event) return null;

  return (
    <button
      type="button"
      onClick={() => void install()}
      className="rounded-lg border border-ink-300 px-2 py-1 text-xs text-ink-600 hover:bg-ink-50"
      title="Keep TableTap on this device's home screen"
    >Download app</button>
  );
}
