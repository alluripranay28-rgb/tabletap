'use client';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Browser client for a dining guest.
 *
 * A guest is not an auth.users row (module 2 forbids registering), so this
 * client cannot use Supabase's own session handling. Instead it is given the
 * scoped JWT that /api/session minted — one `dining_session_id` claim, signed
 * with the project secret — through supabase-js's custom-token integration.
 *
 * That one option covers both transports: PostgREST sends it as the bearer
 * token, and Realtime authorises the channel with it. Everything this client
 * can see or do is therefore whatever the guest policies in migration 0020
 * allow for that session, and nothing else.
 *
 * `auth` is deliberately unusable here — calling it throws — because a guest
 * has no account to sign in or out of.
 */
export function createGuestClient(accessToken: string | (() => Promise<string>)): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      accessToken: typeof accessToken === 'string' ? async () => accessToken : accessToken,
      // A phone on a restaurant's congested wifi does not need a firehose.
      realtime: { params: { eventsPerSecond: 5 } },
    },
  );
}
