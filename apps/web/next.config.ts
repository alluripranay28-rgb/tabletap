import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { websiteMediaPatterns } from './src/lib/website-media';

const config: NextConfig = {
  reactStrictMode: true,
  // packages/shared ships TypeScript source, not a build artefact.
  transpilePackages: ['@tabletap/shared'],

  // A self-contained server bundle, so the container does not carry
  // node_modules. Needed by the Dockerfile's runner stage.
  output: 'standalone',

  // The workspace root, not apps/web: standalone tracing has to see
  // packages/shared and the hoisted node_modules above it.
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),

  // Nothing here serves user-uploaded HTML, and these cost nothing.
  poweredByHeader: false,

  // Existing self-hosted Next/Sharp optimiser, public marketing media only.
  // Bounded cache and response sizes keep it suitable for the current VPS.
  images: {
    remotePatterns: websiteMediaPatterns(process.env.NEXT_PUBLIC_SUPABASE_URL),
    localPatterns: [],
    maximumRedirects: 0,
    maximumResponseBody: 10_485_760,
    maximumDiskCacheSize: 128_000_000,
    minimumCacheTTL: 3_600,
    dangerouslyAllowLocalIP: false,
    dangerouslyAllowSVG: false,
    formats: ['image/webp'],
    // Largest source/crop is 1200px; avoid oversized variants or cache churn.
    deviceSizes: [256, 384, 640, 750, 828, 1080, 1200],
    imageSizes: [32, 48, 64, 96, 128],
  },

  async headers() {
    return [
      // Protect private guest tokens, staff, admin and API responses, including redirects.
      {
        source: '/:private(api|t|r|login|reset|account|admin|offline|attendance|cashier|closing|diary|inventory|kitchen|manager|menu|offers|owner|reports|settings|staff|support|waiter)/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Default deny microphone access; only the admin recorder needs it.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), geolocation=(self)' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      // Last matching header overrides the default. The recorder itself
      // remains available only to an authenticated Super Admin.
      {
        source: '/admin',
        headers: [{ key: 'Permissions-Policy', value: 'camera=(), microphone=(self), payment=(), geolocation=(self)' }],
      },
    ];
  },
};

export default config;
