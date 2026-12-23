/** Configuration, read once and checked once. */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set — see apps/worker/.env.example`);
  return value;
}

export const env = {
  supabaseUrl: required('SUPABASE_URL'),
  serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),

  // Optional: without a token the sender is skipped rather than failing on
  // every pass. A restaurant that has not connected WhatsApp is the normal
  // case, not an error.
  whatsappBase: process.env.WHATSAPP_API_BASE ?? 'https://graph.facebook.com/v21.0',
  whatsappToken: process.env.WHATSAPP_ACCESS_TOKEN ?? null,
  whatsappBatch: Number(process.env.WHATSAPP_BATCH ?? 25),

  // Web push. Optional for the same reason the WhatsApp token is: a
  // deployment that has not generated a VAPID pair should skip the sender,
  // not fail every pass. Generate one with:
  //   node --experimental-strip-types scripts/vapid-keygen.mjs
  // The public key also goes to the browser as NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  // it is public by construction, and the browser cannot subscribe without
  // it. The private key belongs only here.
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? null,
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? null,
  // RFC 8292 wants a way to reach whoever is responsible for the sending.
  vapidSubject: process.env.VAPID_SUBJECT ?? 'mailto:ops@tabletap.app',
  pushBatch: Number(process.env.PUSH_BATCH ?? 50),
} as const;
