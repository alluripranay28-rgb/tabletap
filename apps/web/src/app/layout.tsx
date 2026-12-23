import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TableTap',
  description: 'Restaurant operations: QR ordering, kitchen, service, billing and payments.',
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
      <body>{children}</body>
    </html>
  );
}
