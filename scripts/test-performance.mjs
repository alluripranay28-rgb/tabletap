import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRefreshQueue } from '../apps/web/src/lib/refresh-queue.ts';
import { replayPages } from '../apps/web/src/lib/replay-pages.ts';

test('500 simultaneous refresh signals produce one read', async () => {
  let calls = 0;
  const refresh = createRefreshQueue(async () => { calls++; }, 0);
  await Promise.all(Array.from({ length: 500 }, () => refresh()));
  assert.equal(calls, 1);
});

test('events during a request cause one trailing read, with no overlap', async () => {
  let calls = 0, active = 0, peak = 0;
  let release, started;
  const begin = new Promise((r) => { started = r; });
  const gate = new Promise((r) => { release = r; });
  const refresh = createRefreshQueue(async () => {
    calls++;
    active++;
    peak = Math.max(peak, active);
    if (calls === 1) { started(); await gate; }
    active--;
  }, 0);
  const first = refresh();
  await begin;
  const burst = Array.from({ length: 500 }, () => refresh());
  release();
  await Promise.all([first, ...burst]);
  assert.equal(calls, 2);
  assert.equal(peak, 1);
});

test('replay handles 1,201 rows across 3 pages without skipping a checkpoint', async () => {
  const rows = Array.from({ length: 1201 }, (_, i) => ({ id: i + 1 }));
  const cursor = { current: 0 }, delivered = [], queries = [];
  await replayPages(cursor, async (after) => {
    queries.push(after);
    return rows.filter((r) => r.id > after).slice(0, 500);
  }, (r) => delivered.push(r.id), () => false);
  assert.deepEqual(queries, [0, 500, 1000]);
  assert.deepEqual(delivered, rows.map((r) => r.id));
  assert.equal(cursor.current, 1201);
});

test('failed page and cancellation do not advance the checkpoint', async () => {
  const cursor = { current: 0 }, delivered = [];
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
  await replayPages(cursor, async (after) => after ? null : rows.slice(0, 2),
    (r) => delivered.push(r.id), () => false, 2);
  assert.equal(cursor.current, 2);
  await replayPages(cursor, async () => [rows[2]], (r) => delivered.push(r.id), () => true, 2);
  assert.equal(cursor.current, 2);
  await replayPages(cursor, async () => [rows[2]], (r) => delivered.push(r.id), () => false, 2);
  assert.deepEqual(delivered, [1, 2, 3]);
});

import { createVersionedCache } from '../apps/web/src/lib/versioned-cache.ts';

test('menu cache deduplicates same version and separates restaurants and revisions', async () => {
  let calls = 0;
  const cache = createVersionedCache(128, 1000);
  const loader = async () => ++calls;
  assert.deepEqual(await Promise.all([cache('A', '1', loader), cache('A', '1', loader)]), [1, 1]);
  assert.equal(await cache('B', '1', loader), 2);
  assert.equal(await cache('A', '2', loader), 3);
  assert.equal(await cache('A', '2', loader), 3);
});

test('failed menu reads are never cached', async () => {
  const cache = createVersionedCache();
  await assert.rejects(cache('A', '1', async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await cache('A', '1', async () => 'fresh'), 'fresh');
});

import { createGuestTokenLease, GuestRenewalDenied } from '../apps/web/src/lib/guest-token-lease.ts';

test('500 concurrent requests share one guest renewal, preserving the session', async () => {
  let time = 0, calls = 0;
  const lease = createGuestTokenLease({session_id:'A',access_token:'old',expires_at:3600}, async (id) => {
    calls++;
    assert.equal(id,'A');
    return {session_id:id,access_token:'new',expires_at:7200};
  }, () => time, () => 0);
  assert.equal(await lease.getToken(),'old');
  assert.equal(calls,0);
  time = 3_450_000;
  assert.deepEqual(await Promise.all(Array.from({length:500}, () => lease.getToken())), Array(500).fill('new'));
  assert.equal(calls,1);
});

test('transient renewal failure backs off, uses valid JWT, and retries after expiry', async () => {
  let time = 3_500_000, calls = 0;
  const lease = createGuestTokenLease({session_id:'A',access_token:'old',expires_at:3600}, async () => {
    if (++calls === 1) throw new Error('offline');
    return {session_id:'A',access_token:'new',expires_at:7200};
  }, () => time, () => 0);
  assert.equal(await lease.getToken(),'old');
  assert.equal(await lease.getToken(),'old');
  assert.equal(calls,1);
  time = 3_601_000;
  assert.equal(await lease.getToken(),'new');
  assert.equal(calls,2);
});

test('denied or mismatched renewal never silently rescans or crosses sessions', async () => {
  let time = 3_500_000, calls = 0;
  const lease = createGuestTokenLease({session_id:'A',access_token:'old',expires_at:3600}, async () => {
    calls++;
    throw new GuestRenewalDenied('revoked');
  }, () => time, () => 0);
  assert.equal(await lease.getToken(),'old');
  assert.equal(lease.isDenied(),true);
  time = 3_601_000;
  await assert.rejects(lease.getToken(),/renewal/);
  assert.equal(calls,1);
  const wrong = createGuestTokenLease({session_id:'A',access_token:'old',expires_at:3600},
    async () => ({session_id:'B',access_token:'wrong',expires_at:7200}), () => time, () => 0);
  await assert.rejects(wrong.getToken(),GuestRenewalDenied);
});

test('bounded replay yields after four pages and resumes without skipping rows', async () => {
  const rows = Array.from({length:2201}, (_,i) => ({id:i+1}));
  const cursor = {current:0}, received = [];
  const load = async (after) => rows.filter(r => r.id>after).slice(0,500);
  assert.equal(await replayPages(cursor,load,r=>received.push(r.id),()=>false,500,4),'more');
  assert.equal(cursor.current,2000);
  assert.equal(await replayPages(cursor,load,r=>received.push(r.id),()=>false,500,4),'complete');
  assert.deepEqual(received,rows.map(r=>r.id));
});

import { createQrMenuReader } from '../apps/web/src/lib/qr-menu-reader.ts';

test('QR menu cold scan needs two calls, warm scan one; metadata is never shared', async () => {
  const read = createQrMenuReader();
  const calls = [];
  const fetch = async (code, includeMenu) => {
    calls.push([code, includeMenu]);
    return {restaurant:{id:'A'},table:{label:code},menu_version:'1',menu:includeMenu?{items:['dish']}:null};
  };
  assert.equal((await read('T1',fetch)).table.label,'T1');
  assert.deepEqual(calls,[['T1',false],['T1',true]]);
  assert.equal((await read('T2',fetch)).table.label,'T2');
  assert.deepEqual(calls,[['T1',false],['T1',true],['T2',false]]);
});

test('500 cold QR scans share one full menu load and retain their own table context', async () => {
  const read = createQrMenuReader();
  let contexts=0, menus=0;
  const fetch=async(code,full)=>{
    full?menus++:contexts++;
    return {restaurant:{id:'A'},table:{label:code},menu_version:'1',menu:full?{items:['dish']}:null};
  };
  const results=await Promise.all(Array.from({length:500},(_,i)=>read(String(i),fetch)));
  assert.equal(contexts,500);
  assert.equal(menus,1);
  results.forEach((r,i)=>assert.equal(r.table.label,String(i)));
});

test('QR version changes invalidate and invalid codes never receive cached menu', async () => {
  const read = createQrMenuReader();
  let version='1', menus=0, valid=true;
  const fetch=async(code,full)=>{
    if(!valid)return null;
    if(full)menus++;
    return {restaurant:{id:'A'},table:{label:code},menu_version:version,menu:full?{items:[version]}:null};
  };
  assert.deepEqual((await read('T1',fetch)).menu.items,['1']);
  version='2';
  assert.deepEqual((await read('T1',fetch)).menu.items,['2']);
  valid=false;
  assert.equal(await read('T1',fetch),null);
  assert.equal(menus,2);
});

test('concurrent revision mismatch falls back per QR without cross-table or tenant leakage', async () => {
  const read = createQrMenuReader();
  const fetch=async(code,full)=> {
    // Initial context resolves A; menu load after change resolves a new
    // version (or tenant). Each caller must independently reload its own QR.
    const restaurant=full && code==='T1'?'B':'A';
    return {restaurant:{id:restaurant},table:{label:code},menu_version:full?'2':'1',menu:full?{items:[restaurant]}:null};
  };
  const [a,b]=await Promise.all([read('T1',fetch),read('T2',fetch)]);
  assert.deepEqual([a.table.label,a.restaurant.id,a.menu.items],['T1','B',['B']]);
  assert.deepEqual([b.table.label,b.restaurant.id,b.menu.items],['T2','A',['A']]);
});

test('failed full load is not cached and fallback remains scoped to the caller', async () => {
  const read=createQrMenuReader();
  let fullCount=0;
  const fetch=async(code,full)=>{
    if(full && ++fullCount===1)throw new Error('temporary');
    return {restaurant:{id:'A'},table:{label:code},menu_version:'1',menu:full?{items:['fresh']}:null};
  };
  assert.deepEqual((await read('T1',fetch)).menu.items,['fresh']);
  assert.deepEqual((await read('T2',fetch)).menu.items,['fresh']);
  assert.equal(fullCount,3);
});

test('menu cache retains the most recently accessed restaurants and one revision per restaurant', async () => {
  const cache=createVersionedCache(2,1000);
  let calls=0;
  const load=async()=>++calls;
  await cache('A','1',load);
  await cache('B','1',load);
  await cache('A','2',load);
  assert.equal(await cache('B','1',load),2);
  await cache('C','1',load);
  assert.equal(await cache('B','1',load),2);
  assert.equal(await cache('A','2',load),5);
});

import { trackingStage, estimatedReadyMs, serverClockAnchor, remainingSeconds, countdownText } from '../apps/web/src/lib/order-tracking.ts';

test('tracking stages follow actual items, including partial readiness and cancellations', () => {
  const stage = (...statuses) => trackingStage({status:'preparing',order_items:statuses.map(status=>({status}))});
  assert.equal(stage('pending','pending'),'received');
  assert.equal(stage('accepted','pending'),'accepted');
  assert.equal(stage('preparing','pending'),'preparing');
  assert.equal(stage('ready','preparing'),'preparing');
  assert.equal(stage('ready','served','cancelled'),'ready');
  assert.equal(stage('served','cancelled'),'served');
  assert.equal(stage('cancelled'),'cancelled');
});

test('countdown uses server timestamps, persists across reload and reaches zero without marking ready', () => {
  const placed='2026-12-26T06:00:00Z';
  const eta=estimatedReadyMs({placed_at:placed,promised_minutes:15});
  assert.equal(eta,Date.parse('2026-12-26T06:15:00Z'));
  const a=serverClockAnchor('2026-12-26T06:00:00Z',0,200);
  assert.equal(countdownText(remainingSeconds(eta,a,200)),'15:00');
  assert.equal(countdownText(remainingSeconds(eta,a,1200)),'14:59');
  const reloaded=serverClockAnchor('2026-12-26T06:10:00Z',400,400);
  assert.equal(countdownText(remainingSeconds(eta,reloaded,400)),'05:00');
  assert.equal(remainingSeconds(eta,reloaded,600400),0);
  assert.equal(trackingStage({status:'preparing',order_items:[{status:'preparing'}]}),'preparing');
});

test('independent order estimates, staff override and missing ETA', () => {
  const a=estimatedReadyMs({placed_at:'2026-12-26T06:00:00Z',promised_minutes:15});
  const b=estimatedReadyMs({placed_at:'2026-12-26T06:02:00Z',promised_minutes:20});
  const changed=estimatedReadyMs({placed_at:'2026-12-26T06:00:00Z',promised_minutes:15,estimated_ready_at:'2026-12-26T06:30:00Z'});
  const anchor=serverClockAnchor('2026-12-26T06:10:00Z',0,0);
  assert.deepEqual([a,b,changed].map(x=>countdownText(remainingSeconds(x,anchor,0))),['05:00','12:00','20:00']);
  assert.equal(estimatedReadyMs({placed_at:'2026-12-26T06:00:00Z',promised_minutes:null}),null);
});

import { websiteArtwork, websiteMediaOrigin, websiteMediaPatterns } from '../apps/web/src/lib/website-media.ts';

test('public marketing hero has its verified intrinsic dimensions and only its public storage URL is optimised', () => {
  const origin = 'https://example.supabase.co';
  const base = origin + '/storage/v1/object/public/website-media/site/';
  assert.deepEqual(websiteArtwork(base + 'screens/guest-welcome.jpg', origin),
    {width: 700, height: 1500, kind: 'hero'});
  assert.deepEqual(websiteArtwork(base + 'brand/staff-stay-with-guests.webp', origin),
    {width: 1200, height: 840, kind: 'card'});
  for (const url of [
    base + 'screens/guest-welcome.jpg?changed=1', base + 'flow/guest.gif',
    base + 'illustrations/large-parties.svg', base + 'custom.jpg',
    origin + '/storage/v1/object/public/dish-images/guest-welcome.jpg',
    base.replace('example.supabase.co', 'evil.example') + 'screens/guest-welcome.jpg',
    'http://example.supabase.co/storage/v1/object/public/website-media/site/screens/guest-welcome.jpg',
    'https://user@example.supabase.co/storage/v1/object/public/website-media/site/screens/guest-welcome.jpg',
    base + 'brand/subfolder/photo.webp', 'not a URL',
  ]) assert.equal(websiteArtwork(url, origin), null, url);
  assert.equal(websiteMediaOrigin('http://127.0.0.1:54321'), null);
  assert.equal(websiteMediaOrigin(undefined), null);
  assert.deepEqual(websiteMediaPatterns(origin).map(url => url.href), [
    base + 'screens/guest-welcome.jpg', base + 'brand/*.webp',
  ]);
  assert.deepEqual(websiteMediaPatterns(undefined), []);
});

test('voice recovery keeps healthy polling inside freshness and bounds retries', async () => {
  const { VOICE_HEALTHY_POLL_MS, VOICE_DEGRADED_POLL_MS, VOICE_MAX_ATTEMPTS, voiceRetryDelay, notificationId } =
    await import('../apps/web/src/lib/staff-voice-delivery.ts');
  assert.equal(VOICE_HEALTHY_POLL_MS, 60_000);
  assert.equal(VOICE_DEGRADED_POLL_MS, 20_000);
  assert.equal(VOICE_MAX_ATTEMPTS, 4);
  assert.deepEqual([1,2,3,4].map(voiceRetryDelay), [2000,4000,8000,10000]);
  assert.equal(notificationId({id:'00000000-0000-0000-0000-000000000001'}),'00000000-0000-0000-0000-000000000001');
  assert.equal(notificationId({id:'bad'}),null);
  assert.equal(notificationId(null),null);
});
