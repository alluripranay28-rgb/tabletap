import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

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

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // The guest app asks for geolocation (requirement 4) and nothing
          // else; staff screens ask for nothing at all.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), geolocation=(self)' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default config;
