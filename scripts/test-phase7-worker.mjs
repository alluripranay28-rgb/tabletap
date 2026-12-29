import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, parseDestination, resolvePublic, postHeaders, postPublic } from '../apps/worker/src/public-http.ts';

test('private, reserved, mapped and transition addresses are rejected', () => {
  for (const addr of ['0.0.0.0','127.0.0.1','10.0.0.1','172.16.1.1','192.168.0.1',
    '169.254.1.1','100.64.0.1','198.18.0.1','224.1.1.1','::','::1','::ffff:127.0.0.1',
    'fc00::1','fe80::1','2002:7f00:1::','2001:db8::1','not-an-ip'])
    assert.equal(isPublicAddress(addr), false, addr);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
});
test('web push accepts normal push providers but not deceptive names or non-HTTPS targets', () => {
  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/test',
    'https://updates.push.services.mozilla.com/wpush/v2/test',
    'https://web.push.apple.com/test','https://wns2-db5p.notify.windows.com/test'])
    assert.ok(parseDestination(endpoint,'push'));
  for (const endpoint of ['http://fcm.googleapis.com/test','https://fcm.googleapis.com.evil.example/test',
    'https://fakepush.apple.com/test','https://fcm.googleapis.com:1234/test',
    'https://user:pass@fcm.googleapis.com/test','file:///tmp/example'])
    assert.throws(() => parseDestination(endpoint,'push'));
});
test('resolver refuses mixed public/private DNS answers and never needs a second lookup', async () => {
  const dest = parseDestination('https://example.com/hooks','pos');
  let lookups = 0;
  const answer = await resolvePublic(dest, async () => {
    lookups++;
    return [{address:'8.8.8.8',family:4},{address:'2606:4700::1111',family:6}];
  });
  assert.equal(lookups,1);
  assert.deepEqual(answer,{address:'8.8.8.8',family:4});
  await assert.rejects(resolvePublic(dest,async()=>[{address:'8.8.8.8',family:4},{address:'10.1.2.3',family:4}]), /non_public/);
  await assert.rejects(resolvePublic(parseDestination('http://127.1/','pos')), /non_public/);
  await assert.rejects(resolvePublic(dest,async()=>[]), /non_public/);
});
test('POS client strips unsafe hop-by-hop headers but keeps vendor headers',()=>{
  const h=postHeaders({Host:'fake', 'Transfer-Encoding':'chunked', 'Content-Length':'99', Authorization:'Bearer stub', 'X-Vendor':'ok'},7);
  assert.equal(h.Host,undefined); assert.equal(h['Transfer-Encoding'],undefined);
  assert.equal(h['Content-Length'],'7'); assert.equal(h.Authorization,'Bearer stub'); assert.equal(h['X-Vendor'],'ok');
});
test('outbound request refuses private destinations before any real socket connection',async()=>{
  await assert.rejects(postPublic('http://127.0.0.1:12345/test','pos',{},'{}',1024), /non_public/);
  await assert.rejects(postPublic('https://example.com/test','push',{},'{}',1024), /invalid_push/);
});
