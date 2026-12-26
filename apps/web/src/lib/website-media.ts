// Restrict server-side optimisation to public, bundled marketing artwork.
// A CMS can still point at another origin or an animated/custom image; those
// continue to use the original <img> URL and are never fetched by our server.
const PUBLIC_PREFIX = '/storage/v1/object/public/website-media/site/';
export function websiteMediaOrigin(value: string | undefined): URL | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' && !url.username && !url.password
      ? new URL(url.origin) : null;
  } catch {
    return null;
  }
}

export function websiteArtwork(src: string, supabaseUrl: string | undefined) {
  const origin = websiteMediaOrigin(supabaseUrl);
  try {
    const url = new URL(src);
    if (!origin || url.origin !== origin.origin || url.username || url.password || url.search || url.hash) return null;
    if (!url.pathname.startsWith(PUBLIC_PREFIX)) return null;
    const path = url.pathname.slice(PUBLIC_PREFIX.length);
    if (path === 'screens/guest-welcome.jpg') {
      // Intrinsic dimensions of the existing, published hero screenshot.
      return { width: 700, height: 1500, kind: 'hero' as const };
    }
    if (/^brand\/[a-z0-9-]+\.webp$/.test(path)) {
      // These editorial cards are already displayed in a fixed 10:7 crop.
      return { width: 1200, height: 840, kind: 'card' as const };
    }
    return null;
  } catch {
    return null;
  }
}

// Mirrored by the application allowlist above. No redirects or arbitrary
// tenant media, private storage, or external image origins.
export function websiteMediaPatterns(supabaseUrl: string | undefined) {
  const origin = websiteMediaOrigin(supabaseUrl);
  if (!origin) return [];
  return [
    new URL(PUBLIC_PREFIX + 'screens/guest-welcome.jpg', origin),
    new URL(PUBLIC_PREFIX + 'brand/*.webp', origin),
  ];
}
