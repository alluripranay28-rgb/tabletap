import { createClient } from '@/lib/supabase/server';
import { accountKey, apiLimit, apiReply, limited, parseLogin, readJson } from '@/lib/api-protection';

// The application guard complements (does not replace) hosted Supabase Auth's
// rate limits. It never returns tokens in JSON or distinguishes unknown users.
const INVALID = { error: 'That email and password do not match an account.' };
export async function POST(request: Request) {
  const incoming = apiLimit('login', 'incoming', 300);
  if (incoming) return limited(incoming);
  const parsed = await readJson(request, 4096);
  if ('error' in parsed) return apiReply(INVALID, parsed.status);
  const credentials = parseLogin(parsed.value);
  if (!credentials) return apiReply(INVALID, 400);
  const key = accountKey(credentials.email);
  const retry = apiLimit('login-account', key, 10) || apiLimit('login-account-long', key, 40, 15 * 60_000);
  if (retry) return limited(retry);
  try {
    const client = await createClient();
    const { error } = await client.auth.signInWithPassword(credentials);
    if (error) return error.status === 429 ? limited(60) : apiReply(INVALID, 401);
    return apiReply({ ok: true });
  } catch { return apiReply(INVALID, 503); }
}
