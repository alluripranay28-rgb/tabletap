'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RealtimeEvent } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';

/**
 * Saying out loud what just appeared on the screen.
 *
 * A waiter carrying three plates cannot look at a tablet. The screen is
 * the record; the sound is what reaches someone whose hands and eyes are
 * busy, which during a service is most of the time.
 *
 * HOW AN ANNOUNCEMENT IS BUILT
 *
 * Not from text-to-speech. Each piece is a recording — "table four",
 * "food is ready" — and they are played in order, so the restaurant hears
 * a human voice in the language they chose rather than a machine reading
 * Telugu with an American accent. app.voice_announcement (0047) decides
 * which clips and in what order, and returns nothing at all when the set
 * is incomplete: half an announcement sends a waiter to the pass to find
 * out which table, and the screen was there all along.
 *
 * AUTOPLAY
 *
 * A browser will not play audio until the page has been interacted with.
 * This hook arms itself on the first real gesture and stays armed. Before
 * that it stays silent rather than throwing — a staff member who has not
 * touched the screen yet is a staff member who is not reading it either.
 */

type Announcement = { seq: number; kind: string; audio_url: string; transcript: string | null };

export function useVoiceAnnouncer(opts: {
  enabled: boolean;
  language: string;
  client?: SupabaseClient | null;
}) {
  const { enabled, language, client = null } = opts;
  const supabase = useMemo(() => client ?? createClient(), [client]);

  const armed = useRef(false);
  const playing = useRef(false);
  // Clips change about as often as a restaurant records new ones, so the
  // same lookup during one service is a wasted round trip on a device
  // that may be on a phone network at the back of a kitchen.
  const cache = useRef<Map<string, Promise<Announcement[]>>>(new Map());
  const queue = useRef<Announcement[][]>([]);

  useEffect(() => {
    if (!enabled) return;
    function arm() {
      armed.current = true;
    }
    // 'once' per event, but all three: a tablet gets touchend, a desktop
    // gets pointerdown, and a keyboard-only user gets keydown.
    window.addEventListener('pointerdown', arm, { once: true });
    window.addEventListener('touchend', arm, { once: true });
    window.addEventListener('keydown', arm, { once: true });
    return () => {
      window.removeEventListener('pointerdown', arm);
      window.removeEventListener('touchend', arm);
      window.removeEventListener('keydown', arm);
    };
  }, [enabled]);

  const drain = useCallback(async () => {
    if (playing.current) return;
    playing.current = true;
    try {
      while (queue.current.length) {
        const clips = queue.current.shift();
        if (!clips) continue;
        for (const clip of clips) {
          await new Promise<void>((resolve) => {
            const audio = new Audio(clip.audio_url);
            // Never let one missing file stall the queue behind it.
            let finished = false;
            const timer = setTimeout(() => { audio.pause(); finish(); }, 30_000);
            const finish = () => {
              if (finished) return;
              finished = true;
              clearTimeout(timer);
              resolve();
            };
            audio.addEventListener('ended', finish, { once: true });
            audio.addEventListener('error', finish, { once: true });
            void audio.play().catch(finish);
          });
        }
      }
    } finally {
      playing.current = false;
    }
  }, []);

  /**
   * Announce one event. Safe to call for every event on the feed: the
   * ones with no clips recorded make one cached lookup and then nothing.
   */
  const announce = useCallback(
    async (event: RealtimeEvent) => {
      if (!enabled || !armed.current) return;

      const label = typeof event.payload?.table_label === 'string' ? event.payload.table_label : '';
      if (!label) return;

      const key = `${language}|${event.event_key}|${label}`;
      let lookup = cache.current.get(key);
      if (!lookup) {
        lookup = (async () => {
          const { data, error } = await supabase.rpc('voice_announcement', {
            p_event_key: event.event_key,
            p_table_label: label,
            p_language: language,
          });
          if (error) throw new Error('Voice lookup failed');
          return Array.isArray(data) ? data as Announcement[] : [];
        })();
        cache.current.set(key, lookup);
      }
      let clips: Announcement[];
      try { clips = await lookup; }
      catch {
        if (cache.current.get(key) === lookup) cache.current.delete(key);
        return;
      }

      if (!clips.length) return;
      queue.current.push([...clips].sort((a, b) => a.seq - b.seq));
      void drain();
    },
    [enabled, language, supabase, drain],
  );

  // A changed language invalidates nothing but the lookups.
  useEffect(() => {
    cache.current.clear();
  }, [language]);

  return announce;
}
