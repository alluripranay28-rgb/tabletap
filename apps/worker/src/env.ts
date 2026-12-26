/** Configuration, read once and checked once.
 *
 * The npm scripts load `.env` here and `.env.local` at the repository root
 * with Node's own --env-file-if-exists, so a developer does not have to
 * export anything by hand and a deployment with no file on disk is fine. The
 * real environment takes precedence over both files, which is the behaviour
 * that matters in production: an injected variable is never shadowed by a
 * stale file that happens to be in the image.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set — see apps/worker/.env.example`);
  return value;
}

/** The project URL, under either of the two names it goes by.
 *
 * The worker wants SUPABASE_URL and the web app wants
 * NEXT_PUBLIC_SUPABASE_URL, and the value is identical — it is the project's
 * address, not a secret. An environment set up for the web app therefore
 * looks complete and starts nothing, which cost real time once. Accepting
 * both names removes the whole class of mistake.
 *
 * The service role key gets no such courtesy. It is a secret, the web app's
 * public variables are compiled into a browser bundle, and a key that ever
 * appears under a NEXT_PUBLIC_ name has already leaked. It must be set
 * explicitly, under its own name.
 */
function supabaseUrl(): string {
  const value = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!value) {
    throw new Error(
      'SUPABASE_URL is not set — see apps/worker/.env.example. ' +
      '(NEXT_PUBLIC_SUPABASE_URL is accepted in its place; neither was found.)',
    );
  }
  return value;
}

export const env = {
  supabaseUrl: supabaseUrl(),
  serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),

  // Optional: without a token the sender is skipped rather than failing on
  // every pass. A restaurant that has not connected WhatsApp is the normal
  // case, not an error.
  whatsappEnabled: process.env.WHATSAPP_ENABLED === 'true',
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
