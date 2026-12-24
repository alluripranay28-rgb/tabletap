import type { MetadataRoute } from 'next';

/**
 * The staff app's manifest (module 64).
 *
 * start_url is /waiter and not /: the person installing this is on a shift,
 * and the root is a router that bounces them to their own screen anyway. A
 * waiter who opens the app wants the worklist, not a redirect.
 *
 * scope covers the whole origin even so, because the same installed window
 * has to reach /kitchen, /cashier and /manager when somebody changes role
 * mid-shift or covers for a colleague.
 *
 * display is standalone rather than fullscreen: a tablet propped at the pass
 * still needs its clock and battery, and a kitchen screen that hides the
 * time is a kitchen screen somebody will swipe at all evening.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'TableTap for staff',
    short_name: 'TableTap',
    description:
      'Orders, kitchen, service and billing for the floor. Built for the people running the shift.',
    start_url: '/waiter',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0f172a',
    theme_color: '#0f172a',
    categories: ['business', 'food', 'productivity'],
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      // Android crops an icon to its own shape; a maskable one is drawn with
      // enough padding that nothing of the mark is ever cut off.
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Kitchen', short_name: 'Kitchen', url: '/kitchen' },
      { name: 'Service', short_name: 'Service', url: '/waiter' },
      { name: 'Billing', short_name: 'Billing', url: '/cashier' },
    ],
  };
}
