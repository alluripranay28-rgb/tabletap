'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { fallbackMessage, VOICE_MAX_AGE_MS } from '@/lib/staff-voice-message';
import { notificationId, voiceRetryDelay, VOICE_HEALTHY_POLL_MS, VOICE_DEGRADED_POLL_MS, VOICE_MAX_ATTEMPTS } from '@/lib/staff-voice-delivery';

type Clip = { seq: number; audio_url: string };
type Props = { staffId: string; enabled: boolean; language: string; role: string };

type Delivery = { language: string; volume: number; table_label: string; event_key: string; title: string; clips: Clip[] };
type Pending = { id: string; expires: number; attempt: number; next: number };
type Result = 'done' | 'retry';
const LOCALES: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN' };

/** One announcer across all signed-in staff screens. A private wake-up is
 * authenticated by Realtime and then verified against the durable row. */
export function StaffVoice({ staffId, enabled, language, role }: Props) {
  const client = useMemo(() => createClient(), []);
  const [armed, setArmed] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!enabled || !armed) return;
    let stopped = false;
    let busy = false;
    let pending = false;
    let playing = false;
    let healthy = false;
    let poll: number | undefined;
    let retry: number | undefined;
    let cancelPlayback: (() => void) | undefined;
    const queue = new Map<string, Pending>();
    const seen = new Map<string, number>();
    const start = Date.now();
    const storageKey = 'tabletap:voice:' + staffId;
    // Web Locks serialize playback of one event across tabs on this device.
    // Older browsers retain the original per-tab deduplication behavior.
    const locks = navigator.locks;
    const visible = () => !stopped && document.visibilityState === 'visible';
    function readSeen(storage: Storage) {
      try {
        for (const [id, time] of JSON.parse(storage.getItem(storageKey) || '[]') as [string, number][]) {
          if (Date.now() - time < VOICE_MAX_AGE_MS) seen.set(id, time);
        }
      } catch { /* private browsing or unavailable storage */ }
    }
    try { readSeen(sessionStorage); if (locks) readSeen(localStorage); } catch { /* best effort */ }
    function remember(id: string) {
      const now = Date.now();
      if (locks) { try { readSeen(localStorage); } catch { /* best effort */ } }
      for (const [key, time] of seen) if (now - time > VOICE_MAX_AGE_MS) seen.delete(key);
      seen.set(id, now);
      // Bound persisted data even during unusual notification bursts.
      const snapshot = JSON.stringify([...seen].slice(-1000));
      try { sessionStorage.setItem(storageKey, snapshot); if (locks) localStorage.setItem(storageKey, snapshot); } catch { /* best effort */ }
    }

    async function playClip(url: string, volume: number): Promise<boolean> {
      if (stopped) return false;
      if (!audio.current) return false;
      const player: HTMLAudioElement = audio.current;
      return new Promise(resolve => {
        let done = false;
        function finish(ok: boolean) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          cancelPlayback = undefined;
          player.onended = null;
          player.onerror = null;
          player.pause();
          resolve(ok);
        }
        const timer = window.setTimeout(() => finish(false), 20_000);
        cancelPlayback = () => finish(false);
        player.volume = volume;
        player.src = url;
        player.onended = () => finish(true);
        player.onerror = () => finish(false);
        void player.play().catch(() => finish(false));
      });
    }

    async function speak(id: string): Promise<Result> {
      const cap=(window as unknown as {Capacitor?: {getPlatform?:()=>string; Plugins?: {TableTapVoice?: {hasPlayed(options:{staffId:string;notificationId:string}):Promise<{played:boolean}>}}}}).Capacitor;
      if(cap?.getPlatform?.()==='android') {
        try { if((await cap.Plugins?.TableTapVoice?.hasPlayed({staffId,notificationId:id}))?.played) return 'done'; } catch {}
      }
      const { data, error } = await client.rpc('staff_voice_delivery', { p_notification: id });
      if (!visible() || error) return 'retry';
      const context = Array.isArray(data) ? data[0] as Delivery | undefined : undefined;
      // No row is an intentional denial (read, expired, muted, or wrong recipient).
      if (!context) return 'done';
      const voiceLanguage = context.language;
      const volume = Number(context.volume);
      if (!(volume > 0 && volume <= 1)) return 'done';
      const clips = Array.isArray(context.clips) ? [...context.clips].sort((a,b) => a.seq-b.seq) : [];
      if (clips.length) {
        let complete = true;
        for (const clip of clips) {
          if (!visible() || !await playClip(clip.audio_url, volume)) { complete = false; break; }
        }
        if (complete) return 'done';
      }
      if (!visible()) return 'retry';
      // Same language only; the server resolves the actual table and event.
      const row = { event_key: context.event_key, title: context.title, payload: { table_number: context.table_label } };
      const message = fallbackMessage(row, voiceLanguage);
      if (!message || !('speechSynthesis' in window)) return clips.length ? 'retry' : 'done';
      const voice = speechSynthesis.getVoices().find(v => v.lang.toLowerCase().split('-')[0] === voiceLanguage);
      if (!voice && voiceLanguage !== 'en') return clips.length ? 'retry' : 'done';
      return new Promise<Result>(resolve => {
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.lang = LOCALES[voiceLanguage] || voiceLanguage;
        utterance.volume = volume;
        if (voice) utterance.voice = voice;
        let done = false;
        const finish = (result: Result) => {
          if (done) return;
          done = true; clearTimeout(timer); cancelPlayback = undefined; resolve(result);
        };
        const timer = window.setTimeout(() => { finish('retry'); speechSynthesis.cancel(); }, 20_000);
        cancelPlayback = () => { finish('retry'); speechSynthesis.cancel(); };
        utterance.onend = () => finish('done');
        utterance.onerror = () => finish('retry');
        try { speechSynthesis.speak(utterance); } catch { finish('retry'); }
      });
    }

    function enqueue(id: string, expires = Date.now() + VOICE_MAX_AGE_MS) {
      if (stopped || queue.has(id) || expires <= Date.now()) return;
      if (seen.has(id) && Date.now() - seen.get(id)! < VOICE_MAX_AGE_MS) return;
      seen.delete(id);
      queue.set(id, { id, expires, attempt: 0, next: 0 });
      void drain();
    }
    async function deliver(id: string): Promise<Result> {
      const run = async (): Promise<Result> => {
        if (!visible()) return 'retry';
        if (locks) { try { readSeen(localStorage); } catch { /* best effort */ } }
        if (seen.has(id)) return 'done';
        const result = await speak(id);
        if (!stopped && result === 'done') remember(id);
        return result;
      };
      // A competing tab may be speaking; wait briefly and recheck its durable result.
      return locks ? locks.request(storageKey + ':' + id, { ifAvailable: true }, lock => lock ? run() : 'retry') : run();
    }
    async function drain() {
      if (playing || !visible() || !navigator.onLine) return;
      playing = true;
      window.clearTimeout(retry);
      try {
        while (visible() && navigator.onLine) {
          const now = Date.now();
          for (const [id, item] of queue) if (item.expires <= now) queue.delete(id);
          const item = [...queue.values()].find(value => value.next <= now);
          if (!item) break;
          let result: Result = 'retry';
          try { result = await deliver(item.id); } catch { /* transient read or playback failure */ }
          if (stopped) break;
          if (result === 'done') queue.delete(item.id);
          else if (visible() && navigator.onLine) {
            item.attempt++;
            if (item.attempt >= VOICE_MAX_ATTEMPTS) { queue.delete(item.id); remember(item.id); }
            else item.next = Date.now() + voiceRetryDelay(item.attempt);
          }
        }
      } finally {
        playing = false;
        if (visible() && navigator.onLine && queue.size) {
          const next = Math.min(...[...queue.values()].map(value => value.next));
          retry = window.setTimeout(() => void drain(), Math.max(0, next - Date.now()));
        }
      }
    }

    async function reconcile() {
      if (!visible() || !navigator.onLine) return;
      if (busy) { pending = true; return; }
      busy = true;
      try {
        do {
          pending = false;
          const since = new Date(Math.max(start - 15_000, Date.now() - VOICE_MAX_AGE_MS)).toISOString();
          const { data, error } = await client.from('notifications').select('id,created_at')
            .eq('recipient_staff_id', staffId).is('read_at', null)
            .is('acknowledged_at', null).is('dismissed_at', null)
            .gte('created_at', since).order('created_at', { ascending: false }).limit(250);
          if (error || !visible()) return;
          // Prefer the most recent bounded window, play oldest first within it.
          for (const row of [...(data ?? [])].reverse()) enqueue(row.id, Date.parse(row.created_at) + VOICE_MAX_AGE_MS);
        } while (pending && visible());
      } catch { /* reconnect/interval retries */ }
      finally { busy = false; }
    }
    function schedulePoll() {
      window.clearTimeout(poll);
      if (!visible()) return;
      poll = window.setTimeout(() => { void reconcile(); schedulePoll(); }, healthy ? VOICE_HEALTHY_POLL_MS : VOICE_DEGRADED_POLL_MS);
    }
    const wake = () => {
      if (!visible()) { window.clearTimeout(poll); window.clearTimeout(retry); return; }
      void reconcile(); void drain(); schedulePoll();
    };
    const channel = client.channel('staff:' + staffId, { config: { private: true } })
      .on('broadcast', { event: 'notification' }, message => {
        if (!visible()) return; // visible catch-up recovers missed events
        const id = notificationId(message.payload);
        if (id) enqueue(id); else void reconcile();
      })
      .subscribe(status => {
        healthy = status === 'SUBSCRIBED';
        wake();
      });
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    // Subscription may take time; degraded polling starts immediately.
    schedulePoll();
    if (!healthy) void reconcile();
    return () => {
      stopped = true;
      queue.clear();
      window.clearTimeout(poll); window.clearTimeout(retry);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      cancelPlayback?.();
      void client.removeChannel(channel);
    };
  }, [staffId, enabled, armed, language, client, role]);

  if (!enabled) return null;
  return (
    <div className="flex items-center gap-2">
      <audio ref={audio} preload="none" aria-hidden="true" />
      {!armed && <button type="button" className="rounded-md border border-ink-200 px-2 py-1 text-xs font-medium"
        onClick={() => {
          // Prime a reusable audio element from a deliberate browser gesture.
          const player = audio.current;
          if (player) {
            player.src = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==';
            void player.play().catch(() => {});
          }
          if ('speechSynthesis' in window) speechSynthesis.getVoices();
          setArmed(true);
        }}>Enable voice alerts</button>}
    </div>
  );
}
