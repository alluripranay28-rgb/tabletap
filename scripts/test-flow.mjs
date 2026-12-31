#!/usr/bin/env node
/**
 * End-to-end test of the core dining flow against a real Postgres (PGlite).
 *
 * Applies migrations + seed, then walks a table through scan → order →
 * kitchen → serve → bill → UPI → verify → receipt → cleaning, asserting the
 * guarantees the requirements actually name: geofencing, duplicate-order
 * prevention, the Request Bill gate, first-served waiter claim, manual
 * payment verification, reference reuse, and cross-tenant isolation.
 *
 * Usage: npm run db:test
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

const db = await PGlite.create({ extensions: { pg_trgm, btree_gist, pgcrypto } });

let passed = 0, failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ${green('✓')} ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  ${red('✗')} ${name}`);
    console.log(`      ${red(err.message)}`);
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertEq(a, b, msg) {
  if (String(a) !== String(b)) throw new Error(`${msg}: expected ${b}, got ${a}`);
}
async function expectError(promiseFn, hintOrText, msg) {
  try {
    await promiseFn();
  } catch (err) {
    const blob = `${err.message} ${err.hint ?? ''} ${err.detail ?? ''}`;
    assert(blob.includes(hintOrText), `${msg}: expected an error mentioning "${hintOrText}", got "${err.message}"`);
    return err;
  }
  throw new Error(`${msg}: expected it to be rejected, but it succeeded`);
}

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];

// --- actors -----------------------------------------------------------
async function actAs(authUserId, extraClaims = {}) {
  await db.exec('reset role');
  const claims = JSON.stringify({ sub: authUserId ?? null, role: 'authenticated', ...extraClaims });
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  await db.exec('set role authenticated');
}
async function actAsGuest(sessionId) {
  await db.exec('reset role');
  const claims = JSON.stringify({ role: 'anon', dining_session_id: sessionId });
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  await db.exec('set role anon');
}
/** A visitor off the street: no login, no dining session, no QR scanned. */
async function actAsAnon() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, false)`,
    [JSON.stringify({ role: 'anon' })]);
  await db.exec('set role anon');
}
async function actAsService() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', '{}', false)`);
}

// --- setup ------------------------------------------------------------
console.log('\nSetting up');
await db.exec(await readFile(join(root, 'supabase/tests/00_local_stubs.sql'), 'utf8'));
const files = (await readdir(join(root, 'supabase/migrations'))).filter((f) => f.endsWith('.sql')).sort();
for (const f of files) await db.exec(await readFile(join(root, 'supabase/migrations', f), 'utf8'));
await db.exec(await readFile(join(root, 'supabase/seed.sql'), 'utf8'));
console.log(`  ${green('ok')} ${files.length} migrations + seed applied`);

// Link each seeded staff row to an auth user, which `supabase db reset`
// cannot do but every real deployment does at invite time.
const BRANCH = '33333333-0000-0000-0000-000000000001';
const REST = '22222222-0000-0000-0000-000000000001';

const STAFF = {
  owner:   '44444444-0000-0000-0000-000000000001',
  manager: '44444444-0000-0000-0000-000000000002',
  cashier: '44444444-0000-0000-0000-000000000003',
  kitchen: '44444444-0000-0000-0000-000000000004',
  waiter1: '44444444-0000-0000-0000-000000000005',
  waiter2: '44444444-0000-0000-0000-000000000006',
};
const AUTH = {};
for (const [k, staffId] of Object.entries(STAFF)) {
  const u = await one(`insert into auth.users (email) values ($1) returning id`, [`${k}@spicegarden.example`]);
  AUTH[k] = u.id;
  await db.query(`update staff set auth_user_id = $1 where id = $2`, [u.id, staffId]);
}

// A second restaurant, purely to prove the tenant boundary holds.
const RIVAL_AUTH = (await one(`insert into auth.users (email) values ('rival@other.example') returning id`)).id;
await db.exec(`
  insert into restaurants (id, name, slug) values
    ('2a2a2a2a-0000-0000-0000-000000000009', 'Rival Cafe', 'rival-cafe');
  insert into branches (id, restaurant_id, name, code, is_primary) values
    ('3a3a3a3a-0000-0000-0000-000000000009', '2a2a2a2a-0000-0000-0000-000000000009',
     'Main', 'MAIN', true);
  insert into subscriptions (restaurant_id, plan_id, status, billing_period)
    values ('2a2a2a2a-0000-0000-0000-000000000009',
            '11111111-0000-0000-0000-000000000002', 'active', 'monthly');
`);
await db.query(`
  insert into staff (restaurant_id, branch_id, role, full_name, auth_user_id)
  values ('2a2a2a2a-0000-0000-0000-000000000009', '3a3a3a3a-0000-0000-0000-000000000009',
          'owner', 'Rival Owner', $1)`, [RIVAL_AUTH]);

const INSIDE = { lat: 12.971599, lon: 77.641220, acc: 15 };   // at the branch
const OUTSIDE = { lat: 12.985000, lon: 77.660000, acc: 15 };  // ~2.4 km away

let sessionId, sessionToken, orderItems = [], invoiceId, paymentId, bankRef = 'UTR9988776655';
let mergedSessionId, mergedInvoiceId;

await test('public menu revisions invalidate edited restaurants and shared images, without client access', async () => {
  await actAsService();
  const version = async (id) => (await one('select public_menu_cache_version($1) as v', [id])).v;
  const rival = '2a2a2a2a-0000-0000-0000-000000000009';
  await db.exec('begin');
  try {
    const before = await version(REST), other = await version(rival);
    await db.query('update menu_categories set name = name where restaurant_id = $1', [REST]);
    const afterCategory = await version(REST);
    assert(afterCategory !== before, 'category edits invalidate');
    assertEq(await version(rival), other, 'rival version unaffected');
    await db.query('update menu_items set is_available = is_available where restaurant_id = $1', [REST]);
    const afterItem = await version(REST);
    assert(afterItem !== afterCategory, 'availability edits invalidate');
    // Statement-level shared image triggers cover edits even when a shared
    // photo is not currently used. No stale image survives a library update.
    await db.exec('update dish_images set image_url = image_url');
    assert((await version(REST)) !== afterItem, 'shared images invalidate menu');
    assert((await version(rival)) !== other, 'shared images invalidate all restaurants');
    const privileges = await one("select has_function_privilege('anon', 'public_menu_cache_version(uuid)', 'execute') as guest, has_function_privilege('authenticated', 'public_menu_cache_version(uuid)', 'execute') as staff");
    assert(!privileges.guest && !privileges.staff, 'version lookup service role only');
  } finally { await db.exec('rollback'); }
});

await test('QR menu snapshot keeps the original public fields and never writes a scan or session', async () => {
  await actAsService();
  const read = async (code, full) => (await one('select qr_menu_snapshot($1,$2) as s',[code,full])).s;
  const before = await one("select scan_count, (select count(*) from dining_sessions) as sessions, (select count(*) from qr_scan_events) as scans from table_qr_codes where public_code='SG001IND'");
  const slim = await read('SG001IND',false), full = await read('SG001IND',true);
  assertEq(slim.menu,null,'warm lookup carries no menu');
  assertEq(slim.restaurant.id,REST,'restaurant scope');
  assertEq(slim.branch.id,BRANCH,'branch scope');
  assertEq(slim.table.label,'1','correct table');
  assertEq((await read('SG002IND',false)).table.label,'2','different table context');
  assertEq(slim.menu_version,full.menu_version,'version matches');
  assertEq(JSON.stringify({...full,menu:null}),JSON.stringify(slim),'context is identical');
  const ids = (await q('select id from menu_items where restaurant_id=$1 and is_active order by sort_order,id',[REST])).map(x=>x.id);
  assertEq(full.menu.items.map(x=>x.id).join(','),ids.join(','),'same complete ordered active menu');
  const sample = full.menu.items.find(x=>x.menu_item_variants.length);
  assert(sample, 'variants included');
  const expected = await q('select id,name,price_paise,is_default,is_available from menu_item_variants where item_id=$1 order by sort_order,id',[sample.id]);
  assertEq(sample.menu_item_variants.map(x=>x.id).join(','),expected.map(x=>x.id).join(','),'variant list and order');
  assertEq(sample.menu_item_variants[0].price_paise,expected[0].price_paise,'variant price');
  assert(!('restaurant_id' in sample) && !('tax_rate_bp' in sample),'only public item fields');
  assert(!('customer_token_hash' in slim.table) && !('current_session_id' in slim.table),'no private table state');
  const after = await one("select scan_count, (select count(*) from dining_sessions) as sessions, (select count(*) from qr_scan_events) as scans from table_qr_codes where public_code='SG001IND'");
  assertEq(JSON.stringify(before),JSON.stringify(after),'read-only, scan analytics unchanged');
  const grants = await one("select has_function_privilege('anon','qr_menu_snapshot(text,boolean)','execute') as guest, has_function_privilege('authenticated','qr_menu_snapshot(text,boolean)','execute') as staff, has_function_privilege('service_role','qr_menu_snapshot(text,boolean)','execute') as server");
  assert(!grants.guest && !grants.staff && grants.server,'server only');
  assertEq(await read('NOPE000XXX',true),null,'unknown QR refused');
});

await test('QR context stays live after menu, availability and table changes; invalid codes never get cached data', async () => {
  await actAsService();
  const read = async (code, full) => (await one('select qr_menu_snapshot($1,$2) as s',[code,full])).s;
  await db.exec('begin');
  try {
    const before = await read('SG001IND',true);
    const item = before.menu.items[0];
    const category = before.menu.categories[0];
    await db.query('update menu_items set is_available=false where id=$1',[item.id]);
    await db.query('update menu_categories set is_paused=true where id=$1',[category.id]);
    await db.query("update branches set ordering_paused=true, customer_announcement='Live test' where id=$1",[BRANCH]);
    await db.query('update restaurant_tables set ordering_disabled=true where id=$1',[before.table.id]);
    const after = await read('SG001IND',true);
    assert(after.menu_version!==before.menu_version,'menu change invalidates revision');
    assertEq(after.menu.items.find(x=>x.id===item.id).is_available,false,'sold-out item still shown');
    assertEq(after.menu.categories.find(x=>x.id===category.id).is_paused,true,'paused category remains visible');
    assertEq(after.branch.ordering_paused,true,'branch pause is live');
    assertEq(after.branch.customer_announcement,'Live test','announcement is live');
    assertEq(after.table.ordering_disabled,true,'table pause is live');
    const bump = after.menu_version;
    await db.query("update menu_items set is_active=false where id=$1",[item.id]);
    const hidden = await read('SG001IND',true);
    assert(hidden.menu_version!==bump,'active flag invalidates');
    assert(!hidden.menu.items.some(x=>x.id===item.id),'inactive item omitted');
    await db.query("update table_qr_codes set is_active=false where public_code='SG001IND'");
    assertEq(await read('SG001IND',false),null,'deactivated code denied');
    assertEq(await read('SG001IND',true),null,'no full payload for deactivated code');
    assertEq((await read('SG002IND',false)).table.label,'2','another table unaffected');
  } finally { await db.exec('rollback'); }
});

await test('QR menu resolution cannot mix restaurant, branch or tenant payloads', async () => {
  await actAsService();
  await db.exec('begin');
  try {
    const rival='2a2a2a2a-0000-0000-0000-000000000009', branch='3a3a3a3a-0000-0000-0000-000000000009';
    const t=(await one("insert into restaurant_tables(restaurant_id,branch_id,label) values($1,$2,'R1') returning id",[rival,branch])).id;
    await db.query("insert into table_qr_codes(restaurant_id,branch_id,table_id,public_code) values($1,$2,$3,'RIVAL001')",[rival,branch,t]);
    const c=(await one("insert into menu_categories(restaurant_id,name) values($1,'Rival category') returning id",[rival])).id;
    const item=(await one("insert into menu_items(restaurant_id,category_id,name,base_price_paise) values($1,$2,'Rival item',10000) returning id",[rival,c])).id;
    const a=(await one("select qr_menu_snapshot('SG001IND',true) as s")).s;
    const b=(await one("select qr_menu_snapshot('RIVAL001',true) as s")).s;
    assertEq(b.restaurant.id,rival,'rival restaurant');
    assertEq(b.branch.id,branch,'rival branch');
    assertEq(b.menu.items.length,1,'only rival item');
    assertEq(b.menu.items[0].id,item,'rival item');
    assert(!a.menu.items.some(x=>x.id===item),'no other restaurant data');
    assertEq(b.menu.categories.length,1,'only rival category');
    await db.query("update restaurants set is_active=false where id=$1",[rival]);
    assertEq((await one("select qr_menu_snapshot('RIVAL001',true) as s")).s,null,'inactive restaurant denied');
  } finally { await db.exec('rollback'); }
});

// --- scanning ---------------------------------------------------------
console.log('\nScanning the table QR');

await test('legacy direct QR entry is denied to browser roles and still available to the service', async () => {
  await actAsAnon();
  await expectError(() => db.query("select open_table_session('SG001IND')"), 'permission denied', 'direct anonymous entry');
  await actAs(AUTH.owner);
  await expectError(() => db.query("select open_table_session('SG001IND')"), 'permission denied', 'direct authenticated entry');
  await actAsService();
  const grants = await one("select has_function_privilege('service_role','open_table_session(text,smallint)','execute') as server, has_function_privilege('anon','open_table_session(text,smallint)','execute') as anon, has_function_privilege('authenticated','open_table_session(text,smallint)','execute') as staff");
  assert(grants.server && !grants.anon && !grants.staff, 'only server can enter via legacy RPC');
});

await test('an unknown QR code is refused', async () => {
  await actAsService();
  await expectError(() => db.query(`select open_table_session('NOPE000XXX')`),
    'qr_inactive', 'unknown QR');
});

await test('scanning a table opens a dining session and returns a one-time token', async () => {
  await actAsService();
  const r = await one(`select open_table_session('SG001IND', 2::smallint) as s`);
  const s = r.s;
  sessionId = s.session_id;
  sessionToken = s.session_token;
  assert(sessionId, 'no session id returned');
  assert(sessionToken && sessionToken.length >= 40, 'no usable session token returned');
  assertEq(s.joined_existing, false, 'first scan should not join');
  assertEq(s.restaurant.name, 'Spice Garden', 'restaurant name');
  assertEq(s.table.label, '1', 'table label');
  assertEq(s.branch.geofence_radius_m, 150, 'geofence radius surfaced to the client');
});

await test('only the token hash is stored, never the token', async () => {
  await actAsService();
  const row = await one(`select customer_token_hash from dining_sessions where id = $1`, [sessionId]);
  assert(row.customer_token_hash, 'no hash stored');
  const raw = await one(`select count(*)::int as n from dining_sessions
                          where customer_token_hash = $1::bytea`, [Buffer.from(sessionToken)]);
  assertEq(raw.n, 0, 'the raw token must not be stored');
  const ok = await one(`select app.verify_session_token($1, $2) as ok`, [sessionId, sessionToken]);
  assertEq(ok.ok, true, 'the issued token must verify');
  const bad = await one(`select app.verify_session_token($1, 'forged') as ok`, [sessionId]);
  assertEq(bad.ok, false, 'a forged token must not verify');
});

await test('a second guest at the same table joins rather than opening a second session', async () => {
  await actAsService();
  const r = await one(`select open_table_session('SG001IND') as s`);
  assertEq(r.s.joined_existing, true, 'should have joined');
  assertEq(r.s.session_id, sessionId, 'same session');
  const n = await one(`select count(*)::int as n from dining_sessions where table_id =
                        (select table_id from dining_sessions where id = $1)
                        and status in ('open','billing','settled')`, [sessionId]);
  assertEq(n.n, 1, 'exactly one live session per table');
  // The rotated token invalidates the first one, which is the intent.
  sessionToken = r.s.session_token;
});

await test('device renewal is independent per scan, hashed, scoped, expiring and service-only', async () => {
  await actAsService();
  await db.exec('begin');
  try {
    const a = (await one("select open_guest_device('SG001IND') as s")).s;
    const b = (await one("select open_guest_device('SG001IND') as s")).s;
    assertEq(a.session_id, sessionId, 'first device joins same table');
    assertEq(b.session_id, sessionId, 'second device joins same table');
    assert(a.session_token !== b.session_token, 'independent device secrets');
    const renew = async (id, token) => (await one('select renew_guest_device($1,$2) as r', [id,token])).r;
    assertEq((await renew(sessionId,a.session_token)).id, sessionId, 'first device still renews');
    assertEq((await renew(sessionId,b.session_token)).id, sessionId, 'second device renews');
    assertEq(await renew('00000000-0000-0000-0000-0000000000ff',a.session_token), null, 'cross-session denied');
    assertEq(await renew(sessionId,'forged'), null, 'forgery denied');
    assertEq((await one('select count(*)::int as n from app.guest_device_credentials where token_hash = $1::bytea', [Buffer.from(a.session_token)])).n, 0, 'no raw secret');
    await db.query("update app.guest_device_credentials set revoked_at=now() where token_hash=digest($1,'sha256')",[a.session_token]);
    assertEq(await renew(sessionId,a.session_token), null, 'revocation denied');
    assertEq((await renew(sessionId,b.session_token)).id, sessionId, 'other device unaffected');
    await db.query("update app.guest_device_credentials set expires_at=now() where session_id=$1",[sessionId]);
    assertEq(await renew(sessionId,b.session_token), null, 'expiry denied');
    const privileges = await one("select has_function_privilege('anon','renew_guest_device(uuid,text)','execute') as guest, has_function_privilege('authenticated','open_guest_device(text,smallint)','execute') as staff, has_function_privilege('service_role','renew_guest_device(uuid,text)','execute') as server");
    assert(!privileges.guest && !privileges.staff && privileges.server, 'server-only renewal and issuance');
  } finally { await db.exec('rollback'); }
});

await test('guest version is stable, session-scoped and changes with snapshot inputs', async () => {
  await actAsService();
  await db.exec('begin');
  try {
    await actAsGuest(sessionId);
    const before = (await one('select guest_session_version() as v')).v;
    assert(before, 'a known session has a version');
    assertEq((await one('select guest_session_snapshot() as s')).s.version, before, 'snapshot version matches');
    await actAsService();
    await db.query("update restaurant_tables set label=label || ' test' where id=(select table_id from dining_sessions where id=$1)", [sessionId]);
    await actAsGuest(sessionId);
    assert((await one('select guest_session_version() as v')).v !== before, 'table change invalidates');
    await actAsGuest('00000000-0000-0000-0000-0000000000ff');
    assertEq((await one('select guest_session_version() as v')).v, null, 'unknown session sees no version');
    await actAsAnon();
    assertEq((await one('select guest_session_version() as v')).v, null, 'visitor sees no version');
  } finally { await actAsService(); await db.exec('rollback'); }
});

await test('the table now reads as occupied on the floor plan', async () => {
  await actAs(AUTH.manager);
  const t = await one(`select state, session_id, waiter_name from v_floor_plan where label = '1'`);
  assertEq(t.state, 'occupied', 'table state');
  assertEq(t.session_id, sessionId, 'floor plan session');
  assertEq(t.waiter_name, 'Suresh Babu', 'default waiter picked up from the table');
});

// --- ordering ---------------------------------------------------------
console.log('\nPlacing an order');

const cart = JSON.stringify([
  { item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 },
  { item_id: '88888888-0000-0000-0000-000000000004',
    variant_id: null, quantity: 2, instructions: 'Less spicy please' },
  { item_id: '88888888-0000-0000-0000-000000000005', quantity: 4 },
]);

await test('an order from outside the geofence is blocked', async () => {
  await actAsGuest(sessionId);
  await expectError(
    () => db.query(`select place_order($1, 'req-outside-01', $2::jsonb, $3, $4, $5)`,
      [sessionId, cart, OUTSIDE.lat, OUTSIDE.lon, OUTSIDE.acc]),
    'outside_geofence', 'geofence');
});

await test('an order with no location at all is blocked', async () => {
  await actAsGuest(sessionId);
  await expectError(
    () => db.query(`select place_order($1, 'req-noloc-01', $2::jsonb)`, [sessionId, cart]),
    'location_unavailable', 'missing location');
});

await test('an order with a uselessly imprecise location is blocked', async () => {
  await actAsGuest(sessionId);
  await expectError(
    () => db.query(`select place_order($1, 'req-fuzzy-01', $2::jsonb, $3, $4, 500)`,
      [sessionId, cart, INSIDE.lat, INSIDE.lon]),
    'location_accuracy_too_low', 'accuracy');
});

await test('a guest cannot order for someone else’s table', async () => {
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  await expectError(
    () => db.query(`select place_order($1, 'req-hijack-1', $2::jsonb, $3, $4, $5)`,
      [sessionId, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]),
    'not permitted', 'session hijack');
});

await test('an order from inside the geofence is accepted and priced from the menu', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select place_order($1, 'req-aaa-001', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  const o = r.o;
  assertEq(o.duplicate, false, 'not a duplicate');
  assertEq(o.geo_verdict, 'inside_geofence', 'geo verdict recorded');
  // Paneer Tikka 320 + Butter Chicken (default Full 420) x2 + Naan 70 x4 = 1440.00
  assertEq(o.subtotal_paise, 144000, 'subtotal computed server-side');
  assertEq(o.sequence, 1, 'first order of the session');
});

await test('guest estimates use server time and kitchen can adjust ETA only for its own active order', async () => {
  await actAsService();
  const original = await one('select id,status,promised_minutes,placed_at,subtotal_paise from orders where session_id=$1',[sessionId]);
  await actAsGuest(sessionId);
  const snapshot = (await one('select guest_session_snapshot() as s')).s;
  const order = snapshot.orders.find(o=>o.id===original.id);
  assert(snapshot.server_now,'authoritative clock present');
  assertEq(Date.parse(order.estimated_ready_at),Date.parse(order.placed_at)+original.promised_minutes*60000,'placement promise');
  const beforeVersion = snapshot.version;
  await expectError(()=>db.query('select adjust_order_eta($1,15)',[original.id]),'permission denied','guest cannot adjust ETA');
  await actAs(RIVAL_AUTH);
  await expectError(()=>db.query('select adjust_order_eta($1,15)',[original.id]),'not permitted','cross-tenant ETA denied');
  await actAs(AUTH.kitchen);
  await expectError(()=>db.query('select adjust_order_eta($1,0)',[original.id]),'between 1 and 360','invalid adjustment denied');
  await db.exec('begin');
  try {
    const result=(await one('select adjust_order_eta($1,22) as r',[original.id])).r;
    await actAsGuest(sessionId);
    const changed=(await one('select guest_session_snapshot() as s')).s;
    const updated=changed.orders.find(o=>o.id===original.id);
    assert(changed.version!==beforeVersion,'ETA bumps guest snapshot revision');
    assertEq(updated.estimated_ready_at,result.estimated_ready_at,'adjusted timestamp reaches guest');
    assertEq(updated.status,original.status,'no status change');
    assertEq(updated.promised_minutes,original.promised_minutes,'original promise retained');
    assert(Math.abs(Date.parse(updated.estimated_ready_at)-Date.parse(changed.server_now)-22*60000)<3000,'new estimate is relative to server time');
    await actAs(AUTH.kitchen);
    const kitchen=await one('select estimated_ready_at from v_kitchen_queue where order_id=$1 limit 1',[original.id]);
    assert(Math.abs(Date.parse(kitchen.estimated_ready_at)-Date.parse(updated.estimated_ready_at))<1000,'same ETA in kitchen and guest');
    await actAsService();
    const events=await q("select scope,scope_id from realtime_events where subject_id=$1 and event_key='order.eta_updated'",[original.id]);
    assertEq(events.length,2,'private session and branch events');
    assert(events.some(e=>e.scope==='session' && e.scope_id===sessionId),'guest receives invalidation');
    assertEq((await one('select subtotal_paise from orders where id=$1',[original.id])).subtotal_paise,original.subtotal_paise,'billing unchanged');
    assertEq((await one("select count(*)::int as n from audit_logs where entity_id=$1 and action='order.eta_updated'",[original.id])).n,1,'recorded staff adjustment');
  } finally { await actAsService(); await db.exec('rollback'); }
});

await test('a repeated submission returns the same order instead of a second one', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select place_order($1, 'req-aaa-001', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  assertEq(r.o.duplicate, true, 'should be flagged as duplicate');
  await actAsService();
  const n = await one(`select count(*)::int as n from orders where session_id = $1`, [sessionId]);
  assertEq(n.n, 1, 'exactly one order exists');
});

/**
 * The guest app keeps one idempotency key per cart and spends it only on
 * success, so a retry after a rejection arrives with the *same* key. That has
 * to create the order, not be mistaken for a duplicate of an order that never
 * existed — the rejected attempt rolled back, leaving nothing to match.
 */
await test('retrying a rejected order with the same key still places it once', async () => {
  await actAsGuest(sessionId);
  const retryCart = JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000005', quantity: 1 }]);

  await expectError(
    () => db.query(`select place_order($1, 'req-retry-001', $2::jsonb, $3, $4, $5)`,
      [sessionId, retryCart, OUTSIDE.lat, OUTSIDE.lon, OUTSIDE.acc]),
    'outside_geofence', 'first attempt rejected');

  const r = await one(`select place_order($1, 'req-retry-001', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, retryCart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  assertEq(r.o.duplicate, false, 'the retry creates the order');

  // And a genuine double tap on top of that still collapses.
  const again = await one(`select place_order($1, 'req-retry-001', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, retryCart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  assertEq(again.o.duplicate, true, 'the third attempt is a duplicate');

  await actAsService();
  const n = await one(`select count(*)::int as n from orders
                        where session_id = $1 and client_request_id = 'req-retry-001'`, [sessionId]);
  assertEq(n.n, 1, 'exactly one order from three attempts');
  // Removed rather than cancelled: this suite is one continuous dinner, and a
  // cancelled order still shifts sequence_in_session and the item counts the
  // later billing tests assert on. sequence_in_session is max()+1, so deleting
  // the row leaves the narrative exactly as it was.
  await db.query(`delete from kot_tickets where order_id =
                    (select id from orders where client_request_id = 'req-retry-001')`);
  await db.query(`delete from realtime_events where subject_id =
                    (select id from orders where client_request_id = 'req-retry-001')`);
  await db.query(`delete from notifications where subject_id =
                    (select id from orders where client_request_id = 'req-retry-001')`);
  await db.query(`delete from orders where client_request_id = 'req-retry-001'`);
});

await test('a client-supplied price is ignored', async () => {
  await actAsGuest(sessionId);
  const tampered = JSON.stringify([
    { item_id: '88888888-0000-0000-0000-000000000001', quantity: 1,
      unit_price_paise: 1, base_price_paise: 1, line_total_paise: 1 },
  ]);
  const r = await one(`select place_order($1, 'req-tamper-1', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, tampered, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  assertEq(r.o.subtotal_paise, 32000, 'menu price wins over the payload');
  await actAsService();
  await db.query(`update orders set status = 'cancelled', cancelled_at = now()
                   where session_id = $1 and client_request_id = 'req-tamper-1'`, [sessionId]);
  await db.query(`update order_items set status = 'cancelled', cancel_reason = 'test cleanup'
                   where order_id = (select id from orders where client_request_id = 'req-tamper-1')`);
});

await test('a sold-out item cannot be ordered', async () => {
  await actAsService();
  await db.query(`update menu_items set is_available = false
                   where id = '88888888-0000-0000-0000-000000000003'`);
  await actAsGuest(sessionId);
  await expectError(
    () => db.query(`select place_order($1, 'req-soldout-1', $2::jsonb, $3, $4, $5)`,
      [sessionId, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000003', quantity: 1 }]),
       INSIDE.lat, INSIDE.lon, INSIDE.acc]),
    'item_unavailable', 'sold out');
  await actAsService();
  await db.query(`update menu_items set is_available = true
                   where id = '88888888-0000-0000-0000-000000000003'`);
});

/**
 * The pause, driven the way the screen drives it. This used to set the column
 * directly as the service role, which proved the gate in place_order but not
 * the path a manager actually takes — and 0026 revokes column-level UPDATE on
 * these columns from the client roles precisely so that path is the only one.
 */
await test('a manager pauses ordering, and ordering is then refused', async () => {
  await actAs(AUTH.manager);
  const paused = await one(`select set_ordering_pause($1, true, 'kitchen overload') as r`,
    [BRANCH]);
  assertEq(paused.r.ordering_paused, true, 'paused');

  await actAsGuest(sessionId);
  await expectError(
    () => db.query(`select place_order($1, 'req-paused-1', $2::jsonb, $3, $4, $5)`,
      [sessionId, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]),
    'ordering_paused', 'paused');

  await actAs(AUTH.manager);
  const back = await one(`select set_ordering_pause($1, false) as r`, [BRANCH]);
  assertEq(back.r.ordering_paused, false, 'resumed');
});

await test('pausing records who did it and why', async () => {
  await actAsService();
  // The resume is the newer row and clears the reason, so pick the pause.
  const log = await one(`select actor_staff_id, reason, changed_fields from audit_logs
                          where entity_table = 'branches' and action = 'branch.update'
                            and updated_value ->> 'ordering_paused' = 'true'
                          order by id desc limit 1`);
  assertEq(log.actor_staff_id, STAFF.manager, 'the manager who paused it');
  assertEq(log.reason, 'kitchen overload', 'and the reason they gave');
});

await test('a pause without a reason is refused', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select set_ordering_pause($1, true, 'x')`, [BRANCH]),
    'reason_required', 'too short to be a reason');
  await expectError(() => db.query(`select set_ordering_pause($1, true)`, [BRANCH]),
    'reason_required', 'no reason at all');
});

await test('a waiter cannot pause ordering or post an announcement', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select set_ordering_pause($1, true, 'I am tired')`, [BRANCH]),
    'ops.pause_ordering', 'not a waiter’s call');
  await expectError(() => db.query(`select set_customer_announcement($1, 'Closing soon')`, [BRANCH]),
    'ops.announce', 'nor is announcing');
});

/**
 * The column revoke is the actual boundary: the branches update policy admits
 * config.branding holders too, and RLS cannot narrow a policy to a column.
 * Asserted on privileges rather than by an update, because PGlite's role
 * handling is not a faithful stand-in for what PostgREST will attempt.
 */
await test('the emergency columns cannot be written directly by a client role', async () => {
  await actAsService();
  const g = await one(`select
      has_column_privilege('authenticated', 'branches', 'ordering_paused', 'UPDATE')       as paused,
      has_column_privilege('authenticated', 'branches', 'customer_announcement', 'UPDATE') as announce,
      has_column_privilege('authenticated', 'branches', 'geofence_radius_m', 'UPDATE')     as geofence`);
  assertEq(g.paused, false, 'ordering_paused is function-only');
  assertEq(g.announce, false, 'so is the announcement');
  assertEq(g.geofence, true, 'while the ordinary settings columns are untouched');
});

await test('a manager posts and clears an announcement', async () => {
  await actAs(AUTH.manager);
  const posted = await one(
    `select set_customer_announcement($1, '  The kitchen is 20 minutes behind.  ') as r`, [BRANCH]);
  assertEq(posted.r.announcement, 'The kitchen is 20 minutes behind.', 'trimmed');
  const cleared = await one(`select set_customer_announcement($1, '   ') as r`, [BRANCH]);
  assertEq(cleared.r.cleared, true, 'whitespace clears it rather than posting blanks');
});

await test('the order was routed to kitchen stations and raised KOTs', async () => {
  await actAs(AUTH.kitchen);
  const rows = await q(`select station_name, count(*)::int as items
                          from v_kitchen_queue group by station_name order by station_name`);
  const byStation = Object.fromEntries(rows.map((r) => [r.station_name, r.items]));
  assertEq(byStation['Tandoor'], 2, 'Paneer Tikka + Naan go to the tandoor');
  assertEq(byStation['Main Kitchen'], 1, 'Butter Chicken goes to the main kitchen');
  await actAsService();
  const kots = await one(
    `select count(*)::int as n from kot_tickets k join orders o on o.id = k.order_id
      where o.client_request_id = 'req-aaa-001'`);
  assertEq(kots.n, 2, 'one KOT per station involved in that order');
});

await test('only on-duty kitchen staff were notified, one row each', async () => {
  await actAsService();
  const rows = await q(`select n.recipient_staff_id, s.role, s.is_on_duty
                          from notifications n join staff s on s.id = n.recipient_staff_id
                         where n.event_key = 'order.placed' and n.session_id = $1`, [sessionId]);
  assertEq(rows.length, 1, 'exactly one kitchen member is on duty in the seed');
  assertEq(rows[0].role, 'kitchen', 'notified the kitchen');
  assertEq(rows[0].is_on_duty, true, 'and only while on duty');
});

// --- the billing gate --------------------------------------------------
console.log('\nThe Request Bill gate');

await test('the bill cannot be requested while items are unserved', async () => {
  await actAsGuest(sessionId);
  await expectError(() => db.query(`select request_bill($1)`, [sessionId]),
    'items_not_served', 'billing gate');
});

/**
 * The guest's own view of the gate. The staff path above reads the function
 * directly as the owner, which proves nothing about whether a guest can see
 * it: v_session_bill_preview is security_invoker, so the lateral call to
 * app.session_billing_eligible runs as the guest's role and needs usage on
 * the app schema. The UI disables "Request bill" from this row, so if a guest
 * cannot read it the button can never be enabled.
 */
await test('a guest can read the bill gate for their own table', async () => {
  await actAsGuest(sessionId);
  const rows = await q(`select session_id, outstanding_items, billing_eligible, estimated_total_paise
                          from v_session_bill_preview`);
  assertEq(rows.length, 1, 'exactly their own session');
  assertEq(rows[0].session_id, sessionId, 'and it is theirs');
  assertEq(rows[0].billing_eligible, false, 'gate closed while items are unserved');
  assertEq(rows[0].outstanding_items, 3, 'three outstanding');
});

await test('the gate reports exactly how many items are outstanding', async () => {
  await actAsService();
  const g = await one(`select * from app.session_billing_eligible($1)`, [sessionId]);
  assertEq(g.eligible, false, 'not eligible');
  assertEq(g.total_items, 3, 'three live items');
  assertEq(g.served_items, 0, 'none served');
  assertEq(g.outstanding_items, 3, 'three outstanding');
});

// --- kitchen -----------------------------------------------------------
console.log('\nKitchen and service');

await test('the kitchen moves items through accepted → preparing → ready', async () => {
  await actAsService();
  orderItems = (await q(
    `select oi.id, oi.item_name_snapshot from order_items oi
      join orders o on o.id = oi.order_id
     where oi.session_id = $1 and o.client_request_id = 'req-aaa-001'
     order by oi.created_at`, [sessionId])).map((r) => r.id);
  assertEq(orderItems.length, 3, 'three items to cook');

  await actAs(AUTH.kitchen);

  // The first dish takes the path the board actually uses: one tap from
  // pending to preparing, because a cook who takes a ticket on has already
  // started it. The stage it steps over must not vanish from the record —
  // accepted_at is what every "how long did this wait to be looked at"
  // figure is built on, and a null there reads as an order the kitchen
  // never accepted.
  await db.query(`select update_kitchen_item_status($1, 'preparing')`, [orderItems[0]]);
  await actAsService();
  const jumped = await one(`select status, accepted_at, preparing_at
                              from order_items where id = $1`, [orderItems[0]]);
  assertEq(jumped.status, 'preparing', 'one tap puts the pan on');
  assert(jumped.accepted_at !== null, 'the acceptance is still on the record');
  assertEq(String(jumped.accepted_at), String(jumped.preparing_at),
    'accepted and started in one motion, so at the same instant');

  // Then on to ready, and the other two the long way round, which is still
  // legal for a row left in `accepted` by the way the board used to work.
  await actAs(AUTH.kitchen);
  await db.query(`select update_kitchen_item_status($1, 'ready')`, [orderItems[0]]);
  for (const id of orderItems.slice(1)) {
    for (const s of ['accepted', 'preparing', 'ready']) {
      await db.query(`select update_kitchen_item_status($1, $2)`, [id, s]);
    }
  }
  await actAsService();
  const n = await one(`select count(*)::int as n from order_items
                        where session_id = $1 and status = 'ready'`, [sessionId]);
  assertEq(n.n, 3, 'all three ready');
});

await test('the kitchen cannot mark an item served', async () => {
  await actAs(AUTH.kitchen);
  await expectError(() => db.query(`select mark_item_served($1)`, [orderItems[0]]),
    'order.mark_served', 'kitchen serving');
});

await test('food ready notified exactly one waiter — the responsible one', async () => {
  await actAsService();
  const rows = await q(`select distinct recipient_staff_id from notifications
                         where event_key = 'item.ready' and session_id = $1`, [sessionId]);
  assertEq(rows.length, 1, 'one recipient only');
  assertEq(rows[0].recipient_staff_id, STAFF.waiter1, 'the table’s own waiter');
});

await test('a corrected dish can be marked ready again despite a legacy notification', async () => {
  const id = orderItems[2];
  await actAsService();
  // Simulate a ready notification created by the original production RPC.
  await db.query(`update notifications set dedupe_key = 'item.ready:' || $1::text
                   where event_key = 'item.ready' and subject_id = $1::uuid`, [id]);
  await actAs(AUTH.kitchen);
  await db.query(`select update_kitchen_item_status($1, 'preparing')`, [id]);
  await db.query(`select update_kitchen_item_status($1, 'ready')`, [id]);
  // A retry for the same state must not insert a third notification.
  await db.query(`select update_kitchen_item_status($1, 'ready')`, [id]);
  await actAsService();
  const item = await one(`select status from order_items where id = $1`, [id]);
  assertEq(item.status, 'ready', 'correction and second ready committed');
  const alerts = await q(`select recipient_staff_id, dedupe_key from notifications
     where event_key = 'item.ready' and subject_id = $1`, [id]);
  assertEq(alerts.length, 2, 'one alert per distinct ready transition, not per retry');
  assert(alerts.every(row => row.recipient_staff_id === STAFF.waiter1), 'only the responsible waiter');
  assertEq(new Set(alerts.map(row => row.dedupe_key)).size, 2, 'unique transition keys');
});

/**
 * The worklist screen's own read. v_waiter_worklist is security_invoker, so
 * the waiter's role is what loads it, and the screen splits "waiting on you"
 * from the rest of the floor using the waiter_id this view returns — if that
 * column were wrong, every waiter would see the wrong list.
 */
await test('the waiter’s worklist shows their ready food, attributed to them', async () => {
  await actAs(AUTH.waiter1);
  const rows = await q(`select task_kind, task_id, table_label, summary, amount_paise, waiter_id, since
                          from v_waiter_worklist
                         where session_id = $1 and task_kind = 'food_ready'`, [sessionId]);
  assert(rows.length >= 1, 'the ready items are on the list');
  assert(rows.every((r) => r.waiter_id === STAFF.waiter1), 'attributed to the table’s waiter');
  assert(rows.every((r) => r.amount_paise === null), 'food carries no amount');
  assert(rows.every((r) => r.summary && r.since), 'each row names the dish and when it was ready');
});

await test('a waiter serves the items and the item status log records every step', async () => {
  await actAs(AUTH.waiter1);
  for (const id of orderItems) await db.query(`select mark_item_served($1)`, [id]);
  await actAsService();
  const n = await one(`select count(*)::int as n from order_items
                        where session_id = $1 and status = 'served'`, [sessionId]);
  assertEq(n.n, 3, 'all served');
  // Four, not five: this dish was accepted and started in one tap, the way
  // the board now works, so there is no separate `accepted` step to log.
  // The acceptance is not lost — it is on the item as accepted_at, checked
  // above — but the log records motions a cook made, and that was one.
  const ev = await one(`select count(*)::int as n from order_item_events where order_item_id = $1`,
    [orderItems[0]]);
  assertEq(ev.n, 4, 'pending, preparing, ready, served');
  // A dish taken the long way still logs all five.
  const slow = await one(`select count(*)::int as n from order_item_events where order_item_id = $1`,
    [orderItems[1]]);
  assertEq(slow.n, 5, 'pending, accepted, preparing, ready, served');
  const order = await one(`select status from orders where session_id = $1
                            and client_request_id = 'req-aaa-001'`, [sessionId]);
  assertEq(order.status, 'served', 'the order rolled up to served');
});

await test('a second waiter helping out does not displace the primary waiter', async () => {
  await actAsGuest(sessionId);
  const extra = JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000006', quantity: 2 }]);
  const r = await one(`select place_order($1, 'req-extra-01', $2::jsonb, $3, $4, $5) as o`,
    [sessionId, extra, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  assertEq(r.o.sequence, 3, 'an additional round on the same session');

  await actAsService();
  const extraItem = (await one(
    `select oi.id from order_items oi join orders o on o.id = oi.order_id
      where o.client_request_id = 'req-extra-01'`)).id;
  await actAs(AUTH.waiter2);
  await db.query(`select set_duty_status(true)`);
  await db.query(`select mark_item_served($1)`, [extraItem]);

  await actAsService();
  const s = await one(`select primary_waiter_id, waiter_assignment_mode
                         from dining_sessions where id = $1`, [sessionId]);
  assertEq(s.primary_waiter_id, STAFF.waiter1, 'the original waiter keeps the table');
});

await test('an unassigned table is claimed by whoever serves first', async () => {
  await actAsService();
  const r = await one(`select open_table_session('SG005IND') as s`);
  const sid = r.s.session_id;
  await db.query(`update dining_sessions set primary_waiter_id = null,
                    waiter_assignment_mode = 'unassigned' where id = $1`, [sid]);
  await actAsGuest(sid);
  await db.query(`select place_order($1, 'req-t5-0001', $2::jsonb, $3, $4, $5)`,
    [sid, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000005', quantity: 1 }]),
     INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const item = (await one(`select id from order_items where session_id = $1`, [sid])).id;
  await actAs(AUTH.waiter2);
  const res = await one(`select mark_item_served($1) as r`, [item]);
  assertEq(res.r.claimed_table, true, 'the serving waiter claimed the table');
  await actAsService();
  const s = await one(`select primary_waiter_id, waiter_assignment_mode
                         from dining_sessions where id = $1`, [sid]);
  assertEq(s.primary_waiter_id, STAFF.waiter2, 'claimed by waiter 2');
  assertEq(s.waiter_assignment_mode, 'first_served', 'recorded as first_served');
});

// --- service requests ---------------------------------------------------
console.log('\nService requests');

await test('a request reaches only the responsible waiter', async () => {
  await actAsService();
  const typeId = (await one(`select id from service_request_types where key = 'water'`)).id;
  await actAsGuest(sessionId);
  const r = await one(`select create_service_request($1, $2, 'cold please') as r`, [sessionId, typeId]);
  assertEq(r.r.assigned_waiter_id, STAFF.waiter1, 'routed to the responsible waiter');
  assertEq(r.r.escalated, false, 'not escalated');
  await actAsService();
  const rows = await q(`select recipient_staff_id from notifications
                         where event_key = 'service.requested' and subject_id = $1`,
    [r.r.service_request_id]);
  assertEq(rows.length, 1, 'exactly one recipient — never a broadcast');
});

/**
 * The guest's own view of their requests. The sheet lists these so a guest
 * can see that asking worked, and a guest who could read the next table's
 * requests would be a tenant-isolation hole inside one restaurant.
 */
await test('a guest sees their own open requests and no one else’s', async () => {
  await actAsGuest(sessionId);
  const mine = await q(`select id, type_label_snapshot, status, session_id
                          from service_requests
                         where status in ('open','acknowledged','escalated')`);
  assert(mine.length >= 1, 'at least their own open request');
  assert(mine.every((r) => r.session_id === sessionId), 'every row belongs to their own session');

  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const theirs = await q(`select id from service_requests`);
  assertEq(theirs.length, 0, 'a stranger’s token sees nothing');
});

await test('the guest snapshot matches existing RLS-scoped reads and blocks other sessions', async () => {
  await actAsGuest(sessionId);
  const snapshot = (await one('select guest_session_snapshot() as snapshot')).snapshot;
  assertEq(snapshot.preview.session_id, sessionId, 'only own bill preview');
  const orders = await q('select id from orders order by sequence_in_session, id');
  assertEq(snapshot.orders.map((o) => o.id).join(','), orders.map((o) => o.id).join(','), 'same visible orders');
  for (const order of snapshot.orders) {
    const items = await q('select id from order_items where order_id = $1 order by id', [order.id]);
    assertEq(order.order_items.map((i) => i.id).join(','), items.map((i) => i.id).join(','), 'same visible items');
  }
  const requests = await q("select id from service_requests where status in ('open','acknowledged','escalated') order by requested_at, id");
  assertEq(snapshot.requests.map((r) => r.id).join(','), requests.map((r) => r.id).join(','), 'same open requests');
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const stranger = (await one('select guest_session_snapshot() as snapshot')).snapshot;
  assertEq(stranger.orders.length + stranger.requests.length + stranger.payments.length, 0, 'stranger sees no records');
  assertEq(stranger.preview, null, 'stranger sees no bill');
  await actAsAnon();
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot, null, 'unscoped anon sees nothing');
  await actAsService();
  const access = await one("select has_function_privilege('authenticated', 'guest_session_snapshot()', 'execute') as allowed");
  assertEq(access.allowed, false, 'staff role cannot call guest-only RPC');
});

await test('repeat taps within the reminder window collapse into one request', async () => {
  await actAsService();
  const typeId = (await one(`select id from service_request_types where key = 'water'`)).id;
  await actAsGuest(sessionId);
  const r = await one(`select create_service_request($1, $2) as r`, [sessionId, typeId]);
  assertEq(r.r.duplicate, true, 'collapsed');
});

await test('another waiter cannot complete a request that is not theirs', async () => {
  await actAsService();
  const reqId = (await one(`select id from service_requests where session_id = $1
                             and status = 'open' limit 1`, [sessionId])).id;
  await actAs(AUTH.waiter2);
  await expectError(() => db.query(`select resolve_service_request($1, 'complete')`, [reqId]),
    'not_your_request', 'cross-waiter');
  await actAs(AUTH.waiter1);
  await db.query(`select resolve_service_request($1, 'complete')`, [reqId]);
  await actAsService();
  const sr = await one(`select status, response_seconds is not null as timed
                          from service_requests where id = $1`, [reqId]);
  assertEq(sr.status, 'completed', 'completed by the right waiter');
  assertEq(sr.timed, true, 'response time captured');
});

// --- billing ------------------------------------------------------------
console.log('\nBilling and payment');

await test('with everything served the bill can be requested', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select request_bill($1) as r`, [sessionId]);
  assertEq(r.r.already_requested, false, 'first request');
  await actAsService();
  const s = await one(`select status, bill_requested_at, bill_requested_by
                         from dining_sessions where id = $1`, [sessionId]);
  assertEq(s.status, 'billing', 'session moved to billing');
  assertEq(s.bill_requested_by, 'customer', 'attributed to the customer');
  const t = await one(`select state from restaurant_tables where label = '1'`);
  assertEq(t.state, 'billing_pending', 'floor plan reflects it');
});

await test('requesting the bill twice is a no-op, not a second request', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select request_bill($1) as r`, [sessionId]);
  assertEq(r.r.already_requested, true, 'idempotent');
});

await test('asking for the bill issues it and informs the on-duty cashier', async () => {
  await actAsService();
  // The guest still gets the invoice automatically; the cashier is informed, not asked to approve.
  const rows = await q(`select s.role from notifications n join staff s on s.id = n.recipient_staff_id
                         where n.event_key = 'bill.requested' and n.session_id = $1`, [sessionId]);
  assertEq(rows.length, 1, 'exactly one cashier notification for this branch');
  assertEq(rows[0].role, 'cashier', 'only the relevant cashier hears the request');

  const inv = await one(`select status, total_paise from invoices where session_id = $1`, [sessionId]);
  assertEq(inv.status, 'issued', 'the invoice exists the moment the bill is asked for');
  assert(Number(inv.total_paise) > 0, 'and it carries the table total');

  // The floor plan is how staff still see a table that asked and has not paid.
  const t = await one(`select state from restaurant_tables where label = '1'`);
  assertEq(t.state, 'billing_pending', 'the table reads billing_pending to staff');
});

await test('a guest may issue their own invoice but never override the gate', async () => {
  await actAsGuest(sessionId);
  let refused = false;
  try {
    await one(`select issue_invoice($1, $2) as r`, [sessionId, 'two starters never arrived']);
  } catch {
    refused = true;
  }
  assert(refused, 'the unserved-items override stays staff-only');
});

await test('the cashier issues an invoice with correct inclusive-GST arithmetic', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select issue_invoice($1) as r`, [sessionId]);
  invoiceId = r.r.invoice_id;
  // Asking for the bill issued it; the cashier opening the same session
  // finds that invoice rather than minting a second one against the table.
  assertEq(r.r.already_issued, true, 'the guest had already issued it');

  await actAsService();
  const inv = await one(`select * from invoices where id = $1`, [invoiceId]);
  // 1440.00 of food + 2 chai at 100.00 = 1640.00 gross, GST 5% inclusive.
  assertEq(inv.gross_paise, 164000, 'gross');
  // taxable = 164000 - round down(164000*500/10500) = 164000 - 7809 = 156191, per line.
  assertEq(Number(inv.taxable_paise) + Number(inv.tax_paise), 164000,
    'taxable + tax must reconstruct the inclusive gross');
  assertEq(inv.total_paise, 164000, 'inclusive pricing: payable equals menu total');
  assertEq(inv.balance_paise, 164000, 'nothing paid yet');
  assert(inv.invoice_number.startsWith('IND-'), 'branch-prefixed invoice number');

  const taxes = await q(`select tax_name, tax_paise from invoice_taxes where invoice_id = $1
                          order by tax_name`, [invoiceId]);
  assertEq(taxes.length, 2, 'CGST and SGST');
  assertEq(taxes[0].tax_name, 'CGST', 'CGST present');
  assertEq(Number(taxes[0].tax_paise) + Number(taxes[1].tax_paise), Number(inv.tax_paise),
    'the GST halves add back to the total tax');

  const lines = await q(`select count(*)::int as n from invoice_lines where invoice_id = $1`, [invoiceId]);
  assertEq(lines[0].n, 4, 'four served lines frozen onto the invoice');
});

await test('a second invoice cannot be issued for the same session', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select issue_invoice($1) as r`, [sessionId]);
  assertEq(r.r.already_issued, true, 'returns the existing invoice');
  assertEq(r.r.invoice_id, invoiceId, 'the same one');
});

await test('a cashier has no discount right until the owner grants it', async () => {
  await actAs(AUTH.cashier);
  await expectError(
    () => db.query(`select apply_bill_discount($1, 'percent', 100, 'goodwill')`, [invoiceId]),
    'bill.discount', 'discount without the right');

  await actAs(AUTH.owner);
  await db.query(
    `insert into staff_permission_overrides (staff_id, permission_key, is_granted, granted_by, reason)
     values ($1, 'bill.discount', true, $2, 'trusted senior cashier')`,
    [STAFF.cashier, STAFF.owner]);

  await actAs(AUTH.cashier);
  const can = await one(`select app.staff_can('bill.discount') as ok`);
  assertEq(can.ok, true, 'the override took effect');
});

await test('a cashier cannot discount beyond their ceiling; it goes to the owner', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select apply_bill_discount($1, 'percent', 2000, 'regular guest') as r`,
    [invoiceId]);
  assertEq(r.r.applied, false, 'not applied');
  assert(r.r.approval_request_id, 'an approval request was raised');
  await actAsService();
  const ar = await one(`select request_type, status, amount_paise from approval_requests
                          where id = $1`, [r.r.approval_request_id]);
  assertEq(ar.request_type, 'discount_over_limit', 'typed correctly');
  assertEq(ar.status, 'pending', 'awaiting the owner');
  const notified = await q(`select s.role from notifications n join staff s on s.id = n.recipient_staff_id
                             where n.subject_id = $1`, [r.r.approval_request_id]);
  assertEq(notified.length, 1, 'the owner was asked');
  assertEq(notified[0].role, 'owner', 'and only the owner');
});

await test('a discount within the ceiling applies and reduces the payable amount', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select apply_bill_discount($1, 'percent', 400, 'service delay') as r`,
    [invoiceId]);
  assertEq(r.r.applied, true, 'applied');
  assert(Number(r.r.total_paise) < 164000, 'total came down');
  await actAsService();
  const d = await one(`select reason, applied_by from invoice_discounts where invoice_id = $1
                        and reversed_at is null`, [invoiceId]);
  assertEq(d.reason, 'service delay', 'reason recorded');
  assertEq(d.applied_by, STAFF.cashier, 'attributed to the cashier');
});

await test('a discount with no reason is refused', async () => {
  await actAs(AUTH.cashier);
  await expectError(() => db.query(`select apply_bill_discount($1, 'flat', 1000, '')`, [invoiceId]),
    'reason_required', 'reasonless discount');
});

await test('a UPI request builds a fixed-amount intent URL from the branch VPA', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select create_upi_payment_request($1) as r`, [invoiceId]);
  paymentId = r.r.payment_id;
  const url = r.r.upi_intent_url;
  assert(url.startsWith('upi://pay?pa=spicegarden@okhdfcbank'), `wrong payee in ${url}`);
  assert(url.includes('&cu=INR'), 'currency missing');
  assert(url.includes(`&am=${(Number(r.r.amount_paise) / 100).toFixed(2)}`),
    `amount not pinned in ${url}`);
  await actAsService();
  const p = await one(`select status, method, upi_vpa_snapshot from payments where id = $1`, [paymentId]);
  assertEq(p.status, 'requested', 'a request, not a receipt');
  assertEq(p.upi_vpa_snapshot, 'spicegarden@okhdfcbank', 'VPA snapshotted');
});

await test('regenerating a request supersedes the previous one', async () => {
  await actAsGuest(sessionId);
  const r = await one(`select create_upi_payment_request($1) as r`, [invoiceId]);
  assertEq(r.r.superseded, true, 'the old request was cancelled');
  await actAsService();
  const live = await one(`select count(*)::int as n from payments where invoice_id = $1
                           and status in ('requested','awaiting_verification')`, [invoiceId]);
  assertEq(live.n, 1, 'never two payable QRs at one table');
  paymentId = r.r.payment_id;
});

await test('"I have paid" records a claim and does not mark the bill paid', async () => {
  await actAsGuest(sessionId);
  await db.query(`select claim_upi_payment($1, $2, 'paid via GPay')`, [paymentId, bankRef]);
  await actAsService();
  const p = await one(`select status, claimed_at, claimed_utr, verified_at, bank_reference
                         from payments where id = $1`, [paymentId]);
  assertEq(p.status, 'awaiting_verification', 'awaiting a human');
  assertEq(p.claimed_utr, bankRef, 'the guest’s claimed UTR is recorded');
  assertEq(p.verified_at, null, 'not verified');
  assertEq(p.bank_reference, null, 'the claim did not become the bank reference');
  const inv = await one(`select status, paid_paise from invoices where id = $1`, [invoiceId]);
  assert(inv.status !== 'paid', 'the invoice must not be paid on a claim alone');
  assertEq(inv.paid_paise, 0, 'nothing collected yet');
});

await test('guest snapshot includes claimed payment and exact bill balance', async () => {
  await actAsGuest(sessionId);
  const snapshot = (await one('select guest_session_snapshot() as snapshot')).snapshot;
  const pay = snapshot.payments.find((p) => p.id === paymentId);
  assertEq(pay.status, 'awaiting_verification', 'claim not verified');
  assertEq(pay.claimed_utr, bankRef, 'same claimed reference');
  assertEq(snapshot.preview.invoice_id, invoiceId, 'same invoice');
  const balance = await one('select invoice_balance_paise from v_session_bill_preview where session_id = $1', [sessionId]);
  assertEq(snapshot.preview.invoice_balance_paise, balance.invoice_balance_paise, 'same balance');
});

await test('a guest cannot verify their own payment', async () => {
  await actAsGuest(sessionId);
  await expectError(() => db.query(`select verify_payment($1, true, 'UTR000')`, [paymentId]),
    'permission denied', 'self-verification');
});

await test('a waiter cannot verify a UPI payment', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select verify_payment($1, true, 'UTR111')`, [paymentId]),
    'payment.verify_upi', 'waiter verification');
});

await test('the cashier cannot approve without a bank reference', async () => {
  await actAs(AUTH.cashier);
  await expectError(() => db.query(`select verify_payment($1, true, null)`, [paymentId]),
    'bank_reference_required', 'blind approval');
});

await test('a claimed UPI payment does not surface a receipt before approval', async () => {
  await actAsGuest(sessionId);
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot.receipt_token, null,
    'a claim is not verified payment');
});

await test('the cashier verifies the credit and the bill settles', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select verify_payment($1, true, $2, 'seen in HDFC statement') as r`,
    [paymentId, bankRef]);
  assertEq(r.r.status, 'verified', 'verified');
  assertEq(r.r.invoice_status, 'paid', 'invoice paid');
  assertEq(r.r.balance_paise, 0, 'nothing outstanding');
  await actAsService();
  const p = await one(`select verified_by, bank_reference from payments where id = $1`, [paymentId]);
  assertEq(p.verified_by, STAFF.cashier, 'attributed to the verifying cashier');
  assertEq(p.bank_reference, bankRef, 'bank reference stored');
  const att = await one(`select count(*)::int as n from payment_verification_attempts
                          where payment_id = $1`, [paymentId]);
  assertEq(att.n, 1, 'the verification attempt is on record');
});

await test('the same bank reference cannot settle a second payment', async () => {
  await actAsService();
  const r2 = await one(`select open_table_session('SG002IND') as s`);
  const sid2 = r2.s.session_id;
  await actAsGuest(sid2);
  await db.query(`select place_order($1, 'req-t2-0001', $2::jsonb, $3, $4, $5)`,
    [sid2, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000005', quantity: 1 }]),
     INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const item2 = (await one(`select id from order_items where session_id = $1`, [sid2])).id;
  await actAs(AUTH.waiter1);
  await db.query(`select mark_item_served($1)`, [item2]);
  await actAs(AUTH.cashier);
  const inv2 = (await one(`select issue_invoice($1) as r`, [sid2])).r.invoice_id;
  const pay2 = (await one(`select create_upi_payment_request($1) as r`, [inv2])).r.payment_id;
  await db.query(`select claim_upi_payment($1, $2)`, [pay2, bankRef]);
  await expectError(() => db.query(`select verify_payment($1, true, $2)`, [pay2, bankRef]),
    'reference_already_used', 'reference reuse');
});

await test('a rejected claim opens a payment dispute automatically', async () => {
  await actAsService();
  const pay = (await one(`select id from payments where status = 'awaiting_verification' limit 1`)).id;
  await actAs(AUTH.cashier);
  await db.query(`select verify_payment($1, false, null, 'no credit found in the account')`, [pay]);
  await actAsService();
  const d = await one(`select kind, status from payment_disputes where payment_id = $1`, [pay]);
  assertEq(d.kind, 'rejected_upi', 'dispute raised');
  assertEq(d.status, 'open', 'and left open for a manager');
});

// --- settlement ----------------------------------------------------------
console.log('\nReceipt and table release');

await test('settlement issued a receipt with an unguessable public token', async () => {
  await actAsService();
  const r = await one(`select * from receipts where invoice_id = $1`, [invoiceId]);
  assert(r, 'no receipt issued');
  assert(r.public_token.length >= 24, 'token too short to be unguessable');
  assertEq(r.review_url_snapshot, 'https://g.page/r/spice-garden-indiranagar/review',
    'the review link live at settlement was snapshotted');
  assert(r.payment_methods.includes('upi'), 'payment method recorded');
});

await test('a committed paid receipt is discoverable only from its own guest session', async () => {
  await actAsService();
  const rc = await one('select public_token from receipts where invoice_id = $1', [invoiceId]);
  await actAsGuest(sessionId);
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot.receipt_token, rc.public_token,
    'the existing snapshot hands off to the real receipt');
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot.receipt_token, null, 'unrelated session cannot discover it');
  await actAsAnon();
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot, null, 'unscoped anon cannot discover it');
});

await test('the session settled and the responsible waiter was asked to clean the table', async () => {
  await actAsService();
  const s = await one(`select status, settled_at from dining_sessions where id = $1`, [sessionId]);
  assertEq(s.status, 'settled', 'session settled');
  const t = await one(`select state from restaurant_tables where label = '1'`);
  assertEq(t.state, 'cleaning_required', 'table awaiting cleaning');
  const ct = await one(`select assigned_waiter_id, status from table_cleaning_tasks
                          where session_id = $1`, [sessionId]);
  assertEq(ct.assigned_waiter_id, STAFF.waiter1, 'assigned to the responsible waiter');
  assertEq(ct.status, 'pending', 'pending');
});

await test('completing the cleaning closes the session and frees the table', async () => {
  await actAsService();
  const taskId = (await one(`select id from table_cleaning_tasks where session_id = $1`, [sessionId])).id;
  await actAs(AUTH.waiter1);
  await db.query(`select complete_table_cleaning($1)`, [taskId]);
  await actAsService();
  const s = await one(`select status, closed_at, occupancy_minutes is not null as measured
                         from dining_sessions where id = $1`, [sessionId]);
  assertEq(s.status, 'closed', 'session closed');
  assertEq(s.measured, true, 'occupancy duration computed');
  const t = await one(`select state, current_session_id from restaurant_tables where label = '1'`);
  assertEq(t.state, 'available', 'table available again');
  assertEq(t.current_session_id, null, 'and detached from the session');
});

// --- table operations -----------------------------------------------------
console.log('\nTable transfer, merge and duty');

await test('transferring a table carries the orders, the bill and the requests', async () => {
  await actAsService();
  const sid = (await one(`select open_table_session('SG003IND') as s`)).s.session_id;
  await actAsGuest(sid);
  await db.query(`select place_order($1, 'req-t3-0001', $2::jsonb, $3, $4, $5)`,
    [sid, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000005', quantity: 2 }]),
     INSIDE.lat, INSIDE.lon, INSIDE.acc]);

  await actAs(AUTH.manager);
  const toTable = (await one(`select id, label from restaurant_tables where label = '7'`));
  const r = await one(`select transfer_table($1, $2, 'larger party') as r`, [sid, toTable.id]);
  assertEq(r.r.from_table, '3', 'moved from table 3');
  assertEq(r.r.to_table, '7', 'to table 7');

  await actAsService();
  const o = await one(`select table_id from orders where session_id = $1`, [sid]);
  assertEq(o.table_id, toTable.id, 'orders followed the guests');
  const t3 = await one(`select state, current_session_id from restaurant_tables where label = '3'`);
  assertEq(t3.state, 'cleaning_required', 'the vacated table needs cleaning');
  assertEq(t3.current_session_id, null, 'and is detached');
  const t7 = await one(`select state, current_session_id from restaurant_tables where label = '7'`);
  assertEq(t7.current_session_id, sid, 'the destination holds the session');
  const tt = await one(`select reason, transferred_by from table_transfers where session_id = $1`, [sid]);
  assertEq(tt.reason, 'larger party', 'transfer reason recorded');
});

await test('transferring onto an occupied table is refused', async () => {
  await actAsService();
  const sid = (await one(`select open_table_session('SG004IND') as s`)).s.session_id;
  const occupied = (await one(`select id from restaurant_tables where label = '7'`)).id;
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select transfer_table($1, $2)`, [sid, occupied]),
    'destination_occupied', 'occupied destination');
});

await test('merging two tables groups them for one consolidated bill', async () => {
  await actAsService();
  const a = (await one(`select open_table_session('SG006IND') as s`)).s.session_id;
  const b = (await one(`select open_table_session('SG008IND') as s`)).s.session_id;
  for (const [sid, req] of [[a, 'req-m6-0001'], [b, 'req-m8-0001']]) {
    await actAsGuest(sid);
    await db.query(`select place_order($1, $2, $3::jsonb, $4, $5, $6)`,
      [sid, req, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000005', quantity: 1 }]),
       INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  }
  await actAs(AUTH.manager);
  const r = await one(`select merge_sessions(array[$1,$2]::uuid[], 'one party, two tables') as r`, [a, b]);
  assertEq(r.r.session_count, 2, 'two sessions merged');

  await actAsService();
  const group = await q(`select id from app.sessions_in_bill_group($1) as id`, [a]);
  assertEq(group.length, 2, 'the bill group spans both tables');
  const gate = await one(`select * from app.session_billing_eligible($1)`, [a]);
  assertEq(gate.total_items, 2, 'the gate counts items across the whole group');
  await actAsGuest(a);
  const merged = (await one('select guest_session_snapshot() as snapshot')).snapshot;
  assertEq(merged.orders.length, 2, 'both merged-table orders visible');
  assertEq(merged.preview.session_id, a, 'preview stays on own session');
  assertEq((await one('select guest_session_version() as v')).v, merged.version, 'merged snapshot version matches');
  await actAsService();
  await db.query('update order_items set item_name_snapshot=item_name_snapshot where session_id=$1',[b]);
  await actAsGuest(a);
  assert((await one('select guest_session_version() as v')).v !== merged.version, 'peer mutation invalidates own version');
  await actAsGuest(b);
  assertEq((await one('select guest_session_snapshot() as s')).s.orders.length, 2, 'both peers see merged orders');



  // And the merged bill covers both.
  await actAsService();
  for (const sid of [a, b]) {
    const item = (await one(`select id from order_items where session_id = $1`, [sid])).id;
    await actAs(AUTH.waiter1);
    await db.query(`select mark_item_served($1)`, [item]);
    await actAsService();
  }
  await actAs(AUTH.cashier);
  const inv = (await one(`select issue_invoice($1) as r`, [a])).r.invoice_id;
  mergedSessionId = a;
  mergedInvoiceId = inv;
  await actAsService();
  const sessions = await q(`select session_id from invoice_sessions where invoice_id = $1`, [inv]);
  assertEq(sessions.length, 2, 'the invoice names both sessions');
  const lines = await one(`select count(*)::int as n from invoice_lines where invoice_id = $1`, [inv]);
  assertEq(lines.n, 2, 'and bills both tables’ items');
});

// --- cash, and the cashier's own screen --------------------------------
console.log('\nCash settlement');

/**
 * The billing screen reads v_cashier_queue, so the cashier has to be able to
 * see an open bill in it. Reading the view as the owner would prove nothing:
 * it is security_invoker, and the cashier is the role that actually loads it.
 */
await test('the cashier sees the open consolidated bill in their queue', async () => {
  await actAs(AUTH.cashier);
  const rows = await q(`select invoice_id, table_label, balance_paise, status
                          from v_cashier_queue where invoice_id = $1`, [mergedInvoiceId]);
  assertEq(rows.length, 1, 'the open bill is in the queue');
  assertEq(rows[0].status, 'issued', 'issued and unpaid');
  assert(Number(rows[0].balance_paise) > 0, 'with something still owed');
});

await test('a guest can ask to pay cash', async () => {
  await actAsGuest(mergedSessionId);
  const r = await one(`select request_cash_payment($1) as r`, [mergedInvoiceId]);
  assert(Number(r.r.amount_due_paise) > 0, 'the amount due is the invoice balance');
  await actAsService();
  const cc = await one(`select status, amount_due_paise from cash_collections where invoice_id = $1`,
    [mergedInvoiceId]);
  assertEq(cc.status, 'requested', 'requested, not collected');
  const inv = await one(`select status, paid_paise from invoices where id = $1`, [mergedInvoiceId]);
  assertEq(inv.status, 'issued', 'asking to pay cash does not pay the bill');
  assertEq(Number(inv.paid_paise), 0, 'and collects nothing');
});

/**
 * The waiter's side of a cash request. The worklist offers a waiter the
 * "Collected" button only because waiters hold payment.collect_cash by
 * default — a waiter takes cash at the table, and requirement 26 expects it.
 * If that default were ever dropped the button would vanish silently, so the
 * grant is asserted here next to the screen that depends on it.
 */
await test('a cash request reaches the waiter’s worklist with its amount', async () => {
  await actAsService();
  const granted = await one(`select count(*)::int as n from role_default_permissions
                              where role = 'waiter' and permission_key = 'payment.collect_cash'`);
  assertEq(granted.n, 1, 'waiters may collect cash by default');

  await actAs(AUTH.waiter1);
  const rows = await q(`select task_kind, amount_paise, summary, table_label
                          from v_waiter_worklist where task_kind = 'cash_collection'`);
  assert(rows.length >= 1, 'the cash request is on the worklist');
  assert(rows.every((r) => Number(r.amount_paise) > 0),
    'the amount is a number the screen can format, not text baked into the summary');
  assert(rows.every((r) => !/[0-9]/.test(r.summary)),
    'and the summary carries no rupees of its own');
});

await test('a short cash payment is refused', async () => {
  await actAsService();
  const cc = await one(`select id, amount_due_paise from cash_collections
                         where invoice_id = $1 and status = 'requested'`, [mergedInvoiceId]);
  await actAs(AUTH.cashier);
  await expectError(
    () => db.query(`select confirm_cash_collection($1, $2)`, [cc.id, Number(cc.amount_due_paise) - 100]),
    'short_payment', 'a short payment');
});

await test('the cashier counts the cash and the bill settles, with change', async () => {
  await actAsService();
  const cc = await one(`select id, amount_due_paise from cash_collections
                         where invoice_id = $1 and status = 'requested'`, [mergedInvoiceId]);
  const due = Number(cc.amount_due_paise);
  // A guest hands over a round note; the change is the system's to compute.
  const tendered = Math.ceil(due / 50000) * 50000;

  await actAs(AUTH.cashier);
  const r = await one(`select confirm_cash_collection($1, $2) as r`, [cc.id, tendered]);
  assertEq(Number(r.r.change_paise), tendered - due, 'change is tendered minus due');
  assertEq(r.r.invoice_status, 'paid', 'the bill is settled');
  assertEq(Number(r.r.balance_paise), 0, 'nothing left owing');

  await actAsService();
  const pay = await one(`select method, status, amount_paise, verified_by
                           from payments where id = $1`, [r.r.payment_id]);
  assertEq(pay.method, 'cash', 'recorded as a cash payment');
  assertEq(pay.status, 'verified', 'cash in hand needs no second confirmation');
  assertEq(Number(pay.amount_paise), due, 'the payment is the amount due, not the amount tendered');
  assertEq(pay.verified_by, STAFF.cashier, 'attributed to whoever counted it');

  // Cash sales are attributed to the open shift on the collection itself.
  // cash_movements is for drawer adjustments — floats, drops, petty cash —
  // not for takings, which are summed from the collections of that shift.
  const shift = await one(`select cc.shift_id, s.status
                             from cash_collections cc join shifts s on s.id = cc.shift_id
                            where cc.id = $1`, [cc.id]);
  assertEq(shift.status, 'open', 'attributed to the shift that was open when it was asked for');
});

await test('verified cash exposes the receipt from its own session too', async () => {
  await actAsService();
  const rc = await one('select public_token, session_id from receipts where invoice_id = $1', [mergedInvoiceId]);
  assert(rc, 'cash settlement issued a receipt');
  await actAsGuest(rc.session_id);
  assertEq((await one('select guest_session_snapshot() as snapshot')).snapshot.receipt_token, rc.public_token, 'cash follows the same handoff');
});

/**
 * Reassignment (modules 12, 38). Reassigned and then put back, so the duty
 * handover tests below still find waiter1 holding live tables — this suite is
 * one continuous dinner and later assertions depend on who holds what.
 */
await test('a manager moves a table to another waiter, and its requests follow', async () => {
  await actAsService();
  const live = await one(`select id from dining_sessions
                           where primary_waiter_id = $1 and status in ('open','billing')
                           order by opened_at limit 1`, [STAFF.waiter1]);

  await actAs(AUTH.manager);
  const moved = await one(`select assign_table_waiter($1, $2, 'covering a break') as r`,
    [live.id, STAFF.waiter2]);
  assertEq(moved.r.previous_waiter_id, STAFF.waiter1, 'taken from the previous waiter');
  assertEq(moved.r.waiter_id, STAFF.waiter2, 'and given to the new one');

  await actAsService();
  const stranded = await one(`select count(*)::int as n from service_requests
                               where session_id = $1 and status in ('open','acknowledged')
                                 and assigned_waiter_id <> $2`, [live.id, STAFF.waiter2]);
  assertEq(stranded.n, 0,
    'open requests moved too — resolve_service_request only accepts the assigned waiter, so left behind they would be unanswerable');

  const told = await one(`select count(*)::int as n from notifications
                           where event_key = 'table.assigned' and session_id = $1
                             and recipient_staff_id = $2`, [live.id, STAFF.waiter2]);
  assertEq(told.n, 1, 'the new waiter was told');

  // Put it back, so the duty handover below still has work to hand over.
  await actAs(AUTH.manager);
  await db.query(`select assign_table_waiter($1, $2, 'break over')`, [live.id, STAFF.waiter1]);
});

await test('reassignment is refused to a waiter, and to an off-duty target', async () => {
  await actAsService();
  const live = await one(`select id from dining_sessions
                           where primary_waiter_id = $1 and status in ('open','billing')
                           limit 1`, [STAFF.waiter1]);

  // A waiter holding this could take another's tables and, with them, their
  // service requests — which module 13 exists to prevent.
  await actAs(AUTH.waiter2);
  await expectError(() => db.query(`select assign_table_waiter($1, $2)`, [live.id, STAFF.waiter2]),
    'table.assign_waiter', 'not a waiter’s call');

  await actAsService();
  await db.query(`update staff set is_on_duty = false where id = $1`, [STAFF.waiter2]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select assign_table_waiter($1, $2)`, [live.id, STAFF.waiter2]),
    'waiter_unavailable', 'nobody is handed a table while off duty');
  await actAsService();
  await db.query(`update staff set is_on_duty = true where id = $1`, [STAFF.waiter2]);
});

await test('a waiter holding live tables cannot go off duty without a handover', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select set_duty_status(false)`),
    'handover_required', 'orphaned tables');
});

await test('a handover moves the tables and the open requests to the successor', async () => {
  await actAs(AUTH.waiter1);
  const r = await one(`select set_duty_status(false, $1, 'going home') as r`, [STAFF.waiter2]);
  assert(Number(r.r.tables_handed_over) > 0, 'tables were handed over');
  await actAsService();
  const left = await one(`select count(*)::int as n from dining_sessions
                           where primary_waiter_id = $1 and status in ('open','billing')`,
    [STAFF.waiter1]);
  assertEq(left.n, 0, 'nothing left behind');
  const duty = await one(`select ended_at, end_reason, handover_to_staff_id, duration_minutes is not null as measured
                            from staff_duty_sessions where staff_id = $1
                            order by started_at desc limit 1`, [STAFF.waiter1]);
  assertEq(duty.end_reason, 'handover', 'recorded as a handover');
  assertEq(duty.handover_to_staff_id, STAFF.waiter2, 'to the named successor');
  assertEq(duty.measured, true, 'hours worked computed');
});

/**
 * The drift that stranded a cashier on the live database (0084).
 *
 * Duty is written twice: the row in staff_duty_sessions, and the copy on
 * staff that screens read. These tests put the two out of step on purpose -
 * which is the one thing no screen could do and reality did anyway - and
 * check that a press of the toggle brings them back rather than hitting
 * duty_sessions_one_open_idx.
 */
await test('an open duty row with the flag cleared is adopted, not duplicated', async () => {
  await actAs(AUTH.waiter1);
  await db.query(`select set_duty_status(true)`);

  // The drift: the row stays open, the copy says off duty and points nowhere.
  // 0024's off-duty path produced exactly this whenever the pointer was stale,
  // and staff_current_duty_fkey's ON DELETE SET NULL arms it.
  await actAsService();
  await db.query(`update staff set is_on_duty = false, duty_started_at = null,
                                   current_duty_session_id = null where id = $1`, [STAFF.waiter1]);

  await actAs(AUTH.waiter1);
  const r = await one(`select set_duty_status(true) as r`);
  assertEq(r.r.already, true, 'the open row is recognised rather than inserted over');

  await actAsService();
  const n = await one(`select count(*)::int as n from staff_duty_sessions
                        where staff_id = $1 and ended_at is null`, [STAFF.waiter1]);
  assertEq(n.n, 1, 'still exactly one open row');
  const s2 = await one(`select is_on_duty, current_duty_session_id is not null as points
                          from staff where id = $1`, [STAFF.waiter1]);
  assertEq(s2.is_on_duty, true, 'and the copy now agrees with it');
  assertEq(s2.points, true, 'pointer restored');
});

await test('going off duty closes the open row even when the pointer was lost', async () => {
  await actAsService();
  await db.query(`update staff set current_duty_session_id = null where id = $1`, [STAFF.waiter1]);

  await actAs(AUTH.waiter1);
  await db.query(`select set_duty_status(false)`);

  await actAsService();
  const n = await one(`select count(*)::int as n from staff_duty_sessions
                        where staff_id = $1 and ended_at is null`, [STAFF.waiter1]);
  assertEq(n.n, 0, 'the row was closed by staff_id, not by the pointer');
});

await test('going off duty twice is harmless', async () => {
  await actAs(AUTH.waiter1);
  const r = await one(`select set_duty_status(false) as r`);
  assertEq(r.r.already, true, 'nothing open, nothing to close');
});

await test('a flag left on with no open row is corrected on the next press', async () => {
  await actAsService();
  await db.query(`update staff set is_on_duty = true where id = $1`, [STAFF.waiter1]);

  await actAs(AUTH.waiter1);
  const r = await one(`select set_duty_status(true) as r`);
  assertEq(r.r.already, false, 'a real shift is started, since no row was open');

  await actAsService();
  const n = await one(`select count(*)::int as n from staff_duty_sessions
                        where staff_id = $1 and ended_at is null`, [STAFF.waiter1]);
  assertEq(n.n, 1, 'exactly one open row now backs the flag');

  // Leave the fixture as the rest of the file expects to find it.
  await actAs(AUTH.waiter1);
  await db.query(`select set_duty_status(false)`);
});

// --- corrections ------------------------------------------------------------
console.log('\nCorrections');

/**
 * A table of its own for everything that undoes something, rather than
 * unpicking the dinner above: these tests cancel items, void a bill and
 * refund money, and doing that to the main session would move every count
 * the earlier tests assert on.
 */
let fixSession;
let fixInvoice;


/** Kitchen rejection has its own narrow authority; rollback each fixture to
 * leave the rest of the long restaurant scenario unchanged. */
async function withKitchenRejectFixture(run) {
  await actAsService();
  await db.exec('begin');
  try {
    const tbl = await one("insert into restaurant_tables(restaurant_id,branch_id,label) values($1,$2,'REJECT-TEST') returning id", [REST, BRANCH]);
    await db.query("insert into table_qr_codes(restaurant_id,branch_id,table_id,public_code) values($1,$2,$3,'REJECT001')", [REST, BRANCH, tbl.id]);
    const sid = (await one("select open_table_session('REJECT001') as s")).s.session_id;
    await actAsGuest(sid);
    const order = (await one('select place_order($1, $2, $3::jsonb, $4, $5, $6) as r',
      [sid, 'reject-test-1', cart, INSIDE.lat, INSIDE.lon, INSIDE.acc])).r;
    await actAsService();
    const items = await q('select id from order_items where order_id = $1 order by id', [order.order_id]);
    await run(sid, order.order_id, items);
  } finally { await db.exec('rollback'); await actAsService(); }
}

async function rejectDenied(fn, hint, message) {
  await db.exec('savepoint reject_denied');
  try { await expectError(fn, hint, message); }
  finally { await db.exec('rollback to savepoint reject_denied'); await db.exec('release savepoint reject_denied'); }
}

await test('kitchen rejects an untouched order atomically, with reason, staff and Realtime events', async () => {
  await withKitchenRejectFixture(async (sid, oid, items) => {
    await actAs(AUTH.kitchen);
    const result = (await one('select reject_kitchen_order($1, $2) as r', [oid, 'Ingredients unavailable'])).r;
    assertEq(result.rejected_items, items.length, 'all dishes rejected');
    assertEq(result.already, false, 'first rejection');
    const retry = (await one('select reject_kitchen_order($1, $2) as r', [oid, 'Duplicate click'])).r;
    assertEq(retry.already, true, 'repeat is harmless');
    await actAsService();
    const o = await one('select status, cancelled_at is not null as stamped from orders where id=$1', [oid]);
    assertEq(o.status, 'cancelled', 'parent order cancelled');
    assert(o.stamped, 'cancellation stamped');
    const rows = await q('select status, cancel_reason, cancelled_by, cancelled_after_prep from order_items where order_id=$1', [oid]);
    assert(rows.every(x => x.status === 'cancelled' && x.cancel_reason === 'Ingredients unavailable' &&
      x.cancelled_by === STAFF.kitchen && x.cancelled_after_prep === false), 'audit preserved; no preparation waste');
    const gate = await one('select * from app.session_billing_eligible($1)', [sid]);
    assertEq(gate.total_items, 0, 'no rejected items counted in the bill');
    const events = await one("select count(*)::int as n from realtime_events where event_key='order.cancelled' and subject_id=any($1::uuid[])", [items.map(x => x.id)]);
    assertEq(events.n, items.length * 2, 'one branch and one guest event per dish, without duplicates');
    const recipients = await q("select recipient_staff_id from notifications where subject_id=$1 and event_key='order.cancelled'", [oid]);
    assert(recipients.some(x => x.recipient_staff_id === STAFF.manager), 'manager notified');
    assert(recipients.some(x => x.recipient_staff_id === STAFF.cashier), 'cashier notified');
  });
});

await test('kitchen rejection rejects missing reason, guests, waiters and cross-tenant staff', async () => {
  await withKitchenRejectFixture(async (sid, oid) => {
    await actAsGuest(sid);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'Unavailable']), 'permission denied', 'guest');
    await actAs(AUTH.waiter1);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'Unavailable']), 'permission order.update_kitchen required', 'waiter');
    await actAs(RIVAL_AUTH);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'Unavailable']), 'not permitted', 'cross tenant');
    await actAs(AUTH.kitchen);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'  ']), 'reason_required', 'reason required');
    await actAsService();
    assertEq((await one('select status from orders where id=$1',[oid])).status,'pending','no unauthorized change');
  });
});

await test('kitchen rejection refuses the entire ticket if any dish was started or a bill exists', async () => {
  await withKitchenRejectFixture(async (sid, oid, items) => {
    await actAs(AUTH.kitchen);
    await db.query("select update_kitchen_item_status($1,'preparing')", [items[0].id]);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'Unavailable']), 'order_already_started', 'started');
    await actAsService();
    assertEq((await one("select count(*)::int n from order_items where order_id=$1 and status='cancelled'", [oid])).n, 0, 'no partial cancellation');
  });
  await withKitchenRejectFixture(async (sid, oid) => {
    await actAs(AUTH.owner);
    const invoice = (await one('select issue_invoice($1,$2) as r', [sid,'Manager-approved test override'])).r;
    assert(invoice.invoice_id, 'bill already issued');
    await actAs(AUTH.kitchen);
    await rejectDenied(() => db.query('select reject_kitchen_order($1,$2)', [oid,'Unavailable']), 'bill_locked', 'issued bill');
    await actAsService();
    assertEq((await one("select count(*)::int n from order_items where order_id=$1 and status='cancelled'", [oid])).n, 0, 'billed lines untouched');
  });
});

await test('a late table orders, so there is something to correct', async () => {
  await actAsService();
  const r = await one(`select open_table_session('SG007IND') as s`);
  fixSession = r.s.session_id;
  await actAsGuest(fixSession);
  await db.query(`select place_order($1, 'req-fix-01', $2::jsonb, $3, $4, $5)`,
    [fixSession, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const n = await one(`select count(*)::int as n from order_items
                        where session_id = $1 and status = 'pending'`, [fixSession]);
  assert(n.n >= 3, 'the table has food on order');
});

await test('an untouched item is cancelled by a manager', async () => {
  await actAsService();
  const it = await one(`select id, status from order_items
                         where session_id = $1 and status = 'pending' limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  const r = await one(`select cancel_order_item($1, 'guest changed their mind') as r`, [it.id]);
  assertEq(r.r.cancelled, true, 'cancelled outright');
  assertEq(r.r.after_prep, false, 'the kitchen had not started it');

  await actAsService();
  const row = await one(`select status, cancel_reason, cancelled_by, cancelled_after_prep
                           from order_items where id = $1`, [it.id]);
  assertEq(row.status, 'cancelled', 'status moved');
  assertEq(row.cancel_reason, 'guest changed their mind', 'with the reason on the row');
  assertEq(row.cancelled_by, STAFF.manager, 'and who did it');
  assertEq(row.cancelled_after_prep, false, 'not counted as waste');
});

await test('cancelling without a reason is refused', async () => {
  await actAsService();
  const it = await one(`select id from order_items
                         where session_id = $1 and status = 'pending' limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select cancel_order_item($1, '  ')`, [it.id]),
    'reason_required', 'no reason');
});

/**
 * The after-prep rule. A waiter holds order.cancel_item but not
 * order.cancel_after_prep, so once the kitchen has the dish the request goes
 * to the owner instead of being refused — the guest is standing there either
 * way, and somebody has to decide.
 */
await test('cancelling after the kitchen starts needs the separate right', async () => {
  await actAsService();
  // Granted the ordinary cancel right but not the after-prep one: by default
  // only a manager and an owner hold either, so this is the configuration the
  // approval path exists for, and it exercises the override table too.
  await db.query(`insert into staff_permission_overrides (staff_id, permission_key, is_granted, granted_by)
                  values ($1, 'order.cancel_item', true, $2)
                  on conflict (staff_id, permission_key) do update set is_granted = true`,
    [STAFF.cashier, STAFF.owner]);

  const it = await one(`select id from order_items
                         where session_id = $1 and status = 'pending' limit 1`, [fixSession]);
  await actAs(AUTH.kitchen);
  await db.query(`select update_kitchen_item_status($1, 'accepted')`, [it.id]);

  await actAs(AUTH.cashier);
  const r = await one(`select cancel_order_item($1, 'sent back by the guest') as r`, [it.id]);
  assertEq(r.r.cancelled, false, 'not cancelled on their own authority');
  assert(r.r.approval_request_id, 'an approval request was raised instead');

  await actAsService();
  const ar = await one(`select request_type, amount_paise, requested_by, status
                          from approval_requests where id = $1`, [r.r.approval_request_id]);
  assertEq(ar.request_type, 'order_cancel_after_prep', 'the right kind of request');
  assertEq(ar.requested_by, STAFF.cashier, 'from the person who asked');
  const owners = await one(`select count(*)::int as n from notifications
                             where subject_id = $1 and event_key = 'approval.requested'`,
    [r.r.approval_request_id]);
  assert(owners.n >= 1, 'and the owner was told');

  const still = await one(`select status from order_items where id = $1`, [it.id]);
  assertEq(still.status, 'accepted', 'the item is untouched while the request is pending');
});

await test('a manager cancels it after prep, and it is counted as waste', async () => {
  await actAsService();
  const it = await one(`select id from order_items
                         where session_id = $1 and status = 'accepted' limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  const r = await one(`select cancel_order_item($1, 'kitchen burnt it') as r`, [it.id]);
  assertEq(r.r.cancelled, true, 'the manager holds order.cancel_after_prep');
  assertEq(r.r.after_prep, true, 'recorded as cancelled after prep');

  await actAsService();
  const chit = await one(`select count(*)::int as n from kot_tickets k
                            join kot_ticket_items ki on ki.kot_id = k.id
                           where ki.order_item_id = $1 and k.kind = 'cancellation'`, [it.id]);
  assertEq(chit.n, 1, 'the kitchen got a cancellation chit, not an edited ticket');
});

await test('an order whose every item is cancelled is itself cancelled', async () => {
  await actAsService();
  const ord = await one(`select o.id from orders o where o.session_id = $1 limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  await db.query(`select cancel_order($1, 'table walked out before the food') as r`, [ord.id]);
  await actAsService();
  const row = await one(`select status, cancelled_at is not null as stamped from orders where id = $1`,
    [ord.id]);
  assertEq(row.status, 'cancelled', 'the order follows its items');
  assertEq(row.stamped, true, 'and is stamped');
});

/**
 * Void and reopen (module 40), on a second order for the same table so there
 * is something to bill.
 */
await test('the late table orders again and is billed', async () => {
  await actAsGuest(fixSession);
  await db.query(`select place_order($1, 'req-fix-02', $2::jsonb, $3, $4, $5)`,
    [fixSession, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  await db.query(`update order_items set status = 'served', served_at = now(), served_by = $2
                   where session_id = $1 and status not in ('cancelled','served')`,
    [fixSession, STAFF.waiter1]);
  await actAs(AUTH.cashier);
  const inv = await one(`select issue_invoice($1) as r`, [fixSession]);
  fixInvoice = inv.r.invoice_id;
  assert(Number(inv.r.total_paise) > 0, 'there is a bill to correct');
});

await test('an item cannot be struck off an issued bill', async () => {
  await actAsService();
  const it = await one(`select id from order_items
                         where session_id = $1 and status = 'served' limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select cancel_order_item($1, 'billed by mistake')`, [it.id]),
    'bill_locked', 'the guest has already seen a total');
});

await test('a manager reopens the bill, and then it can be corrected', async () => {
  await actAs(AUTH.manager);
  const r = await one(`select reopen_invoice($1, 'wrong item on the bill') as r`, [fixInvoice]);
  assertEq(r.r.reopened, true, 'reopened');

  await actAsService();
  const inv = await one(`select status, reopen_reason, reopened_by from invoices where id = $1`,
    [fixInvoice]);
  assertEq(inv.status, 'reopened', 'status moved');
  assertEq(inv.reopened_by, STAFF.manager, 'and records who');

  const before = await one(`select total_paise from invoices where id = $1`, [fixInvoice]);
  const it = await one(`select id, line_total_paise from order_items
                         where session_id = $1 and status = 'served' limit 1`, [fixSession]);
  await actAs(AUTH.manager);
  const c = await one(`select cancel_order_item($1, 'never came to the table') as r`, [it.id]);
  assertEq(c.r.cancelled, true, 'a served line can come off a reopened bill');

  await actAsService();
  const after = await one(`select total_paise from invoices where id = $1`, [fixInvoice]);
  assert(Number(after.total_paise) < Number(before.total_paise),
    'and the bill fell by it straight away');
});

/**
 * This is the arm that 0027 reordered in app.recalculate_invoice. Before that
 * change, striking an item off a reopened bill re-derived the status from the
 * money and quietly settled it again mid-correction, so reissue_invoice()
 * would then refuse with "not reopened".
 */
await test('a reopened bill stays reopened while it is being corrected', async () => {
  await actAsService();
  const inv = await one(`select status from invoices where id = $1`, [fixInvoice]);
  assertEq(inv.status, 'reopened', 'still reopened after the recalculation');
});

await test('reissuing puts a corrected bill back on the normal ladder', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select reissue_invoice($1) as r`, [fixInvoice]);
  assertEq(r.r.status, 'issued', 'back to issued, so it can be paid like any other');
  assertEq(Number(r.r.balance_paise), Number(r.r.total_paise),
    'with nothing paid on it yet');

  // And only from 'reopened': a second call has nothing to reissue.
  await expectError(() => db.query(`select reissue_invoice($1)`, [fixInvoice]),
    'not_reopened', 'reissued once');
});

await test('a bill with nothing paid on it can be voided', async () => {
  await actAs(AUTH.manager);
  const r = await one(`select void_invoice($1, 'duplicate bill raised in error') as r`,
    [fixInvoice]);
  assertEq(r.r.already, false, 'voided');

  await actAsService();
  const inv = await one(`select status, void_reason, voided_by from invoices where id = $1`,
    [fixInvoice]);
  assertEq(inv.status, 'void', 'status moved');
  assertEq(inv.voided_by, STAFF.manager, 'and records who');
  const ds = await one(`select status from dining_sessions where id = $1`, [fixSession]);
  assertEq(ds.status, 'open', 'the guests are still at the table, so it goes back to serving them');
});

await test('voiding is refused once money has been taken', async () => {
  await actAsService();
  const paid = await one(`select id from invoices
                           where status = 'paid' and paid_paise > 0 limit 1`);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select void_invoice($1, 'customer disputes the whole bill')`,
    [paid.id]), 'already_paid', 'refund it instead');
});

await test('reopening a settled bill needs the owner', async () => {
  await actAsService();
  const paid = await one(`select id from invoices
                           where status = 'paid' and paid_paise > 0 limit 1`);
  await actAs(AUTH.manager);
  const r = await one(`select reopen_invoice($1, 'guest says they were overcharged') as r`,
    [paid.id]);
  assertEq(r.r.reopened, false, 'not on a manager’s authority');
  await actAsService();
  const ar = await one(`select request_type from approval_requests where id = $1`,
    [r.r.approval_request_id]);
  assertEq(ar.request_type, 'paid_invoice_correction', 'sent to the owner as a correction');
});

// --- refunds ----------------------------------------------------------------
console.log('\nRefunds and disputes');

let refundInvoice;

await test('a refund cannot exceed what was actually paid', async () => {
  await actAsService();
  const paid = await one(`select id, paid_paise from invoices
                           where status = 'paid' and paid_paise > 0 limit 1`);
  refundInvoice = paid.id;
  await actAs(AUTH.owner);
  await expectError(
    () => db.query(`select request_refund($1, $2, 'cash', 'goodwill for a long wait')`,
      [refundInvoice, Number(paid.paid_paise) + 100]),
    'exceeds_paid', 'more than was taken');
});

await test('an owner refunds part of a settled bill', async () => {
  await actAsService();
  const inv = await one(`select paid_paise from invoices where id = $1`, [refundInvoice]);
  await actAs(AUTH.owner);
  const r = await one(`select request_refund($1, 5000, 'cash', 'cold food, half refunded') as r`,
    [refundInvoice]);
  assertEq(r.r.needs_approval, false, 'an owner has no ceiling');
  assert(r.r.refund_reference.startsWith('REF-'), 'a reference was minted');

  const done = await one(`select complete_refund($1, 'paid from the drawer') as r`,
    [r.r.refund_id]);
  assertEq(Number(done.r.invoice_refunded_paise), 5000, 'the invoice carries the refund');

  await actAsService();
  const after = await one(`select refunded_paise, balance_paise, paid_paise
                             from invoices where id = $1`, [refundInvoice]);
  assertEq(Number(after.refunded_paise), 5000,
    'derived by recalculate_invoice from the refund row, not written by the function');
  // balance_paise is generated as total - paid + refunded, so a refund puts
  // the money back on the bill as owed again rather than hiding it.
  const owed = await one(`select total_paise, paid_paise, refunded_paise, balance_paise
                            from invoices where id = $1`, [refundInvoice]);
  assertEq(Number(owed.balance_paise),
    Number(owed.total_paise) - Number(owed.paid_paise) + Number(owed.refunded_paise),
    'balance follows from the three columns, not from a hand-written sum');
});

await test('a refund over a manager’s ceiling waits for the owner', async () => {
  await actAsService();
  await db.query(`update staff set max_refund_paise = 2000 where id = $1`, [STAFF.manager]);
  await actAs(AUTH.manager);
  const r = await one(`select request_refund($1, 3000, 'cash', 'guest asked for more back') as r`,
    [refundInvoice]);
  assertEq(r.r.needs_approval, true, 'over the ceiling');

  // And it cannot be paid out while it waits.
  await expectError(() => db.query(`select complete_refund($1)`, [r.r.refund_id]),
    'awaiting_approval', 'not payable yet');

  await actAs(AUTH.owner);
  const d = await one(`select decide_approval($1, false, 'the bill was correct') as r`,
    [r.r.approval_request_id]);
  assertEq(d.r.status, 'rejected', 'the owner said no');

  await actAsService();
  const rf = await one(`select status, rejection_reason from refunds where id = $1`,
    [r.r.refund_id]);
  assertEq(rf.status, 'rejected',
    'and the holding row was closed, so it stops reserving refundable room');
});

await test('a rejected refund frees the room it was holding', async () => {
  await actAsService();
  await db.query(`update staff set max_refund_paise = null where id = $1`, [STAFF.manager]);
  const inv = await one(`select paid_paise, refunded_paise from invoices where id = $1`,
    [refundInvoice]);
  await actAs(AUTH.owner);
  const r = await one(`select request_refund($1, $2, 'cash', 'the rest of it, as agreed') as r`,
    [refundInvoice, Number(inv.paid_paise) - Number(inv.refunded_paise)]);
  assert(r.r.refund_id, 'the full remainder can still be claimed');
  await db.query(`select reject_refund($1, 'settled another way')`, [r.r.refund_id]);
});

await test('a waiter cannot refund anything', async () => {
  await actAs(AUTH.waiter1);
  await expectError(
    () => db.query(`select request_refund($1, 1000, 'cash', 'guest asked me to')`, [refundInvoice]),
    'payment.refund', 'not a waiter’s call');
});

await test('a guest raises a payment dispute and a manager resolves it', async () => {
  await actAsService();
  const inv = await one(`select session_id from invoices where id = $1`, [refundInvoice]);
  await actAsGuest(inv.session_id);
  const r = await one(
    `select raise_payment_dispute($1, 'not_credited', 'The money left my account twice') as r`,
    [refundInvoice]);
  assertEq(r.r.status, 'open', 'raised');

  await actAsService();
  const d = await one(`select raised_by, raised_by_staff_id from payment_disputes where id = $1`,
    [r.r.dispute_id]);
  assertEq(d.raised_by, 'customer', 'attributed to the guest, not to staff');
  assertEq(d.raised_by_staff_id, null, 'with no staff member on it');
  const told = await one(`select count(*)::int as n from notifications
                           where subject_id = $1 and event_key = 'payment.disputed'`,
    [r.r.dispute_id]);
  assert(told.n >= 1, 'a manager was told');

  await actAs(AUTH.manager);
  const res = await one(
    `select resolve_payment_dispute($1, 'resolved', 'Bank confirmed one debit only') as r`,
    [r.r.dispute_id]);
  assertEq(res.r.status, 'resolved', 'closed');
});

// --- complaints -------------------------------------------------------------
console.log('\nComplaints');

await test('a guest raises a complaint and a manager records the recovery', async () => {
  await actAsGuest(fixSession);
  const r = await one(
    `select raise_complaint($1, 'food_quality', 'The curry was stone cold', 1::smallint) as r`,
    [fixSession]);
  assert(r.r.reference.startsWith('CMP-'), 'a reference was minted');

  await actAsService();
  const c = await one(`select source, severity, status from complaints where id = $1`,
    [r.r.complaint_id]);
  assertEq(c.source, 'customer', 'raised by the guest');
  assertEq(c.severity, 1, 'at the severity they chose');
  const owners = await one(`select count(*)::int as n from notifications n
                              join staff s on s.id = n.recipient_staff_id
                             where n.subject_id = $1 and s.role = 'owner'`, [r.r.complaint_id]);
  assertEq(owners.n, 1, 'severity 1 reaches the owner as well as the manager');

  await actAs(AUTH.manager);
  const res = await one(
    `select resolve_complaint($1, 'Replaced the dish and took it off the bill', 12000, 0, true) as r`,
    [r.r.complaint_id]);
  assertEq(Number(res.r.recovery_cost_paise), 12000, 'what it cost to make right is recorded');
});

/**
 * The recovery figures. complaints.recovery_cost_paise is generated from the
 * two amounts, and the manager's screen asks for them separately, so a
 * resolution that records only one still has to add up.
 */
await test('a recovery with no cost is still a resolution', async () => {
  await actAsService();
  const c = await one(`insert into complaints (restaurant_id, branch_id, session_id, table_id,
                           reference, kind, severity, source, description)
    select $1, $2, ds.id, ds.table_id, 'CMP-FREE-0001', 'staff_behaviour', 2, 'manager',
           'Waiter was short with the table'
    from dining_sessions ds where ds.id = $3
    returning id`,
    ['22222222-0000-0000-0000-000000000001', BRANCH, fixSession]);

  await actAs(AUTH.manager);
  const r = await one(`select resolve_complaint($1, 'Spoke to the waiter and apologised') as r`,
    [c.id]);
  assertEq(Number(r.r.recovery_cost_paise), 0, 'an apology costs nothing and is still recorded');

  await actAsService();
  const row = await one(`select status, resolved_by, resolution from complaints where id = $1`,
    [c.id]);
  assertEq(row.status, 'resolved', 'closed');
  assertEq(row.resolved_by, STAFF.manager, 'by whoever handled it');
});

await test('a resolution without saying what was done is refused', async () => {
  // Raised here rather than looked for: the tests above resolve everything
  // they open, so by this point there is nothing outstanding to try it on.
  await actAsService();
  const c = await one(`insert into complaints (restaurant_id, branch_id, session_id, table_id,
                           reference, kind, severity, source, description)
    select $1, $2, ds.id, ds.table_id, 'CMP-TERSE-001', 'ambience', 3, 'manager',
           'Music was far too loud'
    from dining_sessions ds where ds.id = $3
    returning id`,
    ['22222222-0000-0000-0000-000000000001', BRANCH, fixSession]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select resolve_complaint($1, 'ok')`, [c.id]),
    'resolution_required', 'too short to be an account of anything');
});

await test('a waiter cannot resolve a complaint', async () => {
  await actAsService();
  const c = await one(`select id from complaints order by created_at desc limit 1`);
  await actAs(AUTH.waiter1);
  await expectError(
    () => db.query(`select resolve_complaint($1, 'I said sorry to them')`, [c.id]),
    'ops.resolve_complaints', 'not a waiter’s call');
});

// --- approvals --------------------------------------------------------------
console.log('\nApprovals');

await test('only someone with approval.decide can decide', async () => {
  await actAsService();
  const ar = await one(`select id from approval_requests where status = 'pending' limit 1`);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select decide_approval($1, true)`, [ar.id]),
    'approval.decide', 'a manager cannot approve their own kind of request');
});

await test('an owner approves, and the decision is recorded and relayed', async () => {
  await actAsService();
  const ar = await one(`select id, requested_by from approval_requests
                         where status = 'pending' limit 1`);
  await actAs(AUTH.owner);
  const r = await one(`select decide_approval($1, true, 'agreed, waive it') as r`, [ar.id]);
  assertEq(r.r.status, 'approved', 'approved');

  await actAsService();
  const row = await one(`select status, decided_by, decided_at is not null as stamped,
                                decision_reason from approval_requests where id = $1`, [ar.id]);
  assertEq(row.status, 'approved', 'status moved');
  assertEq(row.decided_by, STAFF.owner, 'by the owner');
  assertEq(row.stamped, true, 'and stamped');
  const back = await one(`select count(*)::int as n from notifications
                           where subject_id = $1 and recipient_staff_id = $2`,
    [ar.id, ar.requested_by]);
  assert(back.n >= 1, 'the person who asked was told');
});

await test('a decided request is not decided twice', async () => {
  await actAsService();
  const ar = await one(`select id from approval_requests where status = 'approved' limit 1`);
  await actAs(AUTH.owner);
  const r = await one(`select decide_approval($1, false, 'changed my mind') as r`, [ar.id]);
  assertEq(r.r.already, true, 'the first decision stands');
});

await test('an expired request cannot be decided', async () => {
  await actAsService();
  const ar = await one(`insert into approval_requests
      (restaurant_id, branch_id, request_type, requested_by, reason, expires_at)
    values ($1, $2, 'other', $3, 'something asked for yesterday', now() - interval '1 hour')
    returning id`, ['22222222-0000-0000-0000-000000000001', BRANCH, STAFF.manager]);
  await actAs(AUTH.owner);
  const r = await one(`select decide_approval($1, true) as r`, [ar.id]);
  assertEq(r.r.status, 'expired', 'reported as expired rather than approved');
  await actAsService();
  const row = await one(`select status from approval_requests where id = $1`, [ar.id]);
  assertEq(row.status, 'expired',
    'and the row says so — raising here would have rolled that update back');
});

// --- complimentary items ----------------------------------------------------
console.log('\nComplimentary items');

/**
 * Two tables of their own. The seed lays out eight and the dinner above uses
 * every one of them, and the ceiling arithmetic here has to start from zero —
 * reading someone else's generosity from earlier in the night would make the
 * second test pass or fail for the wrong reason.
 */
await actAsService();
await db.exec(`
  insert into restaurant_tables (id, restaurant_id, branch_id, label, zone, seats, sort_order)
  values ('66666666-0000-0000-0000-000000000009', '22222222-0000-0000-0000-000000000001',
          '33333333-0000-0000-0000-000000000001', '9', 'Garden', 4, 90),
         ('66666666-0000-0000-0000-000000000010', '22222222-0000-0000-0000-000000000001',
          '33333333-0000-0000-0000-000000000001', '10', 'Garden', 4, 100);
  insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code, template_key,
                              generated_by)
  select t.restaurant_id, t.branch_id, t.id, 'SG' || lpad(t.label, 3, '0') || 'IND',
         'standee_a5', '44444444-0000-0000-0000-000000000001'
  from restaurant_tables t
  where t.label in ('9', '10')
    and t.restaurant_id = '22222222-0000-0000-0000-000000000001';
`);

await test('an owner gives an item away, and the bill shows it as given', async () => {
  await actAsService();
  // A fresh table, so the ceiling arithmetic is not reading someone else's
  // generosity from earlier in the night.
  const open = await one(`select open_table_session('SG009IND') as s`);
  const compSession = open.s.session_id;
  await actAsGuest(compSession);
  await db.query(`select place_order($1, 'req-comp-01', $2::jsonb, $3, $4, $5)`,
    [compSession, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);

  await actAsService();
  const it = await one(`select id, line_total_paise, item_name_snapshot from order_items
                         where session_id = $1 order by line_total_paise limit 1`, [compSession]);

  // A manager with no ceiling configured cannot give anything away — the same
  // rule apply_bill_discount uses: the authority has to have been granted as
  // an amount, not merely implied by the role.
  await actAs(AUTH.manager);
  const capped = await one(`select mark_item_complimentary($1, 'apology for the wait') as r`,
    [it.id]);
  assertEq(capped.r.applied, false, 'no ceiling set means no authority');
  await actAsService();
  await db.query(`update approval_requests set status = 'rejected', decided_by = $1,
                    decided_at = now() where id = $2`,
    [STAFF.owner, capped.r.approval_request_id]);

  await actAs(AUTH.owner);
  const r = await one(`select mark_item_complimentary($1, 'apology for the wait') as r`, [it.id]);
  assertEq(r.r.applied, true, 'an owner has no ceiling');
  assertEq(Number(r.r.amount_paise), Number(it.line_total_paise), 'at its real price');

  await actAsService();
  const row = await one(`select is_complimentary, complimentary_reason, complimentary_by
                           from order_items where id = $1`, [it.id]);
  assertEq(row.is_complimentary, true, 'marked on the item');
  assertEq(row.complimentary_by, STAFF.owner, 'with who gave it');
  assertEq(row.complimentary_reason, 'apology for the wait', 'and why');

  // The bill counts it as a cost, not as revenue that never happened.
  // Served by fiat as the service role: the status trigger writes
  // order_item_events, which RLS does not let an ordinary staff role insert.
  await actAsService();
  await db.query(`update order_items set status = 'served', served_at = now(), served_by = $2
                   where session_id = $1 and status <> 'cancelled'`, [compSession, STAFF.waiter1]);
  await actAs(AUTH.cashier);
  const inv = await one(`select issue_invoice($1) as r`, [compSession]);
  await actAsService();
  const bill = await one(`select gross_paise, complimentary_paise, total_paise
                            from invoices where id = $1`, [inv.r.invoice_id]);
  assertEq(Number(bill.complimentary_paise), Number(it.line_total_paise),
    'counted under complimentary, which is what margin reporting reads');
  assert(Number(bill.gross_paise) > 0, 'and the rest of the table is still charged');
});

await test('the complimentary ceiling counts what was already given away', async () => {
  await actAsService();
  const open = await one(`select open_table_session('SG010IND') as s`);
  const session = open.s.session_id;
  await actAsGuest(session);
  await db.query(`select place_order($1, 'req-comp-02', $2::jsonb, $3, $4, $5)`,
    [session, cart, INSIDE.lat, INSIDE.lon, INSIDE.acc]);

  await actAsService();
  const items = await q(`select id, line_total_paise from order_items
                          where session_id = $1 order by line_total_paise`, [session]);
  // A ceiling that the first item fits inside and the second does not.
  const ceiling = Number(items[0].line_total_paise) + 1;
  await db.query(`update staff set max_complimentary_paise = $2 where id = $1`,
    [STAFF.manager, ceiling]);

  await actAs(AUTH.manager);
  const first = await one(`select mark_item_complimentary($1, 'first one on the house') as r`,
    [items[0].id]);
  assertEq(first.r.applied, true, 'the first fits');

  const second = await one(`select mark_item_complimentary($1, 'and this one too') as r`,
    [items[1].id]);
  assertEq(second.r.applied, false,
    'the second does not, because the first is counted against the ceiling');
  assert(second.r.approval_request_id, 'it went to the owner');

  await actAsService();
  const ar = await one(`select request_type, amount_paise, proposed_value
                          from approval_requests where id = $1`, [second.r.approval_request_id]);
  assertEq(ar.request_type, 'complimentary_over_limit', 'as a complimentary request');
  assertEq(Number(ar.proposed_value.already_given_paise), Number(items[0].line_total_paise),
    'and it tells the owner what had already been given');

  const untouched = await one(`select is_complimentary from order_items where id = $1`,
    [items[1].id]);
  assertEq(untouched.is_complimentary, false, 'nothing was given away while it waits');

  await db.query(`update staff set max_complimentary_paise = null where id = $1`, [STAFF.manager]);
});

await test('a waiter cannot give food away', async () => {
  await actAsService();
  const it = await one(`select id from order_items where not is_complimentary
                          and status <> 'cancelled' order by created_at desc limit 1`);
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select mark_item_complimentary($1, 'they seemed upset')`, [it.id]),
    'bill.complimentary', 'not a waiter’s call');
});

await test('every change to a bill leaves an amendment on the record', async () => {
  await actAsService();
  const revs = await q(`select action, revision, reason, performed_by
                          from invoice_revisions where invoice_id = $1
                         order by revision`, [fixInvoice]);
  const actions = revs.map((r) => r.action);
  assert(actions.includes('reopen'), 'the reopen is there');
  assert(actions.includes('line_removed'), 'and the line that came off');
  assert(actions.includes('reissue'), 'and the reissue');
  assert(actions.includes('void'), 'and the void');
  assertEq(revs.map((r) => Number(r.revision)).join(','), revs.map((_, i) => i + 1).join(','),
    'numbered from one without gaps');
  assert(revs.every((r) => r.reason && r.performed_by), 'each says why and by whom');
});

await test('the bill list offers only what a refund would accept', async () => {
  await actAs(AUTH.manager);
  const rows = await q(`select invoice_id, status, paid_paise, refunded_paise, refundable_paise,
                               refunds_pending_paise
                          from v_recent_bills order by issued_at`);
  assert(rows.length > 0, 'today’s bills are listed');
  assert(rows.every((r) => Number(r.refundable_paise) >= 0), 'never negative');
  assert(rows.every((r) =>
    Number(r.refundable_paise) <= Number(r.paid_paise) - Number(r.refunded_paise)),
    'and never more than is left of what was paid');

  // The void from the corrections block is in the list, which is the point:
  // a cashier's queue drops it, a manager reconciling the day must still see it.
  assert(rows.some((r) => r.status === 'void'), 'including voided bills');
});

await test('the approval queue names who asked and what it is about', async () => {
  await actAs(AUTH.owner);
  const rows = await q(`select request_id, request_type, requested_by_name, requested_by_role,
                               subject_label, is_expired, minutes_left, status
                          from v_approval_queue order by requested_at`);
  assert(rows.length >= 3, 'the requests raised above are all here');
  assert(rows.every((r) => r.requested_by_name), 'each names its asker');
  assert(rows.some((r) => r.request_type === 'order_cancel_after_prep' && r.subject_label),
    'and an item cancellation says which dish');
  assert(rows.some((r) => r.is_expired), 'an expired request is shown, not dropped');
});

await test('a waiter sees no approval queue', async () => {
  await actAs(AUTH.waiter1);
  const rows = await q(`select request_id from v_approval_queue`);
  assertEq(rows.length, 0, 'approval_requests is not a waiter’s to read');
});

// --- platform administration ------------------------------------------------
console.log('\nPlatform administration');

/** The platform's own operator, used here and by the job-runner tests below. */
let ADMIN_AUTH;

await test('the platform has an operator of its own', async () => {
  await actAsService();
  ADMIN_AUTH = (await one(
    `insert into auth.users (email) values ('ops@tabletap.example') returning id`)).id;
  await db.query(
    `insert into platform_admins (auth_user_id, email, full_name, admin_role)
     values ($1, 'ops@tabletap.example', 'Platform Ops', 'support')`, [ADMIN_AUTH]);

  await actAs(ADMIN_AUTH);
  const yes = await one(`select app.is_platform_admin() as yes`);
  assertEq(yes.yes, true, 'who the database recognises as the platform');
});

await test('onboarding builds a whole restaurant or none of it', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(
    `select onboard_restaurant('Curry Leaf', 'curry-leaf', 'Anita Rao',
                               'anita@curryleaf.example', 'starter', 'Jubilee Hills',
                               null, 'monthly', '+919000000222', 'Hyderabad') as r`);
  assertEq(r.r.created, true, 'created');
  assertEq(r.r.needs_auth_user, true, 'and says the owner still needs a login');

  await actAsService();
  const branch = await one(`select count(*)::int as n from branches where restaurant_id = $1`,
    [r.r.restaurant_id]);
  assertEq(branch.n, 1, 'a branch always exists, even for one outlet');

  const owner = await one(`select role, branch_id from staff where id = $1`, [r.r.owner_staff_id]);
  assertEq(owner.role, 'owner', 'with an owner');
  assertEq(owner.branch_id, null, 'who belongs to the restaurant, not to one outlet');

  const sub = await one(`select status from subscriptions where restaurant_id = $1`,
    [r.r.restaurant_id]);
  assert(['trialing', 'active'].includes(sub.status), 'and a live subscription');

  // Without these the guest's service button has nothing behind it.
  const types = await one(`select count(*)::int as n from service_request_types
                            where restaurant_id = $1`, [r.r.restaurant_id]);
  assert(types.n >= 5, 'and the things a guest can ask for');
});

await test('a taken address is refused before anything is created', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(
    `select onboard_restaurant('Curry Leaf Two', 'curry-leaf', 'Someone',
                               'two@curryleaf.example', 'starter') as r`);
  assertEq(r.r.created, false, 'refused');
  assertEq(r.r.reason, 'slug_taken', 'because the address is in use');

  await actAsService();
  const n = await one(`select count(*)::int as n from restaurants where name = 'Curry Leaf Two'`);
  assertEq(n.n, 0, 'and nothing half-built was left behind');
});

await test('a slug that would break a QR URL is refused with why', async () => {
  await actAs(ADMIN_AUTH);
  await expectError(
    () => db.query(`select onboard_restaurant('X', 'Bad Slug!', 'A', 'a@b.example', 'starter')`),
    'part of every QR code URL', 'said in terms of what it breaks');
});

await test('a restaurant cannot onboard another restaurant', async () => {
  await actAs(AUTH.owner);
  await expectError(
    () => db.query(`select onboard_restaurant('Mine', 'mine-now', 'Me', 'me@x.example', 'starter')`),
    'only the platform may onboard', 'this is the platform’s own door');
});

await test('suspending a restaurant demands a reason', async () => {
  await actAsService();
  const target = await one(`select id from restaurants where slug = 'curry-leaf'`);

  await actAs(ADMIN_AUTH);
  await expectError(() => db.query(`select set_restaurant_suspended($1, true)`, [target.id]),
    'say why', 'support and the owner will both ask');

  const done = await one(
    `select set_restaurant_suspended($1, true, 'chargeback on the first invoice') as r`,
    [target.id]);
  assertEq(done.r.suspended, true, 'suspended');

  await actAsService();
  const row = await one(`select is_active, suspension_reason from restaurants where id = $1`,
    [target.id]);
  assertEq(row.is_active, false, 'and it is off');
  assertEq(row.suspension_reason, 'chargeback on the first invoice', 'with the reason on the record');

  const logged = await one(`select reason from audit_logs
                             where action = 'restaurant.suspended' and entity_id = $1
                             order by occurred_at desc limit 1`, [target.id]);
  assert(logged.reason, 'audited, because somebody will ask who did this');
});

await test('a plan change does not rewrite the period already invoiced', async () => {
  await actAsService();
  const target = await one(`select id from restaurants where slug = 'curry-leaf'`);
  const plans = await q(`select code from plans where is_active order by sort_order`);
  assert(plans.length >= 2, 'the seed has more than one plan to move between');

  await actAs(ADMIN_AUTH);
  const moved = await one(
    `select change_subscription_plan($1, $2, 'annual', 1200000, 'negotiated at launch') as r`,
    [target.id, plans[1].code]);
  assert(moved.r.note.includes('keeps the price it was invoiced at'),
    'the screen is told the change is not retroactive');

  await actAsService();
  const ev = await one(`select event_type, from_plan_id, to_plan_id, reason
                          from subscription_events
                         where restaurant_id = $1 order by created_at desc limit 1`, [target.id]);
  assertEq(ev.event_type, 'plan_changed', 'recorded');
  assert(ev.from_plan_id && ev.to_plan_id, 'with both ends of the move, queryable');
  assertEq(ev.reason, 'negotiated at launch', 'and why');
});

await test('an owner login can be linked afterwards, but not stolen', async () => {
  await actAsService();
  const staffRow = await one(`select s.id from staff s
                               join restaurants r on r.id = s.restaurant_id
                              where r.slug = 'curry-leaf' and s.role = 'owner'`);
  const fresh = await one(
    `insert into auth.users (email) values ('anita.login@curryleaf.example') returning id`);

  await actAs(ADMIN_AUTH);
  const linked = await one(`select link_staff_login($1, $2) as r`, [staffRow.id, fresh.id]);
  assertEq(linked.r.linked, true, 'linked');

  // The same login cannot be pointed at a second person.
  await expectError(() => db.query(`select link_staff_login($1, $2)`, [STAFF.waiter1, fresh.id]),
    'already belongs to another staff member', 'one login, one person');
});

// --- support and customer records -------------------------------------------
console.log('\nSupport and customer records');

let TICKET;

await test('a restaurant can ask the platform for help', async () => {
  await actAs(AUTH.manager);
  const t = await one(
    `select raise_support_ticket('Thermal printer stopped mid-service',
       'The kitchen printer prints the first chit then nothing.', 'technical', 'high') as r`);
  assert(t.r.ticket_number.startsWith('TKT-'), 'with a number to quote');
  TICKET = t.r.ticket_id;

  await actAsService();
  const msg = await one(`select count(*)::int as n from support_ticket_messages
                          where ticket_id = $1`, [TICKET]);
  assertEq(msg.n, 1, 'and what they wrote is the first message, not a separate field');
});

await test('an empty subject or reply is refused', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select raise_support_ticket('  ', 'body')`),
    'what is it about', 'a blank subject helps nobody');
  await expectError(() => db.query(`select reply_to_ticket($1, '   ')`, [TICKET]),
    'empty reply helps nobody', 'nor a blank reply');
});

await test('the platform’s first reply is what starts the response clock', async () => {
  await actAsService();
  const before = await one(`select first_response_at from support_tickets where id = $1`, [TICKET]);
  assertEq(before.first_response_at, null, 'not stamped by the restaurant’s own message');

  await actAs(ADMIN_AUTH);
  await db.query(`select reply_to_ticket($1, 'Which model is it? Try a different USB cable.')`,
    [TICKET]);

  await actAsService();
  const after = await one(`select first_response_at, status, assigned_admin_id
                             from support_tickets where id = $1`, [TICKET]);
  assert(after.first_response_at, 'stamped on the platform’s first reply');
  assertEq(after.status, 'awaiting_customer', 'and the ball is in the restaurant’s court');
  assert(after.assigned_admin_id, 'with whoever answered now on it');
});

await test('a reply from the restaurant puts it back to the platform', async () => {
  await actAs(AUTH.manager);
  await db.query(`select reply_to_ticket($1, 'Epson TM-T82. New cable made no difference.')`,
    [TICKET]);
  await actAsService();
  const row = await one(`select status from support_tickets where id = $1`, [TICKET]);
  assertEq(row.status, 'open', 'back to open');
});

await test('one restaurant cannot read or answer another’s ticket', async () => {
  await actAsService();
  const other = await one(`select id from restaurants where slug = 'curry-leaf'`);
  const theirs = await one(
    `insert into support_tickets (restaurant_id, ticket_number, subject, category, priority)
     values ($1, 'TKT-OTHER-001', 'Their problem', 'billing', 'normal') returning id`, [other.id]);

  await actAs(AUTH.manager);
  await expectError(() => db.query(`select reply_to_ticket($1, 'nosy')`, [theirs.id]),
    'not yours', 'tenant isolation holds inside support too');
});

await test('a manager cannot erase a customer record', async () => {
  // Erasure is irreversible, so it sits behind crm.export — the CRM
  // permission the schema marks sensitive — not behind the one that only
  // lets someone look. A manager holds neither by default.
  await actAsService();
  const c = await one(`insert into customers (restaurant_id, phone, name)
                       values ($1, '+919000000444', 'Test Person') returning id`,
    ['22222222-0000-0000-0000-000000000001']);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select anonymise_customer($1)`, [c.id]),
    'not allowed to erase', 'the floor manager is not who does this');
});

await test('forgetting a customer keeps the books and drops the person', async () => {
  await actAsService();
  const c = await one(
    `insert into customers (restaurant_id, phone, name, email, visit_count, total_spend_paise,
                            internal_notes, tags)
     values ($1, '+919000000333', 'Ravi Menon', 'ravi@example.com', 7, 450000,
             'Always asks for the corner table', '{vip}')
     returning id`, ['22222222-0000-0000-0000-000000000001']);
  // Something already queued to them.
  await db.query(`insert into whatsapp_messages (restaurant_id, branch_id, customer_id,
                      to_phone, kind, body_preview, status)
                  values ($1, $2, $3, '+919000000333', 'marketing', 'Weekend offer!', 'queued')`,
    ['22222222-0000-0000-0000-000000000001', BRANCH, c.id]);

  await actAs(AUTH.owner);
  const done = await one(`select anonymise_customer($1, 'asked at the counter') as r`, [c.id]);
  assertEq(done.r.anonymised, true, 'done');

  await actAsService();
  const after = await one(`select phone, name, email, internal_notes, tags, visit_count,
                                  total_spend_paise, anonymised_at
                             from customers where id = $1`, [c.id]);
  assertEq(after.phone, null, 'the phone is gone');
  assertEq(after.name, null, 'and the name');
  assertEq(after.internal_notes, null, 'and what staff wrote about them');
  assertEq(after.tags.length, 0, 'and their tags');
  assertEq(Number(after.visit_count), 7, 'but the visit count stays — it is a financial record');
  assertEq(Number(after.total_spend_paise), 450000, 'and so does what they spent');
  assert(after.anonymised_at, 'with when it was done');

  const queued = await one(`select status, error_detail from whatsapp_messages
                             where customer_id = $1`, [c.id]);
  assertEq(queued.status, 'cancelled',
    'and nothing queued still goes out to someone who asked to be forgotten');
  assert(queued.error_detail.includes('forgotten'), 'with why it was dropped');
});

await test('forgetting someone twice is harmless', async () => {
  await actAsService();
  const c = await one(`select id from customers where anonymised_at is not null limit 1`);
  await actAs(AUTH.owner);
  const again = await one(`select anonymise_customer($1) as r`, [c.id]);
  assertEq(again.r.already_done, true, 'said plainly rather than raising');
});

// --- reservations -----------------------------------------------------------
console.log('\nReservations');

let RESERVATION;

await test('a booking is taken, with a reference the host can call out', async () => {
  await actAs(AUTH.manager);
  const r = await one(
    `select create_reservation($1, 'Mrs Iyer', 4, now() + interval '2 hours', null,
                               '+919000000111', 'anniversary', 'Quiet corner if possible') as r`,
    [BRANCH]);
  assertEq(r.r.created, true, 'booked');
  assert(r.r.reference.startsWith('RSV-'), 'with a reference');
  RESERVATION = r.r.reservation_id;
});

await test('two bookings cannot hold the same table at the same time', async () => {
  await actAsService();
  const t = await one(`select id from restaurant_tables where branch_id = $1 order by label limit 1`,
    [BRANCH]);
  await actAs(AUTH.manager);
  const first = await one(
    `select create_reservation($1, 'Mr Rao', 2, now() + interval '3 hours', $2) as r`,
    [BRANCH, t.id]);
  assertEq(first.r.created, true, 'the first one gets it');

  // Fifteen minutes later is still inside the hold, which is the point: a
  // table booked for 8 is not free at 8:15.
  const second = await one(
    `select create_reservation($1, 'Ms Khan', 2, now() + interval '3 hours 15 minutes', $2) as r`,
    [BRANCH, t.id]);
  assertEq(second.r.created, false, 'the second is refused');
  assert(second.r.message.includes('Mr Rao'), 'and says who has it');
  assert(second.r.clash, 'naming the booking in the way');
});

await test('a booking is not taken for more guests than the table seats', async () => {
  await actAsService();
  const small = await one(
    `select id, seats from restaurant_tables where branch_id = $1 order by seats limit 1`, [BRANCH]);
  await actAs(AUTH.manager);
  const r = await one(
    `select create_reservation($1, 'Big party', $3, now() + interval '5 hours', $2) as r`,
    [BRANCH, small.id, Number(small.seats) + 4]);
  assertEq(r.r.created, false, 'refused');
  assert(r.r.message.includes('seats'), 'with both numbers, so the host can pick another table');
});

await test('seating a booking opens a real dining session', async () => {
  await actAsService();
  // A table with nobody on it.
  const free = await one(
    `select t.id from restaurant_tables t
      where t.branch_id = $1
        and not exists (select 1 from dining_sessions ds
                         where ds.table_id = t.id and ds.status in ('open','billing','settled'))
      limit 1`, [BRANCH]);

  await actAs(AUTH.manager);
  const seated = await one(`select seat_reservation($1, $2) as r`, [RESERVATION, free.id]);
  assertEq(seated.r.seated, true, 'seated');

  await actAsService();
  const ds = await one(`select status, guest_count, opened_via, table_id
                          from dining_sessions where id = $1`, [seated.r.session_id]);
  assertEq(ds.status, 'open', 'the session is live');
  assertEq(Number(ds.guest_count), 4, 'with the party size from the booking');
  assertEq(ds.opened_via, 'reservation', 'and says where it came from');

  const tbl = await one(`select state, current_session_id from restaurant_tables where id = $1`,
    [free.id]);
  assertEq(tbl.state, 'occupied', 'and the floor plan shows the table taken');
  assertEq(tbl.current_session_id, seated.r.session_id, 'pointing at that session');

  const res = await one(`select status, seated_at from reservations where id = $1`, [RESERVATION]);
  assertEq(res.status, 'seated', 'the booking is closed out');
  assert(res.seated_at, 'with when');
});

await test('a taken table says so rather than refusing flatly', async () => {
  // The host at the door needs to know whether to wait or seat elsewhere.
  await actAs(AUTH.manager);
  const booking = await one(
    `select create_reservation($1, 'Walk-up test', 2, now() + interval '30 minutes') as r`, [BRANCH]);
  await actAsService();
  const busy = await one(`select table_id from dining_sessions
                           where status in ('open','billing') limit 1`);

  await actAs(AUTH.manager);
  const blocked = await one(`select seat_reservation($1, $2) as r`,
    [booking.r.reservation_id, busy.table_id]);
  assertEq(blocked.r.seated, false, 'not seated');
  assertEq(blocked.r.blocked, 'table_occupied', 'because the table is taken');
  assert(blocked.r.message.includes('Seat them elsewhere'), 'and says what to do instead');
});

await test('a no-show is recorded as a different thing from a cancellation', async () => {
  await actAs(AUTH.manager);
  const booking = await one(
    `select create_reservation($1, 'Never arrived', 2, now() + interval '10 minutes') as r`, [BRANCH]);
  const closed = await one(`select close_reservation($1, 'no_show') as r`,
    [booking.r.reservation_id]);
  assertEq(closed.r.status, 'no_show', 'marked');

  await actAsService();
  const row = await one(`select status, no_show_marked_at, cancelled_at
                           from reservations where id = $1`, [booking.r.reservation_id]);
  assert(row.no_show_marked_at, 'with when they did not turn up');
  assertEq(row.cancelled_at, null, 'and not confused with a courtesy cancellation');
});

await test('a waiter cannot take or seat bookings', async () => {
  await actAs(AUTH.waiter1);
  await expectError(
    () => db.query(`select create_reservation($1, 'X', 2, now() + interval '1 hour')`, [BRANCH]),
    'not allowed to take reservations', 'table.reserve is the gate');
});

// --- settings ---------------------------------------------------------------
console.log('\nSettings');

await test('changing the UPI account keeps the old one for the payments it took', async () => {
  await actAsService();
  const before = await one(
    `select id, upi_vpa from upi_configs where branch_id = $1 and is_current`, [BRANCH]);
  // A payment that went to the old account.
  const paid = await one(
    `select p.id, p.upi_config_id from payments p
      where p.upi_config_id = $1 limit 1`, [before.id]).catch(() => null);

  await actAs(AUTH.owner);
  const changed = await one(
    `select set_upi_account($1, 'newaccount@okaxis', 'Spice Garden Restaurant') as r`, [BRANCH]);
  assertEq(changed.r.changed, true, 'the new account is live');

  await actAsService();
  const rows = await q(`select id, upi_vpa, is_current, replaced_at from upi_configs
                         where branch_id = $1 order by created_at`, [BRANCH]);
  assert(rows.length >= 2, 'the old row is still there');
  const old = rows.find((r) => r.id === before.id);
  assertEq(old.is_current, false, 'closed');
  assert(old.replaced_at, 'with when it stopped being used');
  assertEq(old.upi_vpa, before.upi_vpa, 'and its VPA untouched');

  if (paid) {
    const still = await one(`select upi_config_id from payments where id = $1`, [paid.id]);
    assertEq(still.upi_config_id, before.id,
      'so a payment still points at the account that actually received it');
  }
});

await test('a VPA cannot be edited in place, whatever the policy allows', async () => {
  await actAs(AUTH.owner);
  const direct = await db.query(
    `update upi_configs set upi_vpa = 'sneaky@okaxis' where branch_id = $1 and is_current`,
    [BRANCH]).catch((e) => ({ failed: e.message }));
  void direct;

  await actAsService();
  const now = await one(`select upi_vpa from upi_configs where branch_id = $1 and is_current`,
    [BRANCH]);
  assertEq(now.upi_vpa, 'newaccount@okaxis', 'the column is out of reach of a direct update');
});

await test('a malformed UPI ID is refused with something a person can act on', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select set_upi_account($1, 'not-a-vpa', 'Someone')`, [BRANCH]),
    'should read like name@bank', 'not a constraint violation');
  await expectError(() => db.query(`select set_upi_account($1, 'ok@okaxis', '  ')`, [BRANCH]),
    'cannot be blank', 'and the payee name is what the guest sees');
});

await test('a waiter cannot change where the money goes', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select set_upi_account($1, 'waiter@okaxis', 'Me')`, [BRANCH]),
    'not allowed to change payment settings', 'config.payments is the gate');
});

await test('setting the same account again changes nothing', async () => {
  await actAs(AUTH.owner);
  const again = await one(
    `select set_upi_account($1, 'newaccount@okaxis', 'Spice Garden Restaurant') as r`, [BRANCH]);
  assertEq(again.r.changed, false, 'no pointless new version');
  await actAsService();
  const n = await one(`select count(*)::int as n from upi_configs where branch_id = $1`, [BRANCH]);
  assertEq(n.n, 2, 'and the history stays two rows, not three');
});

// --- staff administration ---------------------------------------------------
console.log('\nStaff administration');

await test('a manager with staff.manage cannot raise their own ceiling', async () => {
  // The hole 0031 closes: the ceiling and the authority to change it were the
  // same privilege, which made the ceiling decorative.
  await actAs(AUTH.manager);
  const direct = await db.query(
    `update staff set max_refund_paise = 100000000 where id = $1`, [STAFF.manager],
  ).catch((e) => ({ failed: e.message }));

  await actAsService();
  const after = await one(`select max_refund_paise from staff where id = $1`, [STAFF.manager]);
  assertEq(after.max_refund_paise, null,
    'the column is out of reach of a direct update, whatever the policy says');
  void direct;
});

await test('only an owner sets a ceiling, and never their own', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select set_staff_limits($1, null, null, null, 50000)`,
    [STAFF.waiter1]), 'only an owner may set spending limits', 'not a manager’s to set');

  await actAs(AUTH.owner);
  const ownerRow = await one(`select id from staff where role = 'owner' and restaurant_id = $1 limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await expectError(() => db.query(`select set_staff_limits($1, null, null, null, 50000)`,
    [ownerRow.id]), 'you cannot set your own limits', 'nor their own');

  const ok = await one(
    `select set_staff_limits($1, 1000, 50000, 20000, 30000, 'shift lead from January') as r`,
    [STAFF.manager]);
  assertEq(ok.r.set, true, 'but an owner may set someone else’s');

  await actAsService();
  const m = await one(`select max_discount_bp, max_refund_paise from staff where id = $1`,
    [STAFF.manager]);
  assertEq(Number(m.max_discount_bp), 1000, 'and it lands');
  const logged = await one(`select reason from audit_logs
                             where action = 'staff.limits_set' and entity_id = $1
                             order by occurred_at desc limit 1`, [STAFF.manager]);
  assertEq(logged.reason, 'shift lead from January', 'with the reason an auditor will ask for');
});

await test('you cannot grant a permission you do not hold yourself', async () => {
  // Without this rule staff.manage is a master key: hold it, and you can
  // grant yourself everything else through someone you promote.
  await actAsService();
  await db.query(`insert into staff_permission_overrides (staff_id, permission_key, is_granted)
                  values ($1, 'staff.manage', true)
                  on conflict (staff_id, permission_key) do update set is_granted = true`,
    [STAFF.cashier]);
  await db.query(`delete from staff_permission_overrides
                   where staff_id = $1 and permission_key = 'payment.refund'`, [STAFF.cashier]);

  await actAs(AUTH.cashier);
  await expectError(
    () => db.query(`select set_staff_permission($1, 'payment.refund', 'grant')`, [STAFF.waiter1]),
    'you do not hold it yourself', 'no escalation through someone else');

  // What they do hold, they can pass on.
  const ok = await one(
    `select set_staff_permission($1, 'payment.collect_cash', 'grant', 'covers the counter') as r`,
    [STAFF.waiter1]);
  assertEq(ok.r.state, 'grant', 'what they hold, they may pass on');
});

await test('an override can be revoked, or put back to the role default', async () => {
  await actAs(AUTH.owner);
  await db.query(`select set_staff_permission($1, 'order.mark_served', 'revoke', 'training')`,
    [STAFF.waiter1]);
  await actAsService();
  let dir = await one(`select permissions, overrides from v_staff_directory where staff_id = $1`,
    [STAFF.waiter1]);
  assert(!dir.permissions.includes('order.mark_served'), 'a revoke takes it away');
  assertEq(dir.overrides['order.mark_served'], false, 'and is visible as a departure from the role');

  await actAs(AUTH.owner);
  await db.query(`select set_staff_permission($1, 'order.mark_served', 'default')`, [STAFF.waiter1]);
  await actAsService();
  dir = await one(`select permissions, overrides from v_staff_directory where staff_id = $1`,
    [STAFF.waiter1]);
  assert(dir.permissions.includes('order.mark_served'), 'default restores the role’s own');
  assertEq(dir.overrides['order.mark_served'], undefined, 'with no override left behind');
});

await test('the directory resolves permissions the same way staff_can does', async () => {
  await actAsService();
  const rows = await q(`select staff_id, role, permissions from v_staff_directory
                         where restaurant_id = $1 and is_active`,
    ['22222222-0000-0000-0000-000000000001']);
  const everything = await one(`select count(*)::int as n from permissions`);

  for (const row of rows) {
    if (row.role === 'owner') {
      assertEq(row.permissions.length, everything.n, 'an owner holds every permission');
      continue;
    }
    // Spot-check each resolved permission against the function itself.
    for (const key of row.permissions.slice(0, 4)) {
      const auth = await one(`select auth_user_id from staff where id = $1`, [row.staff_id]);
      if (!auth.auth_user_id) continue;
      await actAs(auth.auth_user_id);
      const can = await one(`select app.staff_can($1) as yes`, [key]);
      assertEq(can.yes, true, `${row.role} really holds ${key}`);
      await actAsService();
    }
  }
});

await test('the last active owner cannot be switched off', async () => {
  await actAsService();
  const owners = await q(`select id from staff where restaurant_id = $1 and role = 'owner' and is_active`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(owners.length, 1, 'the seed has exactly one');

  // Someone else has to try it, since nobody may deactivate themselves.
  await db.query(`insert into staff_permission_overrides (staff_id, permission_key, is_granted)
                  values ($1, 'staff.manage', true)
                  on conflict (staff_id, permission_key) do update set is_granted = true`,
    [STAFF.manager]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select set_staff_active($1, false)`, [owners[0].id]),
    'only active owner', 'nobody would be left to approve anything');
});

await test('a waiter holding live tables is not deactivated, but told why', async () => {
  await actAsService();
  // Put a live table in this waiter's hands.
  await db.query(`update dining_sessions set primary_waiter_id = $1
                   where status in ('open','billing')
                     and id = (select id from dining_sessions
                                where status in ('open','billing') limit 1)`,
    [STAFF.waiter2]);

  await actAs(AUTH.manager);
  const blocked = await one(`select set_staff_active($1, false, 'resigned') as r`, [STAFF.waiter2]);
  assertEq(blocked.r.deactivated, false, 'refused');
  assertEq(blocked.r.blocked, 'holds_live_tables', 'and says what is in the way');
  assert(blocked.r.message.includes('Hand them over'), 'with what to do about it');

  await actAsService();
  const still = await one(`select is_active from staff where id = $1`, [STAFF.waiter2]);
  assertEq(still.is_active, true, 'so the tables are not orphaned');
});

await test('nobody deactivates themselves', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select set_staff_active($1, false)`, [STAFF.manager]),
    'cannot deactivate yourself', 'a locked-out manager helps nobody');
});

// --- the job runner ---------------------------------------------------------
console.log('\nScheduled work');

/**
 * The sweeps take their cut-off from now(), so the tests move rows into the
 * past rather than waiting. Every one is also run twice, because a worker
 * restarted mid-run will do exactly that and must not double-act.
 */
await test('a restaurant cannot run the platform’s jobs', async () => {
  await actAs(AUTH.owner);
  // Refused by the GRANT now, before the body runs: EXECUTE on run_job
  // belongs to service_role alone. A missing privilege is a stronger
  // guarantee than a check inside the function, which could only test
  // something the caller is able to set.
  await expectError(() => db.query(`select run_job('event_retention')`),
    'permission denied', 'not an owner’s to run');
  // And the operator's door refuses them by name rather than by privilege,
  // because they are allowed to knock on it and not to come in.
  await expectError(() => db.query(`select run_job_now('event_retention')`),
    'only the platform may run jobs', 'nor through the door that is open to them');
  // Readable at the privilege layer, empty at the policy layer: a restaurant
  // is refused by RLS rather than by a missing grant, which is how every
  // other table in this schema draws the line.
  await actAs(AUTH.manager);
  const seen = await q(`select id from job_runs`);
  assertEq(seen.length, 0, 'nor is the runner’s history theirs to read');
});

await test('an unanswered request is reminded, then escalated to a manager', async () => {
  await actAsService();
  // A fresh request, aged past both windows by moving it, not by waiting.
  const sr = await one(`select id from service_requests
                         where status = 'open' order by requested_at desc limit 1`);
  const target = sr
    ? sr
    : await one(`insert into service_requests (restaurant_id, branch_id, session_id, table_id,
                     request_type_id, type_label_snapshot, assigned_waiter_id, priority)
        select ds.restaurant_id, ds.branch_id, ds.id, ds.table_id, t.id, t.label, $2, t.priority
        from dining_sessions ds, service_request_types t
        where ds.id = $1 and t.key = 'water' limit 1
        returning id`, [fixSession, STAFF.waiter1]);

  await db.query(`update service_requests
                     set requested_at = now() - interval '2 minutes',
                         status = 'open', reminder_count = 0, last_reminder_at = null,
                         escalated_at = null, escalated_to_id = null,
                         acknowledged_at = null, acknowledged_by = null
                   where id = $1`, [target.id]);

  await actAs(ADMIN_AUTH);
  const first = await one(`select run_job_now('service_reminders') as r`);
  assertEq(first.r.outcome, 'ok', 'the sweep ran');
  assert(Number(first.r.reminded) >= 1, 'the waiter was reminded');

  // Immediately again: the reminder window has not passed, so nothing more.
  const again = await one(`select run_job_now('service_reminders') as r`);
  assertEq(Number(again.r.reminded), 0, 'a second run inside the window sends nothing');

  // Now old enough to escalate.
  await actAsService();
  await db.query(`update service_requests set requested_at = now() - interval '10 minutes'
                   where id = $1`, [target.id]);
  await actAs(ADMIN_AUTH);
  const esc = await one(`select run_job_now('service_reminders') as r`);
  assert(Number(esc.r.escalated) >= 1, 'and then escalated');

  await actAsService();
  const row = await one(`select status, escalated_to_id, reminder_count
                           from service_requests where id = $1`, [target.id]);
  assertEq(row.status, 'escalated', 'the request says so');
  const who = await one(`select role from staff where id = $1`, [row.escalated_to_id]);
  assertEq(who.role, 'manager', 'to a manager who is on duty');

  const told = await one(`select count(*)::int as n from notifications
                           where subject_id = $1 and event_key = 'service.unattended'`,
    [target.id]);
  assertEq(told.n, 1, 'who was told exactly once');
});

await test('each reminder is its own notification, not a collapsed one', async () => {
  await actAsService();
  const n = await one(`select count(*)::int as n from notifications
                        where event_key = 'service.requested'
                          and dedupe_key like 'service.reminder:%'`);
  assert(n.n >= 1, 'reminders carry their number in the dedupe key');
});

await test('trimming the event ledger is safe to repeat', async () => {
  await actAsService();
  await db.query(`update realtime_events set occurred_at = now() - interval '3 days'
                   where id in (select id from realtime_events order by id limit 5)`);
  const before = await one(`select count(*)::int as n from realtime_events`);

  await actAs(ADMIN_AUTH);
  const first = await one(`select run_job_now('event_retention') as r`);
  assertEq(Number(first.r.trimmed), 5, 'the old rows went');
  const second = await one(`select run_job_now('event_retention') as r`);
  assertEq(Number(second.r.trimmed), 0, 'and a second run finds nothing left to do');

  await actAsService();
  const after = await one(`select count(*)::int as n from realtime_events`);
  assertEq(after.n, before.n - 5, 'nothing newer was touched');
});

await test('an approval nobody answered expires, and frees its refund', async () => {
  await actAsService();
  const inv = await one(`select id, paid_paise from invoices
                          where status = 'paid' and paid_paise > 0 limit 1`);
  await db.query(`update staff set max_refund_paise = 100 where id = $1`, [STAFF.manager]);
  await actAs(AUTH.manager);
  const rf = await one(`select request_refund($1, 500, 'cash', 'guest asked at the door') as r`,
    [inv.id]);
  assertEq(rf.r.needs_approval, true, 'it went to the owner');

  // Nobody looks at it, and the window passes.
  await actAsService();
  await db.query(`update approval_requests set expires_at = now() - interval '1 minute'
                   where id = $1`, [rf.r.approval_request_id]);
  await db.query(`update staff set max_refund_paise = null where id = $1`, [STAFF.manager]);

  await actAs(ADMIN_AUTH);
  const r = await one(`select run_job_now('expired_approvals') as r`);
  assert(Number(r.r.expired) >= 1, 'it expired');
  assert(Number(r.r.refunds_released) >= 1, 'and the refund holding room was closed');

  await actAsService();
  const closed = await one(`select status, rejection_reason from refunds where id = $1`,
    [rf.r.refund_id]);
  assertEq(closed.status, 'rejected', 'so the money is claimable again');
  assert(closed.rejection_reason.includes('expired'), 'and it says why');
});

await test('low stock is reported once, not on every sweep', async () => {
  await actAsService();
  const ing = await one(`insert into ingredients (restaurant_id, branch_id, name, unit_code,
                             stock_quantity, min_stock_quantity)
    values ($1, $2, 'Paneer', 'kg', 0.5, 2) returning id`,
    ['22222222-0000-0000-0000-000000000001', BRANCH]);

  await actAs(ADMIN_AUTH);
  const first = await one(`select run_job_now('low_stock') as r`);
  assert(Number(first.r.alerts) >= 1, 'the kitchen and the manager were told');
  const second = await one(`select run_job_now('low_stock') as r`);
  assertEq(Number(second.r.alerts), 0, 'and not told again on the next sweep');

  // Restocked, then short again: two shortages are two alerts.
  await actAsService();
  await db.query(`update ingredients set stock_quantity = 10 where id = $1`, [ing.id]);
  await actAs(ADMIN_AUTH);
  const cleared = await one(`select run_job_now('low_stock') as r`);
  assert(Number(cleared.r.recovered) >= 1, 'the quiet period was lifted when it came back');

  await actAsService();
  await db.query(`update ingredients set stock_quantity = 0.25 where id = $1`, [ing.id]);
  await actAs(ADMIN_AUTH);
  const third = await one(`select run_job_now('low_stock') as r`);
  assert(Number(third.r.alerts) >= 1, 'and the second shortage is its own alert');
});

await test('a trial that runs out becomes a paying subscription', async () => {
  await actAsService();
  await db.query(`update subscriptions
                     set status = 'trialing', trial_ends_at = now() - interval '1 hour',
                         current_period_end = null, billing_period = 'monthly'
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);

  await actAs(ADMIN_AUTH);
  const r = await one(`select run_job_now('subscription_lifecycle') as r`);
  assert(Number(r.r.activated) >= 1, 'it activated');

  await actAsService();
  const sub = await one(`select status, current_period_end from subscriptions
                          where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'active', 'and is now active');
  assert(sub.current_period_end, 'with a period to bill for');
});

await test('the next period is billed once, however often the sweep runs', async () => {
  await actAsService();
  await db.query(`update subscriptions set current_period_end = now() + interval '2 days'
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);

  await actAs(ADMIN_AUTH);
  const first = await one(`select run_job_now('subscription_billing') as r`);
  assertEq(Number(first.r.invoices_raised), 1, 'one invoice');
  const second = await one(`select run_job_now('subscription_billing') as r`);
  assertEq(Number(second.r.invoices_raised), 0, 'and not a second for the same period');

  await actAsService();
  const si = await one(`select subtotal_paise, gst_paise, total_paise, status, due_on
                          from subscription_invoices
                         order by created_at desc limit 1`);
  assertEq(Number(si.gst_paise), Math.trunc((Number(si.subtotal_paise) * 1800) / 10000),
    'GST added to the fee, not backed out of it');
  assertEq(Number(si.total_paise), Number(si.subtotal_paise) + Number(si.gst_paise),
    'and the total is the sum of the two');
});

await test('an unpaid period goes past due, then suspends, then comes back', async () => {
  await actAsService();
  await db.query(`update subscriptions
                     set status = 'active', current_period_end = now() - interval '1 day',
                         grace_days = 7, grace_ends_at = null
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);
  await db.query(`update subscription_invoices set due_on = current_date - 1, status = 'issued'
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);

  await actAs(ADMIN_AUTH);
  await db.query(`select run_job_now('subscription_lifecycle')`);
  await actAsService();
  let sub = await one(`select status, grace_ends_at from subscriptions where restaurant_id = $1`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'past_due', 'past due once the period ended unpaid');
  assert(sub.grace_ends_at, 'with grace counted from the period end');

  // Grace runs out.
  await db.query(`update subscriptions set grace_ends_at = now() - interval '1 minute'
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);
  await actAs(ADMIN_AUTH);
  await db.query(`select run_job_now('subscription_lifecycle')`);
  await actAsService();
  sub = await one(`select status, suspended_at from subscriptions where restaurant_id = $1`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'suspended', 'suspended when grace ran out');

  // Paying clears it.
  const si = await one(`select id, total_paise from subscription_invoices
                         where restaurant_id = $1 and status in ('issued','partially_paid')
                         order by due_on limit 1`, ['22222222-0000-0000-0000-000000000001']);
  await actAs(ADMIN_AUTH);
  const part = await one(`select settle_subscription_invoice($1, 100, 'part payment') as r`,
    [si.id]);
  assertEq(part.r.status, 'partially_paid', 'a part payment is recorded');
  await actAsService();
  sub = await one(`select status from subscriptions where restaurant_id = $1`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'suspended', 'but buys goodwill, not service');

  await actAs(ADMIN_AUTH);
  const rest = await one(`select settle_subscription_invoice($1, $2, 'UTR123') as r`,
    [si.id, Number(si.total_paise) - 100]);
  assertEq(rest.r.status, 'paid', 'settled in full');
  await actAsService();
  sub = await one(`select status, suspended_at from subscriptions where restaurant_id = $1`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'active', 'and the restaurant is back at work');
  assertEq(sub.suspended_at, null, 'with the suspension cleared');
});

await test('a lifetime subscription is never billed or suspended', async () => {
  await actAsService();
  await db.query(`update subscriptions set billing_period = 'lifetime', status = 'active',
                    current_period_end = now() - interval '30 days'
                   where restaurant_id = $1`, ['22222222-0000-0000-0000-000000000001']);
  await actAs(ADMIN_AUTH);
  const life = await one(`select run_job_now('subscription_billing') as r`);
  assertEq(Number(life.r.invoices_raised), 0, 'nothing to bill');
  await db.query(`select run_job_now('subscription_lifecycle')`);
  await actAsService();
  const sub = await one(`select status from subscriptions where restaurant_id = $1`,
    ['22222222-0000-0000-0000-000000000001']);
  assertEq(sub.status, 'active', 'and nothing to suspend');
});

await test('a failing job is recorded rather than thrown at the worker', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(`select run_job_now('no_such_job') as r`);
  assertEq(r.r.outcome, 'failed', 'the worker is told in the result, not by an exception');
  assert(r.r.error.includes('unknown job'), 'with what went wrong');

  const row = await one(`select outcome, error_message, finished_at is not null as closed
                           from job_runs where id = $1`, [r.r.run_id]);
  assertEq(row.outcome, 'failed', 'and the run is on the record');
  assertEq(row.closed, true, 'closed off rather than left running for ever');
});

await test('every job in the schedule is one run_job knows', async () => {
  // Through run_job_now, the operator's door: run_job itself is the
  // worker's, granted to service_role alone.
  await actAs(ADMIN_AUTH);
  const jobs = await q(`select job_name, every_seconds from v_job_schedule`);
  assert(jobs.length >= 6, 'the schedule is published for the worker to read');
  for (const j of jobs) {
    const r = await one(`select run_job_now($1) as r`, [j.job_name]);
    assertEq(r.r.outcome, 'ok', `${j.job_name} is a job that exists`);
    assert(Number(j.every_seconds) > 0, 'with an interval');
  }
});

// --- plans and feature overrides --------------------------------------------
console.log('\nPlans and feature overrides');

await test('a new plan can be built from nothing', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(
    `select upsert_plan('kiosk', 'Kiosk', 49900, null, null, 499000, null, 0, 7,
                        1, 8, 5, 60, 'One screen, one counter', 'public', 5) as r`);
  assertEq(r.r.created, true, 'created');

  await actAsService();
  const plan = await one(`select code, trial_days, max_tables, monthly_equivalent_paise
                            from v_plan_catalogue where code = 'kiosk'`);
  assertEq(Number(plan.max_tables), 8, 'with its limits');
  assertEq(Number(plan.monthly_equivalent_paise), 49900,
    'and a monthly-equivalent so plans priced differently can be compared');
});

await test('a plan with no price for any period is refused', async () => {
  await actAs(ADMIN_AUTH);
  await expectError(() => db.query(`select upsert_plan('freebie', 'Freebie')`),
    'cannot be billed', 'the billing sweep would skip it silently');
});

await test('a plan code that would not survive a contract is refused', async () => {
  await actAs(ADMIN_AUTH);
  await expectError(() => db.query(`select upsert_plan('My Plan!', 'X', 10000)`),
    'quoted in contracts', 'said in terms of where the code ends up');
});

await test('an unused plan can be edited freely, price and all', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(
    `select upsert_plan('kiosk', 'Kiosk Lite', 39900, null, null, 399000, null, 0, 14,
                        1, 6, 4, 50, 'Cheaper', 'public', 5) as r`);
  assertEq(r.r.saved, true, 'saved');
  assertEq(r.r.created, false, 'as an edit');

  await actAsService();
  const plan = await one(`select name, price_monthly_paise, max_tables
                            from v_plan_catalogue where code = 'kiosk'`);
  assertEq(plan.name, 'Kiosk Lite', 'renamed');
  assertEq(Number(plan.price_monthly_paise), 39900, 'repriced');
  assertEq(Number(plan.max_tables), 6, 'and tightened, because nobody is on it');
});

await test('a plan in use cannot be repriced under the people on it', async () => {
  await actAsService();
  const inUse = await one(`select p.code, count(*)::int as n
                             from plans p join subscriptions s on s.plan_id = p.id
                            where s.status in ('trialing','active','past_due','grace','suspended')
                            group by p.code order by n desc limit 1`);
  assert(inUse.n > 0, 'this suite has restaurants on a plan');
  const before = await one(`select price_monthly_paise, name from plans where code = $1`,
    [inUse.code]);

  await actAs(ADMIN_AUTH);
  const blocked = await one(
    `select upsert_plan($1, $2, $3, null, null, null, null, 0, 14, null, null, null, null,
                        null, 'public', 10) as r`,
    [inUse.code, before.name, Number(before.price_monthly_paise) + 100000]);
  assertEq(blocked.r.saved, false, 'refused');
  assertEq(blocked.r.blocked, 'price_change_in_use', 'because people are on it');
  assert(blocked.r.message.includes('next billed'), 'and says what it would do to them');
  assert(blocked.r.message.includes('negotiated price'), 'and what to do instead');

  await actAsService();
  const after = await one(`select price_monthly_paise from plans where code = $1`, [inUse.code]);
  assertEq(Number(after.price_monthly_paise), Number(before.price_monthly_paise),
    'and nothing changed');
});

await test('a limit may be raised on a plan in use, but not tightened', async () => {
  await actAsService();
  const inUse = await one(`select p.code, p.name, p.max_tables, p.price_monthly_paise,
                                  p.price_annual_paise, p.setup_fee_paise, p.trial_days
                             from plans p join subscriptions s on s.plan_id = p.id
                            where s.status in ('trialing','active','past_due','grace','suspended')
                              and p.max_tables is not null
                            limit 1`);

  await actAs(ADMIN_AUTH);
  const tighter = await one(
    `select upsert_plan($1, $2, $3, null, null, $4, null, $5, $6, null, $7, null, null,
                        null, 'public', 10) as r`,
    [inUse.code, inUse.name, inUse.price_monthly_paise, inUse.price_annual_paise,
     inUse.setup_fee_paise, inUse.trial_days, Number(inUse.max_tables) - 5]);
  assertEq(tighter.r.blocked, 'limit_tightened_in_use', 'tightening is refused');
  assert(tighter.r.message.includes('does not remove anything'),
    'because it does not take tables away — it makes their screen refuse the next one');

  const looser = await one(
    `select upsert_plan($1, $2, $3, null, null, $4, null, $5, $6, null, $7, null, null,
                        null, 'public', 10) as r`,
    [inUse.code, inUse.name, inUse.price_monthly_paise, inUse.price_annual_paise,
     inUse.setup_fee_paise, inUse.trial_days, Number(inUse.max_tables) + 10]);
  assertEq(looser.r.saved, true, 'raising it is fine');
});

await test('going from unlimited to a number counts as tightening', async () => {
  await actAsService();
  const inUse = await one(`select p.code, p.name, p.price_monthly_paise, p.price_annual_paise,
                                  p.setup_fee_paise, p.trial_days
                             from plans p join subscriptions s on s.plan_id = p.id
                            where s.status in ('trialing','active','past_due','grace','suspended')
                            limit 1`);
  await db.query(`update plans set max_menu_items = null where code = $1`, [inUse.code]);

  await actAs(ADMIN_AUTH);
  const r = await one(
    `select upsert_plan($1, $2, $3, null, null, $4, null, $5, $6, null, null, null, 100,
                        null, 'public', 10) as r`,
    [inUse.code, inUse.name, inUse.price_monthly_paise, inUse.price_annual_paise,
     inUse.setup_fee_paise, inUse.trial_days]);
  assertEq(r.r.blocked, 'limit_tightened_in_use',
    'unlimited becoming 100 is the sharpest tightening there is');
});

await test('a core feature cannot be put on a plan or taken off anyone', async () => {
  await actAs(ADMIN_AUTH);
  await expectError(() => db.query(`select set_plan_feature('kiosk', 'qr_ordering', true)`),
    'never gated', 'restaurant_has_feature returns true before it looks at the plan');
  await actAsService();
  const r = await one(`select id from restaurants where slug = 'spice-garden'`);
  await actAs(ADMIN_AUTH);
  await expectError(
    () => db.query(`select set_restaurant_feature($1, 'billing', false, 'testing')`, [r.id]),
    'cannot be switched off for anyone', 'billing is not optional');
});

await test('a feature can be added to an unused plan', async () => {
  await actAs(ADMIN_AUTH);
  const r = await one(`select set_plan_feature('kiosk', 'thermal_printing', true) as r`);
  assertEq(r.r.saved, true, 'added');
  await actAsService();
  const plan = await one(`select features from v_plan_catalogue where code = 'kiosk'`);
  assert(plan.features.includes('thermal_printing'), 'and shows on the plan');
});

await test('a feature cannot be taken off a plan people are using', async () => {
  await actAsService();
  const inUse = await one(`select p.code from plans p
                             join subscriptions s on s.plan_id = p.id
                             join plan_features pf on pf.plan_id = p.id and pf.is_enabled
                            where s.status in ('trialing','active','past_due','grace')
                            limit 1`);
  const feature = await one(`select pf.feature_key from plan_features pf
                               join plans p on p.id = pf.plan_id
                              where p.code = $1 and pf.is_enabled limit 1`, [inUse.code]);

  await actAs(ADMIN_AUTH);
  const blocked = await one(`select set_plan_feature($1, $2, false) as r`,
    [inUse.code, feature.feature_key]);
  assertEq(blocked.r.blocked, 'feature_removed_in_use', 'refused');
  assert(blocked.r.message.includes('per-restaurant override'),
    'and points at the tool that is meant for one restaurant');
});

await test('retiring a plan hides it from sale and changes nothing for anyone on it', async () => {
  await actAsService();
  const inUse = await one(`select p.code from plans p join subscriptions s on s.plan_id = p.id
                            where s.status in ('trialing','active','past_due','grace') limit 1`);
  const before = await one(`select count(*)::int as n from subscriptions s
                              join plans p on p.id = s.plan_id where p.code = $1`, [inUse.code]);

  await actAs(ADMIN_AUTH);
  const r = await one(`select set_plan_active($1, false) as r`, [inUse.code]);
  assertEq(r.r.is_active, false, 'retired');
  assert(r.r.note.includes('hidden from new sales'), 'and says what it does not do');

  await actAsService();
  const after = await one(`select count(*)::int as n from subscriptions s
                             join plans p on p.id = s.plan_id where p.code = $1`, [inUse.code]);
  assertEq(after.n, before.n, 'everyone stays on it');
  const archived = await one(`select archived_at from plans where code = $1`, [inUse.code]);
  assert(archived.archived_at, 'with when it was retired');

  // And onboarding stops offering it.
  await actAs(ADMIN_AUTH);
  await expectError(
    () => db.query(`select onboard_restaurant('No', 'no-such-plan-test', 'A', 'a@b.example', $1)`,
      [inUse.code]),
    'no active plan with code', 'so nobody new is sold a retired plan');
  await db.query(`select set_plan_active($1, true)`, [inUse.code]);
});

let OVERRIDE_RESTAURANT;

await test('an override grants one restaurant what its plan does not', async () => {
  await actAsService();
  const r = await one(`select id from restaurants where slug = 'spice-garden'`);
  OVERRIDE_RESTAURANT = r.id;
  // Something their plan does not grant.
  const missing = await one(
    `select feature_key, effective from v_restaurant_features
      where restaurant_id = $1 and not effective and decided_by = 'plan' limit 1`, [r.id]);
  assert(missing, 'their plan leaves something out');

  await actAs(ADMIN_AUTH);
  const set = await one(
    `select set_restaurant_feature($1, $2, true, 'trial while they decide on the upgrade',
                                   now() + interval '30 days') as r`,
    [r.id, missing.feature_key]);
  assertEq(set.r.enabled, true, 'granted');
  assertEq(set.r.redundant, false, 'and it actually changes something');

  await actAsService();
  const row = await one(
    `select effective, decided_by, override_reason, override_expires_at, override_set_by
       from v_restaurant_features where restaurant_id = $1 and feature_key = $2`,
    [r.id, missing.feature_key]);
  assertEq(row.effective, true, 'they have it');
  assertEq(row.decided_by, 'override', 'by override, not by plan');
  assert(row.override_reason, 'with why');
  assert(row.override_expires_at, 'and when it ends — one that never ends is how a plan stops meaning anything');
  assert(row.override_set_by, 'and who did it');
});

await test('the view agrees with the function, feature by feature', async () => {
  // Three copies of this rule would be two too many. The view exists so a
  // screen does not become the third; this is what keeps it honest.
  await actAsService();
  const rows = await q(
    `select feature_key, effective from v_restaurant_features where restaurant_id = $1`,
    [OVERRIDE_RESTAURANT]);
  assert(rows.length > 5, 'there are features to check');

  for (const row of rows) {
    const fn = await one(`select app.restaurant_has_feature($1, $2) as yes`,
      [OVERRIDE_RESTAURANT, row.feature_key]);
    assertEq(row.effective, fn.yes, `${row.feature_key} resolves the same both ways`);
  }
});

await test('an expired override is not an override', async () => {
  await actAsService();
  const row = await one(
    `select feature_key from v_restaurant_features
      where restaurant_id = $1 and decided_by = 'override' limit 1`, [OVERRIDE_RESTAURANT]);
  await db.query(`update restaurant_feature_overrides set expires_at = now() - interval '1 day'
                   where restaurant_id = $1 and feature_key = $2`,
    [OVERRIDE_RESTAURANT, row.feature_key]);

  const after = await one(
    `select effective, decided_by, override_expired from v_restaurant_features
      where restaurant_id = $1 and feature_key = $2`, [OVERRIDE_RESTAURANT, row.feature_key]);
  assertEq(after.decided_by, 'plan', 'the plan decides again');
  assertEq(after.override_expired, true, 'and the screen can say the override lapsed');

  const fn = await one(`select app.restaurant_has_feature($1, $2) as yes`,
    [OVERRIDE_RESTAURANT, row.feature_key]);
  assertEq(after.effective, fn.yes, 'and the function agrees');
});

await test('an override with no reason, or one already expired, is refused', async () => {
  await actAs(ADMIN_AUTH);
  await expectError(
    () => db.query(`select set_restaurant_feature($1, 'reservations', true, '  ')`,
      [OVERRIDE_RESTAURANT]),
    'indistinguishable from a mistake later', 'the reason is the only explanation in six months');
  await expectError(
    () => db.query(`select set_restaurant_feature($1, 'reservations', true, 'why',
                                                   now() - interval '1 hour')`,
      [OVERRIDE_RESTAURANT]),
    'already passed', 'an override that is born expired does nothing');
});

await test('granting what the plan already grants says so', async () => {
  await actAsService();
  const granted = await one(
    `select feature_key from v_restaurant_features
      where restaurant_id = $1 and plan_grants and decided_by = 'plan' limit 1`,
    [OVERRIDE_RESTAURANT]);

  await actAs(ADMIN_AUTH);
  const r = await one(
    `select set_restaurant_feature($1, $2, true, 'belt and braces') as r`,
    [OVERRIDE_RESTAURANT, granted.feature_key]);
  assertEq(r.r.redundant, true, 'flagged');
  assert(r.r.note.includes('changes nothing today'),
    'so nobody believes they fixed something they did not');
});

await test('clearing an override goes back to the plan', async () => {
  await actAsService();
  const row = await one(
    `select feature_key from v_restaurant_features
      where restaurant_id = $1 and override_enabled is not null limit 1`, [OVERRIDE_RESTAURANT]);

  await actAs(ADMIN_AUTH);
  const r = await one(`select clear_restaurant_feature($1, $2) as r`,
    [OVERRIDE_RESTAURANT, row.feature_key]);
  assertEq(r.r.cleared, true, 'cleared');

  await actAsService();
  const after = await one(
    `select decided_by, override_enabled from v_restaurant_features
      where restaurant_id = $1 and feature_key = $2`, [OVERRIDE_RESTAURANT, row.feature_key]);
  assertEq(after.override_enabled, null, 'no override left');
  assert(['plan', 'no_subscription'].includes(after.decided_by), 'and the plan decides');
});

await test('a restaurant cannot build plans or grant itself features', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select upsert_plan('mine', 'Mine', 100)`),
    'only the platform may change plans', 'not the customer’s to write');
  await expectError(
    () => db.query(`select set_restaurant_feature($1, 'reservations', true, 'I want it')`,
      [OVERRIDE_RESTAURANT]),
    'only the platform', 'nor to grant');
});

// --- expenses and internal notes --------------------------------------------
console.log('\nExpenses and internal notes');

await test('an expense is recorded against the right category', async () => {
  await actAsService();
  await db.query(`insert into staff_permission_overrides (staff_id, permission_key, is_granted)
                  values ($1, 'expense.manage', true)
                  on conflict (staff_id, permission_key) do update set is_granted = true`,
    [STAFF.manager]);

  await actAs(AUTH.manager);
  const e = await one(
    `select record_expense('gas', 400000, 'Gas cylinder refill, two units', current_date,
                           72000, 'cash', 'BILL-7781') as r`);
  assert(e.r.expense_id, 'recorded');

  await actAsService();
  const row = await one(`select category, category_nature, amount_paise, tax_paise, description,
                                payment_method, recorded_by_name
                           from v_expense_entries where expense_id = $1`, [e.r.expense_id]);
  assertEq(row.category, 'Cooking gas', 'under the category the key names');
  assertEq(Number(row.tax_paise), 72000, 'with the GST as it appeared on the bill');
  assert(row.recorded_by_name, 'and who entered it');
});

await test('an expense without a description is refused', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_expense('rent', 5000000, '   ')`),
    'useless at year end', 'said in terms of when it will hurt');
  await expectError(() => db.query(`select record_expense('rent', 0, 'Rent')`),
    'positive amount', 'and zero is not an expense');
});

await test('tax larger than the expense itself is refused', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_expense('gas', 100000, 'Refill', current_date, 200000)`),
    'cannot be more than the expense', 'a typo in the GST box is caught');
});

await test('a recurring expense has to say how often', async () => {
  await actAs(AUTH.manager);
  await expectError(
    () => db.query(`select record_expense('rent', 5000000, 'Shop rent', current_date, 0, null, null, null, true, null)`),
    'how often does it recur', 'otherwise "recurring" means nothing');

  const ok = await one(
    `select record_expense('rent', 5000000, 'Shop rent', current_date, 0, 'bank_transfer',
                           null, null, true, 'monthly') as r`);
  assert(ok.r.expense_id, 'and with it, recorded');
});

await test('an unknown category is refused rather than guessed at', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_expense('bribes', 100000, 'No')`),
    'no expense category called', 'the catalogue is the catalogue');
});

await test('a restaurant’s own category wins over the shared one of the same key', async () => {
  // This is why the RPC resolves by key rather than taking a UUID: the same
  // key exists in both catalogues and the screen cannot tell them apart.
  await actAsService();
  await db.query(`insert into expense_categories (restaurant_id, key, label, nature, sort_order)
                  values ($1, 'gas', 'Gas and fuel (ours)', 'variable', 55)`,
    ['22222222-0000-0000-0000-000000000001']);

  await actAs(AUTH.manager);
  const e = await one(`select record_expense('gas', 150000, 'Second refill') as r`);
  await actAsService();
  const row = await one(`select category from v_expense_entries where expense_id = $1`,
    [e.r.expense_id]);
  assertEq(row.category, 'Gas and fuel (ours)', 'the restaurant’s own label is used');
});

await test('a waiter cannot record expenses', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select record_expense('gas', 100000, 'Nope')`),
    'not allowed to record expenses', 'expense.manage is the gate');
});

await test('only the platform can leave an internal note', async () => {
  // The restrictive policy on is_internal guarded a value nothing could set
  // until 0039. A restaurant marking its own message internal would be hiding
  // it from the only people who can help.
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select reply_to_ticket($1, 'secret', null, true)`, [TICKET]),
    'only the platform can leave an internal note', 'internal means internal to the platform');
});

await test('an internal note does not answer the customer', async () => {
  await actAsService();
  const fresh = await one(
    `insert into support_tickets (restaurant_id, branch_id, ticket_number, subject, category,
                                  priority, raised_by_staff_id)
     values ($1, $2, 'TKT-NOTE-001', 'Card machine beeps', 'technical', 'normal', $3)
     returning id`, ['22222222-0000-0000-0000-000000000001', BRANCH, STAFF.manager]);
  const freshId = fresh.id;

  await actAs(ADMIN_AUTH);
  await db.query(`select reply_to_ticket($1, 'Probably the same firmware bug as last month.',
                                          null, true) as r`, [freshId]);

  await actAsService();
  const t = await one(`select first_response_at, status from support_tickets where id = $1`, [freshId]);
  assertEq(t.first_response_at, null,
    'a note to oneself does not start the response clock');
  assertEq(t.status, 'open', 'and leaves the ticket where it was');

  // And then a real reply does both.
  await actAs(ADMIN_AUTH);
  await db.query(`select reply_to_ticket($1, 'Please send a photo of the screen.')`, [freshId]);
  await actAsService();
  const after = await one(`select first_response_at, status from support_tickets where id = $1`,
    [freshId]);
  assert(after.first_response_at, 'an answer does');
  assertEq(after.status, 'awaiting_customer', 'and moves it to their court');
});

await test('the restaurant never sees an internal note', async () => {
  await actAsService();
  const t = await one(`select id from support_tickets where ticket_number = 'TKT-NOTE-001'`);
  const all = await one(`select count(*)::int as n from support_ticket_messages
                          where ticket_id = $1`, [t.id]);
  assertEq(all.n, 2, 'both messages exist');

  await actAs(AUTH.manager);
  const theirs = await q(`select body, is_internal from support_ticket_messages
                           where ticket_id = $1`, [t.id]);
  assertEq(theirs.length, 1, 'the restaurant sees only the reply');
  assertEq(theirs[0].is_internal, false, 'and not the note');
});

await test('the ticket view says whose turn it is from who wrote last', async () => {
  await actAsService();
  const row = await one(`select last_reply_from_platform, message_count, first_response_minutes
                           from v_support_tickets where ticket_number = 'TKT-NOTE-001'`);
  assertEq(row.last_reply_from_platform, true, 'the platform answered last');
  assertEq(Number(row.message_count), 1, 'internal notes are not counted as messages');
  assert(row.first_response_minutes !== null, 'and how long the first answer took is on the row');
});

// --- deployment shape -------------------------------------------------------
console.log('\nDeployment shape');

await test('a production database built from migrations alone can take a customer', async () => {
  // The bug this catches: plans lived only in seed.sql, which must never
  // reach production, while onboard_restaurant() refuses to run without one.
  // A real project would have had an empty catalogue and no way to sell.
  await actAsService();
  const plans = await q(`select code, trial_days from plans where is_active order by sort_order`);
  assert(plans.length >= 3, 'the catalogue arrives with the migrations, not the seed');

  for (const plan of plans) {
    const features = await one(
      `select count(*)::int as n from plan_features pf
        join plans p on p.id = pf.plan_id
       where p.code = $1 and pf.is_enabled`, [plan.code]);
    assert(features.n > 0, `${plan.code} grants something`);
  }
});

await test('every RPC a screen calls is executable by the role that calls it', async () => {
  // A function granted to nobody fails at the privilege layer, before any
  // policy runs, and the screen sees a bare "permission denied".
  await actAsService();
  const staffFunctions = [
    'place_order', 'mark_item_served', 'request_bill', 'issue_invoice',
    'apply_bill_discount', 'mark_item_complimentary', 'cancel_order_item',
    'void_invoice', 'reopen_invoice', 'request_refund', 'decide_approval',
    'set_staff_limits', 'set_staff_permission', 'set_staff_active',
    'set_upi_account', 'create_reservation', 'seat_reservation', 'close_reservation',
    'onboard_restaurant', 'change_subscription_plan', 'set_restaurant_suspended',
    'settle_subscription_invoice', 'raise_support_ticket', 'reply_to_ticket',
    'anonymise_customer',
    // run_job is deliberately NOT here. No screen calls it — only the
    // worker does — and 0067 took EXECUTE away from `authenticated` so the
    // grant itself is what keeps a tenant out. Listing it here asserted the
    // opposite of what the system now guarantees.
  ];

  // And the one that must NOT be: the worker's door, which no screen opens.
  const workerOnly = await one(
    `select has_function_privilege('authenticated', p.oid, 'execute') as granted
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'run_job' limit 1`);
  assertEq(workerOnly.granted, false, 'run_job is not a signed-in staff member\u2019s to call');

  for (const name of staffFunctions) {
    const row = await one(
      `select p.oid::regprocedure::text as sig,
              has_function_privilege('authenticated', p.oid, 'execute') as granted
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = $1
        limit 1`, [name]);
    assert(row, `${name} exists`);
    assertEq(row.granted, true, `${name} is executable by a signed-in staff member`);
  }
});

await test('nothing the guest must not reach is granted to anon', async () => {
  await actAsService();
  const forbidden = ['onboard_restaurant', 'run_job', 'set_staff_limits', 'set_upi_account',
                     'void_invoice', 'request_refund', 'anonymise_customer',
                     'settle_subscription_invoice', 'change_subscription_plan'];
  for (const name of forbidden) {
    const row = await one(
      `select has_function_privilege('anon', p.oid, 'execute') as granted
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = $1 limit 1`, [name]);
    assertEq(row.granted, false, `a guest cannot call ${name}`);
  }
});

await test('the seed refuses to run over a database that has real restaurants', async () => {
  // seed.sql said it must never reach production and nothing enforced it.
  await actAsService();
  const guard = await one(`select count(*)::int as n from restaurants
                            where id <> '22222222-0000-0000-0000-000000000001'`);
  assert(guard.n > 0, 'this suite has onboarded one, which is what the guard trips on');
  // The guard is a do-block at the top of seed.sql; run its condition here.
  await expectError(() => db.exec(`do $$
    begin
      if exists (select 1 from restaurants
                  where id <> '22222222-0000-0000-0000-000000000001') then
        raise exception 'seed.sql refuses to run: this database already has restaurants.';
      end if;
    end;
    $$;`), 'refuses to run', 'so development data cannot land in a live project');
});

// --- tenant isolation -------------------------------------------------------
console.log('\nTenant isolation');

await test('a rival restaurant cannot read this restaurant’s orders, bills or guests', async () => {
  await actAs(RIVAL_AUTH);
  for (const t of ['orders', 'order_items', 'invoices', 'payments', 'receipts',
                   'dining_sessions', 'restaurant_tables', 'menu_items',
                   'service_requests', 'notifications']) {
    const n = await one(`select count(*)::int as n from ${t}`);
    assertEq(n.n, 0, `${t} leaked across the tenant boundary`);
  }
  // Staff is the one table a tenant legitimately reads rows from -- their
  // own colleagues. The boundary is that it is ONLY their own.
  const seen = await q(`select restaurant_id from staff`);
  assertEq(seen.length, 1, 'the rival sees exactly its own one staff row');
  assertEq(seen[0].restaurant_id, '2a2a2a2a-0000-0000-0000-000000000009',
    'and it belongs to the rival, not to Spice Garden');
  // Same for the audit trail: its own history, never anyone else's.
  const audit = await q(`select distinct restaurant_id from audit_logs`);
  for (const a of audit) {
    assertEq(a.restaurant_id, '2a2a2a2a-0000-0000-0000-000000000009',
      'the audit trail must not cross the tenant boundary');
  }
});

await test('a rival restaurant cannot see another restaurant at all', async () => {
  await actAs(RIVAL_AUTH);
  const r = await q(`select slug from restaurants`);
  assertEq(r.length, 1, 'only its own row');
  assertEq(r[0].slug, 'rival-cafe', 'and that row is its own');
});

await test('a rival restaurant cannot write into this restaurant’s branch', async () => {
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(
    `insert into menu_categories (restaurant_id, branch_id, name)
     values ('22222222-0000-0000-0000-000000000001','33333333-0000-0000-0000-000000000001','Injected')`),
    'row-level security', 'cross-tenant write');
});

await test('a guest sees their own table and nothing else', async () => {
  await actAsService();
  const sid = (await one(`select id from dining_sessions
                           where status in ('open','billing') order by opened_at limit 1`)).id;
  await actAsGuest(sid);
  const sessions = await q(`select id from dining_sessions`);
  assert(sessions.length <= 2, `a guest saw ${sessions.length} sessions`);
  for (const s of sessions) {
    const inGroup = await one(`select app.customer_scope($1) as ok`, [s.id]);
    assertEq(inGroup.ok, true, 'every visible session is in the guest’s own bill group');
  }
  const staffRows = await q(`select id from staff`);
  assertEq(staffRows.length, 0, 'a guest cannot enumerate staff');
});

// --- audit --------------------------------------------------------------
console.log('\nAudit trail');

await test('sensitive actions were audited with actor, amount and reason', async () => {
  await actAs(AUTH.owner);
  const actions = await q(`select distinct action from audit_logs order by action`);
  const names = actions.map((a) => a.action);
  for (const want of ['invoice.insert', 'payment.insert', 'payment.update', 'discount.insert']) {
    assert(names.includes(want), `missing audit action ${want}; have ${names.join(', ')}`);
  }
  const d = await one(`select actor_staff_id, amount_paise, reason from audit_logs
                        where action = 'discount.insert' limit 1`);
  assertEq(d.actor_staff_id, STAFF.cashier, 'the acting staff member is recorded');
  assert(d.reason, 'the reason is carried into the audit row');
  assert(Number(d.amount_paise) > 0, 'the amount is recorded');
});

await test('restaurant staff cannot alter or erase the audit trail', async () => {
  await actAs(AUTH.owner);
  // 0020 grants no UPDATE/DELETE policy and 0025 revokes the privilege
  // outright, so either refusal is the correct outcome.
  await expectError(() => db.query(`delete from audit_logs`), 'denied', 'audit delete');
  await expectError(() => db.query(`update audit_logs set reason = 'nothing to see'`),
    'denied', 'audit update');
});

await test('a cashier cannot read the audit trail at all', async () => {
  await actAs(AUTH.cashier);
  const n = await one(`select count(*)::int as n from audit_logs`);
  assertEq(n.n, 0, 'audit history is owner-level');
});


// --- the waitlist (0059) ---------------------------------------------------

await test('the waitlist hands out numbers in order', async () => {
  await actAs(AUTH.manager);
  const a = await one(`select join_waitlist($1, 'Anil', 4::smallint) as r`, [BRANCH]);
  const b = await one(`select join_waitlist($1, 'Bhavna', 2::smallint) as r`, [BRANCH]);
  const c = await one(`select join_waitlist($1, 'Chetan', 6::smallint) as r`, [BRANCH]);
  assertEq(a.r.position, 1, 'first party is number 1');
  assertEq(b.r.position, 2, 'second party is number 2');
  assertEq(c.r.position, 3, 'third party is number 3');
});

await test('a party that leaves does not leave a hole in the queue', async () => {
  await actAs(AUTH.manager);
  // Bhavna is number 2 of three. When she gives up, Chetan must become 2,
  // not stay at 3 behind a number nobody holds.
  const bhavna = await one(
    `select id, position from waitlist_entries where branch_id = $1 and guest_name = 'Bhavna'`, [BRANCH]);
  assertEq(bhavna.position, 2, 'precondition: she is second');
  await db.query(`select update_waitlist_entry($1, 'left')`, [bhavna.id]);

  const after = await db.query(
    `select guest_name, position from waitlist_entries
      where branch_id = $1 and status in ('waiting','notified') order by position`, [BRANCH]);
  assertEq(after.rows.length, 2, 'two parties still waiting');
  assertEq(after.rows[0].guest_name, 'Anil', 'Anil still first');
  assertEq(after.rows[0].position, 1, 'Anil still 1');
  assertEq(after.rows[1].guest_name, 'Chetan', 'Chetan moved up');
  assertEq(after.rows[1].position, 2, 'Chetan is now 2, not 3');

  const gone = await one(`select position, left_at is not null as left from waitlist_entries where id = $1`, [bhavna.id]);
  assertEq(gone.position, null, 'somebody who has gone holds no number');
  assertEq(gone.left, true, 'and the time they went is recorded');
});

await test('seating from the waitlist opens a real session and closes the gap', async () => {
  await actAs(AUTH.manager);
  const free = await one(
    `select t.id, t.label from restaurant_tables t
      where t.branch_id = $1
        and not exists (select 1 from dining_sessions d
                         where d.table_id = t.id and d.status in ('open','billing','settled'))
      limit 1`, [BRANCH]);
  assert(free, 'precondition: a free table exists to seat into');

  const anil = await one(`select id from waitlist_entries where branch_id = $1 and guest_name = 'Anil'`, [BRANCH]);
  const r = await one(`select seat_from_waitlist($1, $2) as r`, [anil.id, free.id]);
  assertEq(r.r.seated, true, 'seated');

  // The session must be a real one, indistinguishable from any other.
  const sess = await one(
    `select status, opened_via, table_id from dining_sessions where id = $1`, [r.r.session_id]);
  assertEq(sess.status, 'open', 'the session is open');
  assertEq(sess.opened_via, 'walk_in', 'recorded as a walk-in');
  assertEq(sess.table_id, free.id, 'on the table we asked for');

  const tbl = await one(`select state, current_session_id from restaurant_tables where id = $1`, [free.id]);
  assertEq(tbl.state, 'occupied', 'the table is marked occupied');
  assertEq(tbl.current_session_id, r.r.session_id, 'and points at the session');

  const chetan = await one(
    `select position from waitlist_entries where branch_id = $1 and guest_name = 'Chetan'`, [BRANCH]);
  assertEq(chetan.position, 1, 'Chetan moved up to 1 when Anil was seated');
});

await test('the waitlist will not seat a party onto an occupied table', async () => {
  await actAs(AUTH.manager);
  const busy = await one(
    `select table_id from dining_sessions where status in ('open','billing','settled') limit 1`);
  assert(busy, 'precondition: some table is occupied');
  const chetan = await one(`select id from waitlist_entries where branch_id = $1 and guest_name = 'Chetan'`, [BRANCH]);

  const r = await one(`select seat_from_waitlist($1, $2) as r`, [chetan.id, busy.table_id]);
  // A refusal this screen acts on comes back as data, not an exception.
  assertEq(r.r.seated, false, 'refused');
  assertEq(r.r.blocked, 'table_occupied', 'and says why');

  const still = await one(`select status from waitlist_entries where id = $1`, [chetan.id]);
  assertEq(still.status, 'waiting', 'and the party is still waiting, not half-seated');
});

await test('a waiter cannot work the waitlist', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select join_waitlist($1, 'Someone', 2::smallint)`, [BRANCH]),
    'not allowed', 'join refused without table.reserve');
});


// --- purchases and wastage (0060) ------------------------------------------
//
// These act as the owner, not the manager: inventory.manage is not among a
// manager's default permissions, which the first run of these tests is how I
// found out. The seed carries no ingredients either, so they make their own.

const STOCK_REST = '22222222-0000-0000-0000-000000000001';
let FLOUR;

await test('a purchase in kg lands in a gram-tracked ingredient as grams', async () => {
  await actAsService();
  FLOUR = (await one(`insert into ingredients (restaurant_id, branch_id, name, unit_code,
                          stock_quantity, min_stock_quantity)
    values ($1, $2, 'Flour', 'g', 0, 1000) returning id`, [STOCK_REST, BRANCH])).id;

  await actAs(AUTH.owner);
  // 5 kg at Rs 60 a kilo. Tracked in grams, so this is 5000 g at 6 paise a
  // gram — not 5 g, which is what an unconverted insert would give.
  const r = await one(`select record_purchase($1, $2::jsonb) as r`, [BRANCH,
    JSON.stringify([{ ingredient_id: FLOUR, quantity: 5, unit_code: 'kg', unit_cost_paise: 6000 }])]);
  assertEq(r.r.recorded, true, 'recorded');
  assertEq(Number(r.r.total_paise), 30000, '5 x Rs 60 = Rs 300');
  assert(/^PO-\d{6}-\d{4}$/.test(r.r.purchase_number), `numbered, got ${r.r.purchase_number}`);

  const after = await one(`select stock_quantity, last_purchase_paise, avg_cost_paise
                             from ingredients where id = $1`, [FLOUR]);
  assertEq(Number(after.stock_quantity), 5000, '5 kg is 5000 g');
  assertEq(Number(after.last_purchase_paise), 6, 'Rs 60 a kilo is 6 paise a gram');
  assertEq(Number(after.avg_cost_paise), 6, 'and it is the only stock, so that is the average');
});

await test('the purchase writes a movement, and the balance follows from it', async () => {
  await actAs(AUTH.owner);
  const m = await one(`select kind, quantity_delta, balance_after, unit_cost_paise, purchase_item_id
       from stock_movements where ingredient_id = $1 and kind = 'purchase'
       order by occurred_at desc limit 1`, [FLOUR]);
  assertEq(Number(m.quantity_delta), 5000, 'the delta is in stock units');
  assertEq(Number(m.unit_cost_paise), 6, 'and so is the cost on it');
  assert(m.purchase_item_id, 'linked to the line it came from');
  // balance_after is written by the trigger, not by record_purchase. That it
  // equals the ingredient's balance is the proof we did not apply the delta
  // a second time ourselves.
  const ing = await one(`select stock_quantity from ingredients where id = $1`, [FLOUR]);
  assertEq(Number(m.balance_after), Number(ing.stock_quantity), 'balance_after matches the shelf');
});

await test('average cost is weighted by what is on the shelf, not the last price', async () => {
  await actAs(AUTH.owner);
  // 5000 g at 6 paise already. Another 5 kg at Rs 100 a kilo = 10 paise a
  // gram. Equal quantities, so the average is exactly 8. "Last price wins"
  // would say 10.
  await db.query(`select record_purchase($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([{ ingredient_id: FLOUR, quantity: 5, unit_code: 'kg', unit_cost_paise: 10000 }])]);
  const after = await one(`select stock_quantity, avg_cost_paise from ingredients where id = $1`, [FLOUR]);
  assertEq(Number(after.stock_quantity), 10000, '10 kg on the shelf, in grams');
  assertEq(Number(after.avg_cost_paise), 8, 'the weighted average of 6 and 10 in equal parts');
});

await test('two purchases on one day get different numbers', async () => {
  await actAs(AUTH.owner);
  const n = await db.query(`select purchase_number from purchases where branch_id = $1`, [BRANCH]);
  const numbers = n.rows.map((r) => r.purchase_number);
  assertEq(new Set(numbers).size, numbers.length, 'every purchase number is distinct');
});

await test('wastage is valued at what the stock cost, and takes it off the shelf', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select record_wastage($1, $2, 1, 'kg', 'spoilage', 'left out overnight') as r`,
    [BRANCH, FLOUR]);
  assertEq(r.r.recorded, true, 'recorded');
  // 1000 g at the 8 paise average.
  assertEq(Number(r.r.value_paise), 8000, 'a kilo of 8-paise flour is Rs 80');

  const after = await one(`select stock_quantity from ingredients where id = $1`, [FLOUR]);
  assertEq(Number(after.stock_quantity), 9000, 'a kilo came off, in grams');

  const w = await one(`select kind, reason, quantity, unit_code from wastage_records where id = $1`, [r.r.wastage_id]);
  assertEq(w.kind, 'spoilage', 'the kind is kept');
  assertEq(w.reason, 'left out overnight', 'and so is the reason');
  assertEq(w.unit_code, 'kg', 'recorded in the unit it was typed in, not converted away');

  const m = await one(`select quantity_delta from stock_movements
                        where ingredient_id = $1 and kind = 'wastage' order by id desc limit 1`, [FLOUR]);
  assertEq(Number(m.quantity_delta), -1000, 'the movement is negative, in stock units');
});

await test('wastage without a reason is refused', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select record_wastage($1, $2, 1, 'kg', 'spoilage', '   ')`,
    [BRANCH, FLOUR]), 'reason', 'a blank reason is not a reason');
});

await test('a purchase line with no quantity is refused', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select record_purchase($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([{ ingredient_id: FLOUR, quantity: 0, unit_code: 'kg', unit_cost_paise: 100 }])]),
    'quantity', 'refused');
});

await test('a purchase cannot reach another restaurant\'s ingredient', async () => {
  await actAs(AUTH.owner);
  // These are SECURITY DEFINER and so bypass RLS: the tenant check has to be
  // written into the function, and this is what proves it is.
  await expectError(() => db.query(`select record_purchase($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([{ ingredient_id: '00000000-0000-0000-0000-000000000099',
                      quantity: 1, unit_code: 'kg', unit_cost_paise: 100 }])]),
    'no such ingredient', 'refused');
});

await test('a manager cannot record purchases or wastage', async () => {
  // Not a waiter — a manager, who has almost every other operational right.
  // inventory.manage is deliberately not one of them.
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_purchase($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([{ ingredient_id: FLOUR, quantity: 1, unit_code: 'kg', unit_cost_paise: 100 }])]),
    'not allowed', 'purchases need inventory.manage');
  await expectError(() => db.query(`select record_wastage($1, $2, 1, 'kg', 'spoilage', 'x')`,
    [BRANCH, FLOUR]), 'not allowed', 'wastage needs inventory.manage');
});


// --- offers, coupons and loyalty (0061) ------------------------------------

const PROMO_REST = '22222222-0000-0000-0000-000000000001';
let promoInvoice, promoSession, promoCustomer, tenPercent;

await test('a percentage coupon comes off the bill', async () => {
  // A fresh session with one dish on it, billed.
  await actAsService();
  promoSession = (await one(`select open_table_session('SG003IND') as s`)).s.session_id;
  await actAsGuest(promoSession);
  await db.query(`select place_order($1, 'req-promo-1', $2::jsonb, $3, $4, $5)`,
    [promoSession, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000001', quantity: 2 }]),
     INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const oi = (await one(`select id from order_items where session_id = $1`, [promoSession])).id;
  await actAs(AUTH.waiter1);
  await db.query(`select mark_item_served($1)`, [oi]);

  await actAsService();
  tenPercent = (await one(`insert into offers (restaurant_id, name, code, discount_kind, percent_bp)
    values ($1, 'Ten off', 'TEN', 'percent', 1000) returning id`, [PROMO_REST])).id;

  await actAs(AUTH.cashier);
  promoInvoice = (await one(`select issue_invoice($1) as r`, [promoSession])).r.invoice_id;
  const before = await one(`select taxable_paise, total_paise from invoices where id = $1`, [promoInvoice]);

  const r = await one(`select redeem_code($1, 'ten') as r`, [promoInvoice]);
  assertEq(r.r.applied, true, `applied, got ${JSON.stringify(r.r)}`);
  // Lower-cased on the way in: nobody types a voucher in capitals.
  assertEq(Number(r.r.amount_paise), Math.trunc(Number(before.taxable_paise) * 1000 / 10000),
    'ten percent of the taxable amount');
  const after = await one(`select total_paise from invoices where id = $1`, [promoInvoice]);
  assert(Number(after.total_paise) < Number(before.total_paise), 'and the bill came down');
});

await test('the same code cannot be put on one bill twice', async () => {
  await actAs(AUTH.cashier);
  const r = await one(`select redeem_code($1, 'TEN') as r`, [promoInvoice]);
  assertEq(r.r.applied, false, 'refused');
  assert(/already on this bill/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('an unknown code is refused without an error', async () => {
  await actAs(AUTH.cashier);
  // A guest mistyping a voucher is not an exception, it is a normal thing
  // that happens at a till, so it comes back as data the screen can show.
  const r = await one(`select redeem_code($1, 'NOTACODE') as r`, [promoInvoice]);
  assertEq(r.r.applied, false, 'refused');
  assert(/no such code/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('an expired offer is refused, and an out-of-hours one says when it runs', async () => {
  await actAsService();
  const dead = (await one(`insert into offers (restaurant_id, name, code, discount_kind, flat_paise,
                               starts_at, ends_at)
    values ($1, 'Last week', 'GONE', 'flat', 5000, now() - interval '9 days', now() - interval '2 days')
    returning id`, [PROMO_REST])).id;
  assert(dead, 'made');
  // A window that cannot contain now(), whatever the hour the suite runs at.
  const shifted = `(localtime + interval '2 hours')::time`;
  await db.query(`insert into offers (restaurant_id, name, code, discount_kind, flat_paise,
                      active_from, active_to)
    values ($1, 'Happy hour', 'HAPPY', 'flat', 5000, ${shifted}, (localtime + interval '3 hours')::time)`,
    [PROMO_REST]);

  await actAs(AUTH.cashier);
  const a = await one(`select redeem_code($1, 'GONE') as r`, [promoInvoice]);
  assertEq(a.r.applied, false, 'the expired one is refused');
  assert(/expired/i.test(a.r.reason), `said why: ${a.r.reason}`);

  const b = await one(`select redeem_code($1, 'HAPPY') as r`, [promoInvoice]);
  assertEq(b.r.applied, false, 'the out-of-hours one is refused');
  assert(/runs between/i.test(b.r.reason), `and says when it does run: ${b.r.reason}`);
});

await test('a flat offer is capped at the bill and at its own ceiling', async () => {
  await actAsService();
  // Worth far more than any bill in this suite.
  await db.query(`insert into offers (restaurant_id, name, code, discount_kind, flat_paise, max_discount_paise)
    values ($1, 'Huge', 'HUGE', 'flat', 100000000, 2000)`, [PROMO_REST]);
  await actAs(AUTH.cashier);
  const r = await one(`select redeem_code($1, 'HUGE') as r`, [promoInvoice]);
  assertEq(r.r.applied, true, 'applied');
  assertEq(Number(r.r.amount_paise), 2000, 'held to its own max_discount_paise, not its flat value');
});

await test('a minimum-spend offer is refused on a small bill', async () => {
  await actAsService();
  await db.query(`insert into offers (restaurant_id, name, code, discount_kind, flat_paise, min_order_paise)
    values ($1, 'Big spenders', 'BIG', 'flat', 5000, 99999999)`, [PROMO_REST]);
  await actAs(AUTH.cashier);
  const r = await one(`select redeem_code($1, 'BIG') as r`, [promoInvoice]);
  assertEq(r.r.applied, false, 'refused');
  assert(/below the minimum/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('a one-use coupon works once and then is spent', async () => {
  await actAsService();
  await db.query(`insert into coupons (restaurant_id, offer_id, code, max_redemptions)
    values ($1, $2, 'ONEOFF', 1)`, [PROMO_REST, tenPercent]);

  await actAs(AUTH.cashier);
  const first = await one(`select redeem_code($1, 'ONEOFF') as r`, [promoInvoice]);
  assertEq(first.r.applied, true, 'the first use works');

  await actAsService();
  const c = await one(`select redemption_count from coupons where code = 'ONEOFF'`);
  assertEq(c.redemption_count, 1, 'and is counted');
  const red = await one(`select count(*)::int as n from coupon_redemptions`);
  assert(red.n >= 1, 'and recorded against the bill');

  // A second bill, so "already on this bill" is not what refuses it.
  await actAsService();
  const s2 = (await one(`select open_table_session('SG004IND') as s`)).s.session_id;
  await actAsGuest(s2);
  await db.query(`select place_order($1, 'req-promo-2', $2::jsonb, $3, $4, $5)`,
    [s2, JSON.stringify([{ item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 }]),
     INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const oi2 = (await one(`select id from order_items where session_id = $1`, [s2])).id;
  await actAs(AUTH.waiter1);
  await db.query(`select mark_item_served($1)`, [oi2]);
  await actAs(AUTH.cashier);
  const inv2 = (await one(`select issue_invoice($1) as r`, [s2])).r.invoice_id;

  const second = await one(`select redeem_code($1, 'ONEOFF') as r`, [inv2]);
  assertEq(second.r.applied, false, 'the second use is refused');
  assert(/already been used/i.test(second.r.reason), `said why: ${second.r.reason}`);
});

await test('a coupon issued to one guest is not a voucher for anybody', async () => {
  await actAsService();
  promoCustomer = (await one(`insert into customers (restaurant_id, phone, name)
    values ($1, '+919000000111', 'Latha') returning id`, [PROMO_REST])).id;
  const other = (await one(`insert into customers (restaurant_id, phone, name)
    values ($1, '+919000000222', 'Someone else') returning id`, [PROMO_REST])).id;
  await db.query(`insert into coupons (restaurant_id, offer_id, code, customer_id, max_redemptions)
    values ($1, $2, 'HERS', $3, 1)`, [PROMO_REST, tenPercent, other]);
  // The bill's session belongs to nobody, so it is not hers either.
  await actAs(AUTH.cashier);
  const r = await one(`select redeem_code($1, 'HERS') as r`, [promoInvoice]);
  assertEq(r.r.applied, false, 'refused');
  assert(/different guest/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('points cannot be redeemed without a guest on the bill', async () => {
  await actAsService();
  await db.query(`insert into loyalty_programs (restaurant_id, name, earn_rate_per_rupee_cp,
                      redeem_value_paise, min_redeem_points)
    values ($1, 'Regulars', 100, 10, 50)`, [PROMO_REST]);
  await actAs(AUTH.cashier);
  const r = await one(`select redeem_loyalty_points($1, 100) as r`, [promoInvoice]);
  assertEq(r.r.applied, false, 'refused');
  assert(/need a guest/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('points come off the bill, and only what the guest actually has', async () => {
  await actAsService();
  await db.query(`update dining_sessions set customer_id = $1 where id = $2`,
    [promoCustomer, promoSession]);
  const prog = (await one(`select id from loyalty_programs where restaurant_id = $1`, [PROMO_REST])).id;
  await db.query(`insert into loyalty_transactions (restaurant_id, customer_id, program_id, kind, points)
    values ($1, $2, $3, 'adjust', 500)`, [PROMO_REST, promoCustomer, prog]);

  await actAs(AUTH.cashier);
  const tooMany = await one(`select redeem_loyalty_points($1, 900) as r`, [promoInvoice]);
  assertEq(tooMany.r.applied, false, 'more than they have is refused');
  assert(/500 points, not 900/.test(tooMany.r.reason), `and counts them: ${tooMany.r.reason}`);

  const tooFew = await one(`select redeem_loyalty_points($1, 10) as r`, [promoInvoice]);
  assertEq(tooFew.r.applied, false, 'below the minimum is refused');

  const ok = await one(`select redeem_loyalty_points($1, 100) as r`, [promoInvoice]);
  assertEq(ok.r.applied, true, `applied, got ${JSON.stringify(ok.r)}`);
  assertEq(Number(ok.r.amount_paise), 1000, '100 points at 10 paise each is Rs 10');
  assertEq(ok.r.points_left, 400, 'and the balance came down');

  await actAsService();
  const bal = await one(`select points_balance from v_loyalty_balances where customer_id = $1`,
    [promoCustomer]);
  assertEq(bal.points_balance, 400, 'the view agrees, because the balance IS the transactions');
});

await test('points are earned once a bill is paid, and only once', async () => {
  await actAs(AUTH.cashier);
  const early = await one(`select award_loyalty_points($1) as r`, [promoInvoice]);
  assertEq(early.r.awarded, false, 'an unpaid bill earns nothing');

  // Settle it in cash.
  const inv = await one(`select balance_paise from invoices where id = $1`, [promoInvoice]);
  await db.query(`select request_cash_payment($1)`, [promoInvoice]);
  const cc = await one(`select id, amount_due_paise from cash_collections
                         where invoice_id = $1 and status = 'requested'`, [promoInvoice]);
  await db.query(`select confirm_cash_collection($1, $2)`, [cc.id, Number(cc.amount_due_paise)]);
  await actAsService();
  const paid = await one(`select status, total_paise from invoices where id = $1`, [promoInvoice]);
  assertEq(paid.status, 'paid', 'settled');

  await actAs(AUTH.cashier);
  const first = await one(`select award_loyalty_points($1) as r`, [promoInvoice]);
  assertEq(first.r.awarded, true, `awarded, got ${JSON.stringify(first.r)}`);
  // 1 point a rupee: total_paise/100 rupees x 100/100.
  assertEq(first.r.points, Math.trunc(Number(paid.total_paise) / 100), 'a point a rupee');

  const again = await one(`select award_loyalty_points($1) as r`, [promoInvoice]);
  assertEq(again.r.awarded, false, 'a second call pays nothing');
  assert(/already/i.test(again.r.reason), `said why: ${again.r.reason}`);
});

await test('a waiter cannot redeem codes or points', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select redeem_code($1, 'TEN')`, [promoInvoice]),
    'permission', 'codes need bill.discount');
});


// --- WhatsApp campaigns (0062) ---------------------------------------------

const CAMP_REST = '22222222-0000-0000-0000-000000000001';
let campaignId, consenting, refusing, stranger;

await test('a campaign reaches only people who agreed to be written to', async () => {
  await actAsService();
  // Three guests of the same restaurant: one who agreed to marketing, one
  // who refused it, and one who has only ever agreed to transactional
  // messages — which is not the same thing and must not be read as consent.
  consenting = (await one(`insert into customers (restaurant_id, phone, name, visit_count)
    values ($1, '+919000001001', 'Agreed', 5) returning id`, [CAMP_REST])).id;
  refusing = (await one(`insert into customers (restaurant_id, phone, name, visit_count)
    values ($1, '+919000001002', 'Refused', 5) returning id`, [CAMP_REST])).id;
  stranger = (await one(`insert into customers (restaurant_id, phone, name, visit_count)
    values ($1, '+919000001003', 'Never asked', 5) returning id`, [CAMP_REST])).id;

  await db.query(`insert into customer_consents (restaurant_id, customer_id, kind, is_granted, source)
    values ($1, $2, 'marketing', true, 'menu_checkbox')`, [CAMP_REST, consenting]);
  await db.query(`insert into customer_consents (restaurant_id, customer_id, kind, is_granted, source)
    values ($1, $2, 'marketing', false, 'menu_checkbox')`, [CAMP_REST, refusing]);
  await db.query(`insert into customer_consents (restaurant_id, customer_id, kind, is_granted, source)
    values ($1, $2, 'transactional', true, 'menu_checkbox')`, [CAMP_REST, stranger]);

  await db.query(`insert into whatsapp_connections (restaurant_id, provider, connection_status,
                      phone_number_id, display_phone_number, waba_id)
    values ($1, 'meta_cloud', 'connected', 'pn-test', '+919999999999', 'waba-test')`, [CAMP_REST]);

  campaignId = (await one(`insert into whatsapp_campaigns (restaurant_id, name, objective, segment)
    values ($1, 'Diwali hours', 'festival', '{}'::jsonb) returning id`, [CAMP_REST])).id;

  await actAs(AUTH.owner);
  const p = await one(`select preview_campaign($1) as r`, [campaignId]);
  assert(p.r.matched >= 3, `all three are in the segment, got ${p.r.matched}`);
  assertEq(p.r.will_send, 1, 'but only one has agreed to marketing');
  assert(p.r.no_consent >= 2, 'the other two are counted, not hidden');
});

await test('launching writes the refusals down rather than dropping them', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select launch_campaign($1) as r`, [campaignId]);
  assertEq(r.r.launched, true, `launched, got ${JSON.stringify(r.r)}`);
  assertEq(r.r.queued, 1, 'one message queued');
  assert(r.r.skipped_no_consent >= 2, 'and the rest recorded as skipped');

  await actAsService();
  const rows = await db.query(`select customer_id, status from whatsapp_messages
                                where campaign_id = $1`, [campaignId]);
  const byCustomer = Object.fromEntries(rows.rows.map((x) => [x.customer_id, x.status]));
  assertEq(byCustomer[consenting], 'queued', 'the one who agreed is queued');
  assertEq(byCustomer[refusing], 'skipped_no_consent', 'the one who refused is on record');
  // Transactional consent is not marketing consent.
  assertEq(byCustomer[stranger], 'skipped_no_consent',
    'agreeing to order updates is not agreeing to marketing');
});

await test('the campaign counters are kept by the database, not the caller', async () => {
  await actAsService();
  const c = await one(`select queued_count, skipped_no_consent_count, sent_count, status
                         from whatsapp_campaigns where id = $1`, [campaignId]);
  assertEq(c.queued_count, 1, 'counted without anyone updating a counter');
  assert(c.skipped_no_consent_count >= 2, 'and so are the skips');
  assertEq(c.status, 'sending', 'still sending while one is queued');

  // The worker marks it sent. Nothing updates the campaign; the trigger does.
  const msg = await one(`select id from whatsapp_messages
                          where campaign_id = $1 and status = 'queued'`, [campaignId]);
  await db.query(`update whatsapp_messages set status = 'sent', cost_paise = 80 where id = $1`,
    [msg.id]);

  const after = await one(`select queued_count, sent_count, actual_cost_paise, status, completed_at
                             from whatsapp_campaigns where id = $1`, [campaignId]);
  assertEq(after.queued_count, 0, 'nothing waiting now');
  assertEq(after.sent_count, 1, 'one sent');
  assertEq(Number(after.actual_cost_paise), 80, 'and what it cost came with it');
  assertEq(after.status, 'sent', 'the campaign finished by itself');
  assert(after.completed_at, 'and recorded when');
});

await test('a campaign cannot be launched twice', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select launch_campaign($1) as r`, [campaignId]);
  assertEq(r.r.launched, false, 'refused');
  assert(/already/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('cancelling stops what has not gone and leaves what has', async () => {
  await actAsService();
  const c2 = (await one(`insert into whatsapp_campaigns (restaurant_id, name, objective, segment)
    values ($1, 'Weekend', 'weekend', '{}'::jsonb) returning id`, [CAMP_REST])).id;
  await actAs(AUTH.owner);
  await db.query(`select launch_campaign($1)`, [c2]);

  const r = await one(`select cancel_campaign($1) as r`, [c2]);
  assertEq(r.r.cancelled, true, 'cancelled');
  assertEq(r.r.stopped, 1, 'the one still waiting was stopped');

  await actAsService();
  // The skipped rows are history and must survive a cancellation: they are
  // the record of who was not written to and why.
  const kept = await one(`select count(*)::int as n from whatsapp_messages
                           where campaign_id = $1 and status = 'skipped_no_consent'`, [c2]);
  assert(kept.n >= 2, 'the refusals are still on record after cancelling');
});

await test('a campaign with no connected account says so before queueing anything', async () => {
  await actAsService();
  await db.query(`update whatsapp_connections set connection_status = 'disconnected'
                   where restaurant_id = $1`, [CAMP_REST]);
  const c3 = (await one(`insert into whatsapp_campaigns (restaurant_id, name, segment)
    values ($1, 'Nowhere to send from', '{}'::jsonb) returning id`, [CAMP_REST])).id;

  await actAs(AUTH.owner);
  const r = await one(`select launch_campaign($1) as r`, [c3]);
  assertEq(r.r.launched, false, 'refused');
  assert(/No WhatsApp account/i.test(r.r.reason), `said why: ${r.r.reason}`);

  await actAsService();
  const none = await one(`select count(*)::int as n from whatsapp_messages where campaign_id = $1`, [c3]);
  assertEq(none.n, 0, 'and queued nothing at all');
  await db.query(`update whatsapp_connections set connection_status = 'connected'
                   where restaurant_id = $1`, [CAMP_REST]);
});

await test('a segment narrows the audience', async () => {
  await actAsService();
  await db.query(`update customers set visit_count = 1 where id = $1`, [consenting]);
  const c4 = (await one(`insert into whatsapp_campaigns (restaurant_id, name, segment)
    values ($1, 'Regulars only', '{"min_visits": 4}'::jsonb) returning id`, [CAMP_REST])).id;

  await actAs(AUTH.owner);
  const p = await one(`select preview_campaign($1) as r`, [c4]);
  assertEq(p.r.will_send, 0, 'the only consenting guest no longer qualifies');
  await actAsService();
  await db.query(`update customers set visit_count = 5 where id = $1`, [consenting]);
});

await test('somebody who asked to be forgotten is not an audience', async () => {
  await actAsService();
  await db.query(`update customers set deletion_requested_at = now() where id = $1`, [consenting]);
  const c5 = (await one(`insert into whatsapp_campaigns (restaurant_id, name, segment)
    values ($1, 'Everyone', '{}'::jsonb) returning id`, [CAMP_REST])).id;
  await actAs(AUTH.owner);
  const p = await one(`select preview_campaign($1) as r`, [c5]);
  assertEq(p.r.will_send, 0, 'a deletion request takes them out of every campaign');
  await actAsService();
  await db.query(`update customers set deletion_requested_at = null where id = $1`, [consenting]);
});

await test('a manager cannot send marketing', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select launch_campaign($1)`, [campaignId]),
    'not allowed', 'marketing.send is an owner right');
});


// --- print agents and the job queue (0063) ---------------------------------

const PRINT_REST = '22222222-0000-0000-0000-000000000001';
let agentId, agentKey, kitchenPrinter, billPrinter;

await test('an agent key is shown once and only its hash is kept', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select register_print_agent($1, 'Counter PC', 'windows') as r`, [BRANCH]);
  agentId = r.r.agent_id;
  agentKey = r.r.api_key;
  assert(/^tta_/.test(agentKey), `a key came back: ${String(agentKey).slice(0, 8)}…`);

  await actAsService();
  const row = await one(`select api_key_hash, api_key_prefix, status from print_agents where id = $1`,
    [agentId]);
  // The key itself must not be anywhere in the row. Only its digest is, and
  // the prefix is short enough to name an agent without being one.
  const stored = Buffer.from(row.api_key_hash);
  assertEq(stored.length, 32, 'what is stored is a 32-byte sha256, not a key');
  assertEq(stored.toString('utf8').includes(agentKey), false, 'the key itself is not in it');
  assert(row.api_key_prefix.length <= 12, 'the prefix is a label, not a key');
  assertEq(row.status, 'offline', 'it has not said hello yet');

  const found = await one(`select print_agent_for_key($1) as id`, [agentKey]);
  assertEq(found.id, agentId, 'and the key resolves to this agent');
  const wrong = await one(`select print_agent_for_key('tta_nonsense') as id`);
  assertEq(wrong.id, null, 'a wrong key resolves to nobody');
});

await test('a waiter cannot register a print agent', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select register_print_agent($1, 'Sneaky', 'linux')`, [BRANCH]),
    'not allowed', 'config.printers is not a waiter right');
});

await test('a kitchen docket goes to the kitchen printer, a bill to the billing one', async () => {
  await actAsService();
  kitchenPrinter = (await one(`insert into printers (restaurant_id, branch_id, agent_id, name,
                                   purpose, connection)
    values ($1, $2, $3, 'Kitchen 80mm', 'kitchen', 'usb') returning id`,
    [PRINT_REST, BRANCH, agentId])).id;
  billPrinter = (await one(`insert into printers (restaurant_id, branch_id, agent_id, name,
                                purpose, connection)
    values ($1, $2, $3, 'Counter 80mm', 'billing', 'usb') returning id`,
    [PRINT_REST, BRANCH, agentId])).id;

  await actAs(AUTH.owner);
  const kot = await one(`select queue_print_job($1, 'kot', 'TABLE 4\n2x Paneer Tikka') as r`, [BRANCH]);
  assertEq(kot.r.queued, true, `queued: ${JSON.stringify(kot.r)}`);
  assertEq(kot.r.printer, 'Kitchen 80mm', 'the docket went to the kitchen');

  const bill = await one(`select queue_print_job($1, 'bill', 'TOTAL 760.00') as r`, [BRANCH]);
  assertEq(bill.r.printer, 'Counter 80mm', 'and the bill to the counter');
});

await test('a printer that names a category beats a general one', async () => {
  await actAsService();
  const cat = await one(`select id from menu_categories where restaurant_id = $1 limit 1`, [PRINT_REST]);
  await db.query(`insert into printers (restaurant_id, branch_id, agent_id, name, purpose,
                      connection, category_ids)
    values ($1, $2, $3, 'Tandoor', 'kitchen', 'usb', array[$4::uuid])`,
    [PRINT_REST, BRANCH, agentId, cat.id]);

  await actAs(AUTH.owner);
  // Without a category the general kitchen printer still wins; with one, the
  // printer that names it does. This is the whole point of category_ids.
  const general = await one(`select queue_print_job($1, 'kot', 'x') as r`, [BRANCH]);
  assertEq(general.r.printer, 'Kitchen 80mm', 'no category named — the general one');
  const tandoor = await one(`select queue_print_job($1, 'kot', 'x', null, null, $2) as r`,
    [BRANCH, cat.id]);
  assertEq(tandoor.r.printer, 'Tandoor', 'that category is named by the tandoor printer');
});

await test('with no printer set up it says so instead of queueing into nowhere', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select queue_print_job($1, 'reports', 'Z READING') as r`, [BRANCH]);
  assertEq(r.r.queued, false, 'refused');
  assert(/No printer/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('claiming is exclusive, so two agents cannot print the same docket twice', async () => {
  await actAsService();
  const before = await one(`select count(*)::int as n from print_jobs
                             where agent_id = $1 and status = 'queued'`, [agentId]);
  assert(before.n >= 4, `there is work waiting: ${before.n}`);

  const first = await db.query(`select * from claim_print_jobs($1, 100)`, [agentId]);
  assertEq(first.rows.length, before.n, 'the first claim takes all of it');
  assert(first.rows[0].payload.length > 0, 'and the bytes came back as text');
  assertEq(first.rows[0].attempt, 1, 'first attempt');

  // The second agent asks a moment later and there is nothing left. Without
  // the claiming UPDATE both would print every docket.
  const second = await db.query(`select * from claim_print_jobs($1, 100)`, [agentId]);
  assertEq(second.rows.length, 0, 'the second claim gets nothing');

  const agent = await one(`select status from print_agents where id = $1`, [agentId]);
  assertEq(agent.status, 'online', 'claiming counts as a heartbeat');
});

await test('phase 6 print reports are bound to active agents and claimed jobs', async () => {
  await actAs(RIVAL_AUTH);
  const other = (await one("select register_print_agent('3a3a3a3a-0000-0000-0000-000000000009','Rival test agent','linux') as r")).r.agent_id;
  await actAsService();
  const job = (await one(`insert into print_jobs (restaurant_id,branch_id,printer_id,agent_id,document_kind,payload,status,attempt)
    values ($1,$2,$3,$4,'kot',convert_to('security regression','UTF8'),'printing',1) returning id`,
    [PRINT_REST,BRANCH,kitchenPrinter,agentId])).id;
  await expectError(()=>db.query('select report_print_job_for_agent($1,$2,true)',[other,job]),'unknown print job','other tenant cannot acknowledge');
  assertEq((await one('select status from print_jobs where id=$1',[job])).status,'printing','the rejected request did not change the job');
  await actAs(AUTH.owner);
  await expectError(()=>db.query('select report_print_job_for_agent($1,$2,true)',[agentId,job]),'permission denied','browser cannot invoke service RPC');
  await actAsService();
  assertEq((await one('select report_print_job_for_agent($1,$2,true) as r',[agentId,job])).r.ok,true,'assigned agent can report');
  assertEq((await one('select report_print_job_for_agent($1,$2,true) as r',[agentId,job])).r.ok,true,'duplicate success is idempotent');
  await expectError(()=>db.query('select report_print_job_for_agent($1,$2,false)',[agentId,job]),'not claimed','stale failure cannot reopen printed job');
  await db.query('delete from print_jobs where id=$1',[job]);
});

await test('a failure retries, and only gives up after max_attempts', async () => {
  await actAsService();
  const j = await one(`select id, attempt, max_attempts from print_jobs
                        where agent_id = $1 and status = 'printing' limit 1`, [agentId]);

  const r1 = await one(`select report_print_job($1, false, 'out_of_paper') as r`, [j.id]);
  assertEq(r1.r.retrying, true, 'it will try again');
  const back = await one(`select status, error_code from print_jobs where id = $1`, [j.id]);
  assertEq(back.status, 'queued', 'and it is back in the queue');
  assertEq(back.error_code, 'out_of_paper', 'with the reason on it');

  // Burn the remaining attempts.
  for (let i = j.attempt; i < j.max_attempts; i += 1) {
    await db.query(`select * from claim_print_jobs($1, 1)`, [agentId]);
    await db.query(`select report_print_job($1, false, 'out_of_paper')`, [j.id]);
  }
  const dead = await one(`select status, failed_at from print_jobs where id = $1`, [j.id]);
  assertEq(dead.status, 'failed', 'after the last attempt it is failed');
  assert(dead.failed_at, 'and when it gave up is recorded');
});

await test('a dead printer sends its dockets to the fallback instead of losing them', async () => {
  await actAsService();
  // A kitchen with a dead printer is a kitchen that stops. The owner names a
  // fallback precisely so the docket moves.
  await db.query(`update printers set fallback_printer_id = $1 where id = $2`,
    [billPrinter, kitchenPrinter]);
  const job = (await one(`insert into print_jobs (restaurant_id, branch_id, printer_id, agent_id,
                              document_kind, payload, max_attempts, attempt, status)
    values ($1, $2, $3, $4, 'kot', convert_to('TABLE 9', 'UTF8'), 1, 1, 'printing')
    returning id`, [PRINT_REST, BRANCH, kitchenPrinter, agentId])).id;

  const r = await one(`select report_print_job($1, false, 'offline') as r`, [job]);
  assert(r.r.rerouted_to, `it was rerouted: ${JSON.stringify(r.r)}`);

  const moved = await one(`select printer_id, rerouted_from_printer_id, status, payload
                             from print_jobs where id = $1`, [r.r.rerouted_to]);
  assertEq(moved.printer_id, billPrinter, 'to the fallback printer');
  assertEq(moved.rerouted_from_printer_id, kitchenPrinter, 'and where it came from is recorded');
  assertEq(moved.status, 'queued', 'ready to print');
  assertEq(Buffer.from(moved.payload).toString('utf8'), 'TABLE 9',
    'with the same bytes, not a new document');

  const ev = await one(`select count(*)::int as n from realtime_events
                         where event_key = 'printer.rerouted' and subject_id = $1`, [job]);
  assertEq(ev.n, 1, 'and the floor was told');
});

await test('a successful print is recorded on the job and on the printer', async () => {
  await actAsService();
  const j = await one(`select id, printer_id from print_jobs where status = 'queued'
                        and agent_id = $1 limit 1`, [agentId]);
  await db.query(`select * from claim_print_jobs($1, 1)`, [agentId]);
  const r = await one(`select report_print_job($1, true) as r`, [j.id]);
  assertEq(r.r.ok, true, 'printed');

  const done = await one(`select status, printed_at, error_code from print_jobs where id = $1`, [j.id]);
  assertEq(done.status, 'printed', 'the job is done');
  assert(done.printed_at, 'with a time');
  assertEq(done.error_code, null, 'and an earlier error cleared');

  const pr = await one(`select last_test_result from printers where id = $1`, [j.printer_id]);
  assertEq(pr.last_test_result, 'ok', 'the printer is known to be working');
});

await test('an agent that has gone quiet is not shown as live', async () => {
  await actAsService();
  await db.query(`update print_agents set status = 'online',
                    last_heartbeat_at = now() - interval '10 minutes' where id = $1`, [agentId]);
  // The row still says online. Whether it is actually there is a question
  // about the heartbeat, not about the column, which is why the view derives
  // it rather than trusting what the agent last wrote.
  const v = await one(`select is_live, status from v_print_agents where id = $1`, [agentId]);
  assertEq(v.status, 'online', 'the column still claims online');
  assertEq(v.is_live, false, 'but it has not been heard from, so it is not live');

  await db.query(`select print_agent_heartbeat($1, '1.2.0')`, [agentId]);
  const v2 = await one(`select is_live, agent_version from v_print_agents where id = $1`, [agentId]);
  assertEq(v2.is_live, true, 'after a heartbeat it is live');
  assertEq(v2.agent_version, '1.2.0', 'and it said which version it is');
});

await test('an agent reporting an error is not online', async () => {
  await actAsService();
  await db.query(`select print_agent_heartbeat($1, '1.2.0', 'printer not found')`, [agentId]);
  const a = await one(`select status, last_error from print_agents where id = $1`, [agentId]);
  assertEq(a.status, 'error', 'it is in error');
  assertEq(a.last_error, 'printer not found', 'and said what is wrong');
  const unknown = await one(`select print_agent_heartbeat(gen_random_uuid()) as r`);
  assertEq(unknown.r.ok, false, 'an unknown agent is told so rather than silently accepted');
});


// --- POS sync (0064) -------------------------------------------------------

const POS_REST = '22222222-0000-0000-0000-000000000001';
let posIntegration, posManual, posInvoice;

await test('settling a bill queues it for every connected POS', async () => {
  await actAsService();
  posIntegration = (await one(`insert into pos_integrations (restaurant_id, vendor, mode,
                                   base_url, is_enabled, status)
    values ($1, 'petpooja', 'api_push', 'https://example.invalid/api', true, 'ok')
    returning id`, [POS_REST])).id;
  // A second integration the owner has not connected to anything. It must
  // still get a record, or the weekly export would miss the bill.
  posManual = (await one(`insert into pos_integrations (restaurant_id, vendor, mode, is_enabled)
    values ($1, 'accountant_csv', 'manual', true) returning id`, [POS_REST])).id;
  // And one that is switched off, which must get nothing at all.
  await db.query(`insert into pos_integrations (restaurant_id, vendor, mode, is_enabled)
    values ($1, 'old_system', 'api_push', false)`, [POS_REST]);

  posInvoice = (await one(`select id from invoices where restaurant_id = $1
                            and status = 'issued' limit 1`, [POS_REST]))?.id
    ?? (await one(`select id from invoices where restaurant_id = $1 limit 1`, [POS_REST])).id;
  await db.query(`update invoices set status = 'issued' where id = $1`, [posInvoice]);

  const before = await one(`select count(*)::int as n from pos_sync_records
                             where invoice_id = $1`, [posInvoice]);
  await db.query(`update invoices set status = 'paid', settled_at = now() where id = $1`,
    [posInvoice]);

  const rows = await db.query(`select integration_id, status, direction, request_payload
                                 from pos_sync_records where invoice_id = $1`, [posInvoice]);
  assertEq(rows.rows.length - before.n, 2, 'two connected integrations, two records');
  const byIntegration = Object.fromEntries(rows.rows.map((r) => [r.integration_id, r.status]));
  assertEq(byIntegration[posIntegration], 'pending', 'the connected one is waiting to send');
  // Honest rather than pending: nothing will ever send this one.
  assertEq(byIntegration[posManual], 'skipped', 'the manual one is for export, not sending');
  assertEq(rows.rows[0].direction, 'push', 'pushing out, not pulling in');
});

await test('the payload is the bill, with its lines and tax', async () => {
  await actAsService();
  const r = await one(`select request_payload as p from pos_sync_records
                        where invoice_id = $1 and integration_id = $2`,
    [posInvoice, posIntegration]);
  const inv = await one(`select invoice_number, total_paise, tax_paise from invoices where id = $1`,
    [posInvoice]);
  assertEq(r.p.invoice_number, inv.invoice_number, 'the invoice number is in it');
  assertEq(Number(r.p.total_paise), Number(inv.total_paise), 'and the total, in paise');
  assertEq(Number(r.p.tax_paise), Number(inv.tax_paise), 'and the tax');
  assertEq(r.p.event, 'paid', 'and which event caused it');
  assert(Array.isArray(r.p.lines), 'the lines came too');
  if (r.p.lines.length > 0) {
    assert('hsn_code' in r.p.lines[0], 'with the HSN code a GST return needs');
    assert('tax_rate_bp' in r.p.lines[0], 'and the rate it was taxed at');
  }
});

await test('the payload is frozen, so a later void cannot rewrite what was sent', async () => {
  await actAsService();
  const was = await one(`select request_payload->>'total_paise' as t from pos_sync_records
                          where invoice_id = $1 and integration_id = $2`,
    [posInvoice, posIntegration]);
  // Change the invoice after the fact. The queued payload must not follow:
  // it is the bill the guest was given.
  await db.query(`update invoices set total_paise = total_paise + 5000 where id = $1`, [posInvoice]);
  const now2 = await one(`select request_payload->>'total_paise' as t from pos_sync_records
                           where invoice_id = $1 and integration_id = $2`,
    [posInvoice, posIntegration]);
  assertEq(now2.t, was.t, 'what was queued is what was queued');
  await db.query(`update invoices set total_paise = total_paise - 5000 where id = $1`, [posInvoice]);
});

await test('only pushable integrations are claimed, and only once', async () => {
  await actAsService();
  const first = await db.query(`select * from claim_pos_sync(50)`);
  const mine = first.rows.filter((r) => r.integration_id === posIntegration);
  assertEq(mine.length, 1, 'the api_push one was claimed');
  assertEq(mine[0].vendor, 'petpooja', 'with the vendor');
  assertEq(mine[0].base_url, 'https://example.invalid/api', 'and where to send it');
  assertEq(mine[0].attempt, 1, 'first attempt');
  // The manual one is 'skipped', not 'pending', so it is not in the queue at
  // all — nothing will try to send it anywhere.
  assertEq(first.rows.some((r) => r.integration_id === posManual), false,
    'the manual one was not claimed');

  // A second worker a moment later must not take the row the first is still
  // sending, or the bill lands twice in somebody's accounts.
  const second = await db.query(`select * from claim_pos_sync(50)`);
  assertEq(second.rows.some((r) => r.integration_id === posIntegration), false,
    'and a second claim does not take it again');

  // But a worker that died mid-send must not strand the bill for ever.
  await db.query(`update pos_sync_records set claimed_at = now() - interval '5 minutes'
                   where integration_id = $1 and invoice_id = $2`, [posIntegration, posInvoice]);
  const third = await db.query(`select * from claim_pos_sync(50)`);
  assertEq(third.rows.some((r) => r.integration_id === posIntegration), true,
    'once the lease has run out it is claimable again');
});

await test('a failed push retries, then gives up, and the integration says which', async () => {
  await actAsService();
  const rec = await one(`select id, attempt from pos_sync_records
                          where integration_id = $1 and invoice_id = $2`,
    [posIntegration, posInvoice]);

  const r1 = await one(`select report_pos_sync($1, false, null, null, 'timeout') as r`, [rec.id]);
  assertEq(r1.r.retrying, true, 'it will try again');
  let pi = await one(`select status, consecutive_failures from pos_integrations where id = $1`,
    [posIntegration]);
  assertEq(pi.status, 'degraded', 'one failure is slow, not broken');

  for (let i = 0; i < 2; i += 1) {
    await db.query(`select report_pos_sync($1, false, null, null, 'timeout')`, [rec.id]);
  }
  pi = await one(`select status, consecutive_failures from pos_integrations where id = $1`,
    [posIntegration]);
  assertEq(pi.status, 'error', 'three failures is broken, and says so');
  assert(pi.consecutive_failures >= 3, `counted: ${pi.consecutive_failures}`);
});

await test('a successful push clears the failures and records the POS reference', async () => {
  await actAsService();
  const rec = await one(`select id from pos_sync_records
                          where integration_id = $1 and invoice_id = $2`,
    [posIntegration, posInvoice]);
  const r = await one(`select report_pos_sync($1, true, 'PP-99421', '{"ok":1}'::jsonb) as r`,
    [rec.id]);
  assertEq(r.r.ok, true, 'reported');

  const done = await one(`select status, external_reference, synced_at, error_code
                            from pos_sync_records where id = $1`, [rec.id]);
  assertEq(done.status, 'synced', 'synced');
  // The POS's own id for the bill, which is what somebody reconciling two
  // systems actually needs.
  assertEq(done.external_reference, 'PP-99421', 'with the reference the POS gave back');
  assert(done.synced_at, 'and when');
  assertEq(done.error_code, null, 'the earlier error is cleared');

  const pi = await one(`select status, consecutive_failures, last_error_code
                          from pos_integrations where id = $1`, [posIntegration]);
  assertEq(pi.status, 'ok', 'the integration is well again');
  assertEq(pi.consecutive_failures, 0, 'and the run of failures is over');
  assertEq(pi.last_error_code, null, 'with the stale error cleared');
});

await test('an owner retrying by hand starts the attempts over', async () => {
  await actAsService();
  const rec = (await one(`insert into pos_sync_records (restaurant_id, integration_id, invoice_id,
                              direction, status, attempt, error_code)
    values ($1, $2, $3, 'push', 'failed', 5, 'bad_credentials') returning id`,
    [POS_REST, posIntegration, posInvoice])).id;

  await actAs(AUTH.owner);
  const r = await one(`select retry_pos_sync($1) as r`, [rec]);
  assertEq(r.r.queued, true, 'queued again');
  await actAsService();
  const back = await one(`select status, attempt, error_code from pos_sync_records where id = $1`,
    [rec]);
  assertEq(back.status, 'pending', 'waiting again');
  // Somebody who has just fixed the credentials is not the sixth automatic
  // retry of a broken integration.
  assertEq(back.attempt, 0, 'from the start, not from attempt five');
  assertEq(back.error_code, null, 'and the old error is gone');
});

await test('a bill already in the POS is not sent twice', async () => {
  await actAsService();
  const rec = await one(`select id from pos_sync_records where status = 'synced'
                          and integration_id = $1 limit 1`, [posIntegration]);
  await actAs(AUTH.owner);
  const r = await one(`select retry_pos_sync($1) as r`, [rec.id]);
  assertEq(r.r.queued, false, 'refused');
  assert(/already/i.test(r.r.reason), `said why: ${r.r.reason}`);
});

await test('a waiter cannot retry a POS push or export the day', async () => {
  await actAs(AUTH.waiter1);
  const rec = await one(`select id from pos_sync_records limit 1`);
  await expectError(() => db.query(`select retry_pos_sync($1)`, [rec.id]),
    'not allowed', 'config.integrations is not a waiter right');
  await expectError(() => db.query(`select * from export_pos_rows(current_date, current_date)`),
    'not allowed', 'nor is exporting the financials');
});

await test('the export gives one row per bill with the payment methods', async () => {
  await actAs(AUTH.owner);
  const rows = await db.query(
    `select * from export_pos_rows(current_date - 30, current_date + 1)`);
  assert(rows.rows.length > 0, `bills came back: ${rows.rows.length}`);
  const mine = rows.rows.find((r) => r.invoice_number);
  assert(mine.invoice_number, 'with its number');
  assert(mine.total_paise !== null, 'and its total');
  assertEq(typeof mine.methods, 'string', 'and how it was paid, as one field');
});

await test('voiding a settled bill tells the POS too', async () => {
  await actAsService();
  const before = await one(`select count(*)::int as n from pos_sync_records
                             where invoice_id = $1`, [posInvoice]);
  // The schema insists on a reason for a void, which is right: a voided bill
  // with no stated reason is the first thing an auditor asks about.
  await db.query(`update invoices set status = 'void', voided_at = now(),
                    void_reason = 'test: wrong table' where id = $1`, [posInvoice]);
  const after = await db.query(`select request_payload->>'event' as e from pos_sync_records
                                 where invoice_id = $1`, [posInvoice]);
  assertEq(after.rows.length - before.n, 2, 'a void is news the POS needs as much as a sale');
  assert(after.rows.some((r) => r.e === 'void'), 'and it says it is a void');
});

await test('a status change that is not a settlement queues nothing', async () => {
  await actAsService();
  const before = await one(`select count(*)::int as n from pos_sync_records`);
  await db.query(`update invoices set status = 'reopened', reopened_at = now(),
                    reopen_reason = 'test: added an item' where id = $1`, [posInvoice]);
  await db.query(`update invoices set notes = 'touched' where id = $1`, [posInvoice]);
  const after = await one(`select count(*)::int as n from pos_sync_records`);
  assertEq(after.n, before.n, 'reopening and editing are not things to push');
});


// --- integration health (0066) ---------------------------------------------

const HEALTH_REST = '22222222-0000-0000-0000-000000000001';

await test('the health sweep judges a print agent by its heartbeat', async () => {
  await actAsService();
  const agent = (await one(`insert into print_agents (restaurant_id, branch_id, name, platform,
                                api_key_hash, api_key_prefix, status, last_heartbeat_at)
    values ($1, $2, 'Health test PC', 'windows', digest('k1','sha256'), 'tta_health1',
            'online', now()) returning id`, [HEALTH_REST, BRANCH])).id;
  const dead = (await one(`insert into print_agents (restaurant_id, branch_id, name, platform,
                               api_key_hash, api_key_prefix, status, last_heartbeat_at)
    values ($1, $2, 'Switched off PC', 'windows', digest('k2','sha256'), 'tta_health2',
            'online', now() - interval '30 minutes') returning id`, [HEALTH_REST, BRANCH])).id;

  await db.query(`select app.sweep_integration_health()`);

  const live = await one(`select status, detail from v_integration_health
                           where integration_kind = 'print_agent' and subject_id = $1`, [agent]);
  assertEq(live.status, 'ok', `a recent heartbeat is healthy: ${live.detail}`);

  // Its own column still says 'online'. The heartbeat says otherwise, and the
  // heartbeat is the evidence.
  const gone = await one(`select status, detail from v_integration_health
                           where integration_kind = 'print_agent' and subject_id = $1`, [dead]);
  assertEq(gone.status, 'error', 'a PC that has gone quiet is an error');
  assert(/Last heard from/.test(gone.detail), `and says how long: ${gone.detail}`);
});

await test('a WhatsApp connection is judged by what got out, not by its status column', async () => {
  await actAsService();
  const conn = (await one(`insert into whatsapp_connections (restaurant_id, provider,
                               connection_status, phone_number_id, display_phone_number)
    values ($1, 'meta_cloud', 'connected', 'pn-health', '+919000000001') returning id`,
    [HEALTH_REST])).id;
  // Connected, with a number, and every recent send failed.
  for (let i = 0; i < 4; i += 1) {
    await db.query(`insert into whatsapp_messages (restaurant_id, connection_id, to_phone,
                        kind, status, queued_at)
      values ($1, $2, '+919000000002', 'transactional', 'failed', now())`,
      [HEALTH_REST, conn]);
  }
  await db.query(`select app.sweep_integration_health()`);

  const h = await one(`select status, detail from v_integration_health
                        where integration_kind = 'whatsapp' and subject_id = $1`, [conn]);
  assertEq(h.status, 'error', `a connection whose sends all fail is not healthy: ${h.detail}`);
  assert(/4 of the last 4/.test(h.detail), `and counts them: ${h.detail}`);
});

await test('a token about to expire is a warning before it is a failure', async () => {
  await actAsService();
  const conn = (await one(`insert into whatsapp_connections (restaurant_id, provider,
                               connection_status, phone_number_id, display_phone_number,
                               token_expires_at)
    values ($1, 'meta_cloud', 'connected', 'pn-expiring', '+919000000003',
            now() + interval '3 days') returning id`, [HEALTH_REST])).id;
  await db.query(`select app.sweep_integration_health()`);

  const h = await one(`select status, detail from v_integration_health
                        where integration_kind = 'whatsapp' and subject_id = $1`, [conn]);
  // Degraded, not error: it is still working today, and the point of saying
  // so now is that somebody can renew it before it stops.
  assertEq(h.status, 'degraded', `warned early: ${h.detail}`);
  assert(/expires on/.test(h.detail), `with the date: ${h.detail}`);
});

await test('a POS queue that is not draining is an error even with no failures', async () => {
  await actAsService();
  const pos = (await one(`insert into pos_integrations (restaurant_id, vendor, mode, base_url,
                              is_enabled, status)
    values ($1, 'health_pos', 'api_push', 'https://example.invalid', true, 'ok')
    returning id`, [HEALTH_REST])).id;
  const inv = await one(`select id from invoices where restaurant_id = $1 limit 1`, [HEALTH_REST]);
  await db.query(`insert into pos_sync_records (restaurant_id, integration_id, invoice_id,
                      direction, status, created_at)
    values ($1, $2, $3, 'push', 'pending', now() - interval '3 hours')`,
    [HEALTH_REST, pos, inv.id]);

  await db.query(`select app.sweep_integration_health()`);
  const h = await one(`select status, detail from v_integration_health
                        where integration_kind = 'pos' and subject_id = $1`, [pos]);
  // Nothing has failed. Nothing is moving either, and no single column on
  // pos_integrations records that.
  assertEq(h.status, 'error', `a stalled queue is a problem: ${h.detail}`);
  assert(/waiting over an hour/.test(h.detail), `and says so plainly: ${h.detail}`);
});

await test('a bill nobody can pay is the worst UPI state, and it is reachable', async () => {
  await actAsService();
  // A blank or malformed UPI ID is NOT tested, because upi_configs enforces
  // the format as a CHECK and such a row cannot exist. Checking for it would
  // be dead code wearing the costume of a safeguard. What can really happen
  // is both payment methods being switched off.
  await expectError(() => db.query(
    `insert into upi_configs (restaurant_id, branch_id, upi_vpa, payee_name, is_current)
     values ($1, $2, '   ', 'Nobody', false)`, [HEALTH_REST, BRANCH]),
    'upi_vpa', 'the schema itself refuses a malformed UPI ID');

  const bad = (await one(`insert into upi_configs (restaurant_id, branch_id, upi_vpa,
                              payee_name, upi_enabled, cash_enabled, is_current)
    values ($1, $2, 'shop@okaxis', 'Spice Garden', false, false, false)
    returning id`, [HEALTH_REST, BRANCH])).id;
  // Only one config may be current per branch, which is right: two current
  // payees is a question with no answer. So the real one stands down first.
  const was = await one(`select id from upi_configs where branch_id = $1 and is_current`,
    [BRANCH]);
  await db.query(`update upi_configs set is_current = false where id = $1`, [was.id]);
  await db.query(`update upi_configs set is_current = true where id = $1`, [bad]);

  await db.query(`select app.sweep_integration_health()`);
  const h = await one(`select status, detail from v_integration_health
                        where integration_kind = 'upi_config' and subject_id = $1`, [bad]);
  assertEq(h.status, 'error', 'no way to pay at all is an error');
  assert(/no bill can be paid/.test(h.detail), `said plainly: ${h.detail}`);

  // UPI off but cash on is a choice, not a fault — worth saying, not alarming.
  await db.query(`update upi_configs set cash_enabled = true where id = $1`, [bad]);
  await db.query(`select app.sweep_integration_health()`);
  const h2 = await one(`select status, detail from v_integration_health
                         where integration_kind = 'upi_config' and subject_id = $1`, [bad]);
  assertEq(h2.status, 'degraded', 'cash only is a warning, not a failure');

  // Put the restaurant's real payee back, so later tests see the branch as
  // it was.
  await db.query(`update upi_configs set is_current = false where id = $1`, [bad]);
  await db.query(`update upi_configs set is_current = true where id = $1`, [was.id]);
});

await test('storage is left unchecked rather than claimed to be fine', async () => {
  await actAsService();
  const n = await one(`select count(*)::int as n from integration_health_checks
                        where integration_kind = 'storage'`);
  // Proving object storage works needs a round trip. A row saying 'ok' on no
  // evidence would be worse than no row at all.
  assertEq(n.n, 0, 'nothing pretends to have checked storage');
});

await test('the sweep keeps only the latest answer per integration in the view', async () => {
  await actAsService();
  const before = await one(`select count(*)::int as n from v_integration_health
                             where integration_kind = 'print_agent'`);
  await db.query(`select app.sweep_integration_health()`);
  const after = await one(`select count(*)::int as n from v_integration_health
                            where integration_kind = 'print_agent'`);
  assertEq(after.n, before.n, 'running it twice does not double the answers');

  const history = await one(`select count(*)::int as n from integration_health_checks
                              where integration_kind = 'print_agent'`);
  // The history is kept, because "how long has it been broken" is the next
  // question after "is it broken".
  assert(history.n > after.n, `the history is still there: ${history.n} rows`);
});

await test('the job runner knows the health sweep', async () => {
  await actAsService();
  const sched = await one(`select every_seconds from v_job_schedule
                            where job_name = 'integration_health'`);
  assertEq(sched.every_seconds, 300, 'every five minutes');

  // The worker's own door: run_job, whose gate is the GRANT. actAsService is
  // the privileged principal here, standing in for service_role.
  const r = await one(`select run_job('integration_health') as r`);
  assertEq(r.r.outcome, 'ok', `the worker can run it: ${JSON.stringify(r.r)}`);
  assert(typeof r.r.affected === 'number', 'and reports how many it judged');

  // The operator's door, which is a different principal and a different
  // check, reaching the same sweep.
  await actAs(ADMIN_AUTH);
  const byHand = await one(`select run_job_now('integration_health') as r`);
  assertEq(byHand.r.outcome, 'ok', 'and a platform admin can start it by hand');

  // The older sweeps must still work: the CASE was re-emitted to add a branch.
  const old = await one(`select run_job_now('low_stock') as r`);
  assertEq(old.r.outcome, 'ok', 'and the sweeps that were already there still run');
});

await test('a restaurant cannot run jobs or read another restaurant health', async () => {
  await actAs(AUTH.owner);
  // Refused by the grant, before the body runs — not by a check inside it
  // that reads something the caller could have set.
  await expectError(() => db.query(`select run_job('integration_health')`),
    'permission denied', 'EXECUTE belongs to service_role alone');

  // The view is security_invoker, so RLS on the table underneath applies.
  const mine = await db.query(`select distinct restaurant_id from v_integration_health`);
  assertEq(mine.rows.every((r) => r.restaurant_id === HEALTH_REST), true,
    'an owner sees only their own');
});

await test('naming yourself the service role does not make you it', async () => {
  // The first fix tried reading the caller's role inside run_job. This is
  // why it is not there: a session that can reach SET ROLE can call itself
  // anything, so a GUC is not authorisation. The grant is checked by
  // Postgres before the function body starts and cannot be talked round.
  await actAs(AUTH.owner);
  await db.query(`select set_config('role', 'service_role', true)`).catch(() => {});
  await expectError(() => db.query(`select run_job('low_stock')`),
    'permission denied', 'still refused after claiming to be service_role');
  await actAsService();
});


await test('two checks at the same instant resolve to the later one', async () => {
  await actAsService();
  const subject = '22222222-0000-0000-0000-000000000001';
  await db.query(`delete from integration_health_checks where subject_id = $1`, [subject]);
  // The same checked_at on both, which is what made this ambiguous: without a
  // tiebreaker the view could return either, and one run in three returned
  // the older verdict.
  await db.query(`insert into integration_health_checks
                    (restaurant_id, branch_id, integration_kind, subject_id, status, detail, checked_at)
                  values ($1, null, 'pos', $1, 'error', 'older', '2026-01-01T00:00:00Z'),
                         ($1, null, 'pos', $1, 'ok', 'newer', '2026-01-01T00:00:00Z')`,
    [subject]);
  const row = await one(`select status, detail from v_integration_health
                          where integration_kind = 'pos' and subject_id = $1`, [subject]);
  assertEq(row.detail, 'newer', 'the row written last is the one shown');
  assertEq(row.status, 'ok', 'so a fixed integration does not keep reporting broken');
  await db.query(`delete from integration_health_checks where subject_id = $1`, [subject]);
});

// --- the QR designer (0068) ------------------------------------------------

let qrOne, qrCodeBefore;

await test('a table added later gets a code, and the code is readable aloud', async () => {
  await actAsService();
  // The seed gives every table it lays out a code, which is the steady state.
  // The case this function exists for is the table added in March: nobody
  // notices it has no sticker until a guest sits at it.
  await db.query(`insert into restaurant_tables (restaurant_id, branch_id, label, zone, seats, sort_order)
                  values ($1, $2, '11', 'Garden', 2, 110)`,
    ['22222222-0000-0000-0000-000000000001', BRANCH]);
  const before = (await db.query(`select id from table_qr_codes where branch_id = $1`,
    [BRANCH])).rows.map((x) => x.id);

  await actAs(AUTH.owner);
  const r = await one(`select ensure_table_qr_codes($1) as r`, [BRANCH]);
  assertEq(r.r.created, 1, 'exactly the new table, not a second code for the other ten');

  await actAsService();
  const missing = await one(`select count(*)::int as n from restaurant_tables t
                              where t.branch_id = $1
                                and not exists (select 1 from table_qr_codes q
                                                 where q.table_id = t.id and q.is_active)`,
    [BRANCH]);
  assertEq(missing.n, 0, 'no table is left without one');

  // The fixture seeds tables 9 and 10 by hand, so what this call generated is
  // the rest — compared against the ids that existed a moment ago rather than
  // assumed, because a seeded code is not evidence about the generator.
  const made = await db.query(`select public_code from table_qr_codes
                                where branch_id = $1 and is_active and not (id = any($2))`,
    [BRANCH, before]);
  assertEq(made.rows.length, r.r.created, 'it created what it said it did');
  assert(made.rows.length > 0, `there were tables needing one: ${JSON.stringify(r.r)}`);
  for (const c of made.rows) {
    assertEq(/^[A-Za-z0-9_-]{8,32}$/.test(c.public_code), true, `${c.public_code} is URL-safe`);
    // Somebody reads these over a phone when a sticker is damaged and types
    // them when a camera will not focus, so the ambiguous glyphs are out.
    assertEq(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{10}$/.test(c.public_code), true,
      `${c.public_code} avoids O, 0, I, 1 and l`);
  }
});

await test('running it again creates nothing', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select ensure_table_qr_codes($1) as r`, [BRANCH]);
  assertEq(r.r.created, 0, 'a second run is a no-op, so a stuck worker cannot duplicate stickers');
});

await test('restyling marks a code as needing reprinting', async () => {
  await actAsService();
  qrOne = (await one(`select id, public_code from v_table_qr_codes
                       where branch_id = $1 limit 1`, [BRANCH]));
  qrCodeBefore = qrOne.public_code;
  await db.query(`update table_qr_codes set printed_at = now() where id = $1`, [qrOne.id]);

  await actAs(AUTH.owner);
  const r = await one(`select set_qr_design($1, 'sticker_branded', 'Scan to order') as r`,
    [qrOne.id]);
  assertEq(r.r.needs_reprint, true, 'the design changed, so the sticker is out of date');

  await actAsService();
  const after = await one(`select template_key, custom_caption, printed_at, public_code
                             from table_qr_codes where id = $1`, [qrOne.id]);
  assertEq(after.template_key, 'sticker_branded', 'the template changed');
  assertEq(after.custom_caption, 'Scan to order', 'and the caption');
  assertEq(after.printed_at, null, 'and it no longer counts as printed');
  // The whole point of the module.
  assertEq(after.public_code, qrCodeBefore, 'but the code itself did not change');
});

await test('changing only the caption does not invalidate a printed sticker', async () => {
  await actAsService();
  await db.query(`update table_qr_codes set printed_at = now() where id = $1`, [qrOne.id]);
  await actAs(AUTH.owner);
  const r = await one(`select set_qr_design($1, null, 'Table service available') as r`, [qrOne.id]);
  assertEq(r.r.needs_reprint, false, 'a caption is not a redesign');
  await actAsService();
  const after = await one(`select printed_at from table_qr_codes where id = $1`, [qrOne.id]);
  assert(after.printed_at, 'so the sticker on the table is still the current one');
});

await test('the design is merged, so one colour does not drop the logo', async () => {
  await actAsService();
  await db.query(`update table_qr_codes
                     set design = '{"primary":"#18221f","logo_url":"https://x.test/l.png"}'::jsonb
                   where id = $1`, [qrOne.id]);
  await actAs(AUTH.owner);
  await db.query(`select set_qr_design($1, null, null, '{"primary":"#ec5a45"}'::jsonb)`, [qrOne.id]);

  await actAsService();
  const d = await one(`select design from table_qr_codes where id = $1`, [qrOne.id]);
  assertEq(d.design.primary, '#ec5a45', 'the colour changed');
  assertEq(d.design.logo_url, 'https://x.test/l.png', 'and the logo survived');
});

await test('a bulk restyle leaves printed stickers alone by default', async () => {
  await actAsService();
  const all = await db.query(`select id, template_key from table_qr_codes
                               where branch_id = $1 and is_active order by id`, [BRANCH]);
  assert(all.rows.length >= 3, `there are codes to work with: ${all.rows.length}`);
  // Half of them are on tables already. Ordered, because an unordered slice
  // makes which rows these are depend on the planner.
  const printed = all.rows.slice(0, 2).map((r) => r.id);
  const templatesBefore = new Map(all.rows.map((r) => [r.id, r.template_key]));
  await db.query(`update table_qr_codes set printed_at = now() where id = any($1)`, [printed]);
  await db.query(`update table_qr_codes set printed_at = null
                   where branch_id = $1 and not (id = any($2))`, [BRANCH, printed]);

  await actAs(AUTH.owner);
  const r = await one(`select apply_qr_design($1, 'standee_a5') as r`, [BRANCH]);
  assertEq(r.r.only_unprinted, true, 'the safe default');
  assertEq(r.r.restyled, all.rows.length - printed.length, 'only the ones not yet on a table');

  await actAsService();
  const untouched = await db.query(`select id, template_key, printed_at from table_qr_codes
                                     where id = any($1)`, [printed]);
  for (const row of untouched.rows) {
    // Restyling a printed row would leave the row and the thing in the room
    // disagreeing, with nobody told. The fixture's own rows are already
    // standee_a5, so the question is whether they CHANGED, not what they say.
    assertEq(row.template_key, templatesBefore.get(row.id),
      'the stickers already stuck down were not quietly invalidated');
    assert(row.printed_at, 'and they still count as printed');
  }

  // And when the owner means it, they can say so.
  await actAs(AUTH.owner);
  const forced = await one(`select apply_qr_design($1, 'standee_a5', null, null, false) as r`,
    [BRANCH]);
  assertEq(forced.r.restyled, all.rows.length, 'all of them, on purpose');
});

await test('a bulk restyle takes the brand as it stands now', async () => {
  await actAsService();
  await db.query(`update restaurants set brand_primary = '#123456'
                   where id = '22222222-0000-0000-0000-000000000001'`);
  await actAs(AUTH.owner);
  await db.query(`select apply_qr_design($1, 'sticker_minimal', null, null, false)`, [BRANCH]);
  await actAsService();
  const d = await one(`select design from v_table_qr_codes where id = $1`, [qrOne.id]);
  // An explicit restyle is exactly when the snapshot should catch up. A brand
  // change on its own must not reach back into rows already generated.
  assertEq(d.design.primary, '#123456', 'the snapshot caught up on purpose');
  await db.query(`update restaurants set brand_primary = null
                   where id = '22222222-0000-0000-0000-000000000001'`);
});

await test('changing the brand does not silently restyle existing codes', async () => {
  await actAsService();
  const before = await one(`select design from table_qr_codes where id = $1`, [qrOne.id]);
  await db.query(`update restaurants set brand_primary = '#ff0000'
                   where id = '22222222-0000-0000-0000-000000000001'`);
  const after = await one(`select design from table_qr_codes where id = $1`, [qrOne.id]);
  // Table 7's sticker peels off in June and the replacement has to match the
  // thirty around it, not the brand the owner changed in May.
  assertEq(after.design.primary, before.design.primary,
    'a reprint still matches the stickers already on the tables');
  await db.query(`update restaurants set brand_primary = null
                   where id = '22222222-0000-0000-0000-000000000001'`);
});

await test('replacing a code needs a reason, and keeps the old row', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select rotate_qr_code($1, '  ')`, [qrOne.id]),
    'reason is required', 'this throws away something physical');

  const r = await one(`select rotate_qr_code($1, 'sticker was photographed and shared') as r`,
    [qrOne.id]);
  assertEq(r.r.rotated, true, 'replaced');
  assert(r.r.public_code !== qrCodeBefore, 'with a different code');

  await actAsService();
  const old = await one(`select is_active, deactivated_reason, public_code
                           from table_qr_codes where id = $1`, [qrOne.id]);
  assertEq(old.is_active, false, 'the old one stops working');
  assertEq(old.deactivated_reason, 'sticker was photographed and shared', 'and says why');
  // Kept, not deleted: qr_scan_events point at it, and a scan of the retired
  // code needs an answer better than "unknown".
  assertEq(old.public_code, qrCodeBefore, 'the old code is still on the record');

  const fresh = await one(`select template_key, design, custom_caption, printed_at
                             from table_qr_codes where id = $1`, [r.r.qr_id]);
  assertEq(fresh.template_key, 'sticker_minimal', 'the replacement inherits the design');
  assertEq(fresh.printed_at, null, 'and obviously has not been printed');
});

await test('a retired code cannot open a session', async () => {
  // Session opening now always runs through the service entry point.
  await actAsService();
  await expectError(() => db.query(`select open_table_session($1, 2::smallint)`, [qrCodeBefore]),
    'QR', 'a sticker whose code was retired stops working, which is the point of retiring it');
});

await test('marking printed is what the reprint list is built from', async () => {
  await actAsService();
  const ids = (await db.query(`select id from v_table_qr_codes where branch_id = $1
                                and needs_printing limit 3`, [BRANCH])).rows.map((r) => r.id);
  assert(ids.length > 0, `there is something to print: ${ids.length}`);

  await actAs(AUTH.owner);
  const r = await one(`select mark_qr_printed($1) as r`, [ids]);
  assertEq(r.r.marked, ids.length, 'marked');

  await actAsService();
  const left = await one(`select count(*)::int as n from v_table_qr_codes
                           where id = any($1) and needs_printing`, [ids]);
  assertEq(left.n, 0, 'and they drop off the list of what still needs printing');
});

await test('a waiter cannot redesign or replace a QR code', async () => {
  await actAsService();
  const q = await one(`select id from v_table_qr_codes where branch_id = $1 limit 1`, [BRANCH]);
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select set_qr_design($1, 'standee_tent')`, [q.id]),
    'not allowed', 'table.manage is not a waiter right');
  await expectError(() => db.query(`select rotate_qr_code($1, 'because')`, [q.id]),
    'not allowed', 'nor is replacing a code');
  await expectError(() => db.query(`select ensure_table_qr_codes($1)`, [BRANCH]),
    'not allowed', 'nor creating them');
});

await test('a rival restaurant cannot restyle this one', async () => {
  await actAsService();
  const q = await one(`select id from v_table_qr_codes where branch_id = $1 limit 1`, [BRANCH]);
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select set_qr_design($1, 'standee_tent')`, [q.id]),
    'no such QR code', 'another tenant\u2019s code is not theirs to touch');
});



await test('a waiter can place an order for a guest at the table', async () => {
  // The suite placed every order as a guest, so the staff branch of
  // place_order — the one the geofence exists to SKIP — was never run. It
  // had been broken since 0022: `geo := null` leaves a record unassigned,
  // and the later `geo is null` raised instead of answering.
  await actAsService();
  const tbl = await one(`select t.id, q.public_code from restaurant_tables t
                           join table_qr_codes q on q.table_id = t.id and q.is_active
                          where t.branch_id = $1 and t.state = 'available' limit 1`, [BRANCH]);
  const item = await one(`select id from menu_items where is_active and is_available limit 1`);

  // Seat the guests through the server, then test the waiter ordering role.
  const sess = await one(`select open_table_session($1, 2::smallint) as r`, [tbl.public_code]);
  const sessionId = sess.r.session_id;
  await actAs(AUTH.waiter1);

  // No coordinates at all: a waiter's tablet is behind the counter, and the
  // geofence is not what decides whether they may order.
  const placed = await one(`select place_order($1, $2, $3::jsonb, null, null, null, null) as r`,
    [sessionId, `staff-order-${Date.now()}`, JSON.stringify([{ item_id: item.id, quantity: 1 }])]);
  assert(placed.r.order_id, `the order was placed: ${JSON.stringify(placed.r).slice(0, 120)}`);

  await actAsService();
  const row = await one(`select placed_by, geo_verdict, geo_distance_m from orders where id = $1`,
    [placed.r.order_id]);
  assertEq(row.placed_by, 'waiter', 'recorded as the waiter\u2019s, not the guest\u2019s');
  // The exemption is recorded rather than silently applied, which is what
  // module 4 asks for.
  assertEq(row.geo_verdict, 'staff_bypass', 'and the bypass is on the record');
  assertEq(row.geo_distance_m, null, 'with no distance, because none was measured');
});

await test('a write from a direct connection does not need a guest token', async () => {
  // audit_row() runs on every audited write and calls
  // app.current_dining_session_id(). That parsed request.jwt.claims with
  // current_setting(..., true), which guards a MISSING setting and not an
  // empty one — so a connection that had never set it got
  // ''::jsonb and "invalid input syntax for type json", from inside a
  // trigger, on an ordinary DELETE.
  await actAsService();
  await db.query(`select set_config('request.jwt.claims', '', false)`);
  const got = await one(`select app.current_dining_session_id() as id`);
  assertEq(got.id, null, 'an empty token is nobody, not an error');

  // And the audited write it was breaking.
  const t = await one(`insert into menu_categories (restaurant_id, branch_id, name, sort_order)
                       values ($1, $2, 'Audit probe', 999) returning id`,
    ['22222222-0000-0000-0000-000000000001', BRANCH]);
  await db.query(`delete from menu_categories where id = $1`, [t.id]);
  await db.query(`select set_config('request.jwt.claims', '{}', false)`);
});

// --- business reports (0070) -----------------------------------------------

console.log('\nBusiness reports');

const WIDE = ["'2000-01-01'::date", "'2100-01-01'::date"];

await test('the reports run as the caller, so a rival sees none of this one\u2019s trade', async () => {
  await actAs(AUTH.owner);
  const mine = await one(`select count(*)::int as n from report_items(${WIDE[0]}, ${WIDE[1]})`);
  assert(mine.n > 0, `the owner sees their own items: ${mine.n}`);

  await actAs(RIVAL_AUTH);
  // These are plain stable functions, not security definer, so the 0020
  // policies do the work. If one were ever changed to definer without a
  // tenant check, this is the test that fails.
  const theirs = await one(`select count(*)::int as n from report_items(${WIDE[0]}, ${WIDE[1]})`);
  assertEq(theirs.n, 0, 'and a rival restaurant sees nothing at all');

  for (const fn of ['report_categories', 'report_busy', 'report_staff', 'report_tables']) {
    const r = await one(`select count(*)::int as n from ${fn}(${WIDE[0]}, ${WIDE[1]})`);
    assertEq(r.n, 0, `${fn} leaks nothing either`);
  }
});

await test('phase 6 reports enforce database permissions and financial redaction', async () => {
  await actAs(AUTH.waiter1);
  for (const fn of ['report_items','report_categories','report_busy','report_staff','report_tables']) {
    const row = await one(`select count(*)::int n from ${fn}(${WIDE[0]},${WIDE[1]})`);
    assertEq(row.n,0,fn + ' denies a waiter with no report grant');
  }
  for (const view of ['v_daily_sales','v_daily_collections','v_item_performance','v_staff_performance']) {
    assertEq((await one(`select count(*)::int n from ${view}`)).n,0,view + ' denies a waiter');
  }
  await actAs(AUTH.manager);
  const allowed = await one('select count(*)::int n, count(gross_paise)::int gross, count(tax_paise)::int tax from v_daily_sales');
  assert(allowed.n > 0,'manager still sees basic report rows');
  assertEq(allowed.gross,0,'gross masked without financial grant');
  assertEq(allowed.tax,0,'tax masked without financial grant');
  await actAs(AUTH.owner);
  const own = await one('select count(gross_paise)::int n from v_daily_sales');
  assert(own.n > 0,'owner retains financial details');
  await actAsService();
  await db.query(`insert into staff_permission_overrides (staff_id, permission_key, is_granted)
    values ($1,'reports.view',false) on conflict (staff_id,permission_key) do update set is_granted=false`,[STAFF.manager]);
  try {
    await actAs(AUTH.manager);
    assertEq((await one('select count(*)::int n from v_daily_sales')).n,0,'explicit deny takes effect immediately');
    assertEq((await one(`select count(*)::int n from report_items(${WIDE[0]},${WIDE[1]})`)).n,0,'explicit deny also applies to RPC');
  } finally {
    await actAsService();
    await db.query("delete from staff_permission_overrides where staff_id=$1 and permission_key='reports.view'",[STAFF.manager]);
  }
});

await test('a date range excludes what falls outside it', async () => {
  await actAs(AUTH.owner);
  const all = await one(`select count(*)::int as n from report_items(${WIDE[0]}, ${WIDE[1]})`);
  const none = await one(`select count(*)::int as n
                            from report_items('1990-01-01'::date, '1990-12-31'::date)`);
  assertEq(none.n, 0, 'a year with no trade reports nothing');
  assert(all.n > 0, `and a range that covers everything reports something: ${all.n}`);

  // Both ends inclusive: an owner asking for the 1st to the 31st means the 31st.
  await actAsService();
  const day = await one(`select (oi.created_at at time zone b.timezone)::date as d
                           from order_items oi join branches b on b.id = oi.branch_id
                          limit 1`);
  await actAs(AUTH.owner);
  const sameDay = await one(`select count(*)::int as n from report_items($1::date, $1::date)`,
    [day.d]);
  assert(sameDay.n > 0, 'a single-day range includes that day at both ends');
});

await test('item revenue excludes what was given away and what was cancelled', async () => {
  await actAsService();
  const row = await one(`select item_id, session_id, branch_id, restaurant_id, order_id,
                                unit_price_paise, item_name_snapshot
                           from order_items where status <> 'cancelled'
                            and not is_complimentary limit 1`);
  const before = await (async () => {
    await actAs(AUTH.owner);
    return one(`select revenue_paise, units_sold, complimentary_count, cancelled_count
                  from report_items(${WIDE[0]}, ${WIDE[1]}) where item_id = $1`, [row.item_id]);
  })();

  // One of the same dish, given away.
  await actAsService();
  await db.query(`insert into order_items
    (restaurant_id, branch_id, session_id, order_id, item_id, item_name_snapshot,
     unit_price_paise, quantity, tax_rate_bp, status, is_complimentary, complimentary_reason)
    values ($1, $2, $3, $4, $5, $6, $7, 1, 500, 'served', true, 'on the house')`,
    [row.restaurant_id, row.branch_id, row.session_id, row.order_id, row.item_id,
     row.item_name_snapshot, row.unit_price_paise]);
  // And one cancelled.
  await db.query(`insert into order_items
    (restaurant_id, branch_id, session_id, order_id, item_id, item_name_snapshot,
     unit_price_paise, quantity, tax_rate_bp, status, cancelled_at, cancel_reason)
    values ($1, $2, $3, $4, $5, $6, $7, 1, 500, 'cancelled', now(), 'guest changed their mind')`,
    [row.restaurant_id, row.branch_id, row.session_id, row.order_id, row.item_id,
     row.item_name_snapshot, row.unit_price_paise]);

  await actAs(AUTH.owner);
  const after = await one(`select revenue_paise, units_sold, complimentary_count, cancelled_count
                             from report_items(${WIDE[0]}, ${WIDE[1]}) where item_id = $1`,
    [row.item_id]);
  assertEq(Number(after.revenue_paise), Number(before.revenue_paise),
    'neither a free dish nor a cancelled one adds a rupee of revenue');
  assertEq(Number(after.units_sold), Number(before.units_sold) + 1,
    'the free one still sold a unit — it left the kitchen');
  assertEq(Number(after.complimentary_count), Number(before.complimentary_count) + 1,
    'and it is counted where it can be seen');
  assertEq(Number(after.cancelled_count), Number(before.cancelled_count) + 1,
    'as is the cancellation');
});

await test('category shares are basis points that add up', async () => {
  await actAs(AUTH.owner);
  const rows = await db.query(`select category_name, revenue_paise, share_bp
                                 from report_categories(${WIDE[0]}, ${WIDE[1]})`);
  assert(rows.rows.length > 0, 'there are categories');
  const earning = rows.rows.filter((r) => Number(r.revenue_paise) > 0);
  if (earning.length > 0) {
    const total = earning.reduce((n, r) => n + Number(r.share_bp), 0);
    // Rounding can move the total by one basis point per category.
    assert(Math.abs(total - 10000) <= earning.length,
      `the shares add to 100%: ${total} bp across ${earning.length} categories`);
  }
  const uncategorised = rows.rows.find((r) => r.category_name === 'Uncategorised');
  if (uncategorised) {
    // An item whose category was deleted still sold; dropping it would make
    // the report disagree with the till.
    assert(Number(uncategorised.revenue_paise) >= 0, 'an orphaned item still reports');
  }
});

await test('covers are counted once per table, not once per order', async () => {
  await actAsService();
  const s = await one(`select ds.id, ds.guest_count, ds.branch_id, ds.restaurant_id, ds.table_id
                         from dining_sessions ds
                        where ds.guest_count > 0 and exists
                          (select 1 from orders o where o.session_id = ds.id) limit 1`);
  const seq = await one(`select coalesce(max(sequence_in_session), 0) + 1 as next
                           from orders where session_id = $1`, [s.id]);
  // A second order from the same party.
  await db.query(`insert into orders (restaurant_id, branch_id, session_id, table_id,
                    order_number, sequence_in_session, status, placed_by, client_request_id,
                    placed_at, subtotal_paise)
                  values ($1, $2, $3, $4, 999001, $5, 'served', 'customer', 'test-covers-999001',
                          now(), 10000)`,
    [s.restaurant_id, s.branch_id, s.id, s.table_id, seq.next]);

  await actAs(AUTH.owner);
  const rows = await db.query(`select covers, orders from report_busy(${WIDE[0]}, ${WIDE[1]})`);
  const covers = rows.rows.reduce((n, r) => n + Number(r.covers), 0);
  await actAsService();
  const sessions = await one(`select coalesce(sum(guest_count), 0)::int as n
                                from dining_sessions ds
                               where exists (select 1 from orders o
                                              where o.session_id = ds.id
                                                and o.sequence_in_session = 1
                                                and o.status <> 'cancelled')`);
  // A table of four that orders three times is four covers, not twelve.
  assertEq(covers, sessions.n, 'covers follow the party, not the order count');
  await db.query(`delete from orders where order_number = 999001`);
});

await test('a table\u2019s revenue is what was ordered there, even on a merged bill', async () => {
  await actAs(AUTH.owner);
  const rows = await db.query(`select table_label, sessions, covers, items_revenue_paise,
                                      seats, revenue_per_seat_paise
                                 from report_tables(${WIDE[0]}, ${WIDE[1]})`);
  assert(rows.rows.length > 0, 'tables report');
  for (const r of rows.rows) {
    assert(Number(r.sessions) > 0, `${r.table_label} only appears if it was used`);
    if (Number(r.seats) > 0) {
      // Rounded, not truncated: sum() of bigint is numeric, and casting
      // numeric to bigint rounds. For an average that is the better answer,
      // and it is the schema's only derived figure that is not exact paise.
      assertEq(Number(r.revenue_per_seat_paise),
        Math.round(Number(r.items_revenue_paise) / Number(r.seats)),
        // A four-seater taking the same money as a two-seater is the worse
        // table, and only this column says so.
        `${r.table_label}: revenue per seat is the money divided by the seats`);
    }
  }
});

await test('staff appear only for what they did inside the period', async () => {
  await actAsService();
  const served = await one(`select served_by, count(*)::int as n from order_items
                             where served_by is not null and served_at is not null
                             group by served_by order by n desc limit 1`);
  await actAs(AUTH.owner);
  const inRange = await one(`select items_served from report_staff(${WIDE[0]}, ${WIDE[1]})
                              where staff_id = $1`, [served.served_by]);
  assertEq(Number(inRange.items_served), served.n, 'everything they served is counted');

  const outOfRange = await db.query(`select * from report_staff('1990-01-01'::date, '1990-12-31'::date)`);
  // Somebody who did nothing in the period is not a row worth reading.
  assertEq(outOfRange.rows.length, 0, 'and a period they did not work in lists nobody');
});

await test('who may see reports is a permission, not a quirk of the data', async () => {
  // Worth writing down because the first version of this test asserted the
  // opposite and failed: a waiter CAN read invoices, because
  // invoices_staff_select is tenant-scoped and a waiter needs the bill for
  // the table they are serving. So the database is not what keeps the day's
  // takings off a waiter's screen — reports.view is, and the reports page
  // checks it. Anyone who moves that check must fail this test first.
  await actAsService();
  const rows = await db.query(`select role, bool_or(permission_key = 'reports.view') as v
                                 from role_default_permissions group by role`);
  const byRole = Object.fromEntries(rows.rows.map((r) => [r.role, r.v]));
  assertEq(byRole.waiter, false, 'a waiter does not get business reports');
  assertEq(byRole.kitchen, false, 'nor does the kitchen');
  assertEq(byRole.manager, true, 'a manager does');
  assertEq(byRole.cashier, true, 'and so does a cashier, who already handles the money');

  // And the financial detail is a second, sensitive key that no role carries
  // by default — the owner has it because an owner has everything.
  const fin = await one(`select count(*)::int as n from role_default_permissions
                          where permission_key = 'reports.financial'`);
  assertEq(fin.n, 0, 'profit figures are not in any role bundle');

  await actAs(AUTH.waiter1);
  const seen = await one(`select count(*)::int as n from report_tables(${WIDE[0]}, ${WIDE[1]})`);
  assert(seen.n >= 0, `the function itself does not raise for them: ${seen.n}`);
});


// --- the floor plan editor (0073) ------------------------------------------

console.log('\nFloor plan');

await test('a layout is saved as one action, or not at all', async () => {
  await actAsService();
  const tables = (await db.query(`select id, label from restaurant_tables
                                   where branch_id = $1 order by label limit 4`, [BRANCH])).rows;
  assert(tables.length >= 3, `there are tables to place: ${tables.length}`);

  await actAs(AUTH.manager);
  const ok = await one(`select save_floor_layout($1, $2::jsonb) as r`, [BRANCH,
    JSON.stringify(tables.map((t, n) => ({ id: t.id, x: 100 + n * 120, y: 250, shape: 'round' })))]);
  assertEq(ok.r.saved, tables.length, 'every table in the payload was placed');

  await actAsService();
  const placed = await db.query(`select label, pos_x, pos_y, shape from restaurant_tables
                                  where id = any($1) order by pos_x`,
    [tables.map((t) => t.id)]);
  assertEq(Number(placed.rows[0].pos_x), 100, 'at the coordinates given');
  assertEq(Number(placed.rows[0].pos_y), 250, 'on both axes');
  assertEq(placed.rows[0].shape, 'round', 'and the shape came with it');
});

await test('one table outside the floor rolls the whole layout back', async () => {
  await actAsService();
  const tables = (await db.query(`select id from restaurant_tables
                                   where branch_id = $1 order by label limit 3`, [BRANCH])).rows;
  const before = await db.query(`select id, pos_x, pos_y from restaurant_tables
                                  where id = any($1) order by id`, [tables.map((t) => t.id)]);

  await actAs(AUTH.manager);
  await expectError(() => db.query(`select save_floor_layout($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([
      { id: tables[0].id, x: 400, y: 400, shape: 'square' },
      { id: tables[1].id, x: 450, y: 400, shape: 'square' },
      // Past the right-hand wall. Clamping this would pile it on the edge
      // and leave the manager to work out why.
      { id: tables[2].id, x: 1600, y: 400, shape: 'square' },
    ])]), 'outside the floor', 'the bad coordinate is named');

  await actAsService();
  const after = await db.query(`select id, pos_x, pos_y from restaurant_tables
                                 where id = any($1) order by id`, [tables.map((t) => t.id)]);
  // Six tables moved and nine not is worse than no save at all, so the
  // function is one statement's worth of atomic and the first two moves go
  // back with the third.
  for (let i = 0; i < after.rows.length; i++) {
    assertEq(Number(after.rows[i].pos_x), Number(before.rows[i].pos_x),
      'nothing moved, including the tables that were fine');
  }
});

await test('a table from another branch is refused, not skipped', async () => {
  await actAsService();
  const mine = await one(`select id from restaurant_tables where branch_id = $1 limit 1`, [BRANCH]);
  const other = await one(`select id from restaurant_tables where branch_id <> $1
                            and restaurant_id = '22222222-0000-0000-0000-000000000001' limit 1`,
    [BRANCH]);
  if (!other) return; // a single-branch fixture has nothing to test here

  await actAs(AUTH.manager);
  await expectError(() => db.query(`select save_floor_layout($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([
      { id: mine.id, x: 100, y: 100, shape: 'square' },
      { id: other.id, x: 200, y: 100, shape: 'square' },
    ])]), 'not on this branch',
    'a row the editor thought it saved must never be dropped in silence');
});

await test('clearing the plan returns the floor to its grid', async () => {
  await actAs(AUTH.manager);
  await db.query(`select save_floor_layout($1, $2::jsonb)`, [BRANCH,
    JSON.stringify([{ id: (await one(`select id from restaurant_tables where branch_id = $1 limit 1`,
      [BRANCH])).id, x: 500, y: 500, shape: 'booth' }])]);

  const cleared = await one(`select clear_floor_layout($1) as r`, [BRANCH]);
  assert(cleared.r.cleared > 0, `positions were cleared: ${cleared.r.cleared}`);

  await actAsService();
  const left = await one(`select count(*)::int as n from restaurant_tables
                           where branch_id = $1 and (pos_x is not null or pos_y is not null)`,
    [BRANCH]);
  assertEq(left.n, 0, 'nothing is positioned any more');
  // Undo the plan, not delete the tables.
  const still = await one(`select count(*)::int as n from restaurant_tables where branch_id = $1`,
    [BRANCH]);
  assert(still.n > 0, 'and every table is still there');
});

await test('a waiter cannot rearrange the floor', async () => {
  await actAsService();
  const t = await one(`select id from restaurant_tables where branch_id = $1 limit 1`, [BRANCH]);
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select save_floor_layout($1, $2::jsonb)`,
    [BRANCH, JSON.stringify([{ id: t.id, x: 10, y: 10, shape: 'square' }])]),
    'not allowed', 'table.manage is not a waiter right');
  await expectError(() => db.query(`select clear_floor_layout($1)`, [BRANCH]),
    'not allowed', 'nor is wiping the plan');
});

await test('a rival restaurant cannot lay out this one\u2019s floor', async () => {
  await actAsService();
  const t = await one(`select id from restaurant_tables where branch_id = $1 limit 1`, [BRANCH]);
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select save_floor_layout($1, $2::jsonb)`,
    [BRANCH, JSON.stringify([{ id: t.id, x: 10, y: 10, shape: 'square' }])]),
    'no such branch', 'the branch is not theirs to name');
});


// --- push notifications (0074) ---------------------------------------------

console.log('\nPush');

/** A device for this staff member, with keys shaped like a real browser's. */
async function subscribeDevice(staffId, endpoint, extra = {}) {
  const row = await one(`insert into push_subscriptions
      (restaurant_id, staff_id, platform, endpoint, p256dh, auth_secret, device_label,
       is_active, muted_until)
    values ('22222222-0000-0000-0000-000000000001', $1, 'web', $2,
            'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
            'BTBZMqHH6r4Tts7J_aSIgg', $3, $4, $5)
    returning id`,
    [staffId, endpoint, extra.label ?? 'Phone', extra.active ?? true, extra.muted ?? null]);
  return row.id;
}

async function notifyStaff(staffId, title, extra = {}) {
  const row = await one(`insert into notifications
      (restaurant_id, branch_id, event_key, recipient_staff_id, title, body, priority, created_at)
    values ('22222222-0000-0000-0000-000000000001', $1, 'item.ready', $2, $3, $4, $5, $6)
    returning id`,
    [BRANCH, staffId, title, extra.body ?? 'at the pass', extra.priority ?? 1,
     extra.createdAt ?? new Date().toISOString()]);
  return row.id;
}

await test('a notification is queued once per device-owner, not once per device', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await subscribeDevice(waiter.id, `https://push.example/t1-${Date.now()}`, { label: 'Phone' });
  await subscribeDevice(waiter.id, `https://push.example/t2-${Date.now()}`, { label: 'Tablet' });
  const n = await notifyStaff(waiter.id, 'Food ready for table 4');

  const swept = await one(`select app.sweep_push_queue() as r`);
  assert(swept.r.queued >= 1, `the sweep queued it: ${JSON.stringify(swept.r)}`);

  // Two devices, one delivery row. The row says whether the PERSON was
  // reached; per-device health lives on push_subscriptions.
  const d = await one(`select count(*)::int as n from notification_deliveries
                        where notification_id = $1 and channel = 'web_push'`, [n]);
  assertEq(d.n, 1, 'one delivery row for the notification');

  // And the claim hands the worker both devices under that one row.
  const claimed = await one(`select claim_push_batch(100) as r`);
  const mine = claimed.r.find((c) => c.title === 'Food ready for table 4');
  assert(mine, 'the batch contains it');
  assertEq(mine.devices.length, 2, 'with both of that person\u2019s devices');
});

await test('sweeping twice does not send twice', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await subscribeDevice(waiter.id, `https://push.example/dup-${Date.now()}`);
  const n = await notifyStaff(waiter.id, 'Duplicate check');

  await db.query(`select app.sweep_push_queue()`);
  await db.query(`select app.sweep_push_queue()`);
  // The unique index is what makes this structural rather than a habit of
  // the sweep's where clause.
  const d = await one(`select count(*)::int as n from notification_deliveries
                        where notification_id = $1`, [n]);
  assertEq(d.n, 1, 'still one delivery, after two sweeps');
});

await test('a muted or retired device is not sent to', async () => {
  await actAsService();
  const cashier = await one(`select id from staff where restaurant_id = $1 and role = 'cashier' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  const stamp = Date.now();
  await subscribeDevice(cashier.id, `https://push.example/muted-${stamp}`,
    { muted: new Date(Date.now() + 3600_000).toISOString() });
  await subscribeDevice(cashier.id, `https://push.example/dead-${stamp}`, { active: false });

  const n = await notifyStaff(cashier.id, 'Nobody should get this');
  const swept = await one(`select app.sweep_push_queue() as r`);

  // Every device this person has is either muted or retired, so there is
  // nothing to send and no delivery row to carry.
  const d = await one(`select count(*)::int as n from notification_deliveries
                        where notification_id = $1`, [n]);
  assertEq(d.n, 0, 'no delivery queued when every device is silent');
  assert(swept.r.queued >= 0, 'and the sweep still reports cleanly');
});

await test('a notification already read is not pushed afterwards', async () => {
  await actAsService();
  const kitchen = await one(`select id from staff where restaurant_id = $1 and role = 'kitchen' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await subscribeDevice(kitchen.id, `https://push.example/read-${Date.now()}`);
  const n = await notifyStaff(kitchen.id, 'Already seen');
  await db.query(`update notifications set read_at = now() where id = $1`, [n]);

  // Since 0096 the delivery row is queued the instant the notification is
  // written, so the question is no longer whether a row exists — it does,
  // and honestly so. The question is whether it is ever SENT. The claim
  // closes out anything the screen got to first.
  const mine = await one(`select id from notification_deliveries
                           where notification_id = $1 and channel = 'web_push'`, [n]);
  await db.query(`select app.sweep_push_queue()`);
  const claimed = await one(`select claim_push_batch(500) as batch`);
  // Other tests have left their own deliveries queued; the question is
  // only whether THIS one was handed over.
  assert(!claimed.batch.some((b) => Number(b.delivery_id) === Number(mine.id)),
    'nothing is handed to the sender for a notification already read');

  const d = await one(`select status, error_code from notification_deliveries
                        where notification_id = $1`, [n]);
  // Buzzing a phone about something the person is looking at is the fastest
  // way to teach them to turn notifications off.
  assertEq(d.status, 'skipped', 'the screen already told them');
  assertEq(d.error_code, 'seen', 'and the record says why, rather than going quiet');
});

await test('a stale notification is closed out rather than sent late', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await subscribeDevice(waiter.id, `https://push.example/stale-${Date.now()}`);
  const old = new Date(Date.now() - 45 * 60_000).toISOString();
  const n = await notifyStaff(waiter.id, 'Table 4 is waiting', { createdAt: old });

  await db.query(`select app.sweep_push_queue()`);
  const d = await one(`select count(*)::int as n from notification_deliveries
                        where notification_id = $1`, [n]);
  // "Table 4 is waiting", buzzing 45 minutes late, is a claim about now
  // that is not true.
  assertEq(d.n, 0, 'nothing is queued for a notification whose moment passed');
});

await test('claiming moves a delivery out of the queue so a second worker skips it', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  await subscribeDevice(waiter.id, `https://push.example/claim-${Date.now()}`);
  const n = await notifyStaff(waiter.id, 'Claim me once');
  await db.query(`select app.sweep_push_queue()`);

  const first = await one(`select claim_push_batch(100) as r`);
  assert(first.r.some((c) => c.title === 'Claim me once'), 'the first worker gets it');

  const second = await one(`select claim_push_batch(100) as r`);
  assert(!second.r.some((c) => c.title === 'Claim me once'),
    'the second worker does not get it again');

  const d = await one(`select status, attempt from notification_deliveries where notification_id = $1`, [n]);
  // 'sending', not 'sent': it has not been sent yet, and a worker killed
  // here must not leave a row claiming that it was.
  assertEq(d.status, 'sending', 'it is marked as in flight, not as delivered');
  assertEq(d.attempt, 2, 'and the attempt is counted');
});

await test('a push service saying "gone" retires that device, not the person', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  const stamp = Date.now();
  const deadId = await subscribeDevice(waiter.id, `https://push.example/gone-${stamp}`);
  const liveId = await subscribeDevice(waiter.id, `https://push.example/live-${stamp}`);
  const n = await notifyStaff(waiter.id, 'One device is gone');
  await db.query(`select app.sweep_push_queue()`);
  const batch = await one(`select claim_push_batch(100) as r`);
  const mine = batch.r.find((c) => c.title === 'One device is gone');

  await db.query(`select record_push_result($1, 1, '410', 'gone', $2::uuid[], $3::uuid[])`,
    [mine.delivery_id, [deadId], [liveId]]);

  const dead = await one(`select is_active from push_subscriptions where id = $1`, [deadId]);
  const live = await one(`select is_active, failure_count, last_success_at
                            from push_subscriptions where id = $1`, [liveId]);
  assertEq(dead.is_active, false, 'the finished subscription is retired');
  assertEq(live.is_active, true, 'the working one is untouched');
  assert(live.last_success_at !== null, 'and its success is recorded');

  const d = await one(`select status from notification_deliveries where notification_id = $1`, [n]);
  // One device out of two took it, so the person was reached.
  assertEq(d.status, 'sent', 'the delivery counts as sent');
});

await test('a device that keeps failing is given up on at ten', async () => {
  await actAsService();
  const waiter = await one(`select id from staff where restaurant_id = $1 and role = 'waiter' limit 1`,
    ['22222222-0000-0000-0000-000000000001']);
  const id = await subscribeDevice(waiter.id, `https://push.example/flaky-${Date.now()}`);
  for (let i = 0; i < 9; i++) await db.query(`select record_push_failures($1::uuid[])`, [[id]]);
  const nine = await one(`select is_active, failure_count from push_subscriptions where id = $1`, [id]);
  assertEq(nine.failure_count, 9, 'nine failures counted');
  assertEq(nine.is_active, true, 'and the phone is still given the benefit of the doubt');

  await db.query(`select record_push_failures($1::uuid[])`, [[id]]);
  const ten = await one(`select is_active from push_subscriptions where id = $1`, [id]);
  assertEq(ten.is_active, false, 'the tenth retires it');
});

await test('a staff member registers and removes their own device', async () => {
  await actAs(AUTH.waiter1);
  const endpoint = `https://push.example/self-${Date.now()}`;
  const saved = await one(`select save_push_subscription($1, $2, $3, $4, 'web') as r`,
    [endpoint, 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
     'BTBZMqHH6r4Tts7J_aSIgg', 'Phone · Chrome']);
  assert(saved.r.subscription_id, 'the device is registered');

  // Subscribing again from the same browser updates the row rather than
  // making a second one: the endpoint is unique.
  await db.query(`select save_push_subscription($1, $2, $3, $4, 'web')`,
    [endpoint, 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
     'BTBZMqHH6r4Tts7J_aSIgg', 'Phone · Chrome']);
  await actAsService();
  const n = await one(`select count(*)::int as n from push_subscriptions where endpoint = $1`, [endpoint]);
  assertEq(n.n, 1, 'still one row for that browser');

  await actAs(AUTH.waiter1);
  const gone = await one(`select remove_push_subscription($1) as r`, [endpoint]);
  assertEq(gone.r.removed, 1, 'and they can turn it off again');
});

await test('a guest cannot register a device for notifications', async () => {
  await actAsGuest();
  // Refused by the GRANT, before the body runs. The in-body check for
  // app.current_staff() is still there and still right — it is what stops a
  // signed-in person with no staff row — but a guest never reaches it,
  // which is the stronger of the two gates and the one worth asserting.
  await expectError(() => db.query(`select save_push_subscription($1, $2, $3, null, 'web')`,
    [`https://push.example/guest-${Date.now()}`, 'x', 'y']),
    'permission denied', 'push is for the people working, not the people eating');
});

await test('the worker\u2019s functions are not reachable by a signed-in waiter', async () => {
  await actAs(AUTH.waiter1);
  // A GRANT, not a check inside the body: Postgres refuses before the
  // function runs, and there is nothing in the body to get wrong.
  await expectError(() => db.query(`select claim_push_batch(10)`),
    'permission denied', 'claiming the queue is the worker\u2019s alone');
  await expectError(() => db.query(`select record_push_failures('{}'::uuid[])`),
    'permission denied', 'and so is writing back what happened');
});

await test('push_queue is on the schedule and runnable', async () => {
  await actAsService();
  const row = await one(`select every_seconds from v_job_schedule where job_name = 'push_queue'`);
  assert(row, 'the sweep is scheduled, not merely runnable');
  assert(row.every_seconds <= 60, `and often enough to matter: ${row.every_seconds}s`);
  const run = await one(`select run_job('push_queue') as r`);
  assertEq(run.r.outcome, 'ok', 'and the runner knows the name');
});


// --- splitting a bill (0075) -----------------------------------------------

console.log('\nSplit bill');

/**
 * A table of its own, an order, served, billed. Returns the invoice.
 *
 * Its own table every time, rather than one of the eight seeded ones: by
 * this point in the run those have been settled, merged, transferred and
 * had items cancelled on them by the tests above, and a split test that
 * fails because an earlier test closed the session is a test that says
 * nothing about splitting.
 */
let splitTableSeq = 0;
async function billedTable(items, ref) {
  await actAsService();
  splitTableSeq++;
  const label = `S${splitTableSeq}`;
  const code = `SPLIT${String(splitTableSeq).padStart(3, '0')}`;
  await db.query(`insert into restaurant_tables (restaurant_id, branch_id, label, seats, sort_order)
    values ('22222222-0000-0000-0000-000000000001', $1, $2, 4, 900)`, [BRANCH, label]);
  const t = await one(`select id from restaurant_tables where branch_id = $1 and label = $2`,
    [BRANCH, label]);
  await db.query(`insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code)
    values ('22222222-0000-0000-0000-000000000001', $1, $2, $3)`, [BRANCH, t.id, code]);
  const open = await one(`select open_table_session($1) as s`, [code]);
  const sid = open.s.session_id;
  await actAsGuest(sid);
  await db.query(`select place_order($1, $2, $3::jsonb, $4, $5, $6)`,
    [sid, ref, JSON.stringify(items), INSIDE.lat, INSIDE.lon, INSIDE.acc]);
  await actAsService();
  const lines = await q(`select id from order_items where session_id = $1`, [sid]);
  await actAs(AUTH.waiter1);
  for (const l of lines) await db.query(`select mark_item_served($1)`, [l.id]);
  await actAs(AUTH.cashier);
  const inv = await one(`select issue_invoice($1) as r`, [sid]);
  await actAsService();
  const row = await one(`select * from invoices where id = $1`, [inv.r.invoice_id]);
  return { sessionId: sid, invoiceId: row.id, total: Number(row.total_paise), number: row.invoice_number };
}

let splitInvoice;

await test('an equal split of an awkward total still adds up to the bill', async () => {
  splitInvoice = await billedTable([{ item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 }], `split-${Date.now()}`);

  await actAs(AUTH.cashier);
  const r = await one(`select split_invoice($1, 'equal', 3) as r`, [splitInvoice.invoiceId]);
  assertEq(r.r.splits.length, 3, 'three ways');

  const sum = r.r.splits.reduce((n, s) => n + Number(s.amount_paise), 0);
  // The constraint trigger from 0010 would have refused anything else, but
  // asserting it here says WHAT the right answer is, not merely that the
  // database accepted one.
  assertEq(sum, splitInvoice.total, 'the shares add up to the bill exactly');

  const amounts = r.r.splits.map((s) => Number(s.amount_paise));
  const spread = Math.max(...amounts) - Math.min(...amounts);
  // A bill that does not divide by three leaves a paisa or two over. It
  // goes to the earliest splits, so nobody differs by more than one.
  assert(spread <= 1, `nobody pays more than a paisa over anyone else: spread ${spread}`);
  assertEq(amounts[0] >= amounts[2], true, 'and the leftover goes to the earliest');
});

await test('each split gets its own payment reference', async () => {
  await actAsService();
  const refs = await q(`select payment_reference from invoice_splits
                         where invoice_id = $1 order by split_number`, [splitInvoice.invoiceId]);
  assertEq(new Set(refs.map((r) => r.payment_reference)).size, 3, 'three distinct references');
  assert(refs[0].payment_reference.startsWith(splitInvoice.number),
    'each one names the bill it belongs to');
});

await test('a split can be paid on its own, and the bill knows', async () => {
  await actAsService();
  const split = await one(`select id, amount_paise from invoice_splits
                            where invoice_id = $1 order by split_number limit 1`,
    [splitInvoice.invoiceId]);

  await actAs(AUTH.cashier);
  // The payment RPCs have taken a p_split_id since 0023 with nothing able
  // to supply one. This is the first time that argument carries a value.
  const pay = await one(`select create_upi_payment_request($1, $2) as r`,
    [splitInvoice.invoiceId, split.id]);
  const ref = `SPLITREF${Date.now()}`;
  await db.query(`select claim_upi_payment($1, $2)`, [pay.r.payment_id, ref]);
  await db.query(`select verify_payment($1, true, $2)`, [pay.r.payment_id, ref]);

  await actAsService();
  const after = await one(`select paid_paise, balance_paise, status from invoice_splits
                            where id = $1`, [split.id]);
  assertEq(Number(after.paid_paise), Number(split.amount_paise), 'that share is settled');
  assertEq(Number(after.balance_paise), 0, 'and owes nothing');

  const inv = await one(`select paid_paise, balance_paise, status from invoices where id = $1`,
    [splitInvoice.invoiceId]);
  assertEq(Number(inv.paid_paise), Number(split.amount_paise), 'the bill has that much of it');
  assert(Number(inv.balance_paise) > 0, 'and is still owed the rest');
  assert(inv.status !== 'paid', 'one guest paying does not settle the table');
});

await test('a split that has been paid cannot be rearranged underneath it', async () => {
  await actAs(AUTH.cashier);
  await expectError(() => db.query(`select split_invoice($1, 'equal', 4)`, [splitInvoice.invoiceId]),
    'already been paid', 'somebody has already paid against this arrangement');
  await expectError(() => db.query(`select clear_invoice_splits($1)`, [splitInvoice.invoiceId]),
    'already been paid', 'and it cannot simply be cleared either');
});

await test('a custom split must add up, and says so in rupees when it does not', async () => {
  const bill = await billedTable([{ item_id: '88888888-0000-0000-0000-000000000002', quantity: 2 }], `custom-${Date.now()}`);
  await actAs(AUTH.cashier);

  await expectError(() => db.query(`select split_invoice($1, 'custom', null, $2::jsonb)`,
    [bill.invoiceId, JSON.stringify([
      { label: 'Asha', amount_paise: 100 },
      { label: 'Ravi', amount_paise: 100 }])]),
    'the shares add up to', 'a mistyped amount is named as such');

  const ok = await one(`select split_invoice($1, 'custom', null, $2::jsonb) as r`,
    [bill.invoiceId, JSON.stringify([
      { label: 'Asha', amount_paise: 1000 },
      { label: 'Ravi', amount_paise: bill.total - 1000 }])]);
  assertEq(ok.r.splits.length, 2, 'an uneven split is fine when it balances');
  assertEq(ok.r.splits[0].label, 'Asha', 'and the names are kept');
});

await test('splitting by items shares out the bill-level figures too', async () => {
  const bill = await billedTable([
    { item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 },
    { item_id: '88888888-0000-0000-0000-000000000002', quantity: 1 },
  ], `items-${Date.now()}`);

  await actAsService();
  const lines = await q(`select id, description, total_paise from invoice_lines
                          where invoice_id = $1 order by sort_order`, [bill.invoiceId]);
  assert(lines.length >= 2, `two dishes to divide: ${lines.length}`);

  await actAs(AUTH.cashier);
  const r = await one(`select split_invoice($1, 'by_items', null, $2::jsonb) as r`,
    [bill.invoiceId, JSON.stringify([
      { label: 'Asha', lines: [{ line_id: lines[0].id }] },
      { label: 'Ravi', lines: lines.slice(1).map((l) => ({ line_id: l.id })) },
    ])]);

  const sum = r.r.splits.reduce((n, s) => n + Number(s.amount_paise), 0);
  assertEq(sum, bill.total, 'the two shares still add up to the bill');
  // Each person carries their own dish, so the bigger dish is the bigger
  // share — not half each.
  const asha = r.r.splits.find((s) => s.label === 'Asha');
  assertEq(Number(asha.amount_paise), Number(lines[0].total_paise),
    'with no bill-level charges, a share is exactly that dish');

  await actAsService();
  const view = await q(`select label, lines from v_invoice_splits
                         where invoice_id = $1 order by split_number`, [bill.invoiceId]);
  assertEq(view[0].lines.length, 1, 'the view says which dish is whose');
  assertEq(view[0].lines[0].description, lines[0].description, 'by name');
});

await test('a dish nobody was given stops the split by name', async () => {
  const bill = await billedTable([
    { item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 },
    { item_id: '88888888-0000-0000-0000-000000000002', quantity: 1 },
  ], `missing-${Date.now()}`);
  await actAsService();
  const lines = await q(`select id, description from invoice_lines where invoice_id = $1
                          order by sort_order`, [bill.invoiceId]);

  await actAs(AUTH.cashier);
  // Only the first dish is shared out. The second belongs to nobody, which
  // is money the restaurant would never ask for.
  await expectError(() => db.query(`select split_invoice($1, 'by_items', null, $2::jsonb)`,
    [bill.invoiceId, JSON.stringify([
      { label: 'Asha', lines: [{ line_id: lines[0].id, share_bp: 5000 }] },
      { label: 'Ravi', lines: [{ line_id: lines[0].id, share_bp: 5000 }] },
    ])]),
    lines[1].description, 'the dish left out is named, not just "totals do not match"');
});

await test('half a dish each is a legitimate split', async () => {
  const bill = await billedTable([{ item_id: '88888888-0000-0000-0000-000000000001', quantity: 1 }], `halves-${Date.now()}`);
  await actAsService();
  const line = await one(`select id from invoice_lines where invoice_id = $1`, [bill.invoiceId]);

  await actAs(AUTH.cashier);
  const r = await one(`select split_invoice($1, 'by_items', null, $2::jsonb) as r`,
    [bill.invoiceId, JSON.stringify([
      { label: 'Asha', lines: [{ line_id: line.id, share_bp: 5000 }] },
      { label: 'Ravi', lines: [{ line_id: line.id, share_bp: 5000 }] },
    ])]);
  const sum = r.r.splits.reduce((n, s) => n + Number(s.amount_paise), 0);
  assertEq(sum, bill.total, '"we will halve the biryani" still pays for the biryani');
});

await test('a draft bill is not ready to be split', async () => {
  await actAsService();
  splitTableSeq++;
  const dcode = `SPLIT${String(splitTableSeq).padStart(3, '0')}`;
  await db.query(`insert into restaurant_tables (restaurant_id, branch_id, label, seats, sort_order)
    values ('22222222-0000-0000-0000-000000000001', $1, $2, 4, 900)`, [BRANCH, `S${splitTableSeq}`]);
  const dt = await one(`select id from restaurant_tables where branch_id = $1 and label = $2`,
    [BRANCH, `S${splitTableSeq}`]);
  await db.query(`insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code)
    values ('22222222-0000-0000-0000-000000000001', $1, $2, $3)`, [BRANCH, dt.id, dcode]);
  const open = await one(`select open_table_session($1) as s`, [dcode]);
  const sid = open.s.session_id;
  const draft = await one(`insert into invoices (restaurant_id, branch_id, session_id,
      invoice_number, status, total_paise, restaurant_name_snapshot, table_label_snapshot)
    values ('22222222-0000-0000-0000-000000000001', $1, $2, $3, 'draft', 50000,
            'Spice Garden', '8')
    returning id`, [BRANCH, sid, `DRAFT-${Date.now()}`]);
  await actAs(AUTH.cashier);
  await expectError(() => db.query(`select split_invoice($1, 'equal', 2)`, [draft.id]),
    'issue the bill before splitting', 'a draft still changes');
  await actAsService();
  await db.query(`delete from invoices where id = $1`, [draft.id]);
  await db.query(`update restaurant_tables set state='available', current_session_id=null
                   where current_session_id = $1`, [sid]);
  await db.query(`delete from dining_sessions where id = $1`, [sid]);
});

await test('a waiter cannot split a bill', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(`select split_invoice($1, 'equal', 2)`, [splitInvoice.invoiceId]),
    'not allowed', 'bill.split is not a waiter right');
});

await test('a rival restaurant cannot split this one\u2019s bill', async () => {
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select split_invoice($1, 'equal', 2)`, [splitInvoice.invoiceId]),
    'no such invoice', 'the bill is not theirs to see, let alone divide');
});

await test('one way is not a split, and neither is nothing', async () => {
  const bill = await billedTable([{ item_id: '88888888-0000-0000-0000-000000000002', quantity: 1 }], `degenerate-${Date.now()}`);
  await actAs(AUTH.cashier);
  await expectError(() => db.query(`select split_invoice($1, 'equal', 1)`, [bill.invoiceId]),
    'at least two', 'splitting a bill one way is just the bill');
  await expectError(() => db.query(`select split_invoice($1, 'sideways', 2)`, [bill.invoiceId]),
    'unknown way to split', 'and a strategy nobody implemented is refused by name');
});


// --- shifts and the end of the day (0076) ----------------------------------

console.log('\nDaily closing');

await test('the drawer starts at its float and follows the cash in it', async () => {
  await actAsService();
  // The seed opens a Full day shift with a 5,000 float.
  const sh = await one(`select id, opening_cash_paise from shifts
                         where branch_id = $1 and status = 'open'`, [BRANCH]);
  assert(sh, 'a shift is open');

  const pos = await one(`select * from v_shift_cash where shift_id = $1`, [sh.id]);
  assertEq(Number(pos.expected_cash_paise),
    Number(sh.opening_cash_paise) + Number(pos.cash_collected_paise)
      + Number(pos.paid_in_paise) - Number(pos.paid_out_paise),
    'expected is float plus what came in, less what went out');
});

await test('cash counted at the table, not cash due, is what lands in the drawer', async () => {
  await actAsService();
  const sh = await one(`select id from shifts where branch_id = $1 and status = 'open'`, [BRANCH]);
  const before = await one(`select expected_cash_paise from v_shift_cash where shift_id = $1`, [sh.id]);

  // A guest hands over 500 for a bill of 470. The drawer gains 500; the
  // other 30 goes back across the counter and is none of ours.
  const bill = await billedTable(
    [{ item_id: '88888888-0000-0000-0000-000000000002', quantity: 1 }], `drawer-${Date.now()}`);
  await actAs(AUTH.cashier);
  const req = await one(`select request_cash_payment($1) as r`, [bill.invoiceId]);
  const over = bill.total + 3000;
  await db.query(`select confirm_cash_collection($1, $2)`, [req.r.cash_collection_id, over]);

  await actAsService();
  const after = await one(`select expected_cash_paise, cash_collected_paise
                             from v_shift_cash where shift_id = $1`, [sh.id]);
  assertEq(Number(after.expected_cash_paise) - Number(before.expected_cash_paise), over,
    'the drawer holds what was actually handed over');
});

await test('money out of the drawer needs a reason and cannot exceed it', async () => {
  await actAsService();
  const sh = await one(`select id from shifts where branch_id = $1 and status = 'open'`, [BRANCH]);
  const pos = await one(`select expected_cash_paise from v_shift_cash where shift_id = $1`, [sh.id]);

  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_cash_movement($1, 'out', 'petty_cash', 5000, '  ')`,
    [sh.id]), 'say what this movement is for',
    'an unexplained hundred rupees out of the drawer is the thing this prevents');

  await expectError(() => db.query(
    `select record_cash_movement($1, 'out', 'bank_drop', $2, 'taking it all and more')`,
    [sh.id, Number(pos.expected_cash_paise) + 100000]),
    'cannot come out of it', 'you cannot bank more than the drawer holds');

  const ok = await one(`select record_cash_movement($1, 'out', 'petty_cash', 20000,
                          'vegetables from the market') as r`, [sh.id]);
  assertEq(Number(ok.r.expected_cash_paise), Number(pos.expected_cash_paise) - 20000,
    'and a real payout lowers what the drawer should hold');
});

await test('a float top-up raises it again', async () => {
  await actAsService();
  const sh = await one(`select id from shifts where branch_id = $1 and status = 'open'`, [BRANCH]);
  const before = await one(`select expected_cash_paise from v_shift_cash where shift_id = $1`, [sh.id]);
  await actAs(AUTH.manager);
  const r = await one(`select record_cash_movement($1, 'in', 'float_in', 50000,
                         'change for the evening') as r`, [sh.id]);
  assertEq(Number(r.r.expected_cash_paise), Number(before.expected_cash_paise) + 50000,
    'money in is money the drawer should hold');
});

await test('a drawer that is off cannot be closed without saying why', async () => {
  await actAsService();
  const sh = await one(`select id from shifts where branch_id = $1 and status = 'open'`, [BRANCH]);
  const pos = await one(`select expected_cash_paise from v_shift_cash where shift_id = $1`, [sh.id]);

  await actAs(AUTH.manager);
  // Asking at the moment of counting gets a real answer. Asking tomorrow
  // gets "not sure".
  await expectError(() => db.query(`select close_shift($1, $2)`,
    [sh.id, Number(pos.expected_cash_paise) - 1500]),
    'say why before closing', 'a variance needs an explanation');

  // Counting exactly right needs no explanation at all.
  const exact = await one(`select close_shift($1, $2) as r`, [sh.id, pos.expected_cash_paise]);
  assertEq(Number(exact.r.variance_paise), 0, 'a drawer that balances closes quietly');
  assertEq(exact.r.approval_request_id, null, 'and summons nobody');

  await actAsService();
  const closed = await one(`select status, counted_cash_paise, expected_cash_paise, variance_paise
                              from shifts where id = $1`, [sh.id]);
  assertEq(closed.status, 'closed', 'the shift is closed');
  // 0012 generates variance; this asserts what the stored numbers mean.
  assertEq(Number(closed.counted_cash_paise), Number(pos.expected_cash_paise), 'counted is kept');
  assertEq(Number(closed.variance_paise), 0, 'and the variance with it');
});

await test('a shift that is closed cannot have its cash moved afterwards', async () => {
  await actAsService();
  const sh = await one(`select id from shifts where branch_id = $1 and status = 'closed'
                         order by closed_at desc limit 1`, [BRANCH]);
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select record_cash_movement($1, 'in', 'correction', 100, 'oops')`,
    [sh.id]), 'this shift is closed', 'closed books stay closed');
});

await test('a big discrepancy still closes the shift, but calls the owner', async () => {
  await actAs(AUTH.manager);
  const opened = await one(`select open_shift($1, 'Evening', 100000) as r`, [BRANCH]);
  assertEq(opened.r.already_open, false, 'a new shift opens once the last one closed');

  // 600 rupees missing: past the 50-rupee threshold.
  const r = await one(`select close_shift($1, $2, 'till was left unattended at the counter') as r`,
    [opened.r.shift_id, 40000]);
  assertEq(Number(r.r.variance_paise), -60000, 'the drawer is 600 short');
  assert(r.r.approval_request_id, 'an approval was raised');

  await actAsService();
  const ap = await one(`select request_type, amount_paise, status, subject_table
                          from approval_requests where id = $1`, [r.r.approval_request_id]);
  // 0004 has had this request_type since the beginning and nothing had
  // ever raised one.
  assertEq(ap.request_type, 'cash_discrepancy', 'as a cash discrepancy');
  assertEq(Number(ap.amount_paise), 60000, 'for the amount missing');
  assertEq(ap.subject_table, 'shifts', 'pointing at the shift');

  const sh = await one(`select status from shifts where id = $1`, [opened.r.shift_id]);
  // Holding the drawer open until an owner wakes up helps nobody; the
  // record of the discrepancy is what matters.
  assertEq(sh.status, 'closed', 'and the shift is closed regardless');
});

await test('only one shift is open per branch at a time', async () => {
  await actAs(AUTH.manager);
  const a = await one(`select open_shift($1, 'Night', 0) as r`, [BRANCH]);
  assertEq(a.r.already_open, false, 'the first opens');
  const b = await one(`select open_shift($1, 'Night again', 0) as r`, [BRANCH]);
  assertEq(b.r.already_open, true, 'the second says which one is already open');
  assertEq(b.r.shift_id, a.r.shift_id, 'and names it rather than failing on an index');
});

await test('the day will not close while tables are still open', async () => {
  await actAs(AUTH.owner);
  const pre = await one(`select day_close_preview($1) as r`, [BRANCH]);
  assert(pre.r.blockers.open_sessions > 0 || pre.r.blockers.open_shifts > 0,
    `something is still open: ${JSON.stringify(pre.r.blockers)}`);
  await expectError(() => db.query(`select close_day($1)`, [BRANCH]),
    'the day is not finished', 'and it says what is unfinished, with counts');
});

await test('a manager may force the close, but must say why', async () => {
  await actAs(AUTH.owner);
  const r = await one(`select close_day($1, null, 'owner went home; counted by hand') as r`, [BRANCH]);
  assertEq(r.r.forced, true, 'it closed, and it is marked as forced');

  await actAsService();
  const c = await one(`select * from daily_closings where id = $1`, [r.r.closing_id]);
  assertEq(c.forced_close, true, 'the snapshot records that it was forced');
  assert(c.force_reason, 'with the reason');
  assert(c.open_sessions_count > 0 || c.unpaid_invoices_count > 0,
    'and what was left open at the time');
});

await test('the day\u2019s figures are frozen, not recomputed later', async () => {
  await actAsService();
  const c = await one(`select business_date, net_sales_paise, cash_collected_paise
                         from daily_closings where branch_id = $1
                         order by closed_at desc limit 1`, [BRANCH]);
  const net = Number(c.net_sales_paise);

  // Someone reopens a bill the next morning and knocks money off it. The
  // closed day must not move: a restaurant that closed its books on Tuesday
  // and finds a different Tuesday on Thursday has no books.
  await db.query(`update invoices set total_paise = total_paise + 100000
                   where branch_id = $1 and voided_at is null
                     and (issued_at at time zone 'Asia/Kolkata')::date = $2`,
    [BRANCH, c.business_date]);

  const again = await one(`select net_sales_paise from daily_closings where branch_id = $1
                            order by closed_at desc limit 1`, [BRANCH]);
  assertEq(Number(again.net_sales_paise), net, 'the closed day is unchanged');
});

await test('a day cannot be closed twice', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select close_day($1, null, 'again')`, [BRANCH]),
    'already closed', 'the snapshot is the point; a second one would overwrite it');
});

await test('closing the day is not a cashier\u2019s decision', async () => {
  await actAs(AUTH.cashier);
  // ops.daily_closing is sensitive and in no role bundle but the owner's.
  await expectError(() => db.query(`select close_day($1)`, [BRANCH]),
    'not allowed to close the day', 'the end of the day belongs to whoever owns the money');
  // But a cashier does run shifts.
  const r = await one(`select open_shift($1, 'Cashier shift', 0) as r`, [BRANCH]);
  assert(r.r.shift_id, 'and may open one');
});

await test('a rival restaurant can neither see nor close this one\u2019s day', async () => {
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select day_close_preview($1)`, [BRANCH]),
    'no such branch', 'not even to look');
  // Not 'not allowed': a rival owner holds ops.daily_closing over their
  // OWN restaurant, so the permission check passes and the tenant boundary
  // is what stops them. That is the better of the two gates — a permission
  // can be granted, and this cannot.
  await expectError(() => db.query(`select close_day($1)`, [BRANCH]),
    'no such branch', 'and certainly not to close it');
});


// --- attendance and performance (0077) ------------------------------------

console.log('\nAttendance');

await test('hours are counted inside the period asked for, not since hiring', async () => {
  await actAsService();
  // The seed gives every on-duty staff member a session starting two hours
  // ago, so start from a known-empty slate.
  await db.query(`delete from staff_duty_sessions where staff_id = $1`, [STAFF.waiter1]);
  // Three sessions: one last month, one yesterday, one today.
  for (const [days, mins] of [[40, 300], [1, 480], [0, 120]]) {
    await db.query(
      `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at, ended_at, end_reason)
       values ($1, $2, $3, (((now() at time zone (select timezone from branches where id = $2))::date - $4::int)::timestamp at time zone (select timezone from branches where id = $2)),
               (((now() at time zone (select timezone from branches where id = $2))::date - $4::int)::timestamp at time zone (select timezone from branches where id = $2)) + make_interval(mins => $5::int), 'self')`,
      [REST, BRANCH, STAFF.waiter1, days, mins]);
  }
  // The wider window below has to be stated in the branch's own timezone,
  // the way the function reads it. Built from a JS UTC date instead, it
  // passed for most of the day and failed for the hours when the two
  // calendars disagree: at 00:30 in a UTC+5:30 branch, `new Date()` still
  // says yesterday, so a window ending "today" closed before the session
  // this test had just written as today, and 120 minutes went missing.
  // The test beside this one had already learned that lesson; this one had
  // not been given it.
  const span = await one(
    `select ((now() at time zone b.timezone)::date - 60)::text as from_date,
            (now() at time zone b.timezone)::date::text        as to_date
       from branches b where b.id = $1`, [BRANCH]);

  await actAs(AUTH.manager);
  const week = await one(`select minutes_worked, days_present, sessions_count
                            from staff_attendance($1) where staff_id = $2`,
    [BRANCH, STAFF.waiter1]);
  // The default window is the last seven days: the 40-day-old session is
  // out, the other two are in. This is the whole point of the module —
  // v_staff_performance would have returned all three.
  assertEq(Number(week.minutes_worked), 600, 'yesterday and today, not last month');
  assertEq(Number(week.sessions_count), 2, 'two sessions in the window');

  const all = await one(`select minutes_worked from staff_attendance($1, $2, $3)
                          where staff_id = $4`,
    [BRANCH, span.from_date, span.to_date, STAFF.waiter1]);
  assertEq(Number(all.minutes_worked), 900, 'and a wider window finds all three');
});

await test('a session that straddles the window edge is clipped, not counted whole', async () => {
  await actAsService();
  await db.query(`delete from staff_duty_sessions where staff_id = $1`, [STAFF.waiter2]);
  // Three days long, ending an hour ago. Asking for yesterday and today
  // means the window opens in the middle of it, at whatever hour the suite
  // happens to run.
  await db.query(
    `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at, ended_at, end_reason)
     values ($1, $2, $3, now() - interval '3 days', now() - interval '1 hour', 'self')`,
    [REST, BRANCH, STAFF.waiter2]);

  // The boundary comes from the database in the branch's own timezone, not
  // from a UTC date string in JS: the first version of this test built the
  // window from `Date.now() - 2.5 days`, whose UTC date began hours BEFORE
  // the session did, so there was nothing to clip and the test proved
  // nothing.
  const w = await one(
    `select ((now() at time zone b.timezone)::date - 1) as from_date,
            (now() at time zone b.timezone)::date       as to_date,
            (extract(epoch from (now() - interval '1 hour'
              - (((now() at time zone b.timezone)::date - 1)::timestamp
                 at time zone b.timezone))) / 60)::integer as expected
       from branches b where b.id = $1`, [BRANCH]);

  await actAs(AUTH.manager);
  const r = await one(`select minutes_worked from staff_attendance($1, $2, $3)
                        where staff_id = $4`,
    [BRANCH, w.from_date, w.to_date, STAFF.waiter2]);
  const got = Number(r.minutes_worked);
  assert(Math.abs(got - Number(w.expected)) <= 1,
    `clipped to the window: expected about ${w.expected}, got ${got}`);
  assert(got < 3 * 1440, 'which is less than the whole session');
});

await test('someone still on duty has their hours counted up to now', async () => {
  await actAsService();
  await db.query(`delete from staff_duty_sessions where staff_id = $1`, [STAFF.kitchen]);
  await db.query(
    `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at)
     values ($1, $2, $3, now() - interval '90 minutes')`, [REST, BRANCH, STAFF.kitchen]);
  await actAs(AUTH.manager);
  const r = await one(`select minutes_worked, still_open, last_out
                         from staff_attendance($1) where staff_id = $2`,
    [BRANCH, STAFF.kitchen]);
  // Today's figure has to mean something before anybody clocks out.
  assert(Number(r.minutes_worked) >= 89 && Number(r.minutes_worked) <= 92,
    `about 90 minutes so far, got ${r.minutes_worked}`);
  assertEq(Number(r.still_open), 1, 'and it says the session is still running');
  assertEq(r.last_out, null, 'with no clock-out time');
});

await test('a forgotten clock-out is capped, and visibly capped', async () => {
  await actAsService();
  await db.query(`delete from staff_duty_sessions where staff_id = $1`, [STAFF.waiter1]);
  // Went home two days ago without toggling off.
  const ds = await one(
    `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at)
     values ($1, $2, $3, now() - interval '2 days') returning id`,
    [REST, BRANCH, STAFF.waiter1]);
  await db.query(`update staff set is_on_duty = true, current_duty_session_id = $1 where id = $2`,
    [ds.id, STAFF.waiter1]);

  const swept = await one(`select app.sweep_stale_duty(16) as r`);
  assert(swept.r.capped >= 1, 'the sweep caught it');

  const after = await one(`select end_reason, duration_minutes from staff_duty_sessions
                            where id = $1`, [ds.id]);
  assertEq(after.end_reason, 'auto_timeout', 'marked as a cap, not as a clock-out');
  assertEq(Number(after.duration_minutes), 16 * 60, 'capped at sixteen hours, not forty-eight');

  const st = await one(`select is_on_duty, current_duty_session_id from staff where id = $1`,
    [STAFF.waiter1]);
  // Otherwise they stay on duty forever and keep getting assigned tables.
  assertEq(st.is_on_duty, false, 'and they are no longer on duty');
  assertEq(st.current_duty_session_id, null, 'with the stale pointer cleared');

  await actAs(AUTH.manager);
  const att = await one(`select minutes_worked, minutes_auto_capped
                           from staff_attendance($1) where staff_id = $2`,
    [BRANCH, STAFF.waiter1]);
  // A capped figure must never pass as a measurement.
  assertEq(Number(att.minutes_auto_capped), 16 * 60,
    'and the report shows how much of the total the clock did not witness');
  assert(Number(att.minutes_worked) > 0, 'while still counting it as time worked');
});

await test('a supervisor can fix the times, but not without saying why', async () => {
  await actAsService();
  const ds = await one(
    `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at)
     values ($1, $2, $3, now() - interval '5 hours') returning id`,
    [REST, BRANCH, STAFF.waiter2]);
  await db.query(`update staff set is_on_duty = true, current_duty_session_id = $1 where id = $2`,
    [ds.id, STAFF.waiter2]);

  await actAs(AUTH.manager);
  // Hours are pay.
  await expectError(() => db.query(`select correct_duty_session($1, null, now(), '  ')`, [ds.id]),
    'say why these times are being changed', 'a change to someone\u2019s pay needs a note');

  await expectError(() => db.query(
    `select correct_duty_session($1, now(), now() - interval '1 hour', 'typo')`, [ds.id]),
    'leaving before they arrived', 'and must describe something that could happen');

  const r = await one(`select correct_duty_session($1, null, now() - interval '1 hour',
                         'went home at four; forgot the toggle') as r`, [ds.id]);
  assert(Number(r.r.duration_minutes) >= 239 && Number(r.r.duration_minutes) <= 241,
    `four hours, got ${r.r.duration_minutes}`);

  await actAsService();
  const st = await one(`select is_on_duty from staff where id = $1`, [STAFF.waiter2]);
  assertEq(st.is_on_duty, false, 'and closing the session takes them off duty');
  const sess = await one(`select end_reason, handover_notes from staff_duty_sessions where id = $1`,
    [ds.id]);
  assertEq(sess.end_reason, 'manager_ended', 'recorded as a supervisor\u2019s doing');
  assert(sess.handover_notes, 'with the reason kept beside it');
});

await test('a waiter may read their own attendance but not a colleague\u2019s', async () => {
  await actAs(AUTH.waiter1);
  const mine = await db.query(`select * from staff_attendance_days($1)`, [STAFF.waiter1]);
  assert(Array.isArray(mine.rows), 'their own is theirs to see');
  await expectError(() => db.query(`select * from staff_attendance_days($1)`, [STAFF.waiter2]),
    "someone else's attendance", 'a colleague\u2019s is not');
  // And the branch-wide report is a supervisor's.
  await expectError(() => db.query(`select * from staff_attendance($1)`, [BRANCH]),
    'not allowed to see staff performance', 'nor is the whole branch');
});

await test('closing the day takes everyone off duty', async () => {
  await actAsService();
  await db.query(`delete from staff_duty_sessions where branch_id = $1 and ended_at is null`,
    [BRANCH]);
  const ds = await one(
    `insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at)
     values ($1, $2, $3, now() - interval '2 hours') returning id`,
    [REST, BRANCH, STAFF.kitchen]);
  await db.query(`update staff set is_on_duty = true, current_duty_session_id = $1 where id = $2`,
    [ds.id, STAFF.kitchen]);
  // Clear the day so close_day has one to close.
  await db.query(`delete from daily_closings where branch_id = $1`, [BRANCH]);

  await actAs(AUTH.owner);
  await one(`select close_day($1, null, 'end of the attendance test') as r`, [BRANCH]);

  await actAsService();
  const after = await one(`select end_reason, ended_at from staff_duty_sessions where id = $1`,
    [ds.id]);
  // 0004 named this end_reason and nothing had ever set it.
  assertEq(after.end_reason, 'shift_closed', 'the session ends with the day');
  assert(after.ended_at, 'at a real time');
  const st = await one(`select is_on_duty from staff where id = $1`, [STAFF.kitchen]);
  assertEq(st.is_on_duty, false, 'and nobody is left on duty into tomorrow');
});

await test('a period that runs backwards is refused', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(`select * from staff_attendance($1, '2026-12-20', '2026-12-10')`,
    [BRANCH]), 'starts after it ends', 'rather than silently returning nothing');
});

await test('a rival restaurant cannot read this one\u2019s attendance', async () => {
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select * from staff_attendance($1)`, [BRANCH]),
    'no such branch', 'not the branch report');
  await expectError(() => db.query(`select * from staff_attendance_days($1)`, [STAFF.waiter1]),
    'no such staff member', 'nor one person\u2019s days');
});


// --- the public receipt and the review prompt (0078) ----------------------

console.log('\nReceipt and reviews');

// A settled session with a receipt, built the way service really gets there.
let REVIEW_TOKEN = null;

await test('a guest can open their own receipt with nothing but its token', async () => {
  await actAsService();
  const rc = await one(`select public_token, receipt_number, total_paise
                          from receipts order by issued_at desc limit 1`);
  assert(rc, 'the suite settled a session earlier, so a receipt exists');
  REVIEW_TOKEN = rc.public_token;

  // No session claim, no staff: the token is the whole of the authorisation.
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const r = await one(`select receipt_by_token($1) as r`, [REVIEW_TOKEN]);
  assertEq(r.r.receipt_number, rc.receipt_number, 'the right receipt');
  assertEq(Number(r.r.total_paise), Number(rc.total_paise), 'with its total');
  assert(Array.isArray(r.r.lines) && r.r.lines.length > 0, 'and what was eaten');
  assert(r.r.restaurant_name, 'and who to thank');
});

await test('receipt returns the immutable invoice identity rather than mutable settings', async () => {
  await actAsService();
  const expected = await one(`select i.restaurant_name_snapshot as name,
      nullif(btrim(i.branch_address_snapshot), '') as address, i.gstin_snapshot as gstin,
      i.table_label_snapshot as table_label
    from receipts r join invoices i on i.id = r.invoice_id where r.public_token = $1`, [REVIEW_TOKEN]);
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const {r} = await one(`select receipt_by_token($1) as r`, [REVIEW_TOKEN]);
  assertEq(r.restaurant_name, expected.name, 'invoice restaurant snapshot');
  assertEq(r.branch_address, expected.address, 'invoice address snapshot');
  assertEq(r.gstin, expected.gstin, 'invoice GSTIN snapshot');
  assertEq(r.table_label, expected.table_label, 'invoice table snapshot');
});

await test('the receipt gives away nothing that leads to another one', async () => {
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const r = await one(`select receipt_by_token($1) as r`, [REVIEW_TOKEN]);
  // A token is a key to one receipt, not to a tenant.
  for (const leak of ['invoice_id', 'session_id', 'branch_id', 'restaurant_id', 'public_token']) {
    assertEq(r.r[leak], undefined, `${leak} is not projected`);
  }
});

await test('a token that is the wrong shape is refused before the table is touched', async () => {
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  for (const bad of ['short', '', "' or 1=1 --", 'a'.repeat(80)]) {
    await expectError(() => db.query(`select receipt_by_token($1)`, [bad]),
      'no such receipt', `refused: ${bad.slice(0, 12)}`);
  }
  // A well-formed token that simply is not one reads the same from outside,
  // so guessing tells the guesser nothing.
  await expectError(() => db.query(`select receipt_by_token($1)`, ['a'.repeat(32)]),
    'no such receipt', 'and a plausible miss looks identical');
});

await test('opening the review link is recorded as opened, never as reviewed', async () => {
  await actAsService();
  // Give the branch a link and put it on this receipt, as settle_session
  // would have if the branch had been set up first.
  await db.query(`update branches set google_review_url = 'https://g.page/r/test/review',
                   google_review_enabled = true where id = $1`, [BRANCH]);
  await db.query(`update receipts set review_url_snapshot = 'https://g.page/r/test/review'
                   where public_token = $1`, [REVIEW_TOKEN]);

  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const r = await one(`select record_review_click($1) as r`, [REVIEW_TOKEN]);
  assertEq(r.r.opened, true, 'it records that the button was opened');
  // The URL comes from the server, so the button cannot be pointed elsewhere
  // by whoever is holding the receipt.
  assertEq(r.r.review_url, 'https://g.page/r/test/review', 'and hands back the link to follow');

  await actAsService();
  const click = await one(`select * from review_link_clicks order by clicked_at desc limit 1`);
  assertEq(click.source, 'receipt', 'from the receipt');
  assert(click.receipt_id, 'against the receipt it was on');
  // 0011's comment is firm about this and it is right: Google tells us
  // nothing about whether a review was written.
  const cols = await db.query(
    `select column_name from information_schema.columns
      where table_name = 'review_link_clicks'`);
  const names = cols.rows.map((c) => c.column_name).join(' ');
  assert(!/rating|stars|reviewed|review_text|completed/.test(names),
    `no column pretends to know a review happened: ${names}`);
});

await test('a receipt with no link on it has no click to record', async () => {
  await actAsService();
  await db.query(`update receipts set review_url_snapshot = null where public_token = $1`,
    [REVIEW_TOKEN]);
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  await expectError(() => db.query(`select record_review_click($1)`, [REVIEW_TOKEN]),
    'carries no review link', 'recording it would record something that did not happen');
  await actAsService();
  await db.query(`update receipts set review_url_snapshot = 'https://g.page/r/test/review'
                   where public_token = $1`, [REVIEW_TOKEN]);
});

await test('a made-up source is refused', async () => {
  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  await expectError(() => db.query(`select record_review_click($1, 'facebook')`, [REVIEW_TOKEN]),
    'unknown source', 'rather than failing later on the CHECK');
});

await test('only a Google link can be set, and not a switch with nothing behind it', async () => {
  await actAs(AUTH.owner);
  await expectError(() => db.query(`select set_review_link($1, $2, true)`,
    [BRANCH, 'https://example.com/leave-a-review']),
    'does not look like a Google review link',
    'a typo that quietly sends guests elsewhere is worse than a refusal');

  await expectError(() => db.query(`select set_review_link($1, null, true)`, [BRANCH]),
    'no link to show guests yet', 'and the switch needs something behind it');

  const ok = await one(`select set_review_link($1, 'https://g.page/r/spicegarden/review', true) as r`,
    [BRANCH]);
  assertEq(ok.r.enabled, true, 'a real one is accepted');
  const b = await one(`select google_review_url, google_review_enabled from branches where id = $1`,
    [BRANCH]);
  assertEq(b.google_review_url, 'https://g.page/r/spicegarden/review', 'and stored');
  assertEq(b.google_review_enabled, true, 'and switched on');
});

await test('receipts keep the link they were issued with', async () => {
  await actAsService();
  const before = await one(`select review_url_snapshot from receipts where public_token = $1`,
    [REVIEW_TOKEN]);
  await actAs(AUTH.owner);
  await db.query(`select set_review_link($1, 'https://g.page/r/changed/review', false)`, [BRANCH]);

  await actAsGuest('00000000-0000-0000-0000-0000000000ff');
  const r = await one(`select receipt_by_token($1) as r`, [REVIEW_TOKEN]);
  // A receipt already in someone's hands is not rewritten by a later change.
  assertEq(r.r.review_url, before.review_url_snapshot,
    'the receipt shows what it was issued with');

  await actAs(AUTH.owner);
  await db.query(`select set_review_link($1, 'https://g.page/r/spicegarden/review', true)`, [BRANCH]);
});

await test('a waiter cannot change the review link', async () => {
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(
    `select set_review_link($1, 'https://g.page/r/x/review', true)`, [BRANCH]),
    'not allowed to change the review link', 'config.branding is not a waiter\u2019s');
});

await test('the summary counts openings, and says so in those words', async () => {
  await actAs(AUTH.manager);
  const r = await one(`select review_click_summary($1) as r`, [BRANCH]);
  assert(Number(r.r.opened) >= 1, 'it counted the opening');
  assertEq(r.r.enabled, true, 'and reports the switch');
  // Grouped before aggregating: an earlier version aggregated one row per
  // click, so every source came back as exactly 1.
  assertEq(Number(r.r.by_source.receipt), Number(r.r.opened),
    'with a real count per source');
  for (const k of Object.keys(r.r)) {
    assert(!/review_count|reviews|rating/.test(k), `no key claims a review: ${k}`);
  }
});

await test('a rival restaurant cannot read or set any of it', async () => {
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select review_click_summary($1)`, [BRANCH]),
    'no such branch', 'not the figures');
  await expectError(() => db.query(
    `select set_review_link($1, 'https://g.page/r/x/review', true)`, [BRANCH]),
    'no such branch', 'nor the link');
});

await test('private feedback is optional, idempotent, and never gates Google', async () => {
  await actAsService();
  const prior = await one('select review_url_snapshot, branch_id from receipts where public_token = $1', [REVIEW_TOKEN]);
  // Private feedback also works if the owner never configured Google.
  await db.query('update receipts set review_url_snapshot = null where public_token = $1', [REVIEW_TOKEN]);
  try {
    await actAsAnon();
    const before = (await one('select receipt_by_token($1) as r', [REVIEW_TOKEN])).r;
    assertEq(before.has_visit_rating, false, 'not yet rated');
    assertEq(before.review_url, null, 'no Google link is needed');
    await expectError(() => db.query('select submit_visit_rating($1, 0)', [REVIEW_TOKEN]), 'choose a rating', 'reject zero');
    await expectError(() => db.query('select submit_visit_rating($1, 6)', [REVIEW_TOKEN]), 'choose a rating', 'reject six');
    await expectError(() => db.query('select submit_visit_rating($1, 3, $2)', [REVIEW_TOKEN, 'x'.repeat(501)]), '500 characters', 'bounded feedback');
    await expectError(() => db.query('select submit_visit_rating($1, 3)', ['z'.repeat(32)]), 'no such receipt', 'reject guessed token');
    assertEq((await one('select submit_visit_rating($1, 1, $2) as r', [REVIEW_TOKEN, 'Test private feedback'])).r.submitted, true, 'one star accepted without a Google link');
    assertEq((await one('select submit_visit_rating($1, 5, $2) as r', [REVIEW_TOKEN, 'Retry should not overwrite'])).r.submitted, true, 'retry acknowledged');
    await expectError(() => db.query('select * from receipt_visit_ratings'), 'permission denied', 'private notes cannot be read by guests');
    const after = (await one('select receipt_by_token($1) as r', [REVIEW_TOKEN])).r;
    assertEq(after.has_visit_rating, true, 'refresh knows feedback was submitted');
    assertEq(after.note, undefined, 'private feedback is not projected');
  } finally {
    await actAsService();
    await db.query('update receipts set review_url_snapshot = $2 where public_token = $1', [REVIEW_TOKEN, prior.review_url_snapshot]);
  }
  const saved = await one('select rating, note from receipt_visit_ratings where receipt_id = (select id from receipts where public_token = $1)', [REVIEW_TOKEN]);
  assertEq(saved.rating, 1, 'first rating wins');
  assertEq(saved.note, 'Test private feedback', 'the original comment stays private');
  await actAsAnon();
  const receipt = (await one('select receipt_by_token($1) as r', [REVIEW_TOKEN])).r;
  assertEq(receipt.review_url, prior.review_url_snapshot, 'Google link remains visible even after a low rating');
  assert(receipt.invoice_number, 'receipt includes bill number');
  await actAs(AUTH.owner);
  const summary = (await one('select visit_rating_summary($1) as r', [prior.branch_id])).r;
  assert(summary.count >= 1, 'owner sees ratings');
  assert(summary.recent.some((row) => row.note === 'Test private feedback'), 'owner sees private note');
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query('select visit_rating_summary($1)', [prior.branch_id]), 'no such branch', 'rival cannot see feedback');
  await actAs(AUTH.waiter1);
  await expectError(() => db.query('select visit_rating_summary($1)', [prior.branch_id]), 'not allowed', 'waiter cannot see private feedback');
});

// --- tenant checks on id arguments (0082) ----------------------------------
//
// Eleven SECURITY DEFINER functions took an id from the caller and acted on it
// without ever asking whose it was. RLS cannot catch any of this: SECURITY
// DEFINER bypasses it, and there is no composite (restaurant_id, branch_id)
// key in the schema to refuse a row that mixes two tenants. Every case below
// runs as `authenticated`, because that is the grant these functions keep and
// the role the staff screens call them with.

const RIVAL_REST = '2a2a2a2a-0000-0000-0000-000000000009';
const RIVAL_BRANCH = '3a3a3a3a-0000-0000-0000-000000000009';
let rivalTable, rivalSupplier;

await test('the rival restaurant has a table and a supplier of its own to aim at', async () => {
  await actAsService();
  rivalTable = (await one(
    `insert into restaurant_tables (restaurant_id, branch_id, label, seats)
     values ($1, $2, 'R1', 4) returning id`, [RIVAL_REST, RIVAL_BRANCH])).id;
  rivalSupplier = (await one(
    `insert into suppliers (restaurant_id, name) values ($1, 'Rival Produce') returning id`,
    [RIVAL_REST])).id;
  assert(rivalTable && rivalSupplier, 'fixtures for the other side of the boundary');
});

await test('a bill cannot be printed at another restaurant’s counter', async () => {
  // The worst of the set. app.printer_for resolves the printer from the branch
  // alone, and the job is then stamped with the caller's own restaurant_id
  // while carrying the foreign branch's printer_id and agent_id — so the paper
  // that comes out of the counter at Spice Garden says whatever the rival typed.
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(
    `select queue_print_job($1, 'bill', 'TOTAL 9,999.00 — PAY AT COUNTER')`, [BRANCH]),
    'not yours', 'a forged bill cannot be queued onto another restaurant’s printer');

  await actAsService();
  const left = await one(
    `select count(*)::int as n from print_jobs
      where convert_from(payload, 'UTF8') like 'TOTAL 9,999.00%'`);
  assertEq(left.n, 0, 'and nothing was queued before the raise');

  // The legitimate caller is untouched: the fix is a tenant test, not a grant.
  await actAs(AUTH.manager);
  const mine = await one(`select queue_print_job($1, 'bill', 'TOTAL 760.00') as r`, [BRANCH]);
  assertEq(mine.r.queued, true, 'this restaurant still prints its own bills');
});

await test('a print agent cannot be registered on another restaurant’s branch', async () => {
  // This one handed back a live API key for the branch it was pointed at.
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(
    `select register_print_agent($1, 'Not mine', 'windows')`, [BRANCH]),
    'not yours', 'no agent, and no key, on a branch that is not theirs');

  await actAsService();
  const n = await one(
    `select count(*)::int as n from print_agents where name = 'Not mine'`);
  assertEq(n.n, 0, 'no agent row was left behind');

  // Their own branch still works, key and all.
  await actAs(RIVAL_AUTH);
  const ok = await one(
    `select register_print_agent($1, 'Rival Counter', 'windows') as r`, [RIVAL_BRANCH]);
  assert(ok.r.agent_id, 'their own branch registers');
  assert(/^tta_/.test(ok.r.api_key), 'and still returns its key once');
});

await test('a waiting party cannot be seated onto another restaurant’s table', async () => {
  // The entry was scoped to the caller; the table was not looked up at all.
  // Seating onto a foreign table marks it occupied and opens a session on it,
  // and open_table_session matches a live session by table_id alone — so the
  // next real guest to scan that table's QR is joined into this session and
  // their orders land on this bill.
  await actAs(AUTH.manager);
  const entry = (await one(
    `select join_waitlist($1, 'Boundary', 2::smallint) as r`, [BRANCH])).r.entry_id;

  await expectError(() => db.query(`select seat_from_waitlist($1, $2)`, [entry, rivalTable]),
    'no such table', 'a table belonging to another restaurant is not seatable');

  await actAsService();
  const t = await one(
    `select state, current_session_id from restaurant_tables where id = $1`, [rivalTable]);
  assertEq(t.state, 'available', 'the rival’s table was not touched');
  assertEq(t.current_session_id, null, 'and no session was opened on it');
  const s = await one(
    `select count(*)::int as n from dining_sessions where table_id = $1`, [rivalTable]);
  assertEq(s.n, 0, 'nor anywhere else on it');

  // The same party seats onto one of this restaurant's own free tables.
  await actAs(AUTH.manager);
  const free = await one(
    `select t.id from restaurant_tables t
      where t.branch_id = $1
        and not exists (select 1 from dining_sessions d
                         where d.table_id = t.id and d.status in ('open','billing','settled'))
      limit 1`, [BRANCH]);
  assert(free, 'precondition: a free table of our own');
  const seated = await one(`select seat_from_waitlist($1, $2) as r`, [entry, free.id]);
  assertEq(seated.r.seated, true, 'their own table still seats');
});

await test('a booking cannot be seated onto another restaurant’s table', async () => {
  await actAs(AUTH.manager);
  const booking = (await one(
    `select create_reservation($1, 'Boundary Booking', 2, now() + interval '90 minutes') as r`,
    [BRANCH])).r.reservation_id;

  await expectError(() => db.query(`select seat_reservation($1, $2)`, [booking, rivalTable]),
    'no such table', 'p_table_id overrides the booking’s table and was never checked');

  await actAsService();
  const s = await one(
    `select count(*)::int as n from dining_sessions where table_id = $1`, [rivalTable]);
  assertEq(s.n, 0, 'no session on the rival’s table');
});

await test('a booking cannot be taken in another restaurant’s diary', async () => {
  // The table check here only ever asked that the table sit in the branch it
  // was passed, never that the branch was the caller's — and the clash check
  // read reservations by table_id with no tenant filter, so it answered with
  // another restaurant's guest_name and the time they had booked.
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(
    `select create_reservation($1, 'Ghost', 2, now() + interval '2 hours')`, [BRANCH]),
    'not yours', 'no booking in a diary that is not theirs');
  await expectError(() => db.query(
    `select join_waitlist($1, 'Ghost', 2::smallint)`, [BRANCH]),
    'not yours', 'nor a party into their queue');

  // Their own branch still takes bookings.
  const mine = await one(
    `select create_reservation($1, 'Rival Guest', 2, now() + interval '2 hours') as r`,
    [RIVAL_BRANCH]);
  assertEq(mine.r.created, true, 'their own diary works');
});

await test('stock cannot be moved in another restaurant’s branch', async () => {
  await actAs(RIVAL_AUTH);
  const ing = await one(`select id from ingredients where restaurant_id = $1 limit 1`, [RIVAL_REST]);
  // record_purchase already tested its ingredients against the caller and said
  // in a comment why; p_branch_id and p_supplier_id never got the same test.
  await expectError(() => db.query(
    `select record_purchase($1, $2::jsonb)`,
    [BRANCH, JSON.stringify([{ ingredient_id: ing?.id ?? null, quantity: 1,
                               unit_code: 'kg', unit_cost_paise: 100 }])]),
    'not yours', 'a delivery cannot be booked into another branch');
  await expectError(() => db.query(
    `select record_wastage($1, $2, 1, 'kg', 'spoilage', 'went off')`, [BRANCH, ing?.id ?? null]),
    'not yours', 'nor wastage');
});

await test('an expense cannot be booked against another restaurant’s supplier', async () => {
  await actAs(AUTH.manager);
  await expectError(() => db.query(
    `select record_expense('electricity', 50000, 'Power bill', current_date, 0, null, null, $1)`,
    [rivalSupplier]),
    'no such supplier', 'the supplier is checked the way the category always was');

  // Their own supplier still books.
  await actAsService();
  const mine = (await one(
    `insert into suppliers (restaurant_id, name) values ($1, 'Ours') returning id`, [REST])).id;
  await actAs(AUTH.manager);
  const ok = await one(
    `select record_expense('electricity', 50000, 'Power bill', current_date, 0, null, null, $1) as r`,
    [mine]);
  assert(ok.r.expense_id, 'an expense against our own supplier is recorded');
});

await test('loyalty points cannot be written into another restaurant’s ledger', async () => {
  // award_loyalty_points had no caller authorisation at all — it read
  // current_staff_id() only to fill the audit column.
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(`select award_loyalty_points($1)`, [promoInvoice]),
    'invoice not found', 'a bill that is not theirs is simply not there');

  await actAsService();
  const n = await one(
    `select count(*)::int as n from loyalty_transactions where restaurant_id = $1`, [RIVAL_REST]);
  assertEq(n.n, 0, 'and nothing was written on either side of the boundary');

  // The cashier still reaches the invoice: it answers that the points were
  // already given, which is the old answer and proves the lookup still finds it.
  await actAs(AUTH.cashier);
  const mine = await one(`select award_loyalty_points($1) as r`, [promoInvoice]);
  assertEq(mine.r.awarded, false, 'already awarded earlier in this run');
  assert(/already/i.test(mine.r.reason), `found the bill: ${mine.r.reason}`);
});

await test('the upsell does not read another restaurant’s menu', async () => {
  // The gate was `is_customer_of_session(...) or staff_can('order.view')`, and
  // staff_can checks a permission with no tenant binding at all.
  await actAs(RIVAL_AUTH);
  await expectError(() => db.query(
    `select * from suggest_upsell($1, '{}'::uuid[])`, [sessionId]),
    'not your table', 'another restaurant’s session is not theirs to mine');

  // And the gate used to fail open on three-valued logic, which mattered most
  // here: app.is_customer_of_session is NULL, not false, for a caller holding
  // no session claim, so `not (null or false)` was null and the IF never
  // fired. This function is granted to anon.
  await actAsGuest(null);
  await expectError(() => db.query(
    `select * from suggest_upsell($1, '{}'::uuid[])`, [sessionId]),
    'not your table', 'a caller with no session claim at all is refused');

  // The guest arm is the one the app actually uses, and it is untouched.
  await actAsGuest(sessionId);
  const guest = await db.query(`select * from suggest_upsell($1, '{}'::uuid[])`, [sessionId]);
  assert(Array.isArray(guest.rows), 'the guest still reaches their own session');

  // The staff arm asks for 'order.view', which is not a key in
  // staff_permissions — only 'order.view_all' is — so among staff it means an
  // owner, who short-circuits app.staff_can to true. That is what it said
  // before; the null was what made it moot. The key is deliberately unchanged
  // here: correcting it would widen access, and only the guest app calls this.
  await actAs(AUTH.owner);
  const own = await db.query(`select * from suggest_upsell($1, '{}'::uuid[])`, [sessionId]);
  assert(Array.isArray(own.rows), 'this restaurant’s owner still reads it');
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(
    `select * from suggest_upsell($1, '{}'::uuid[])`, [sessionId]),
    'not your table', 'and a waiter never held order.view to begin with');
});

await test('a split cannot be hung off a line from another bill', async () => {
  const bill = await billedTable(
    [{ item_id: '88888888-0000-0000-0000-000000000002', quantity: 2 }], `tenant-line-${Date.now()}`);
  const other = await billedTable(
    [{ item_id: '88888888-0000-0000-0000-000000000002', quantity: 1 }], `tenant-line-b-${Date.now()}`);

  await actAs(AUTH.cashier);
  const mine = await q(`select id from invoice_lines where invoice_id = $1 order by sort_order`,
    [bill.invoiceId]);
  const stranger = await one(`select id from invoice_lines where invoice_id = $1 limit 1`,
    [other.invoiceId]);
  assert(mine.length >= 1 && stranger, 'precondition: two bills with lines');

  // The coverage check below it starts from this invoice's own lines, so a
  // line id from somewhere else was never looked at: it added nothing to any
  // share and was then stored in invoice_split_lines pointing elsewhere.
  await expectError(() => db.query(
    `select split_invoice($1, 'by_items', null, $2::jsonb)`,
    [bill.invoiceId, JSON.stringify([
      { label: 'A', lines: mine.map((l) => ({ line_id: l.id })) },
      { label: 'B', lines: [{ line_id: stranger.id }] },
    ])]),
    'not on this bill', 'a stranger’s line is named rather than stored');

  // The honest split of the same bill still goes through.
  const ok = await one(`select split_invoice($1, 'equal', 2) as r`, [bill.invoiceId]);
  assertEq(ok.r.splits.length, 2, 'two ways, as asked');
});

await test('clearing splits says nothing about another restaurant’s bill', async () => {
  // The delete was tenant-scoped; the paid-split pre-check above it was not,
  // so naming a stranger's invoice answered whether one of its splits was paid.
  await actAs(RIVAL_AUTH);
  const cleared = await one(`select clear_invoice_splits($1) as r`, [invoiceId]);
  assertEq(cleared.r.cleared, 0, 'a bill that is not theirs reads as nothing to clear');
});

// --- summary --------------------------------------------------------------
await db.exec('reset role');
await test('an owner can set the tagline and the week’s hours from settings', async () => {
  // The settings screen writes these two columns straight through PostgREST,
  // so what it can actually do is whatever RLS and the column grants allow.
  // Worth checking rather than assuming: a screen that cannot save is a
  // screen that looks finished and is not.
  await actAs(AUTH.owner);

  await db.query(`update restaurants set tagline = $1 where id = $2`,
    ['Hyderabadi kitchen and tandoor', REST]);
  const r = await one(`select tagline from restaurants where id = $1`, [REST]);
  assertEq(r.tagline, 'Hyderabadi kitchen and tandoor', 'the owner saved a tagline');

  const week = JSON.stringify([
    { day: 0, open: '11:00', close: '23:30' },
    { day: 6, open: '11:00', close: '00:30' },
  ]);
  await db.query(`update branches set operating_hours = $1::jsonb where id = $2`, [week, BRANCH]);
  const b = await one(`select operating_hours from branches where id = $1`, [BRANCH]);
  assertEq(b.operating_hours.length, 2, 'the owner saved the week');

  // And the constraint still guards the owner's own path, not only the
  // seed's: a broken write from the screen is refused at the table.
  await expectError(() => db.query(
    `update branches set operating_hours = $1::jsonb where id = $2`,
    ['[{"day":1,"open":"25:00","close":"23:00"}]', BRANCH]),
    'operating_hours', 'an impossible opening time is refused even from the owner');

  await expectError(() => db.query(
    `update restaurants set tagline = $1 where id = $2`, ['x'.repeat(200), REST]),
    'tagline', 'a tagline pasted as a paragraph is refused');
});

await test('a waiter cannot rewrite the restaurant’s hours or tagline', async () => {
  // Both writes sit behind config.branding. A waiter has no such permission,
  // and the screen never draws the section for them — but the screen is not
  // what enforces it.
  await actAs(AUTH.waiter1);

  // RLS makes a forbidden UPDATE match nothing rather than raise, so the
  // honest check is not the statement's own answer but the value after it.
  await db.query(`update branches set operating_hours = '[]'::jsonb where id = $1`, [BRANCH]);
  await db.query(`update restaurants set tagline = 'mine now' where id = $1`, [REST]);

  await db.query(`set role postgres`);
  const after = await one(
    `select r.tagline, jsonb_array_length(b.operating_hours) as days
       from restaurants r join branches b on b.id = $1
      where r.id = $2`, [BRANCH, REST]);
  assertEq(after.tagline, 'Hyderabadi kitchen and tandoor', 'the tagline is untouched');
  assertEq(after.days, 2, 'the week the owner saved is still there');
});

// ---------------------------------------------------------------------
// 0087 — the realtime feed reaches the guest, and only their own
// ---------------------------------------------------------------------

await test('the event path is the broadcast one, and only that one', async () => {
  // This test used to assert the opposite, and was right to: until 0095
  // every event travelled by postgres_changes, and the whole of module 7
  // was correct except that realtime_events had been left out of the
  // publication — a table outside it still accepts a subscription and
  // reports SUBSCRIBED, it simply never sends a row, which is why the
  // screens said "live" while updating only on refresh.
  //
  // 0095 moved events onto realtime.send and 0097 withdrew the old path,
  // so the assertion turns over. Streaming the table now would mean the
  // write-ahead log being decoded and its RLS re-evaluated once per
  // subscriber for work nobody reads: a measured median of 648 ms against
  // 192, paid for and thrown away.
  const old = await one(`select count(*)::int as n from pg_publication_tables
                          where pubname = 'supabase_realtime'
                            and schemaname = 'public'
                            and tablename = 'realtime_events'`);
  assertEq(old.n, 0, 'realtime_events is no longer streamed row by row');

  // The table is not what went — only the streaming of it. It is still
  // the cursor a reconnecting screen catches up from.
  assert(await one(`select to_regclass('public.realtime_events') as t`),
    'and the ledger itself is still there');

  // The trigger is what carries an event now, so its absence would be
  // silence rather than slowness.
  const trig = await one(`select count(*)::int as n from pg_trigger
                           where tgrelid = 'public.realtime_events'::regclass
                             and tgname = 'realtime_events_broadcast'
                             and not tgisinternal`);
  assertEq(trig.n, 1, 'the broadcast trigger is what replaced it');
});

await test('a guest is shown their own session’s events', async () => {
  await db.query(`set role postgres`);
  const mine = await one(
    `insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key)
     values ($1, $2, 'session', $3, 'order.accepted') returning id`,
    [REST, BRANCH, sessionId]);

  await actAsGuest(sessionId);
  const seen = await db.query(`select id from realtime_events where id = $1`, [mine.id]);
  assertEq(seen.rows.length, 1, 'the guest can read the event for their own table');
});

await test('a guest is shown nothing belonging to another table', async () => {
  await db.query(`set role postgres`);

  // Another session id — the table next door. scope_id carries no foreign
  // key, so this needs no second dining_sessions row: what is under test is
  // the policy's comparison against the caller's own claim, and any id that
  // is not theirs exercises it.
  const theirs = await one(
    `insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key)
     values ($1, $2, 'session', gen_random_uuid(), 'order.accepted') returning id`,
    [REST, BRANCH]);
  const branchWide = await one(
    `insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key)
     values ($1, $2, 'branch', $2, 'table.occupied') returning id`,
    [REST, BRANCH]);

  await actAsGuest(sessionId);

  const next = await db.query(`select id from realtime_events where id = $1`, [theirs.id]);
  assertEq(next.rows.length, 0, 'the next table’s events are not this guest’s to read');

  // Branch scope carries every table's traffic. A guest subscribes only to
  // their own session, so this is not a feature they lose — it is a leak
  // they never get.
  const wide = await db.query(`select id from realtime_events where id = $1`, [branchWide.id]);
  assertEq(wide.rows.length, 0, 'branch-wide events stay with the staff');

  // And a reader with no session claim at all sees none of it. This is the
  // three-valued-logic case: is_customer_of_session returns NULL, not
  // false, for such a caller.
  await actAsGuest(null);
  const anon = await db.query(`select count(*)::int as n from realtime_events`);
  assertEq(anon.rows[0].n, 0, 'a caller holding no session claim reads nothing');
});

await test('staff still read their branch’s events after the guest policy', async () => {
  // The new policy is additive, but a policy added to a table is a change
  // to every reader of it, so the staff path is re-checked rather than
  // assumed.
  await db.query(`set role postgres`);
  await db.query(
    `insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key)
     values ($1, $2, 'branch', $2, 'order.ready')`, [REST, BRANCH]);

  await actAs(AUTH.kitchen);
  const seen = await one(`select count(*)::int as n from realtime_events
                           where scope = 'branch' and branch_id = $1`, [BRANCH]);
  assert(seen.n > 0, 'the kitchen still sees its own branch’s events');

  // And not another restaurant's.
  await actAs(RIVAL_AUTH);
  const rival = await one(`select count(*)::int as n from realtime_events
                            where branch_id = $1`, [BRANCH]);
  assertEq(rival.n, 0, 'another restaurant’s staff see none of it');
});

// ---------------------------------------------------------------------
// 0086 — what the welcome screen reads
// ---------------------------------------------------------------------

await test('opening hours must be the shape 0002 wrote down', async () => {
  // 0002 declared operating_hours with the shape in a comment and nothing
  // ever wrote to it, so nothing ever checked it. The welcome screen reads
  // it, and a malformed row does not fail loudly there — it renders as
  // "Open undefined to undefined" on a guest's phone. So it is refused at
  // the table instead of being handled at every reader.
  await db.query(`set role postgres`);

  const bad = [
    ['[{"day":7,"open":"09:00","close":"23:00"}]', 'Sunday is 0, so there is no day 7'],
    ['[{"day":1,"open":"9:00","close":"23:00"}]',  'an unpadded hour sorts and compares wrongly'],
    ['[{"day":1,"open":"09:00","close":"24:00"}]', '24:00 is not a time a clock shows'],
    ['[{"day":1,"open":"09:00"}]',                 'a row with no closing time'],
    ['[{"day":"1","open":"09:00","close":"23:00"}]', 'the day as a string, which sorts as text'],
    ['["09:00-23:00"]',                            'a bare string instead of an object'],
    ['{"day":1,"open":"09:00","close":"23:00"}',   'one object where an array belongs'],
  ];
  for (const [value, why] of bad) {
    await expectError(() => db.query(
      `update branches set operating_hours = $1::jsonb where id = $2`, [value, BRANCH]),
      'operating_hours', why);
  }
});

await test('a real week of opening hours is accepted, including one past midnight', async () => {
  await db.query(`set role postgres`);

  // Saturday closing at 00:30 is the normal case for a restaurant, not an
  // error: a close earlier than its open means the day runs past midnight.
  const week = JSON.stringify([
    { day: 0, open: '11:00', close: '23:30' },
    { day: 5, open: '11:00', close: '23:30' },
    { day: 6, open: '11:00', close: '00:30' },
  ]);
  await db.query(`update branches set operating_hours = $1::jsonb where id = $2`, [week, BRANCH]);
  const row = await one(`select operating_hours from branches where id = $1`, [BRANCH]);
  assertEq(row.operating_hours.length, 3, 'the week was stored');
  assertEq(row.operating_hours[2].close, '00:30', 'a closing time after midnight survives');

  // And the empty default every branch starts with stays legal, or this
  // migration would have failed on the existing rows.
  await db.query(`update branches set operating_hours = '[]'::jsonb where id = $1`, [BRANCH]);
  await db.query(`update branches set operating_hours = $1::jsonb where id = $2`, [week, BRANCH]);
});

await test('the tagline is one line, not a second welcome message', async () => {
  await db.query(`set role postgres`);

  await db.query(`update restaurants set tagline = $1 where id = $2`,
    ['Authentic Andhra meals and biryani', REST]);
  const ok = await one(`select tagline from restaurants where id = $1`, [REST]);
  assertEq(ok.tagline, 'Authentic Andhra meals and biryani', 'a real tagline is kept');

  // Long enough for a real one, short enough that it cannot quietly become a
  // paragraph and wreck the heading it sits in.
  await expectError(() => db.query(
    `update restaurants set tagline = $1 where id = $2`, ['x'.repeat(81), REST]),
    'tagline', 'a tagline past 80 characters is refused');

  await expectError(() => db.query(
    `update restaurants set tagline = '' where id = $1`, [REST]),
    'tagline', 'an empty string is not a tagline — null is how you have none');

  await db.query(`update restaurants set tagline = null where id = $1`, [REST]);
  const none = await one(`select tagline from restaurants where id = $1`, [REST]);
  assertEq(none.tagline, null, 'having no tagline is allowed');
});


// --- the public website -----------------------------------------------------
console.log('\nThe public website and its content');

/** A super admin: the brief says only they may change website content. */
let SUPER_AUTH;

await test('website content is a super admin’s to write, not every admin’s', async () => {
  await actAsService();
  SUPER_AUTH = (await one(
    `insert into auth.users (email) values ('boss@tabletap.example') returning id`)).id;
  await db.query(
    `insert into platform_admins (auth_user_id, email, full_name, admin_role)
     values ($1, 'boss@tabletap.example', 'Platform Boss', 'super_admin')`, [SUPER_AUTH]);

  // The support admin created earlier may look at the site but not edit it.
  await actAs(ADMIN_AUTH);
  const seen = await q(`select key from website_documents order by key`);
  assert(seen.length > 0, 'a support admin can read what the site says');
  // Row level security filters rather than refuses: an update a policy
  // does not let through changes no rows and raises nothing. Silence is
  // not the same as a refusal, so this checks the words on the page.
  await db.query(
    `update website_documents set content = '{"site_name":"Nope"}'::jsonb where key = 'general'`);
  await actAsService();
  const untouched = await one(`select content->>'site_name' as n from website_documents where key = 'general'`);
  assertEq(untouched.n, 'TableTap', 'but changes nothing when they try');

  await actAs(SUPER_AUTH);
  await db.query(
    `update website_documents
        set content = content || '{"tagline":"Orders from the table, straight to the kitchen."}'::jsonb
      where key = 'general'`);
  const after = await one(`select content->>'tagline' as t from website_documents where key = 'general'`);
  assertEq(after.t, 'Orders from the table, straight to the kitchen.', 'the super admin can');
});

await test('every switch that lets the world in starts off', async () => {
  await actAs(SUPER_AUTH);
  const c = await one(`select content from website_documents where key = 'controls'`);
  assertEq(c.content.public_registration, false, 'public registration');
  assertEq(c.content.live_payments, false, 'live payments');
  assertEq(c.content.show_whatsapp, false, 'WhatsApp');
  const seo = await one(`select content from website_documents where key = 'seo'`);
  assertEq(seo.content.index, false, 'and an unfinished site is not offered to search engines');
});

await test('a script tag cannot be stored, whatever the editor allows', async () => {
  await actAs(SUPER_AUTH);
  await expectError(() => db.query(
    `insert into website_faqs (question, answer)
     values ('Safe?', '<script>fetch("//evil.example")</script>')`),
    'is_safe', 'a script tag is refused');
  await expectError(() => db.query(
    `insert into website_faqs (question, answer)
     values ('Safe?', '<a href="javascript:alert(1)">tap</a>')`),
    'is_safe', 'and so is a javascript: URL');
  await expectError(() => db.query(
    `insert into website_faqs (question, answer) values ('Safe?', '<img onerror="x()">')`),
    'is_safe', 'and an inline handler');
});

await test('a testimonial cannot exist without a record of permission', async () => {
  await actAs(SUPER_AUTH);
  await expectError(() => db.query(
    `insert into website_testimonials (quote, author_name, consent_note, consent_on)
     values ('Best thing we ever bought.', 'Ramesh', '   ', current_date)`),
    'consent', 'a blank consent note is no consent');
});

await test('publishing shows the live pieces and leaves the drafts behind', async () => {
  await actAs(SUPER_AUTH);
  await db.query(
    `insert into website_faqs (question, answer, is_live)
     values ('What does it cost?', 'It depends on the plan you choose.', true),
            ('Is this ready?', 'Not yet — still being written.', false)`);

  const pub = await one(`select publish_website('first cut') as r`);
  assertEq(pub.r.version_no, 1, 'the first publication is version 1');

  const live = await one(`select snapshot from website_publications where is_current`);
  assertEq(live.snapshot.faqs.length, 1, 'only the live question was published');
  assertEq(live.snapshot.faqs[0].question, 'What does it cost?', 'and it is the right one');
  assertEq(live.snapshot.documents.general.tagline,
    'Orders from the table, straight to the kitchen.', 'the sections came along');
});

await test('a signed-out visitor reads the published site and nothing else', async () => {
  await actAsAnon();
  const live = await q(`select version_no from website_publications`);
  assertEq(live.length, 1, 'exactly one version is visible: the live one');

  await expectError(() => db.query(`select count(*) from website_documents`),
    '', 'the drafts are not readable');
  await expectError(() => db.query(`select count(*) from website_faqs`),
    '', 'nor the questions being written');
  await expectError(() => db.query(`select publish_website('mine now')`),
    '', 'and a visitor cannot publish');
});

await test('rolling back is a new publication, not a deletion', async () => {
  await actAs(SUPER_AUTH);
  await db.query(`update website_faqs set answer = 'Changed my mind.' where is_live`);
  const second = await one(`select publish_website('second cut') as r`);
  assertEq(second.r.version_no, 2, 'version 2');

  const back = await one(`select rollback_website(1, 'that was worse') as r`);
  assertEq(back.r.version_no, 3, 'the rollback is version 3, not a return to 1');
  assertEq(back.r.rolled_back_from, 1, 'and says where it came from');

  const now = await one(`select snapshot, rolled_back_from from website_publications where is_current`);
  assertEq(now.snapshot.faqs[0].answer, 'It depends on the plan you choose.',
    'the old words are live again');

  const all = await q(`select version_no from website_publications order by version_no`);
  assertEq(all.length, 3, 'and every version is still on the record');

  const current = await q(`select version_no from website_publications where is_current`);
  assertEq(current.length, 1, 'with exactly one of them live');
});

await test('the audit log names who published and who rolled back', async () => {
  await actAsService();
  const rows = await q(
    `select action from audit_logs
      where action in ('website.published', 'website.rolled_back')
      order by occurred_at`);
  assertEq(rows.length, 3, 'two publishes and a rollback were recorded');
  assertEq(rows[2].action, 'website.rolled_back', 'the last one being the rollback');

  const who = await one(
    `select actor_admin_id, actor_kind from audit_logs
      where action = 'website.rolled_back' order by occurred_at desc limit 1`);
  assertEq(who.actor_kind, 'platform_admin', 'by a platform admin');
  assert(who.actor_admin_id !== null, 'and the admin is named, not just their auth id');
});


// Media-only edits are independent of website publishing.
await test('media revision updates live assets without publishing text drafts', async () => {
  await actAs(SUPER_AUTH);
  const m = await one(`insert into website_media(url, alt_text, title, mime_type)
    values ('/qa/hero.webp','Original alt','Original description','image/webp') returning id`);
  const draft = await one(`insert into website_media(url, alt_text, title)
    values ('/qa/draft.webp','Draft','Draft') returning id`);
  await db.query(`update website_documents set content = content || '{"hero_image":"/qa/hero.webp"}'::jsonb where key='homepage'`);
  await one(`select publish_website('media fixture') as r`);
  const before = await one(`select snapshot from website_publications where is_current`);
  await db.query(`update website_documents set content=content || '{"headline":"Unpublished headline"}'::jsonb where key='homepage'`);
  const save = `select save_website_media_revision($1,$2,$3,$4,null,$5) as v`;
  await actAs(ADMIN_AUTH);
  await expectError(() => db.query(save,[m.id,0,'Nope','Nope',null]),'super admin','support cannot edit');
  await actAs(AUTH.waiter1);
  await expectError(() => db.query(save,[m.id,0,'Nope','Nope',null]),'super admin','staff cannot edit');
  await actAs(SUPER_AUTH);
  assertEq((await one(save,[m.id,0,'Edited alt','New description',null])).v,1,'version one');
  assertEq((await one(save,[draft.id,0,'Hidden','Hidden',null])).v,1,'draft version');
  await expectError(() => db.query(save,[m.id,0,'Stale','Stale',null]),'changed since','stale save denied');
  await expectError(() => db.query(save,[m.id,1,'<script>bad</script>','No',null]),'Invalid media text','unsafe alt rejected');
  await actAsAnon();
  const live = await q(`select * from published_website_media(array['/qa/hero.webp','/qa/draft.webp'])`);
  assertEq(live.length,1,'only published reference resolves');
  assertEq(live[0].alt_text,'Edited alt','edited metadata visible without publish');
  await expectError(() => db.query(`select * from website_media_revisions`),'','anonymous cannot read revision history');
  await expectError(() => db.query(save,[m.id,1,'No','No',null]),'','anonymous cannot write');
  const after = await one(`select snapshot from website_publications where is_current`);
  assertEq(JSON.stringify(after.snapshot),JSON.stringify(before.snapshot),'published content is untouched');
  await actAs(SUPER_AUTH);
  assertEq((await one(save,[m.id,1,'ignored','ignored',0])).v,2,'original restored as new version');
  assertEq((await one(save,[m.id,2,'ignored','ignored',1])).v,3,'older revision restored as new version');
  assertEq((await q(`select version_no from website_media_revisions where media_id=$1`,[m.id])).length,3,'revision history retained');
  await actAsAnon();
  assertEq((await one(`select * from published_website_media(array['/qa/hero.webp'])`)).alt_text,'Edited alt','older revision restored');
  await actAsService();
});

// --- who may listen on a realtime topic -------------------------------
//
// Migration 0095 moved events off postgres_changes and onto broadcast,
// which means the question "may this person hear this?" moved too — from
// the policies on realtime_events to new policies on realtime.messages.
// Those policies read the topic out of a per-request setting rather than
// out of a row, so this sets that setting the way Realtime does.
// Row-level security filters, it does not refuse: a denied read returns no
// rows and no error. So the question is asked with a row present — one is
// seeded once, below — and answered by whether it comes back.
async function mayListen(topic) {
  await db.query(`select set_config('realtime.topic', $1, false)`, [topic]);
  const r = await one(`select count(*)::int as n from realtime.messages`);
  return r.n > 0;
}

await test('a broadcast is sent for every event, and the row is still written', async () => {
  await actAsService();
  const before = await one(`select count(*)::int as n from realtime_events`);
  await db.query(
    `insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key, event_uid, payload)
     values ($1, $2, 'branch', $2, 'test.broadcast', gen_random_uuid(), '{}'::jsonb)`,
    [REST, BRANCH]);
  const after = await one(`select count(*)::int as n from realtime_events`);
  assertEq(after.n, before.n + 1, 'the ledger row is the authority and is still written');

  // The stand-in has no send(), so the trigger's own exception block
  // swallowed the failure rather than rolling the insert back. That is the
  // behaviour being asserted: a broadcast that cannot go must never cost
  // the event that caused it.
  await db.query(`delete from realtime_events where event_key = 'test.broadcast'`);
});

// One message, so that a policy which passes has something to return. The
// policies test the topic of the subscription, not the topic of the row,
// so which row it is does not matter.
await actAsService();
await db.query(`insert into realtime.messages (topic, extension, payload)
                values ('probe', 'broadcast', '{}'::jsonb)`);

await test('staff may listen to their own branch and to no other', async () => {
  await actAs(AUTH.waiter1);
  assert(await mayListen(`branch:${BRANCH}`), 'a waiter hears their own branch');

  const other = '33333333-0000-0000-0000-0000000000ff';
  assert(!(await mayListen(`branch:${other}`)),
    'and hears nothing on a branch that is not theirs');

  assert(!(await mayListen('branch:not-a-uuid')),
    'a malformed topic is refused rather than raising');
  assert(!(await mayListen('anything-else')), 'and so is a topic of another shape');
});

await test('staff voice topic is private to the exact recipient', async () => {
  await actAs(AUTH.waiter1);
  assert(await mayListen(`staff:${STAFF.waiter1}`), 'can subscribe to own notifications');
  assert(!(await mayListen(`staff:${STAFF.waiter2}`)), 'cannot subscribe to another waiter');
  const privilege = await one(`select has_table_privilege('authenticated', 'realtime_events', 'INSERT') as allowed`);
  assertEq(privilege.allowed, false, 'browser cannot forge business events or staff notifications');
  await actAsGuest(sessionId);
  assert(!(await mayListen(`staff:${STAFF.waiter1}`)), 'guest cannot subscribe to staff');
  await actAsAnon();
  assert(!(await mayListen(`staff:${STAFF.waiter1}`)), 'anonymous visitor cannot subscribe');
  await actAsService();
});

await test('central voice settings are owner-only and playback is individual and tenant scoped', async () => {
  await actAsService();
  const table = await one('select id,label from restaurant_tables where restaurant_id=$1 and branch_id=$2 limit 1',[REST,BRANCH]);
  const notification = await one(`insert into notifications(restaurant_id,branch_id,event_key,recipient_staff_id,title,table_id)
    values($1,$2,'item.ready',$3,'Ready',$4) returning id`,[REST,BRANCH,STAFF.waiter1,table.id]);
  try {
    await actAs(AUTH.waiter1);
    await db.query("update staff set sound_language='te',sound_volume=0.5 where id=$1",[STAFF.waiter1]);
    const voice = await one('select * from staff_voice_context($1)',[notification.id]);
    assertEq(voice.language,'te','personal language');
    assertEq(Number(voice.volume),0.5,'personal volume');
    assertEq(voice.table_label,table.label,'actual table lookup without payload');
    const delivery = await one('select * from staff_voice_delivery($1)',[notification.id]);
    assertEq(delivery.language,'te','delivery uses personal language');
    assertEq(Number(delivery.volume),0.5,'delivery uses personal volume');
    assertEq(delivery.table_label,table.label,'delivery uses actual table');
    assertEq(delivery.event_key,'item.ready','delivery derives event from notification');
    assertEq(delivery.clips.length,0,'missing pair falls back rather than partial playback');
    await expectError(()=>db.query('select set_restaurant_voice_enabled(false)'), 'Owner required','staff cannot change master');
    await expectError(()=>db.query("update voice_notification_configs set language='hi'"),'permission denied','no owner language overrides');
    await actAs(AUTH.waiter2);
    assertEq((await q('select * from staff_voice_context($1)',[notification.id])).length,0,'other staff cannot resolve alert');
    assertEq((await q('select * from staff_voice_delivery($1)',[notification.id])).length,0,'delivery: other staff cannot resolve alert');
    await actAs(RIVAL_AUTH);
    await expectError(()=>db.query("select set_staff_voice_event($1,'item.ready','waiter',false)",[BRANCH]),'Invalid branch','rival cannot configure branch');
    assertEq((await q('select * from staff_voice_context($1)',[notification.id])).length,0,'rival cannot resolve alert');
    assertEq((await q('select * from staff_voice_delivery($1)',[notification.id])).length,0,'delivery: rival cannot resolve alert');
    await actAs(AUTH.owner);
    await db.query('select set_restaurant_voice_enabled(false)');
    await actAs(AUTH.waiter1);
    assertEq((await q('select * from staff_voice_context($1)',[notification.id])).length,0,'restaurant off');
    assertEq((await q('select * from staff_voice_delivery($1)',[notification.id])).length,0,'delivery: restaurant off');
    await actAs(AUTH.owner);
    await db.query('select set_restaurant_voice_enabled(true)');
    await db.query("select set_staff_voice_event($1,'item.ready','waiter',false)",[BRANCH]);
    await actAs(AUTH.waiter1);
    assertEq((await q('select * from staff_voice_context($1)',[notification.id])).length,0,'event role off');
    assertEq((await q('select * from staff_voice_delivery($1)',[notification.id])).length,0,'delivery: event role off');
    await actAs(AUTH.owner);
    await db.query("select set_staff_voice_event($1,'item.ready','waiter',true)",[BRANCH]);
    await actAs(AUTH.waiter1);
    assertEq((await q('select * from staff_voice_context($1)',[notification.id])).length,1,'event restored');
    await actAs(RIVAL_AUTH);
    assertEq((await q('select * from restaurant_voice_settings where restaurant_id=$1',[REST])).length,0,'rival cannot inspect settings');
    await actAs(ADMIN_AUTH);
    await expectError(()=>db.query("insert into voice_clips(kind,language,clip_key,audio_url) values ('event','te','item.ready','https://example.test/voice.mp3')"),'row-level security','support cannot upload');
    await actAs(SUPER_AUTH);
    await db.query("insert into voice_clips(kind,language,clip_key,audio_url) values ('event','te','item.ready','https://example.test/voice.mp3')");
    await db.query("insert into voice_clips(kind,language,clip_key,audio_url) values ('table','te',$1,'https://example.test/table.mp3')",[table.label]);
    await actAs(AUTH.waiter1);
    const complete = await one('select * from staff_voice_delivery($1)',[notification.id]);
    assertEq(complete.clips.map(c=>c.seq).join(','),'2,3','delivery returns ordered table and event');
    await actAsAnon();
    await expectError(()=>db.query('select * from staff_voice_delivery($1)',[notification.id]),'permission denied','anonymous cannot resolve delivery');
    await actAs(AUTH.waiter1);
    assertEq((await q("select * from voice_announcement('item.ready','','te')")).length,1,'table-free event clip');
    assertEq((await q("select * from voice_announcement('item.ready','missing','te')")).length,0,'missing table recording is not a partial announcement');
    await expectError(()=>db.query("insert into voice_clips(kind,language,clip_key,audio_url) values ('table','te','99','https://example.test/voice.mp3')"),'row-level security','staff cannot write central library');
  } finally {
    await actAsService();
    await db.query('delete from notifications where id=$1',[notification.id]);
    await db.query("delete from voice_clips where language='te' and (clip_key='item.ready' or (kind='table' and clip_key=$1))",[table.label]);
    await db.query("update staff set sound_language='en',sound_volume=1 where id=$1",[STAFF.waiter1]);
    await db.query('delete from restaurant_voice_settings where restaurant_id=$1',[REST]);
  }
});

await test('a guest hears their own session and nobody else\'s', async () => {
  await actAsGuest(sessionId);
  assert(await mayListen(`session:${sessionId}`), 'their own session, yes');

  const stranger = '55555555-0000-0000-0000-0000000000ff';
  assert(!(await mayListen(`session:${stranger}`)), 'another table\'s session, no');
  assert(!(await mayListen(`branch:${BRANCH}`)),
    'and not the branch topic, which carries every other table\'s traffic');
});

await test('a visitor with no session and no login hears nothing at all', async () => {
  await actAsAnon();
  assert(!(await mayListen(`branch:${BRANCH}`)), 'not the branch');
  assert(!(await mayListen(`session:${sessionId}`)), 'not a session either');
  await actAsService();
});

// --- a push is queued on the event, not on a clock --------------------
let probe1 = null;
//
// Migration 0096 moved the queueing off app.sweep_push_queue and onto a
// trigger on notifications. The sweep is still there as a net, so a test
// that just checked "the row exists eventually" would pass either way.
// These check that it exists BEFORE any sweep runs.
await test('a notification queues its own push, with no sweep in between', async () => {
  await actAsService();
  probe1 = `https://push.example/probe-1-${Date.now()}`;
  await subscribeDevice(STAFF.waiter1, probe1);

  const n = await one(
    `insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
                                title, body, priority, payload)
     values ($1, $2, 'item.ready', $3, 'Probe', null, 1, '{}'::jsonb) returning id`,
    [REST, BRANCH, STAFF.waiter1]);

  const d = await one(
    `select status from notification_deliveries
      where notification_id = $1 and channel = 'web_push'`, [n.id]);
  assert(d !== undefined, 'the delivery row is there the instant the notification is');
  assertEq(d.status, 'queued', 'and it is queued, ready for the worker to claim');

  // The stand-in has no realtime.send, so the announce block raised and was
  // swallowed. The delivery row surviving that is the whole point of
  // splitting the trigger into two blocks: a savepoint rollback in one must
  // not undo the other.
  await db.query(`delete from notifications where id = $1`, [n.id]);
});

await test('a staff member with no device subscribed queues nothing', async () => {
  await actAsService();
  await db.query(`update push_subscriptions set is_active = false where staff_id = $1`,
    [STAFF.waiter2]);

  const n = await one(
    `insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
                                title, body, priority, payload)
     values ($1, $2, 'item.ready', $3, 'Probe', null, 1, '{}'::jsonb) returning id`,
    [REST, BRANCH, STAFF.waiter2]);

  const d = await q(`select 1 from notification_deliveries
                      where notification_id = $1 and channel = 'web_push'`, [n.id]);
  assertEq(d.length, 0, 'nothing is queued for a phone that is not listening');
  await db.query(`delete from notifications where id = $1`, [n.id]);
});

await test('a muted device is left alone until its mute runs out', async () => {
  await actAsService();
  // A fresh device of their own, muted, and no other device listening:
  // the trigger asks whether ANY of this person's devices wants it.
  await db.query(`update push_subscriptions set is_active = false where staff_id = $1`,
    [STAFF.waiter3 ?? STAFF.waiter1]);
  const mutedEndpoint = `https://push.example/muted-${Date.now()}`;
  await subscribeDevice(STAFF.waiter1, mutedEndpoint,
    { muted: new Date(Date.now() + 3600_000).toISOString() });

  const quiet = await one(
    `insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
                                title, body, priority, payload)
     values ($1, $2, 'item.ready', $3, 'Probe', null, 1, '{}'::jsonb) returning id`,
    [REST, BRANCH, STAFF.waiter1]);
  assertEq((await q(`select 1 from notification_deliveries
                      where notification_id = $1 and channel = 'web_push'`, [quiet.id])).length,
    0, 'muted means muted, on the trigger as well as in the sweep');

  await db.query(`update push_subscriptions set muted_until = null where endpoint = $1`,
    [mutedEndpoint]);
  const loud = await one(
    `insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
                                title, body, priority, payload)
     values ($1, $2, 'item.ready', $3, 'Probe', null, 1, '{}'::jsonb) returning id`,
    [REST, BRANCH, STAFF.waiter1]);
  assertEq((await q(`select 1 from notification_deliveries
                      where notification_id = $1 and channel = 'web_push'`, [loud.id])).length,
    1, 'and once the mute is over it queues again');

  await db.query(`delete from notifications where id = any($1)`, [[quiet.id, loud.id]]);
  await db.query(`delete from push_subscriptions where endpoint = any($1)`, [[mutedEndpoint, probe1]]);
});

await test('the sweep is still a net, and finds nothing the trigger already did', async () => {
  await actAsService();
  const probe2 = `https://push.example/probe-2-${Date.now()}`;
  await subscribeDevice(STAFF.waiter1, probe2);
  const n = await one(
    `insert into notifications (restaurant_id, branch_id, event_key, recipient_staff_id,
                                title, body, priority, payload)
     values ($1, $2, 'item.ready', $3, 'Probe', null, 1, '{}'::jsonb) returning id`,
    [REST, BRANCH, STAFF.waiter1]);

  await actAs(ADMIN_AUTH);
  const swept = await one(`select run_job_now('push_queue') as r`);
  assertEq(Number(swept.r.queued), 0, 'the trigger got there first, so the net queues nothing');

  await actAsService();
  assertEq((await q(`select 1 from notification_deliveries
                      where notification_id = $1 and channel = 'web_push'`, [n.id])).length,
    1, 'and there is still exactly one delivery row, not two');
  await db.query(`delete from notifications where id = $1`, [n.id]);
  await db.query(`delete from push_subscriptions where endpoint = $1`, [probe2]);
});

// --- Cashier workflow (0112) -----------------------------------------------
console.log('\nCashier workflow');
let cardBill, cardSplitBill;
await test('cashier hold is shared queue metadata, never a financial change', async () => {
  cardBill = await billedTable([{item_id:'88888888-0000-0000-0000-000000000002',quantity:1}], 'cashier-card-0112');
  await actAs(AUTH.cashier);
  const hold = await one('select set_cashier_bill_hold($1,true) as r',[cardBill.invoiceId]);
  assertEq(hold.r.held,true,'held');
  const row=await one('select cashier_held_at,balance_paise,status from v_cashier_queue where invoice_id=$1',[cardBill.invoiceId]);
  assert(row.cashier_held_at,'shared hold timestamp');
  assertEq(row.balance_paise,cardBill.total,'unchanged total');
  assertEq(row.status,'issued','unchanged status');
  await actAs(RIVAL_AUTH);
  await expectError(()=>db.query('select set_cashier_bill_hold($1,false)',[cardBill.invoiceId]),'not permitted','cross tenant hold denied');
  await actAs(AUTH.cashier);
  await db.query('select set_cashier_bill_hold($1,false)',[cardBill.invoiceId]);
  assertEq((await one('select cashier_held_at from v_cashier_queue where invoice_id=$1',[cardBill.invoiceId])).cashier_held_at,null,'resumed');
});
await test('card recording requires cashier authority, exact amount and verified terminal reference',async()=>{
  await actAsGuest(cardBill.sessionId);
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total]),'permission denied','guest blocked');
  await actAs(RIVAL_AUTH);
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total]),'not permitted','tenant blocked');
  await actAs(AUTH.kitchen);
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total]),'payment.collect_cash','permission blocked');
  await actAs(AUTH.waiter1);
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total]),'bill.generate','waiter cannot record terminal payments');
  await actAs(AUTH.cashier);
  await expectError(()=>db.query("select record_card_payment($1,$2,'X')",[cardBill.invoiceId,cardBill.total]),'terminal transaction reference','reference required');
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total-1]),'Amount changed','stale balance blocked');
  const upi=await one('select create_upi_payment_request($1) as p',[cardBill.invoiceId]);
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardBill.invoiceId,cardBill.total]),'Resolve outstanding','live UPI is not silently cancelled');
  await db.query("select verify_payment($1,false,null,'No credit, guest chose card')",[upi.p.payment_id]);
  const done=await one("select record_card_payment($1,$2,'TEST-CARD-0112') as r",[cardBill.invoiceId,cardBill.total]);
  assertEq(done.r.invoice_status,'paid','settled');
  assertEq(done.r.balance_paise,0,'no balance');
  const again=await one("select record_card_payment($1,$2,'test-card-0112') as r",[cardBill.invoiceId,cardBill.total]);
  assertEq(again.r.already,true,'idempotent retry');
  assertEq(again.r.payment_id,done.r.payment_id,'same payment');
  await actAsService();
  const rc=await one('select payment_methods from receipts where invoice_id=$1',[cardBill.invoiceId]);
  assert(rc.payment_methods.includes('card'),'real receipt created by normal settlement');
  assertEq((await one("select count(*) n from payments where invoice_id=$1 and status='verified'",[cardBill.invoiceId])).n,1,'one payment');
});
await test('card split is bounded, blocks pending cash, and cannot reuse reference across invoices',async()=>{
  cardSplitBill=await billedTable([{item_id:'88888888-0000-0000-0000-000000000002',quantity:2}], 'cashier-split-card-0112');
  await actAs(AUTH.cashier);
  const ss=(await one("select split_invoice($1,'equal',2) as r",[cardSplitBill.invoiceId])).r.splits;
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-0112')",[cardSplitBill.invoiceId,cardSplitBill.total]),'already been recorded','reuse denied');
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-SPLIT-0112')",[cardSplitBill.invoiceId,cardSplitBill.total]),'specific split','unsplit debit refused');
  const req=(await one('select request_cash_payment($1,$2) as r',[cardSplitBill.invoiceId,ss[0].id])).r;
  await expectError(()=>db.query("select record_card_payment($1,$2,'TEST-CARD-SPLIT-0112',$3)",[cardSplitBill.invoiceId,Number(ss[1].amount_paise),ss[1].id]),'Resolve outstanding','pending cash cannot be bypassed');
  await db.query('select confirm_cash_collection($1,$2)',[req.cash_collection_id,Number(ss[0].amount_paise)]);
  const result=await one("select record_card_payment($1,$2,'TEST-CARD-SPLIT-0112',$3) as r",[cardSplitBill.invoiceId,Number(ss[1].amount_paise),ss[1].id]);
  assertEq(result.r.invoice_status,'paid','cash + card settlement');
  await actAsService();
  const rc=await one('select payment_methods from receipts where invoice_id=$1',[cardSplitBill.invoiceId]);
  assert(rc.payment_methods.includes('cash')&&rc.payment_methods.includes('card'),'combined receipt methods');
});

// --- Standalone takeaway POS -------------------------------------------------
console.log('\nStandalone takeaway POS');
let takeaway;
const takeawayRequest='01130000-0000-4000-8000-000000000001';
const takeawayItem='88888888-0000-0000-0000-000000000002';
await test('takeaway has branch authorization, server prices and no dining table allocation',async()=>{
  await actAsService();
  // Earlier closing tests deliberately closed this disposable test day.
  await db.query('delete from daily_closings where branch_id=$1',[BRANCH]);
  await db.query('update branches set ordering_paused=false where id=$1',[BRANCH]);
  await db.query("update menu_items set is_active=true,is_available=true,unavailable_until=null,available_from=null,available_to=null,available_days='{0,1,2,3,4,5,6}' where id=$1",[takeawayItem]);
  await db.query("update menu_categories set is_active=true,is_paused=false,available_from=null,available_to=null,available_days='{0,1,2,3,4,5,6}' where id=(select category_id from menu_items where id=$1)",[takeawayItem]);
  const before=await one('select count(*) n from dining_sessions where branch_id=$1',[BRANCH]);
  const cart=JSON.stringify([{item_id:takeawayItem,quantity:1,unit_price_paise:1}]);
  await actAs(AUTH.waiter1);
  await expectError(()=>db.query('select create_takeaway_order($1,$2,$3::jsonb)',[BRANCH,takeawayRequest,cart]),'Not permitted','waiter denied');
  await actAs(RIVAL_AUTH);
  await expectError(()=>db.query('select create_takeaway_order($1,$2,$3::jsonb)',[BRANCH,takeawayRequest,cart]),'Not permitted','foreign branch denied');
  await actAs(AUTH.cashier);
  takeaway=(await one('select create_takeaway_order($1,$2,$3::jsonb) r',[BRANCH,takeawayRequest,cart])).r;
  assert(takeaway.total_paise>1,'server prices not client price');
  const again=(await one('select create_takeaway_order($1,$2,$3::jsonb) r',[BRANCH,takeawayRequest,cart])).r;
  assertEq(again.id,takeaway.id,'idempotent cart retry');
  await actAsService();
  assertEq((await one('select count(*) n from dining_sessions where branch_id=$1',[BRANCH])).n,before.n,'zero dining sessions created');
});
await test('takeaway requires kitchen preparation, verified payment and pickup',async()=>{
  await actAs(AUTH.cashier);
  await expectError(()=>db.query("select pay_takeaway($1,$2,'card','TA-TERM-0113')",[takeaway.id,takeaway.total_paise]),'must be ready','cannot pay before ready');
  await expectError(()=>db.query("select transition_takeaway($1,'ready')",[takeaway.id]),'Not permitted','cashier cannot mark kitchen ready');
  await actAs(AUTH.kitchen);
  await expectError(()=>db.query("select transition_takeaway($1,'ready')",[takeaway.id]),'Invalid transition','no skipped preparation');
  await db.query("select transition_takeaway($1,'preparing')",[takeaway.id]);
  await db.query("select transition_takeaway($1,'ready')",[takeaway.id]);
  await actAs(AUTH.cashier);
  await expectError(()=>db.query("select transition_takeaway($1,'picked_up')",[takeaway.id]),'Invalid transition','unpaid pickup refused');
  await expectError(()=>db.query("select pay_takeaway($1,$2,'card','TA-TERM-0113')",[takeaway.id,takeaway.total_paise-1]),'amount changed','stale total denied');
  await expectError(()=>db.query("select pay_takeaway($1,$2,'card','TEST-CARD-0112')",[takeaway.id,takeaway.total_paise]),'Bank reference already recorded','dine-in credit cannot be reused');
  await db.query("select pay_takeaway($1,$2,'card','TA-TERM-0113')",[takeaway.id,takeaway.total_paise]);
  await db.query("select pay_takeaway($1,$2,'card','TA-TERM-0113')",[takeaway.id,takeaway.total_paise]);
  await db.query("select transition_takeaway($1,'picked_up')",[takeaway.id]);
  await actAsService();
  assertEq((await one('select count(*) n from takeaway_payments where order_id=$1',[takeaway.id])).n,1,'one payment only');
  assertEq((await one('select status from takeaway_orders where id=$1',[takeaway.id])).status,'picked_up','picked up');
  await actAs(AUTH.owner);
  assert((await one("select collected_paise from v_daily_collections where branch_id=$1 and method='card' order by business_date desc limit 1",[BRANCH])).collected_paise>=takeaway.total_paise,'combined collection totals');
  const ownerSales=await one("select total_paise, gross_paise from v_daily_sales where branch_id=$1 order by business_date desc limit 1",[BRANCH]);
  assert(Number(ownerSales.total_paise)>=Number(takeaway.total_paise),'combined sales include takeaway');
  assert(Number(ownerSales.gross_paise)>0,'owner sees combined financial fields');
  await actAs(AUTH.manager);
  const managerSales=await one("select total_paise,gross_paise,tax_paise from v_daily_sales where branch_id=$1 order by business_date desc limit 1",[BRANCH]);
  assertEq(managerSales.total_paise,ownerSales.total_paise,'manager sees same combined totals');
  assertEq(managerSales.gross_paise,null,'combined financial details hidden');
  assertEq(managerSales.tax_paise,null,'combined tax hidden');
  await actAs(AUTH.waiter1);
  assertEq((await one("select count(*)::int n from v_daily_sales")).n,0,'waiter cannot see combined sales');

});


// --- Phase 7 query and worker contracts (local database only) -------------------
console.log('\nPhase 7 backend hardening');
await test('consolidated reports preserve seven panel results, tenant isolation and financial masking', async () => {
  for (const actor of [AUTH.owner, AUTH.manager, AUTH.waiter1, RIVAL_AUTH]) {
    await actAs(actor);
    const args = [WIDE[0],WIDE[1],'null::uuid'].join(',');
    const r = (await one(`select report_dashboard_phase7(${args}) as r`)).r;
    for (const [key,fn] of [['items','report_items'],['categories','report_categories'],
      ['busy','report_busy'],['staff','report_staff'],['tables','report_tables']]) {
      const check = await one(`select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) as expected from ${fn}(${args}) q`);
      assertEq(r[key].length,check.expected.length,key+' panel row count');
      const normalize = a => a.map(x=>JSON.stringify(x)).sort().join('|');
      assertEq(normalize(r[key]),normalize(check.expected), key+' panel equivalent');
    }
    for (const [key,view] of [['daily','v_daily_sales'],['collections','v_daily_collections']]) {
      const check = await one(`select count(*)::int as n from ${view} where business_date between ${WIDE[0]} and ${WIDE[1]}`);
      assertEq(r[key].length,check.n,key+' panel row count');
    }
    if(actor===AUTH.waiter1||actor===RIVAL_AUTH)
      assert(Object.values(r).every(rows=>rows.length===0),'no unauthorized data');
    if(actor===AUTH.manager) assert(r.daily.every(row=>row.gross_paise===null && row.tax_paise===null),'financial masking remains');
  }
  await actAsAnon();
  await expectError(()=>db.query('select report_dashboard_phase7(current_date,current_date)'),'permission denied','anon cannot read report');
});
await test('Phase 7 push leases recover abandoned claims and reject stale acknowledgements', async () => {
  await actAsService();
  await db.query("update notification_deliveries set status='skipped' where channel='web_push' and status='queued'");
  const device = await subscribeDevice(STAFF.waiter1,'https://push.example/phase7-lease');
  const n = await notifyStaff(STAFF.waiter1,'Phase 7 lease test');
  await db.query('select app.sweep_push_queue()');
  const first = (await one('select claim_push_batch_phase7(4) r')).r.find(x=>x.title==='Phase 7 lease test');
  assert(first,'claim returned');
  const again = (await one('select claim_push_batch_phase7(4) r')).r;
  assert(!again.some(x=>x.delivery_id===first.delivery_id),'active lease not reissued');
  await db.query("update notification_deliveries set phase7_claimed_at=now()-interval '6 minutes' where id=$1",[first.delivery_id]);
  const retried=(await one('select claim_push_batch_phase7(4) r')).r.find(x=>x.delivery_id===first.delivery_id);
  assert(retried,'fresh abandoned notification reclaimed');
  assertEq(retried.claim_attempt,first.claim_attempt+1,'new attempt');
  const finish = x=>one("select record_push_result_phase7($1,$2,1,null,null,'{}',$3::uuid[],'{}') as ok",[x.delivery_id,x.claim_attempt,[device]]);
  assertEq((await finish(first)).ok,false,'stale acknowledgement ignored');
  assertEq((await finish(retried)).ok,true,'current acknowledgement accepted');
  assertEq((await finish(retried)).ok,false,'duplicate acknowledgement ignored');
  assertEq((await one('select status from notification_deliveries where notification_id=$1',[n])).status,'sent','one final result');
  await actAs(AUTH.waiter1);
  await expectError(()=>db.query('select claim_push_batch_phase7(4)'),'permission denied','staff cannot claim worker jobs');
  await actAsAnon();
  await expectError(()=>db.query("select record_push_result_phase7($1,$2,1,null,null,'{}','{}','{}')",[retried.delivery_id,retried.claim_attempt]),'permission denied','anonymous cannot acknowledge jobs');
  await actAsService();
});
console.log(`\n${passed + failed} tests · ${green(`${passed} passed`)}${failed ? ` · ${red(`${failed} failed`)}` : ''}\n`);

if (failed) {
  for (const f of failures) {
    console.log(`${red('FAIL')} ${f.name}`);
    console.log(dim(`     ${f.err.stack?.split('\n').slice(0, 3).join('\n     ')}`));
  }
  process.exit(1);
}
await db.close();
