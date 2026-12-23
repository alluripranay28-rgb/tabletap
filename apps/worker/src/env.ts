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
} as const;
