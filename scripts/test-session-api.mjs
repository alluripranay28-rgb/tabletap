/** Real HTTP session endpoint against disposable local Supabase only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createClient } from '@supabase/supabase-js';
const { API_URL, ANON_KEY, SERVICE_ROLE_KEY, JWT_SECRET, APPROVED_LOCAL_REALTIME } = process.env;
if (APPROVED_LOCAL_REALTIME !== 'YES' || !API_URL || !['127.0.0.1', 'localhost'].includes(new URL(API_URL).hostname) ||
    !ANON_KEY || !SERVICE_ROLE_KEY || !JWT_SECRET) throw Error('Refusing non-local Supabase or missing local credentials');
const origin = 'http://127.0.0.1:3107';
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', 'apps/web', '--hostname', '127.0.0.1', '--port', '3107'], {
  env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET: JWT_SECRET, NEXT_PUBLIC_APP_URL: origin,
    WHATSAPP_ENABLED: 'false', WHATSAPP_ACCESS_TOKEN: '', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const stopped = once(child, 'exit');
const nap = ms => new Promise(r => setTimeout(r, ms));
const call = (body, headers = {}) => fetch(origin + '/api/session', {method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(30_000)});
try {
  // First compile of the route can take longer than a normal request.
  let ready = false;
  for (let i=0;i<60;i++) {
    if (child.exitCode !== null) throw Error('Local Next process exited');
    try { const r = await call({}); if (r.status === 400) { ready=true; break; } } catch {}
    await nap(1000);
  }
  assert(ready,'Local Next route did not start');
  const anon = createClient(API_URL, ANON_KEY, {auth:{persistSession:false,autoRefreshToken:false}});
  const admin = createClient(API_URL,SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const forbidden = await anon.rpc('open_table_session',{p_public_code:'SG008IND',p_guest_count:2});
  assert(forbidden.error,'Direct anonymous session opening must be denied');
  const scan = await call({public_code:'SG008IND',guest_count:2});
  if (scan.status !== 200) {
    const failure = await scan.json();
    throw Error(`Seeded table 8 scan returned HTTP ${scan.status}: ${failure.error ?? "unknown"}`);
  }
  assert.match(scan.headers.get('cache-control'),/no-store/);
  const first = await scan.json();
  assert(first.access_token && first.session_id);
  assert(!('session_token' in first.session));
  const setCookie = scan.headers.get('set-cookie');
  assert.match(setCookie,/httponly/i);
  assert.match(setCookie,/samesite=lax/i);
  const cookie = setCookie.split(';')[0];
  const second = await call({public_code:'SG008IND'});
  assert.equal(second.status,200);
  assert.equal((await second.json()).session_id,first.session_id);
  const renewed = await call({session_id:first.session_id},{cookie});
  assert.equal(renewed.status,200,'first device renews despite another scan');
  assert.equal((await renewed.json()).session_id,first.session_id);
  // Legacy token issued by trusted service still renews through API.
  const legacy = await admin.rpc('open_table_session',{p_public_code:'SG008IND',p_guest_count:2});
  assert(!legacy.error,legacy.error?.message);
  const renewedLegacy = await call({session_id:first.session_id,session_token:legacy.data.session_token});
  assert.equal(renewedLegacy.status,200);
  assert.equal((await call({session_id:first.session_id,session_token:'invalid'},{cookie:cookie.split('=')[0]+'=invalid'})).status,401);
  // Invalid cookie cannot fall back to a VALID legacy token.
  assert.equal((await call({session_id:first.session_id,session_token:legacy.data.session_token},{cookie:cookie.split('=')[0]+'=invalid'})).status,401);
  assert.equal((await call({public_code:'SG008IND',guest_count:61})).status,400);
  assert.equal((await call({public_code:'SG008IND'},{'sec-fetch-site':'cross-site'})).status,403);
  const dummy = '11111111-1111-1111-1111-111111111111';
  // Missing credentials do not hit the database; exercise actual HTTP 429.
  for(let i=0;i<6;i++) {
    const results = await Promise.all(Array.from({length:20},()=>call({session_id:dummy})));
    for (const result of results) assert.equal(result.status,401);
  }
  const limited=await call({session_id:dummy});
  assert.equal(limited.status,429);
  assert(Number(limited.headers.get('retry-after'))>0);
  assert.match(limited.headers.get('cache-control'),/no-store/);
  assert.equal((await call({session_id:first.session_id},{cookie})).status,200,'another session is unaffected');
  console.log('PASS: real HTTP session admission, cookie and legacy renewal, direct-RPC denial, validation and rate limits');
} finally {
  child.kill('SIGTERM');
  await Promise.race([stopped,nap(5000)]);
  if (child.exitCode===null) child.kill('SIGKILL');
}
