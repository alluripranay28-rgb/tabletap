import type { SupabaseClient } from '@supabase/supabase-js';
import { encrypt, vapidHeader } from './webpush.ts';
import { env } from './env.ts';
import { sendAndroidPush } from './fcm.ts';
import { nativeVoiceForDelivery } from './native-voice.ts';
import { log } from './log.ts';
import { postPublic } from './public-http.ts';

type Device = { id: string; endpoint: string; p256dh: string | null; auth: string | null; platform?: string };
type Claimed = {
  delivery_id: number; claim_attempt: number;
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
  if ((!env.vapidPublicKey || !env.vapidPrivateKey) && !process.env.GOOGLE_APPLICATION_CREDENTIALS) return;
  // Do not lease a large backlog before we have capacity to attempt it.
  let remaining = Math.max(1, Math.min(500, Math.floor(env.pushBatch) || 50));
  while (remaining > 0) {
    const limit = Math.min(remaining, 4);
    const count = await sendBatch(client, limit);
    if (count < limit) break;
    remaining -= count;
  }
}

async function sendBatch(client: SupabaseClient, limit: number): Promise<number> {
  const { data, error } = await client.rpc('claim_push_batch_phase7', { p_limit: limit });
  if (error) {
    log.error('could not claim push deliveries', { reason: error.message });
    return 0;
  }
  const batch = (data ?? []) as Claimed[];
  if (batch.length === 0) return 0;

  let sent = 0;
  let failed = 0;

  await Promise.all(batch.map(async (item) => {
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
    // A bounded parallel group avoids one account creating unlimited sockets.
    for (let offset = 0; offset < item.devices.length; offset += 8) {
    await Promise.all(item.devices.slice(offset, offset + 8).map(async (d) => {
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
        const res = await postPublic(d.endpoint, 'push', {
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
          }, new Uint8Array(body), 4096);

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
          lastDetail = 'push service rejected the delivery';
          return;
        }
        ok.push(d.id);
      } catch {
        if (!(d.platform === 'android' && !d.p256dh && !d.auth)) bad.push(d.id);
        lastCode = 'network';
        lastDetail = 'outbound delivery failed or was refused';
      }
    }));
    }

    if (ok.length > 0) sent++; else failed++;

    const { error: resultError } = await client.rpc('record_push_result_phase7', {
      p_delivery_id: item.delivery_id,
      p_claim_attempt: item.claim_attempt,
      p_sent: ok.length,
      p_error_code: lastCode,
      p_error_detail: lastDetail,
      p_gone: gone,
      p_succeeded: ok,
      p_failed: bad,
    });
    if (resultError) {
      log.error('could not record a push result', {
        delivery: item.delivery_id, reason: resultError.message,
      });
    }
  }));

  log.info('push sent', { deliveries: batch.length, sent, failed });
  return batch.length;
}
