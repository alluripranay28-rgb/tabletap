import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

// Tenant-configured outbound URLs must never give the worker access to its own
// network. Resolve once, reject non-public answers, and pin the actual socket
// to the vetted address (a validation-only DNS lookup is not sufficient).
const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(ip, bits, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const)
  blocked.addSubnet(ip, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4');
  if (isIP(address) === 6) return globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

type Purpose = 'push' | 'pos';
const pushHosts = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
export function parseDestination(raw: string, purpose: Purpose): URL {
  if (raw.length > 4096) throw new Error('invalid_destination');
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error('invalid_destination');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (purpose === 'push' && (url.protocol !== 'https:' || url.port ||
      !pushHosts.some(h => host === h || (h !== 'fcm.googleapis.com' && host.endsWith('.' + h)))))
    throw new Error('invalid_push_destination');
  return url;
}

type Address = { address: string; family: number };
type Resolve = (host: string) => Promise<Address[]>;
export async function resolvePublic(url: URL, resolve: Resolve = host => lookup(host, { all: true })): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  const addresses = literal ? [{ address: host, family: literal }] : await resolve(host);
  if (!addresses.length || addresses.some(a => a.family !== isIP(a.address) || !isPublicAddress(a.address)))
    throw new Error('non_public_destination');
  return addresses[0]!;
}

const unsafeHeaders = new Set(['host', 'connection', 'content-length', 'transfer-encoding',
  'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-connection', 'expect']);
export function postHeaders(headers: Record<string, string>, bodyLength: number): Record<string, string> {
  const safe: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(headers)) {
    if (!unsafeHeaders.has(key.toLowerCase())) safe[key] = value;
  }
  safe['Content-Length'] = String(bodyLength);
  return safe;
}

export type PublicReply = { status: number; statusText: string; ok: boolean; text: string };
export async function postPublic(raw: string, purpose: Purpose, headers: Record<string, string>,
  body: string | Uint8Array, maxResponseBytes: number, timeoutMs = 15_000): Promise<PublicReply> {
  const url = parseDestination(raw, purpose);
  const signal = AbortSignal.timeout(timeoutMs);
  const address = await new Promise<Address>((resolve, reject) => {
    const abort = () => reject(new Error('outbound_timeout'));
    signal.addEventListener('abort', abort, { once: true });
    resolvePublic(url).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  if (signal.aborted) throw new Error('outbound_timeout');
  const payload = typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    // Never follow redirects, never use proxy environment variables, preserve
    // the original Host/SNI for ordinary HTTPS certificate verification.
    const options: import('node:http').RequestOptions & { autoSelectFamily: boolean } = {
      method: 'POST', headers: postHeaders(headers, payload.byteLength), signal,
      family: address.family, autoSelectFamily: false, agent: false,
      lookup: (_host, _options, cb) => cb(null, address.address, address.family),
    };
    const req = request(url, options, res => {
      const status = res.statusCode ?? 0;
      let length = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        length += chunk.byteLength;
        if (length > maxResponseBytes) {
          reject(new Error('outbound_response_too_large'));
          res.destroy();
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('outbound_response_aborted')));
      res.on('end', () => resolve({ status, statusText: res.statusMessage ?? '',
        ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
