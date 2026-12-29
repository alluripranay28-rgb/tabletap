import type { SupabaseClient } from '@supabase/supabase-js';
import { log } from './log.ts';
import { postPublic } from './public-http.ts';

type ClaimedPush = {
  record_id: string;
  integration_id: string;
  vendor: string;
  mode: string;
  base_url: string | null;
  config: Record<string, unknown> | null;
  invoice_id: string | null;
  request_payload: Record<string, unknown>;
  attempt: number;
};

/**
 * Pushing settled bills to the restaurant's own POS (module 52).
 *
 * Like the WhatsApp sender, this re-decides nothing. Which bills go where was
 * settled when the trigger queued the row, and the payload was frozen then,
 * because that is the bill the guest was actually given. This only carries
 * the rows out and writes back what came of it.
 *
 * WHAT IT DOES NOT DO
 *
 * It does not pretend to speak Petpooja's or Posist's dialect. Every vendor
 * has its own field names, its own auth and its own idea of a line item, and
 * guessing at one from documentation this process has never seen would be
 * worse than useless — it would look connected while filing nonsense. So the
 * push is a plain POST of TableTap's own JSON to the URL the restaurant
 * configured, which is exactly right for a webhook, a middleware endpoint or
 * an integrator's adapter, and the honest answer for everything else is that
 * the restaurant's own vendor mapping has not been written yet.
 *
 * Credentials are ciphertext this process cannot read, as with WhatsApp, so
 * an integration needing a secret header is sent with whatever non-secret
 * headers its config names and nothing more. A vendor that rejects that is
 * reported as rejecting it rather than retried into a corner.
 */
export async function pushPosSyncs(client: SupabaseClient): Promise<void> {
  const { data, error } = await client.rpc('claim_pos_sync', { p_limit: 20 });
  if (error) {
    log.error('could not claim POS pushes', { reason: error.message });
    return;
  }
  const claimed = (data ?? []) as ClaimedPush[];
  if (claimed.length === 0) return;

  log.info('pushing to POS', { count: claimed.length });

  for (const row of claimed) {
    if (!row.base_url) {
      await report(client, row, false, null, null, 'no_base_url',
        'This integration has no address to send to.');
      continue;
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const configured = row.config?.headers;
    if (configured && typeof configured === 'object') {
      for (const [k, v] of Object.entries(configured as Record<string, unknown>)) {
        if (typeof v === 'string') headers[k] = v;
      }
    }

    try {
      // A bill is not worth hanging the whole sweep on: a POS that has not
      // answered in fifteen seconds is not going to.
      const response = await postPublic(row.base_url, 'pos', headers,
        JSON.stringify(row.request_payload), 64 * 1024);
      const text = response.text;
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON. Keep it as text rather than lose what the POS said, which
        // is usually the only clue about why it refused.
        parsed = { raw: text.slice(0, 2_000) };
      }

      if (!response.ok) {
        await report(client, row, false, null, parsed, `http_${response.status}`,
          text.slice(0, 500) || response.statusText);
        continue;
      }

      // Whatever the POS calls its own id for the bill. Reconciling two
      // systems a month later is impossible without it.
      const reference =
        parsed && typeof parsed === 'object'
          ? String(
              (parsed as Record<string, unknown>).id ??
                (parsed as Record<string, unknown>).reference ??
                (parsed as Record<string, unknown>).invoice_id ??
                '',
            ) || null
          : null;

      await report(client, row, true, reference, parsed, null, null);
    } catch (cause) {
      const reason = cause instanceof Error && /timeout|abort/i.test(cause.message) ? 'timeout' : 'outbound_request_rejected';
      await report(client, row, false, null, null,
        reason.includes('timeout') || reason.includes('abort') ? 'timeout' : 'network',
        reason.slice(0, 500));
    }
  }
}

async function report(
  client: SupabaseClient,
  row: ClaimedPush,
  ok: boolean,
  reference: string | null,
  response: unknown,
  errorCode: string | null,
  errorDetail: string | null,
): Promise<void> {
  const { error } = await client.rpc('report_pos_sync', {
    p_record_id: row.record_id,
    p_ok: ok,
    p_external_reference: reference,
    p_response: response ?? null,
    p_error_code: errorCode,
    p_error_detail: errorDetail,
  });
  if (error) {
    // The push may well have landed. Saying so is the only honest option:
    // the row stays leased and becomes claimable again, which can duplicate
    // a bill, and an operator needs to know that rather than discover it.
    log.error('POS push reported, but recording it failed', {
      record: row.record_id, vendor: row.vendor, reason: error.message,
    });
    return;
  }
  if (!ok) {
    log.warn('POS push failed', {
      vendor: row.vendor, attempt: row.attempt, code: errorCode,
    });
  }
}
