'use client';

import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

/** The VAPID public key, base64url, as the browser wants it: raw bytes.
 *
 *  Backed by its own ArrayBuffer rather than whatever Uint8Array.from gives,
 *  because applicationServerKey's type will not accept a view that might sit
 *  on a SharedArrayBuffer. */
function keyBytes(b64: string): ArrayBuffer {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new ArrayBuffer(raw.length);
  const view = new Uint8Array(out);
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i);
  return out;
}

type State = 'unsupported' | 'blocked' | 'off' | 'on' | 'working';

/**
 * Turning push on for this device (module 62).
 *
 * Per device, not per person: the row in push_subscriptions is a browser on
 * a phone, and a waiter with a phone and a tablet decides separately for
 * each. That is also why the button says "this device".
 *
 * It never asks for permission on load. A permission prompt nobody invited
 * is how a browser ends up permanently blocked for a site, and a blocked
 * browser cannot be un-blocked from the page — only from the browser's own
 * settings, which is a conversation no manager wants to have mid-service.
 * The prompt comes from a tap, and the state is read, not assumed.
 */
export function PushToggle() {
  const [supabase] = useState(createClient);
  const [state, setState] = useState<State>('working');
  const [error, setError] = useState<string | null>(null);
  const vapid = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (typeof window === 'undefined' || !('serviceWorker' in navigator)
          || !('PushManager' in window) || !vapid) {
        if (!cancelled) setState('unsupported');
        return;
      }
      if (Notification.permission === 'denied') {
        if (!cancelled) setState('blocked');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js').catch(() => null);
      if (!reg) { if (!cancelled) setState('unsupported'); return; }
      const existing = await reg.pushManager.getSubscription();
      if (!cancelled) setState(existing ? 'on' : 'off');
    })();
    return () => { cancelled = true; };
  }, [vapid]);

  const turnOn = useCallback(async () => {
    setState('working'); setError(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        // Required by every browser now: a subscription that could be used
        // to send silent pushes is a subscription that can track someone.
        userVisibleOnly: true,
        applicationServerKey: keyBytes(vapid!),
      });
      const json = sub.toJSON();
      const { error: e } = await supabase.rpc('save_push_subscription', {
        p_endpoint: sub.endpoint,
        p_p256dh: json.keys?.p256dh,
        p_auth: json.keys?.auth,
        p_device_label: deviceLabel(),
        p_platform: 'web',
      });
      if (e) throw new Error(e.message);
      setState('on');
    } catch (e) {
      // A refused prompt is not an error to shout about; it is an answer.
      if (Notification.permission === 'denied') { setState('blocked'); return; }
      setError(e instanceof Error ? e.message : String(e));
      setState('off');
    }
  }, [supabase, vapid]);

  const turnOff = useCallback(async () => {
    setState('working'); setError(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await supabase.rpc('remove_push_subscription', { p_endpoint: sub.endpoint });
        // Told the server first. If unsubscribing succeeds and the write
        // fails, the server keeps sending to an endpoint that is gone — and
        // only finds out when the push service says 410.
        await sub.unsubscribe();
      }
      setState('off');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState('on');
    }
  }, [supabase]);

  if (state === 'unsupported') return null;

  if (state === 'blocked') {
    return (
      <span className="text-[11px] text-ink-500" title="Allow notifications in your browser's settings for this site">
        Alerts blocked
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1.5">
      <button
        type="button"
        disabled={state === 'working'}
        onClick={state === 'on' ? turnOff : turnOn}
        className={`rounded-lg border px-2 py-1 text-[11px] disabled:opacity-50 ${
          state === 'on' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-ink-300 text-ink-600'}`}
        title={state === 'on'
          ? 'This device will buzz for your alerts. Tap to stop.'
          : 'Get alerts on this device even when the screen is off.'}
      >
        {state === 'working' ? '…' : state === 'on' ? 'Alerts on' : 'Alerts off'}
      </button>
      {error && <span className="text-[11px] text-rose-700">{error}</span>}
    </span>
  );
}

/** Something a person can recognise in a list of their own devices. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const kind = /iPhone|Android.*Mobile/.test(ua) ? 'Phone'
    : /iPad|Tablet|Android/.test(ua) ? 'Tablet' : 'Computer';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari'
    : /Firefox\//.test(ua) ? 'Firefox' : 'Browser';
  return `${kind} · ${browser}`;
}
