/**
 * RFC 8291's own worked example, checked step by step.
 *
 * Appendix A publishes every intermediate value, so this does not merely
 * assert that a body comes out: it asserts that the shared secret, the IKM,
 * the content key and the nonce are each the ones the specification says.
 * A single end-to-end comparison would tell us something was wrong without
 * telling us which derivation did it.
 *
 * Run with: node --experimental-strip-types scripts/webpush-vector.mjs
 */
import { derive, encrypt } from '../apps/worker/src/webpush.ts';

const V = {
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  sharedSecret: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
  plaintext: 'When I grow up, I want to be a watermelon',
};

let failed = 0;
const check = (what, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${what}`);
  if (!ok) console.log(`      RFC says  ${want}\n      we derive ${got}`);
};

console.log('\nRFC 8291 Appendix A, derivation by derivation');

const d = derive(
  { p256dh: V.uaPublic, auth: V.authSecret },
  Buffer.from(V.salt, 'base64url'),
  { privateKey: Buffer.from(V.asPrivate, 'base64url') },
);

const b64 = (b) => b.toString('base64url');
check('the ECDH shared secret', b64(d.sharedSecret), V.sharedSecret);
check('the application server public key', b64(d.asPublic), V.asPublic);
check('the IKM, from auth_secret and key_info', b64(d.ikm), V.ikm);
check('the content encryption key', b64(d.cek), V.cek);
check('the nonce', b64(d.nonce), V.nonce);

// And the assembled body: the header the receiver parses to find the salt,
// the record size and the key it needs to decrypt with.
const body = encrypt(V.plaintext, { p256dh: V.uaPublic, auth: V.authSecret }, {
  salt: Buffer.from(V.salt, 'base64url'),
  ephemeral: { privateKey: Buffer.from(V.asPrivate, 'base64url') },
});
check('the body carries the salt first', b64(body.subarray(0, 16)), V.salt);
check('then the record size', String(body.readUInt32BE(16)), '4096');
check('then the key length', String(body.readUInt8(20)), '65');
check('then the key itself', b64(body.subarray(21, 86)), V.asPublic);

// The receiver's side, done honestly: decrypt what we produced with the
// key the RFC gives, and see the sentence come back.
const { createDecipheriv } = await import('node:crypto');
const ct = body.subarray(86);
const dec = createDecipheriv('aes-128-gcm', Buffer.from(V.cek, 'base64url'),
  Buffer.from(V.nonce, 'base64url'));
dec.setAuthTag(ct.subarray(ct.length - 16));
const out = Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]);
check('a receiver decrypts it back', out.subarray(0, -1).toString('utf8'), V.plaintext);
check('and the last byte is the end-of-record delimiter', String(out[out.length - 1]), '2');

console.log(failed === 0
  ? `\n\x1b[32mevery value matches the RFC\x1b[0m\n`
  : `\n\x1b[31m${failed} value(s) differ from the RFC\x1b[0m\n`);
process.exit(failed === 0 ? 0 : 1);
