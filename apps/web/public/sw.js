/**
 * The service worker: push (module 62) and the offline shell (module 64).
 *
 * WHAT IS NEVER CACHED, AND WHY
 *
 * When this file held only push, its header said: "caching a stale order
 * screen is a worse bug than having no cache at all". That still decides
 * everything below. A kitchen screen showing an order that was served ten
 * minutes ago, or a floor plan showing a table as free when somebody is
 * sitting at it, is worse than a screen that says plainly that the tablet
 * is offline. Staff act on what they are shown.
 *
 * So NO response carrying data is ever stored: not a page, not an API call,
 * not a Supabase read. The only things cached are build assets under
 * /_next/static/, whose filenames contain a hash of their own contents and
 * so can never go stale, and the offline notice itself.
 *
 * What this buys is real but modest, and it is the honest list: the app
 * opens instantly on a tired tablet over restaurant wifi, it survives the
 * thirty seconds when the router reboots, and it can be installed to a home
 * screen. It does NOT let anybody keep working offline, and nothing here
 * pretends otherwise.
 *
 * It is plain JavaScript in public/ rather than anything compiled, because
 * a service worker's scope is the directory it is served from: at /sw.js it
 * controls the whole app, and under a build output path it would control
 * only that path.
 */

// Bump when the offline page or this file's strategy changes; old caches are
// deleted on activate.
const VERSION = 'tabletap-v2';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const OFFLINE_URL = '/offline';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // The offline notice and the icons it shows. Nothing else: see the
    // header.
    await cache.addAll([OFFLINE_URL, '/icon-192.png']).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Anything from an older VERSION is gone the moment this one takes over,
    // so a stale asset cannot outlive a deploy.
    for (const key of await caches.keys()) {
      if (!key.startsWith(VERSION)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Another origin is somebody else's business — Supabase above all, whose
  // every response is data.
  if (url.origin !== self.location.origin) return;

  // Content-hashed build output: the filename changes when the bytes change,
  // so serving it from cache forever is correct rather than merely fast.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith((async () => {
      const hit = await caches.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      if (res.ok) (await caches.open(ASSETS)).put(request, res.clone());
      return res;
    })());
    return;
  }

  // Precached shell assets: the offline notice and the icon on it. Served
  // from cache first, because the one time they are needed is the one time
  // the network cannot provide them.
  //
  // This branch was missing at first, and the offline page rendered with a
  // broken image: the icon had been precached, but only navigations ever
  // reached the cache, and an <img> is not a navigation. Found by looking at
  // the page with the server actually stopped.
  if (url.pathname === '/icon-192.png') {
    event.respondWith((async () =>
      (await caches.match(request)) ?? fetch(request))());
    return;
  }

  // Our own API routes carry data. Network or nothing.
  if (url.pathname.startsWith('/api/')) return;

  // A page: always the network, so what staff read is what is true. The
  // cache is reached for only when the network could not answer at all, and
  // what it holds is a notice, never a copy of the page.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        return (await caches.match(OFFLINE_URL))
          ?? new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      }
    })());
  }
});

self.addEventListener('push', (event) => {
  // A push with no data, or data that is not ours, still has to show
  // something: every browser that delivers a push to a visible-permission
  // worker will show its own "this site has been updated in the background"
  // if we do not, which is worse than a vague notification of our own.
  let payload = { title: 'TableTap', body: '', url: '/', tag: 'tabletap' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    payload.body = event.data ? event.data.text() : '';
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      // Same tag replaces rather than stacks: three reminders about table
      // four are one fact, and a lock screen with three of them is a lock
      // screen nobody reads.
      tag: payload.tag,
      renotify: true,
      // Priority 1 is an escalation — somebody has already not answered.
      requireInteraction: payload.priority === 1,
      data: { url: payload.url },
      icon: '/icon-192.png',
      badge: '/badge-72.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Focus a tab that is already open rather than opening a second one.
    // A waiter does not need four TableTap tabs by the end of a shift.
    for (const client of all) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
