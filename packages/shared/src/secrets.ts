import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Sealing a restaurant's own API credentials at rest.
 *
 * WHAT CHANGED AND WHY
 *
 * Until now whatsapp_connections.access_token_ciphertext was a column nobody
 * wrote and nobody could read: the sender used a single platform token from
 * the environment, which is right for one Meta app serving every restaurant
 * and wrong the moment a restaurant brings its own. Letting a restaurant
 * connect its own Meta account means its token has to be stored, and a token
 * stored in a column anyone with database access can read is not stored, it
 * is published.
 *
 * WHY NOT pgcrypto
 *
 * Encrypting in the database means the key travels to the database to be
 * used, so anyone who can read the queries can read the key, and a backup of
 * the database contains both halves. Sealing in the application keeps the
 * key in the processes that need it — this web app and the worker — and a
 * database dump on its own is useless.
 *
 * AES-256-GCM, not CBC: the tag means a tampered ciphertext fails to open
 * rather than opening as rubbish. The nonce is random per seal and stored
 * alongside, which is what GCM requires and what makes the same token seal
 * differently every time.
 *
 * KEY ROTATION
 *
 * The key id travels with the row (access_token_key_id). Adding a key means
 * adding it to the map and making it current; old rows keep opening under
 * their old id until they are re-sealed. Without the id, rotation means
 * re-sealing everything in one transaction or losing access, which is why
 * the column exists even though there is only one key today.
 */

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Keys by id, newest first. WHATSAPP_TOKEN_KEY is 32 bytes, base64.
 * Generate one with: openssl rand -base64 32
 */
function keyring(): { current: string; keys: Map<string, Buffer> } {
  const keys = new Map<string, Buffer>();
  const primary = process.env.WHATSAPP_TOKEN_KEY;

  if (primary) keys.set('k1', decodeKey(primary, 'WHATSAPP_TOKEN_KEY'));

  // Retired keys, so rows sealed under them still open:
  //   WHATSAPP_TOKEN_KEY_K0=<base64>
  for (const [name, value] of Object.entries(process.env)) {
    const match = /^WHATSAPP_TOKEN_KEY_([A-Z0-9]+)$/.exec(name);
    if (match && value) keys.set(match[1]!.toLowerCase(), decodeKey(value, name));
  }

  return { current: 'k1', keys };
}

function decodeKey(value: string, name: string): Buffer {
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) {
    throw new Error(`${name} must be 32 bytes of base64 (openssl rand -base64 32), got ${key.length}.`);
  }
  return key;
}

export function tokenSealingAvailable(): boolean {
  return Boolean(process.env.WHATSAPP_TOKEN_KEY);
}

/** Seals a credential. Returns the bytes to store and the key id to store with them. */
export function sealToken(plaintext: string): { ciphertext: Buffer; keyId: string } {
  const { current, keys } = keyring();
  const key = keys.get(current);
  if (!key) {
    throw new Error(
      'WHATSAPP_TOKEN_KEY is not set, so a restaurant\'s own credentials cannot be stored safely. ' +
        'Set it before connecting an account.',
    );
  }

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  // nonce ‖ tag ‖ body — fixed-width prefixes, so opening needs no format.
  return { ciphertext: Buffer.concat([nonce, cipher.getAuthTag(), body]), keyId: current };
}

/**
 * Opens a sealed credential. Throws if the key is missing or the bytes have
 * been altered — deliberately, because sending a restaurant's messages with
 * a credential that failed its integrity check is worse than not sending.
 */
export function openToken(ciphertext: Buffer | Uint8Array, keyId: string): string {
  const { keys } = keyring();
  const key = keys.get(keyId);
  if (!key) throw new Error(`No key "${keyId}" is configured, so this credential cannot be opened.`);

  const bytes = Buffer.from(ciphertext);
  if (bytes.length <= NONCE_BYTES + TAG_BYTES) throw new Error('Sealed value is too short to be valid.');

  const nonce = bytes.subarray(0, NONCE_BYTES);
  const tag = bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const body = bytes.subarray(NONCE_BYTES + TAG_BYTES);

  const decipher = createDecipheriv(ALGORITHM, key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/**
 * What the dashboard may show of a credential: enough to recognise it,
 * never enough to use it.
 */
export function maskCredential(value: string): string {
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}
