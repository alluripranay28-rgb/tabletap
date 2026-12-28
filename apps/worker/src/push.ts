import type { SupabaseClient } from '@supabase/supabase-js';
import { encrypt, vapidHeader } from './webpush.ts';
import { env } from './env.ts';
import { sendAndroidPush } from './fcm.ts';
import { nativeVoiceForDelivery } from './native-voice.ts';
import { log } from './log.ts';

type Device = { id: string; endpoint: string; p256dh: string | null; auth: string | null; platform?: string };
type Claimed = {
  delivery_id: number;
  title: string; body: string | null; priority: number;
  deep_link: string | null; event_key: string | null;
  devices: Device[];
};

/**
 * The push sender (module 62).
 *
 * Like the WhatsApp sender, this decides nothing about whether a
 * notification deserves to be sent. app.sweep_push_queue picked the
 * notifications and app.claim_push_batch handed over the devices, both with
 * the mute and the recipient already applied. Re-deciding here would put a
 * second copy of the rule in TypeScript, and that is the copy that goes
 * stale.
 *
 * What it does own is the part that only the sending side can know: which
 * endpoints the push service says are finished.
 */
export async function sendQueuedPush(client: SupabaseClient): Promise<void> {
  if ((!env.vapidPublicKey || !env.vapidPrivateKey) && !process.env.GOOGLE_APPLICATION_CREDENTIALS) return; // not configured: see env.ts

  const { data, error } = await client.rpc('claim_push_batch', { p_limit: env.pushBatch });
  if (error) {
    log.error('could not claim push deliveries', { reason: error.message });
    return;
  }
  const batch = (data ?? []) as Claimed[];
  if (batch.length === 0) return;

  let sent = 0;
  let failed = 0;

  for (const item of batch) {
    const nativeVoice = item.devices.some(d => d.platform === 'android' && !d.p256dh && !d.auth)
      ? await nativeVoiceForDelivery(client, item.delivery_id) : null;
    const payload = JSON.stringify({
      title: item.title,
      body: item.body ?? '',
      // The service worker needs these to open the right screen and to
      // replace an earlier notification about the same thing rather than
      // stacking a second one up.
      url: item.deep_link ?? '/',
      tag: item.event_key ?? 'tabletap',
      priority: item.priority,
    });

    const gone: string[] = [];
    const ok: string[] = [];
    const bad: string[] = [];
    let lastCode: string | null = null;
    let lastDetail: string | null = null;

    // Each device is its own request; one dead tablet must not stop the
    // phone in the waiter's pocket from buzzing.
    await Promise.all(item.devices.map(async (d) => {
      try {
        if (d.platform === 'android' && !d.p256dh && !d.auth) {
          const result = await sendAndroidPush(d.endpoint, JSON.parse(payload), nativeVoice?.devices.includes(d.id) ? nativeVoice.voice : undefined);
          if (result === 'ok') ok.push(d.id);
          else if (result === 'gone') gone.push(d.id);
          else { lastCode = 'fcm_failed'; }
          return;
        }
        if (!d.p256dh || !d.auth || !env.vapidPublicKey || !env.vapidPrivateKey) {
          lastCode = 'web_push_not_configured';
          return;
        }
        const body = encrypt(payload, { p256dh: d.p256dh, auth: d.auth });
        const res = await fetch(d.endpoint, {
          method: 'POST',
          headers: {
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            // Four weeks is the push services' maximum. A service request
            // is not worth four weeks, so this says one hour: if the phone
            // has been off that long the moment has passed, and the in-app
            // list is where it belongs.
            TTL: '3600',
            Urgency: item.priority <= 1 ? 'high' : 'normal',
            Authorization: vapidHeader(d.endpoint, env.vapidSubject,
              env.vapidPublicKey!, env.vapidPrivateKey!),
          },
          body: new Uint8Array(body),
        });

        if (res.status === 404 || res.status === 410) {
          // The subscription is finished, not failing. 0074 retires it.
          gone.push(d.id);
          lastCode = String(res.status);
          lastDetail = 'the push service says this subscription is gone';
          return;
        }
        if (!res.ok) {
          bad.push(d.id);
          lastCode = String(res.status);
          lastDetail = (await res.text().catch(() => '')).slice(0, 300);
          return;
        }
        ok.push(d.id);
      } catch (e) {
        if (!(d.platform === 'android' && !d.p256dh && !d.auth)) bad.push(d.id);
        lastCode = 'network';
        lastDetail = e instanceof Error ? e.message : String(e);
      }
    }));

    if (ok.length > 0) sent++; else failed++;

    const { error: resultError } = await client.rpc('record_push_result', {
      p_delivery_id: item.delivery_id,
      p_sent: ok.length,
      p_error_code: lastCode,
      p_error_detail: lastDetail,
      p_gone: gone,
      p_succeeded: ok,
    });
    if (resultError) {
      log.error('could not record a push result', {
        delivery: item.delivery_id, reason: resultError.message,
      });
    }
    if (bad.length > 0) {
      await client.rpc('record_push_failures', { p_failed: bad });
    }
  }

  log.info('push sent', { deliveries: batch.length, sent, failed });
}
