'use client';

import { createBrowserClient } from '@supabase/ssr';

/**
 * Browser client for staff dashboards. Carries the staff member's own JWT, so
 * every query runs under the RLS policies in migration 0020.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
