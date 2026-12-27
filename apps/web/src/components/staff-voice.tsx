'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { fallbackMessage, isFreshForStaff, tableLabel, VOICE_MAX_AGE_MS, type StaffNotification } from '@/lib/staff-voice-message';

type Clip = { seq: number; audio_url: string };
type Props = { staffId: string; enabled: boolean; language: string; role: string };

const FIELDS = 'id,restaurant_id,branch_id,recipient_staff_id,event_key,title,payload,created_at,read_at,acknowledged_at,dismissed_at,expires_at';
const LOCALES: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN' };

/** One announcer across all signed-in staff screens. A private wake-up is
 * authenticated by Realtime and then verified against the durable row. */
export function StaffVoice({ staffId, enabled, language, role }: Props) {
  const client = useMemo(() => createClient(), []);
  const [armed, setArmed] = useState(false);
  const seen = useRef(new Map<string, number>());
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!enabled || !armed) return;
    let stopped = false;
    let busy = false;
    let pending = false;
    let playing = false;
    let cancelPlayback: (() => void) | undefined;
    const queue: StaffNotification[] = [];
    const cache = new Map<string, Clip[]>();
    const start = Date.now();
    const storageKey = 'tabletap:voice:' + staffId;
    try {
      for (const [id, time] of JSON.parse(sessionStorage.getItem(storageKey) || '[]') as [string, number][]) {
        if (start - time < VOICE_MAX_AGE_MS) seen.current.set(id, time);
      }
    } catch { /* private browsing */ }

    function remember(id: string) {
      const now = Date.now();
      for (const [key, time] of seen.current) {
        if (now - time > VOICE_MAX_AGE_MS) seen.current.delete(key);
      }
      seen.current.set(id, now);
      try { sessionStorage.setItem(storageKey, JSON.stringify([...seen.current])); } catch { /* best effort */ }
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

    async function speak(row: StaffNotification) {
      // Each event resolves the branch-specific owner override first, then
      // restaurant-wide defaults. A failed settings query fails closed.
      const { data: configs, error: configError } = await client.from('voice_notification_configs')
        .select('branch_id,is_enabled,language,volume,message_template,delivery_mode,audio_url')
        .eq('restaurant_id', row.restaurant_id!).eq('event_key', row.event_key).eq('target_role', role)
        .or('branch_id.eq.' + row.branch_id + ',branch_id.is.null');
      if (stopped || configError) return;
      const config = configs?.find(c => c.branch_id === row.branch_id) ?? configs?.find(c => c.branch_id === null);
      if (config?.is_enabled === false) return;
      const voiceLanguage = config?.language || language;
      const volume = Number(config?.volume ?? 1);
      if (!volume || config?.delivery_mode === 'chime') return;
      if (config?.delivery_mode === 'audio_file' && config.audio_url) {
        await playClip(config.audio_url, volume);
        return;
      }
      const custom: string = config?.message_template?.trim() || '';
      const label = tableLabel(row);
      const key = voiceLanguage + '|' + row.event_key + '|' + label;
      let clips = cache.get(key);
      if (!clips && label && !custom) {
        const { data, error } = await client.rpc('voice_announcement', {
          p_event_key: row.event_key, p_table_label: label, p_language: voiceLanguage,
        });
        if (!error) {
          clips = Array.isArray(data) ? (data as Clip[]).sort((a,b) => a.seq-b.seq) : [];
          cache.set(key, clips);
        }
      }
      if (stopped) return;
      if (clips?.length && !custom) {
        let complete = true;
        for (const clip of clips) {
          if (!await playClip(clip.audio_url, volume)) { complete = false; break; }
        }
        if (complete) return;
      }
      // Device-local speech, only when a matching language voice is installed.
      let missing = false;
      const rendered = custom
        ? custom.replace(/\{\{([a-z_]+)\}\}/g, (_match: string, key: string) => {
            const value = key === 'table_number' ? label : row.payload?.[key];
            if (typeof value === 'string' || typeof value === 'number') return String(value);
            missing = true;
            return '';
          })
        : fallbackMessage(row, voiceLanguage);
      const message = missing ? fallbackMessage(row, voiceLanguage) : rendered;
      if (!message || !('speechSynthesis' in window) || stopped) return;
      const voice = speechSynthesis.getVoices().find(v => v.lang.toLowerCase().split('-')[0] === voiceLanguage);
      if (!voice && voiceLanguage !== 'en') return;
      await new Promise<void>(resolve => {
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.lang = LOCALES[voiceLanguage] || voiceLanguage;
        utterance.volume = volume;
        if (voice) utterance.voice = voice;
        const timer = window.setTimeout(() => { speechSynthesis.cancel(); resolve(); }, 20_000);
        const finish = () => { clearTimeout(timer); cancelPlayback = undefined; resolve(); };
        cancelPlayback = () => { finish(); speechSynthesis.cancel(); };
        utterance.onend = finish;
        utterance.onerror = finish;
        speechSynthesis.speak(utterance);
      });
    }

    async function drain() {
      if (playing) return;
      playing = true;
      try {
        while (queue.length && !stopped) {
          const row = queue.shift()!;
          if (!isFreshForStaff(row, staffId, Date.now())) continue;
          try { await speak(row); } catch { /* push and screen remain available */ }
        }
      } finally { playing = false; }
    }

    async function reconcile() {
      if (stopped || document.visibilityState !== 'visible') return;
      if (busy) { pending = true; return; }
      busy = true;
      try {
        do {
          pending = false;
          const since = new Date(Math.max(start - 15_000, Date.now() - VOICE_MAX_AGE_MS)).toISOString();
          const { data, error } = await client.from('notifications').select(FIELDS)
            .eq('recipient_staff_id', staffId).is('read_at', null)
            .is('acknowledged_at', null).is('dismissed_at', null)
            .gte('created_at', since).order('created_at').limit(250);
          if (error || stopped) return;
          for (const row of (data ?? []) as StaffNotification[]) {
            if (seen.current.has(row.id) || !isFreshForStaff(row, staffId, Date.now())) continue;
            remember(row.id);
            queue.push(row);
          }
          void drain();
        } while (pending && !stopped);
      } catch { /* reconnect/interval retries */ }
      finally { busy = false; }
    }

    const channel = client.channel('staff:' + staffId, { config: { private: true } })
      .on('broadcast', { event: 'notification' }, () => void reconcile())
      .subscribe(status => { if (status === 'SUBSCRIBED') void reconcile(); });
    const wake = () => void reconcile();
    const interval = window.setInterval(wake, 20_000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    void reconcile();
    return () => {
      stopped = true;
      queue.length = 0;
      window.clearInterval(interval);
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
