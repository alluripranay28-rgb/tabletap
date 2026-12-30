/** Real HTTP session endpoint against disposable local Supabase only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { randomUUID } from 'node:crypto';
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
  // Real Auth through the protected route, using only the disposable local stack.
  const email = 'phase6-login-' + Date.now() + '@example.test';
  const password = 'ginger-3283';
  const created = await admin.auth.admin.createUser({email,password,email_confirm:true});
  assert(!created.error,created.error?.message);
  const phase6Login = (body, headers={}) => fetch(origin+'/api/auth/login',{method:'POST',
    headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(30_000)});
  try {
    assert.equal((await phase6Login({email,password},{'sec-fetch-site':'cross-site'})).status,403);
    assert.equal((await phase6Login({email,password:'incorrect'})).status,401);
    const signedIn=await phase6Login({email,password});
    assert.equal(signedIn.status,200);
    assert.deepEqual(await signedIn.json(),{ok:true});
    assert.match(signedIn.headers.get('cache-control'),/no-store/);
    const authCookies=signedIn.headers.getSetCookie().map(c=>{
      const pair=c.split(';')[0]; const index=pair.indexOf('=');
      return {name:pair.slice(0,index),value:decodeURIComponent(pair.slice(index+1))};
    });
    assert(authCookies.length>0,'server wrote session cookies');
    const cookieClient=createServerClient(API_URL,ANON_KEY,{cookies:{getAll:()=>authCookies,setAll:()=>{}}});
    const identity=await cookieClient.auth.getUser();
    assert.equal(identity.data.user?.id,created.data.user.id,'SSR cookie authenticates the actual user');
  } finally { await admin.auth.admin.deleteUser(created.data.user.id); }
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

  // Exercise the existing staff reset endpoint with disposable Auth users.
  const initialPassword = 'TestOnly!' + randomUUID();
  const makeStaff = async (suffix, role, restaurantId, branchId = null) => {
    const email = 'reset-' + suffix + '-' + randomUUID() + '@example.test';
    const created = await admin.auth.admin.createUser({email, password:initialPassword, email_confirm:true});
    assert(!created.error, 'Could not create isolated staff login');
    const row = await admin.from('staff').insert({restaurant_id:restaurantId, branch_id:branchId,
      role, full_name:'Reset test ' + suffix, auth_user_id:created.data.user.id, email}).select('id').single();
    assert(!row.error, 'Could not create isolated staff row: ' + row.error?.message);
    const jar = new Map();
    const browser = createServerClient(API_URL, ANON_KEY, {cookies:{
      getAll:()=>Array.from(jar, ([name,value])=>({name,value})),
      setAll:items=>items.forEach(({name,value})=>jar.set(name,value)),
    }});
    const signed = await browser.auth.signInWithPassword({email,password:initialPassword});
    assert(!signed.error, 'Isolated staff sign-in failed');
    return {id:row.data.id,email,cookie:Array.from(jar,([name,value])=>name+'='+encodeURIComponent(value)).join('; ')};
  };
  const tenant = '22222222-0000-0000-0000-000000000001';
  const branch = '33333333-0000-0000-0000-000000000001';
  const other = await admin.from('restaurants').insert({name:'Reset isolation test',slug:'reset-isolation-test'}).select('id').single();
  assert(!other.error, 'Could not create isolated second tenant');
  const owner = await makeStaff('owner','owner',tenant);
  const manager = await makeStaff('manager','manager',tenant,branch);
  const waiter = await makeStaff('waiter','waiter',tenant,branch);
  const otherManager = await makeStaff('other','manager',other.data.id);
  // Staff history is independent of expired guest receipt tokens. Create
  // synthetic paid snapshots on the explicitly disposable database only.
  const cashier = await makeStaff('cashier','cashier',tenant,branch);
  const issuedAt='2025-06-05T10:30:23.000Z';
  const fixtureInvoice = await admin.from('invoices').insert({
    restaurant_id:tenant,branch_id:branch,session_id:first.session_id,
    invoice_number:'HISTORY-CI-001',status:'paid',restaurant_name_snapshot:'History test',
    table_label_snapshot:'8',gross_paise:12500,total_paise:12500,paid_paise:12500,
    issued_at:issuedAt,settled_at:issuedAt,
  }).select('id').single();
  assert(!fixtureInvoice.error,fixtureInvoice.error?.message);
  const line=await admin.from('invoice_lines').insert({restaurant_id:tenant,invoice_id:fixtureInvoice.data.id,
    description:'Test meal',quantity:1,unit_price_paise:12500,gross_paise:12500,total_paise:12500,taxable_paise:12500});
  assert(!line.error,line.error?.message);
  const receipt=await admin.from('receipts').insert({restaurant_id:tenant,branch_id:branch,invoice_id:fixtureInvoice.data.id,
    session_id:first.session_id,receipt_number:'HISTORY-CI-R1',public_token:'ci_expired_history_receipt_001',
    total_paise:12500,payment_methods:['cash','upi'],issued_at:issuedAt,expires_at:'2025-06-06T00:00:00Z'}).select('id').single();
  assert(!receipt.error,receipt.error?.message);
  const history=(actor,params={})=>fetch(origin+'/api/staff/transactions?'+new URLSearchParams(params),{
    headers:actor?{cookie:actor.cookie}:{},signal:AbortSignal.timeout(30_000)});
  assert.equal((await history(null)).status,401);
  assert.equal((await history(waiter)).status,403);
  for(const actor of [owner,manager,cashier]){
    const res=await history(actor,{from:'2025-06-05T10:30:00.000Z',to:'2025-06-05T10:31:00.000Z',method:'upi',search:'HISTORY-CI-001'});
    assert.equal(res.status,200);
    assert.match(res.headers.get('cache-control'),/no-store/);
    const body=await res.json();
    assert.equal(body.rows.length,1);
    assert.equal(body.rows[0].id,receipt.data.id);
    assert.equal(body.rows[0].invoices.table_label_snapshot,'8');
    assert(!JSON.stringify(body).includes('public_token'));
    const detail=await history(actor,{receipt:receipt.data.id});
    assert.equal(detail.status,200);
    const d=(await detail.json()).receipt;
    assert.equal(d.invoice_number,'HISTORY-CI-001');
    assert.equal(d.lines[0].description,'Test meal');
    assert.deepEqual(d.payment_methods,['cash','upi']);
    assert.equal(d.review_url,null);
    assert(!JSON.stringify(d).includes('public_token'));
  }
  assert.equal((await history(otherManager,{receipt:receipt.data.id})).status,404);
  assert.equal((await history(cashier,{branch:randomUUID()})).status,403);
  assert.equal((await history(owner,{from:'2025-06-05T10:31:00.000Z',to:'2025-06-05T10:30:00.000Z'})).status,400);
  const outOfRange=await history(owner,{from:'2025-06-06T00:00:00.000Z',search:'HISTORY-CI-001'});
  assert.equal((await outOfRange.json()).rows.length,0);
  const otherList=await history(otherManager,{search:'HISTORY-CI-001'});
  assert.equal((await otherList.json()).rows.length,0);
  console.log('PASS: staff transaction history roles, date/time, mixed payment, expired guest receipt and tenant/branch isolation');
  const reset = (actor,target,headers={}) => fetch(origin+'/api/staff/reset-password',{
    method:'POST',headers:{'content-type':'application/json',...(actor?{cookie:actor.cookie}:{}),...headers},
    body:JSON.stringify({staffId:target}),signal:AbortSignal.timeout(30_000),
  });
  assert.equal((await reset(null,waiter.id)).status,401);
  assert.equal((await reset(waiter,manager.id)).status,403);
  assert.equal((await reset(owner,owner.id)).status,400);
  assert.equal((await reset(owner,otherManager.id)).status,404);
  assert.equal((await reset(owner,waiter.id,{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await reset(manager,owner.id)).status,403);
  const success = await reset(owner,waiter.id);
  assert.equal(success.status,200,'owner must be allowed to reset own staff');
  assert.match(success.headers.get('cache-control'),/no-store/);
  const result = await success.json();
  assert(typeof result.password === 'string' && result.password !== initialPassword);
  assert.match(result.password, /^[a-z]+-[1-9][0-9]{3}$/);
  assert(!result.auditWarning, 'Reset audit entry must succeed');
  const login = createClient(API_URL,ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  assert((await login.auth.signInWithPassword({email:waiter.email,password:initialPassword})).error,
    'Old password must fail');
  assert(!(await login.auth.signInWithPassword({email:waiter.email,password:result.password})).error,
    'New password must work');
  assert(!(await login.auth.signInWithPassword({email:otherManager.email,password:initialPassword})).error,
    'Other tenant password must remain unchanged');
  const audit = await admin.from('audit_logs').select('actor_staff_id, entity_id, action, reason')
    .eq('action','staff.password_reset').eq('entity_id',waiter.id).single();
  assert(!audit.error, 'Reset event must be audited');
  assert.equal(audit.data.actor_staff_id,owner.id);
  assert(!JSON.stringify(audit.data).includes(result.password),'Audit must not contain password');
  console.log('PASS: real staff endpoint authorization, tenant isolation, old/new login and audit');

} finally {
  child.kill('SIGTERM');
  await Promise.race([stopped,nap(5000)]);
  if (child.exitCode===null) child.kill('SIGKILL');
}
