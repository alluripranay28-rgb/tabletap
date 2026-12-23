/**
 * The service worker, for push (module 62).
 *
 * Deliberately only push. A service worker is also where offline caching
 * and an install prompt would live, and both belong to module 64 — caching
 * a stale order screen is a worse bug than having no cache at all, so this
 * file does not start down that road.
 *
 * It is plain JavaScript in public/ rather than anything compiled, because
 * a service worker's scope is the directory it is served from: at /sw.js it
 * controls the whole app, and under a build output path it would control
 * only that path.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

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
