import {
  createCipheriv, createECDH, createHmac, createPrivateKey, createSign, randomBytes,
} from 'node:crypto';

/**
 * Web Push, encrypted the way the specification says (module 62).
 *
 * RFC 8291 for the payload, RFC 8188 for the aes128gcm content coding,
 * RFC 8292 for the VAPID identification. Written out here rather than taken
 * from a library, for one reason that matters and one that follows from it.
 *
 * The reason that matters: RFC 8291 publishes every intermediate value of a
 * worked example — the shared secret, both PRKs, the IKM, the content key
 * and the nonce. So this can be checked against the specification itself
 * rather than trusted, and scripts/webpush-vector.mjs does exactly that,
 * step by step. An implementation that reproduces the RFC's own numbers from
 * the RFC's own inputs is right in the only sense available without a push
 * service to send to.
 *
 * What follows from it: a push sender holds the VAPID private key, which is
 * the credential that lets anything claim to be this application server.
 * There is no good argument for handing that to a dependency when the thing
 * it would be doing is a hundred lines that the specification fully
 * determines and the specification's own vector confirms.
 *
 * What this does NOT do is decide whether to send. That is the database's
 * job, in 0074, where the subscription's mute and the recipient's identity
 * live.
 */

const b64 = (b: Buffer): string => b.toString('base64url');
const unb64 = (s: string): Buffer => Buffer.from(s, 'base64url');

/**
 * HKDF as RFC 8291 uses it, which is always a single-block expansion.
 * Extract is HMAC(salt, ikm); expand is HMAC(prk, info || 0x01) truncated.
 * Writing it out beats reaching for a general HKDF and then having to check
 * that its argument order matches the one the RFC's prose uses.
 */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  return createHmac('sha256', prk)
    .update(Buffer.concat([info, Buffer.from([1])]))
    .digest()
    .subarray(0, length);
}

export type Keys = { p256dh: string; auth: string };

/** The intermediate values, returned so the vector test can check each one
 *  rather than only the final body — a body that matches tells you nothing
 *  about WHERE it went wrong when it does not. */
export type Derived = {
  sharedSecret: Buffer; ikm: Buffer; cek: Buffer; nonce: Buffer; asPublic: Buffer;
};

export function derive(
  keys: Keys,
  salt: Buffer,
  /** The application server's ephemeral pair. Injectable only so the RFC's
   *  fixed example can be reproduced; real sends generate a fresh one, and
   *  reusing one across messages would leak the plaintext relationship. */
  ephemeral?: { privateKey: Buffer },
): Derived {
  const uaPublic = unb64(keys.p256dh);
  const authSecret = unb64(keys.auth);

  const ecdh = createECDH('prime256v1');
  if (ephemeral) ecdh.setPrivateKey(ephemeral.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);

  // key_info = "WebPush: info" || 0x00 || ua_public || as_public.
  // The label is not NUL-terminated; the 0x00 is a separator the RFC spells
  // out, and getting that wrong still produces a plausible-looking key.
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info'), Buffer.from([0]), uaPublic, asPublic,
  ]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);

  const cek = hkdf(salt, ikm, Buffer.concat([
    Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0])]), 16);
  const nonce = hkdf(salt, ikm, Buffer.concat([
    Buffer.from('Content-Encoding: nonce'), Buffer.from([0])]), 12);

  return { sharedSecret, ikm, cek, nonce, asPublic };
}

/** The aes128gcm body: header || ciphertext, per RFC 8188. */
export function encrypt(
  payload: string, keys: Keys,
  opts?: { salt?: Buffer; ephemeral?: { privateKey: Buffer }; recordSize?: number },
): Buffer {
  const salt = opts?.salt ?? randomBytes(16);
  const rs = opts?.recordSize ?? 4096;
  const { cek, nonce, asPublic } = derive(keys, salt, opts?.ephemeral);

  const header = Buffer.alloc(5);
  header.writeUInt32BE(rs, 0);
  header.writeUInt8(asPublic.length, 4);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 is the last-record delimiter. 0x01 would say "another record
  // follows", and a receiver that believes it waits for one that never comes.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])),
    cipher.final(), cipher.getAuthTag(),
  ]);

  return Buffer.concat([salt, header, asPublic, body]);
}

/**
 * The VAPID Authorization header (RFC 8292). A signed claim that this
 * application server sent the message, so a push service can rate-limit and
 * contact whoever is responsible rather than treating everything as
 * anonymous.
 */
export function vapidHeader(
  endpoint: string, subject: string, publicKey: string, privateKey: string,
  now = Math.floor(Date.now() / 1000),
): string {
  const { origin } = new URL(endpoint);
  const seg = (o: unknown) => b64(Buffer.from(JSON.stringify(o)));
  // Twelve hours. The RFC caps it at 24; a token that outlives its usefulness
  // is one more thing worth stealing.
  const signingInput = `${seg({ typ: 'JWT', alg: 'ES256' })}.${
    seg({ aud: origin, exp: now + 12 * 60 * 60, sub: subject })}`;

  const der = createSign('SHA256')
    .update(signingInput)
    .sign(createPrivateKey({
      key: Buffer.concat([
        // PKCS#8 wrapper for a raw P-256 scalar. Node will not import the
        // 32 bytes on their own, and this is shorter than carrying a second
        // encoding of the same key around.
        Buffer.from('308141020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420', 'hex'),
        unb64(privateKey),
      ]),
      format: 'der', type: 'pkcs8',
    }));

  // ES256 is r||s, 32 bytes each. Node signs to DER, which is neither.
  const sig = derToJose(der);
  return `vapid t=${signingInput}.${b64(sig)}, k=${publicKey}`;
}

function derToJose(der: Buffer): Buffer {
  let i = 2;
  if (der[1]! & 0x80) i += der[1]! & 0x7f;
  const read = (): Buffer => {
    i++; // 0x02
    const len = der[i++]!;
    let v = der.subarray(i, i + len);
    i += len;
    // DER adds a leading zero to keep a high bit from reading as negative,
    // and pads short values; JOSE wants exactly 32 bytes either way.
    if (v.length > 32) v = v.subarray(v.length - 32);
    return Buffer.concat([Buffer.alloc(32 - v.length), v]);
  };
  return Buffer.concat([read(), read()]);
}

/** A VAPID pair, for a restaurant platform setting itself up once. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64(ecdh.getPublicKey()), privateKey: b64(ecdh.getPrivateKey()) };
}
