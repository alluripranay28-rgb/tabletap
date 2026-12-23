/**
 * Environment access in one place, so a missing variable fails at startup
 * with a useful message rather than as `undefined` somewhere in a query.
 */
function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing environment variable ${name}. Copy apps/web/.env.example to .env.local and fill it in.`,
    );
  }
  return value;
}

export const env = {
  supabaseUrl: () => required('NEXT_PUBLIC_SUPABASE_URL'),
  supabaseAnonKey: () => required('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
  // Server-only. Importing these from a client component is a build error
  // because Next.js does not expose non-NEXT_PUBLIC_ variables to the browser.
  serviceRoleKey: () => required('SUPABASE_SERVICE_ROLE_KEY'),
  jwtSecret: () => required('SUPABASE_JWT_SECRET'),
  appUrl: () => process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
};
