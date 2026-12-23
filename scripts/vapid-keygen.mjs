/**
 * Generate the VAPID pair a deployment needs before it can push.
 *
 * Run once per deployment and keep the private key where the worker's
 * environment can read it and nothing else can. The public key is public by
 * construction — the browser must be given it to subscribe at all — so it
 * goes in NEXT_PUBLIC_VAPID_PUBLIC_KEY without ceremony.
 *
 *   node --experimental-strip-types scripts/vapid-keygen.mjs
 */
import { generateVapidKeys } from '../apps/worker/src/webpush.ts';
const { publicKey, privateKey } = generateVapidKeys();
console.log(`
Add to the worker's environment:

  VAPID_PUBLIC_KEY=${publicKey}
  VAPID_PRIVATE_KEY=${privateKey}
  VAPID_SUBJECT=mailto:you@your-restaurant-platform.example

And to the web app's:

  NEXT_PUBLIC_VAPID_PUBLIC_KEY=${publicKey}

The private key is the credential that lets anything claim to be this
application server. It belongs in the worker's environment and nowhere else
— not in the repository, and not in the browser bundle.
`);
