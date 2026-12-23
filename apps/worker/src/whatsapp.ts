import type { SupabaseClient } from '@supabase/supabase-js';
import { env } from './env.ts';
import { log } from './log.ts';

type QueuedMessage = {
  id: string;
  restaurant_id: string;
  connection_id: string | null;
  to_phone: string;
  body_preview: string | null;
  event_key: string | null;
  kind: string;
  retry_count: number;
};

/**
 * The WhatsApp sender (modules 33, 34).
 *
 * This is the one piece of the runner that is not a SQL sweep, because it is
 * the one piece that leaves the database: `whatsapp_messages` is filled by
 * triggers and functions that have already checked consent and the
 * restaurant's own switches through `app.whatsapp_can_send()`, and this only
 * carries the queued rows to Meta and writes back what happened.
 *
 * It deliberately re-reads nothing about whether a message *should* be sent.
 * That decision was made when the row was queued, with the consent state of
 * that moment recorded on it; re-deciding here would mean two copies of the
 * rule, and the copy in TypeScript is the one that would go stale.
 *
 * Credentials: a connection's token is stored as ciphertext this process
 * cannot read. Until key management exists the sender uses one platform-level
 * token from the environment, which is correct for a single Meta app serving
 * every restaurant and wrong for restaurants that bring their own. Rows whose
 * connection names a phone number are sent on it; the rest are skipped rather
 * than guessed at.
 */
export async function sendQueuedWhatsApp(client: SupabaseClient): Promise<void> {
  if (!env.whatsappToken) return;

  const { data, error } = await client
    .from('whatsapp_messages')
    .select('id, restaurant_id, connection_id, to_phone, body_preview, event_key, kind, retry_count')
    .eq('status', 'queued')
    .lt('retry_count', 5)
    .order('queued_at')
    .limit(env.whatsappBatch);

  if (error) {
    log.error('could not read the WhatsApp queue', { reason: error.message });
    return;
  }

  const queue = (data ?? []) as QueuedMessage[];
  if (queue.length === 0) return;

  let sent = 0;
  let failed = 0;

  for (const message of queue) {
    const phoneNumberId = await resolvePhoneNumberId(client, message.connection_id);

    if (!phoneNumberId) {
      // Not a failure to retry: there is nothing to send it from, and trying
      // again in thirty seconds will find the same nothing.
      await client
        .from('whatsapp_messages')
        .update({
          status: 'skipped_disabled',
          error_code: 'no_connection',
          error_detail: 'no phone number is configured for this restaurant',
        })
        .eq('id', message.id);
      continue;
    }

    try {
      const response = await fetch(`${env.whatsappBase}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.whatsappToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: message.to_phone,
          type: 'text',
          text: { body: message.body_preview ?? '' },
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        messages?: { id?: string }[];
        error?: { code?: number; message?: string };
      };

      if (!response.ok) {
        failed += 1;
        // A 4xx will not come right on its own, so it is terminal; a 5xx or a
        // rate limit is worth another pass, and retry_count is what stops it
        // going round for ever.
        const terminal = response.status >= 400 && response.status < 500 && response.status !== 429;
        await client
          .from('whatsapp_messages')
          .update({
            status: terminal ? 'failed' : 'queued',
            retry_count: message.retry_count + 1,
            error_code: String(payload.error?.code ?? response.status),
            error_detail: payload.error?.message ?? `HTTP ${response.status}`,
          })
          .eq('id', message.id);
        continue;
      }

      sent += 1;
      await client
        .from('whatsapp_messages')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          provider_message_id: payload.messages?.[0]?.id ?? null,
          error_code: null,
          error_detail: null,
        })
        .eq('id', message.id);
    } catch (cause) {
      failed += 1;
      // The request never completed, so whether it arrived is unknown. Left
      // queued on purpose: a duplicate message is a smaller harm than a
      // missing one, and dedupe_key catches most of them.
      await client
        .from('whatsapp_messages')
        .update({
          retry_count: message.retry_count + 1,
          error_code: 'network',
          error_detail: cause instanceof Error ? cause.message : 'request failed',
        })
        .eq('id', message.id);
    }
  }

  if (sent > 0 || failed > 0) {
    log.info('WhatsApp pass', { attempted: queue.length, sent, failed });
  }
}

/**
 * The connection's phone number id, cached for the life of the pass: a busy
 * restaurant's messages all share one, and asking per message would be one
 * round trip each for an answer that cannot change meanwhile.
 */
const phoneNumberIds = new Map<string, string | null>();

async function resolvePhoneNumberId(
  client: SupabaseClient,
  connectionId: string | null,
): Promise<string | null> {
  if (!connectionId) return null;
  const cached = phoneNumberIds.get(connectionId);
  if (cached !== undefined) return cached;

  const { data } = await client
    .from('whatsapp_connections')
    .select('phone_number_id, connection_status')
    .eq('id', connectionId)
    .maybeSingle();

  const id =
    data && data.connection_status === 'connected' ? ((data.phone_number_id as string) ?? null) : null;
  phoneNumberIds.set(connectionId, id);
  return id;
}

/** Between passes, so a reconnected number is picked up on the next one. */
export function forgetConnectionCache(): void {
  phoneNumberIds.clear();
}
