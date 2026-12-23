import 'server-only';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { env } from '@/lib/env';

/**
 * Service-role client. Bypasses RLS entirely.
 *
 * Use it only where there is genuinely no authenticated principal yet and the
 * route does its own authorisation:
 *   - resolving a scanned QR code before a session token exists
 *   - exchanging a guest's session token for a scoped JWT
 *   - background workers (notification fan-out, WhatsApp sends, print queue)
 *
 * Never pass a user-supplied identifier straight into a query here. Every
 * call site must re-establish *which* tenant it is acting for, because the
 * database will not do it for you on this client.
 */
export function createServiceClient() {
  return createSupabaseClient(env.supabaseUrl(), env.serviceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'x-tabletap-client': 'service' } },
  });
}
