import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ToastHost } from '@/components/toast';

export const metadata: Metadata = {
  title: 'TableTap',
  description: 'Restaurant operations: QR ordering, kitchen, service, billing and payments.',
  // Next serves app/manifest.ts at /manifest.webmanifest; naming it here is
  // what puts the <link rel="manifest"> in the document (module 64).
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'TableTap',
    // iOS has no theme_color: the status bar is styled here or not at all,
    // and black-translucent lets the dark header run under it.
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Guests use this one-handed at a table; staff use it on tablets. Neither
  // benefits from the browser zooming a form field on focus.
  maximumScale: 5,
  themeColor: '#0f172a',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Before the first paint, not after it. Read in an effect this
            would repaint a light page dark a frame later, which is the
            white flash every retrofitted dark mode is known for — and it
            is worst exactly where it matters, on a phone opened in a dark
            room. No storage entry means no attribute, which leaves the
            media query in globals.css to follow the device. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var c=localStorage.getItem('tabletap-colour-scheme');" +
              "if(c==='light'||c==='dark')document.documentElement.dataset.theme=c}catch(e){}",
          }}
        />
      </head>
      <body>
        {children}
        {/* One host for the whole app: a toast raised on any screen, staff
            or guest, has somewhere to appear. */}
        <ToastHost />
      </body>
    </html>
  );
}
