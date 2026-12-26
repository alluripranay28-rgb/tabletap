/**
 * Match the server's HTTPS host allowlist. Do not use an RPC response as a
 * redirect target: the server-rendered receipt snapshot is the source.
 * Older Google Maps share links remain supported; owners should paste the
 * actual review-form link from Business Profile for a direct review prompt.
 */
export function googleReviewHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!['g.page', 'search.google.com', 'www.google.com', 'maps.app.goo.gl', 'goo.gl'].includes(url.hostname)) return null;
    // Do not accept arbitrary Google redirect endpoints. Preserve the known
    // review and Maps share paths used by existing restaurant settings.
    const validPath =
      (url.hostname === 'g.page' && /^\/(?:r\/)?[^/]+\/review\/?$/.test(url.pathname)) ||
      (['search.google.com', 'www.google.com'].includes(url.hostname) && url.pathname === '/local/writereview' && Boolean(url.searchParams.get('placeid'))) ||
      (url.hostname === 'www.google.com' && /^\/maps(?:\/|$)/.test(url.pathname)) ||
      (url.hostname === 'maps.app.goo.gl' && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) ||
      (url.hostname === 'goo.gl' && /^\/maps\/[A-Za-z0-9_-]+\/?$/.test(url.pathname));
    return validPath ? url.href : null;
  } catch {
    return null;
  }
}
