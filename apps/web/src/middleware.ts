import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';

const STAFF_PREFIXES = ['/kitchen', '/waiter', '/cashier', '/manager', '/owner', '/admin'];

/**
 * Refreshes the Supabase session cookie and keeps unauthenticated callers out
 * of the staff dashboards.
 *
 * This is a redirect, not a security boundary. Authorisation lives in the
 * database: every table has RLS and every privileged RPC checks
 * app.staff_can() before it does anything. A request that slipped past this
 * middleware would still see nothing.
 */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          for (const { name, value } of toSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        },
      },
    },
  );

  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;

  if (!data.user && STAFF_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('next', path);
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything but static assets and the guest ordering routes, which
    // authenticate with their own session token rather than a cookie session.
    '/((?!_next/static|_next/image|favicon.ico|t/|api/session|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)',
  ],
};
