import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeLoginRedirect } from '../apps/web/src/lib/safe-login-redirect.ts';
import { temporaryPassword, staffResetPassword } from '../apps/web/src/lib/temporary-password.ts';
import { createSessionRateLimiter } from '../apps/web/src/lib/session-rate-limit.ts';
import { parseSessionRequest, readSessionRequest, validSessionToken } from '../apps/web/src/lib/session-request.ts';

test('staff login retains permitted local return paths and rejects external, malformed and ambiguous paths', () => {
  for (const path of ['/', '/kitchen', '/waiter/order?table=1', '/manager/layout#floor'])
    assert.equal(safeLoginRedirect(path), path);
  for (const path of [undefined, ['/', '/admin'], 'https://example.invalid/', '//example.invalid', '/\\example.invalid', '/%2fexample.invalid', '/%5cexample.invalid', '/a/..//example.invalid', 'javascript:alert(1)', '/\nfoo', '/' + 'a'.repeat(2049)])
    assert.equal(safeLoginRedirect(path), '/');
});

test('cryptographic temporary passwords retain readable three-group format', () => {
  const passwords = Array.from({ length: 500 }, temporaryPassword);
  for (const password of passwords) assert.match(password, /^[23456789abcdefghijkmnpqrstuvwxyz]{5}(?:-[23456789abcdefghijkmnpqrstuvwxyz]{5}){2}$/);
  assert.equal(new Set(passwords).size, passwords.length);
});
test('owner resets generate easy food-word passwords with four random digits', () => {
  const passwords = Array.from({ length: 500 }, staffResetPassword);
  for (const password of passwords) assert.match(password, /^[a-z]+-[1-9][0-9]{3}$/);
  assert(new Set(passwords.map(password => password.split('-')[0])).size > 50);
  assert(new Set(passwords.map(password => password.split('-')[1])).size > 100);
});
const sessionId = '12345678-1234-1234-1234-123456789ABC';
test('QR requests accept existing codes and both cookie and explicit legacy renewal formats', () => {
  assert.deepEqual(parseSessionRequest({public_code:'SG001IND'}), {kind:'scan',code:'SG001IND',guestCount:null});
  assert.deepEqual(parseSessionRequest({public_code:'SG001IND',guest_count:60}), {kind:'scan',code:'SG001IND',guestCount:60});
  assert.deepEqual(parseSessionRequest({session_id:sessionId}), {kind:'renew',sessionId:sessionId.toLowerCase(),legacyToken:null});
  assert.equal(parseSessionRequest({session_id:sessionId,session_token:'old-token_123'}).legacyToken,'old-token_123');
  assert(validSessionToken('a'.repeat(64)));
});
test('invalid and ambiguous requests fail before any privileged call', () => {
  for (const body of [null,[],{},'SG001IND',{public_code:'abc'},{public_code:'x'.repeat(33)},{public_code:'SG001IND',guest_count:0},{public_code:'SG001IND',guest_count:61},{public_code:'SG001IND',guest_count:1.5},{public_code:'SG001IND',guest_count:'4'},{public_code:'SG001IND',session_id:sessionId},{session_id:'invalid'},{session_id:sessionId,session_token:'a'.repeat(129)}])
    assert.ok('error' in parseSessionRequest(body));
});
const request = (body, headers = {}) => new Request('https://tabletap.invalid/api/session', {method:'POST',body,headers:{'content-type':'application/json',...headers}});
test('HTTP intake handles supported JSON, rejects malformed, cross-site, non-JSON and oversized bodies', async () => {
  assert.equal((await readSessionRequest(request('{"public_code":"SG001IND"}'))).kind,'scan');
  assert.equal((await readSessionRequest(request('{'))).status,400);
  assert.equal((await readSessionRequest(request('{}',{'content-type':'text/plain'}))).status,415);
  assert.equal((await readSessionRequest(request('{}',{'sec-fetch-site':'cross-site'}))).status,403);
  assert.equal((await readSessionRequest(request('x'.repeat(4097)))).status,413);
  assert.equal((await readSessionRequest(request('{}',{'content-length':'99999'}))).status,413);
});
test('per-table scan and per-session renewal limits are independent, return retry seconds and recover', () => {
  let now = 0;
  const limiter = createSessionRateLimiter(() => now);
  for(let i=0;i<60;i++) assert.equal(limiter.scan('SG001IND'),0);
  assert.equal(limiter.scan('SG001IND'),60);
  assert.equal(limiter.scan('SG002IND'),0);
  for(let i=0;i<120;i++) assert.equal(limiter.renew(sessionId),0);
  assert.equal(limiter.renew(sessionId),60);
  assert.equal(limiter.renew('other'),0);
  now=59_000;
  assert.equal(limiter.scan('SG001IND'),1);
  now=60_000;
  assert.equal(limiter.scan('SG001IND'),0);
  assert.equal(limiter.renew(sessionId),0);
});
test('global scan budget cannot be bypassed with many arbitrary codes, renew budget remains separate', () => {
  const limiter = createSessionRateLimiter(() => 0);
  for(let i=0;i<1200;i++) assert.equal(limiter.scan('code'+i),0);
  assert.equal(limiter.scan('new'),60);
  assert.equal(limiter.renew(sessionId),0);
  for(let i=0;i<3600;i++) assert.equal(limiter.incoming(),0);
  assert.equal(limiter.incoming(),60);
});
test('bounded key storage refuses new keys rather than evicting active abuse limits', () => {
  let now=0;
  const limiter = createSessionRateLimiter(() => now, 60_000, 4);
  for (const code of ['a','b','c']) assert.equal(limiter.scan(code),0);
  assert.equal(limiter.scan('d'),60);
  assert.equal(limiter.scan('a'),0);
  now=60_000;
  assert.equal(limiter.scan('d'),0);
});

import { canResetStaffPassword, staffResetDenial, readStaffResetRequest } from '../apps/web/src/lib/staff-password-reset.ts';
test('owner can reset team, manager only junior roles, nobody can reset an owner or unknown role', () => {
  for (const role of ['manager','cashier','kitchen','waiter']) assert.equal(canResetStaffPassword('owner',role),true);
  for (const role of ['cashier','kitchen','waiter']) assert.equal(canResetStaffPassword('manager',role),true);
  for (const [caller,target] of [['owner','owner'],['manager','manager'],['manager','owner'],['waiter','cashier'],['cashier','waiter'],['owner','unknown'],['unknown','waiter'],['owner','constructor']]) {
    assert.equal(canResetStaffPassword(caller,target),false);
  }
});
test('reset authorization fails closed for foreign restaurant, self, senior staff and no-login rows', () => {
  const actor={staffId:'owner-1',restaurantId:'restaurant-1',role:'owner'};
  const target={id:'waiter-1',restaurant_id:'restaurant-1',role:'waiter',auth_user_id:'auth-1',full_name:'Test waiter'};
  assert.equal(staffResetDenial(actor,target),null);
  assert.equal(staffResetDenial(actor,{...target,restaurant_id:'restaurant-2'}).status,404);
  assert.equal(staffResetDenial(actor,null).status,404);
  assert.equal(staffResetDenial(actor,{...target,id:actor.staffId}).status,400);
  assert.equal(staffResetDenial(actor,{...target,role:'owner'}).status,403);
  assert.equal(staffResetDenial({...actor,role:'manager'},{...target,role:'manager'}).status,403);
  assert.equal(staffResetDenial(actor,{...target,auth_user_id:null}).status,400);
});
test('reset endpoint intake accepts only bounded same-origin JSON containing a UUID', async () => {
  const body=JSON.stringify({staffId:sessionId});
  assert.deepEqual(await readStaffResetRequest(request(body,{'sec-fetch-site':'same-origin'})),{staffId:sessionId.toLowerCase()});
  for (const bad of ['null','{}','[]','{','{"staffId":"bad"}',JSON.stringify({staffId:sessionId,role:'owner'}),JSON.stringify({staffId:sessionId,password:'not-accepted'}),JSON.stringify({staffId:sessionId,restaurantId:'other'})])
    assert.equal((await readStaffResetRequest(request(bad))).status,400);
  assert.equal((await readStaffResetRequest(request(body,{'sec-fetch-site':'cross-site'}))).status,403);
  assert.equal((await readStaffResetRequest(request(body,{'sec-fetch-site':'same-site'}))).status,403);
  assert.equal((await readStaffResetRequest(request(body,{'content-type':'text/plain'}))).status,415);
  assert.equal((await readStaffResetRequest(request('x'.repeat(1025)))).status,413);
  assert.equal((await readStaffResetRequest(request(body,{'content-length':'1025'}))).status,413);
});

import { accountKey, apiReply, createAbuseLimiter, parseLogin, readJson, readMultipart } from '../apps/web/src/lib/api-protection.ts';
test('existing easy reset format remains food word and four digits', () => {
  for (let i=0;i<500;i++) assert.match(staffResetPassword(), /^[a-z]+-[1-9]\d{3}$/);
});
test('bounded login/API parser rejects streamed, cross-origin and malformed input', async () => {
  const valid = await readJson(request('{"email":" staff@example.test ","password":"ginger-3283"}'));
  assert.deepEqual(parseLogin(valid.value), {email:'staff@example.test',password:'ginger-3283'});
  for (const bad of ['null','[]','{','123']) assert.equal((await readJson(request(bad))).status,400);
  assert.equal((await readJson(request('{}', {'origin':'https://outside.invalid'}))).status,403);
  assert.equal((await readJson(request('{}', {'sec-fetch-site':'same-site'}))).status,403);
  assert.equal((await readJson(request('{}', {'content-type':'text/plain'}))).status,415);
  assert.equal((await readJson(request('x'.repeat(4097)))).status,413);
  assert.equal((await readJson(request('{}', {'content-length':'99999'}))).status,413);
  assert.deepEqual(await readJson(new Request('https://tabletap.invalid/api/heartbeat',{method:'POST'}),8192,true),{value:{}});
  assert.equal(parseLogin({email:'bad',password:'pass'}),null);
  assert.equal(parseLogin({email:'staff@example.test',password:'x'.repeat(1025)}),null);
});
test('account limiter normalizes identifiers, differentiates accounts and bounds memory', () => {
  assert.equal(accountKey('  Staff@Example.test '),accountKey('staff@example.test'));
  assert.notEqual(accountKey('staff@example.test'),accountKey('other@example.test'));
  assert(!accountKey('staff@example.test').includes('staff'));
  let now = 0;
  const limit = createAbuseLimiter(()=>now,3);
  for(let i=0;i<10;i++) assert.equal(limit('account-a',10),0);
  assert.equal(limit('account-a',10),60);
  assert.equal(limit('account-b',10),0);
  assert.equal(limit('global',50),0);
  assert.equal(limit('overflow',10),60);
  now=60_000;
  assert.equal(limit('account-a',10),0);
  const throttled=apiReply({error:'try again'},429,12);
  assert.equal(throttled.headers.get('retry-after'),'12');
  assert.match(throttled.headers.get('cache-control'),/no-store/);
});
test('multipart size is enforced even without Content-Length, small upload is intact', async () => {
  const form = new FormData();
  form.append('id','test');
  form.append('file',new Blob(['test-data'],{type:'image/png'}),'image.png');
  const make=()=>new Request('https://tabletap.invalid/api/media',{method:'POST',body:form});
  const ok=await readMultipart(make(),4096);
  assert.equal(ok.value.get('id'),'test');
  assert.equal(await ok.value.get('file').text(),'test-data');
  assert.equal((await readMultipart(make(),10)).status,413);
  assert.equal((await readMultipart(request('{}'),4096)).status,415);
});
