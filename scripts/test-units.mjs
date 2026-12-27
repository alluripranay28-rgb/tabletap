/**
 * Unit tests for the pure logic in packages/shared.
 *
 * scripts/test-flow.mjs needs a database and takes a minute; this needs
 * neither. It exists because opening hours are the kind of arithmetic that
 * is wrong only at the edges — the half hour after midnight, the day with
 * no row, the reader in another timezone — and all of those are silent.
 *
 * Run with `npm run test:units`.
 */
import { currentWindow, isOpenNow, todayWindow, formatClock }
  from '../packages/shared/src/opening-hours.ts';

import { googleReviewHref } from '../apps/web/src/lib/google-review-link.ts';

let pass = 0, fail = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};

const TZ = 'Asia/Kolkata';
// Sat 11:00–00:30, Sun 11:00–23:30. Nothing on Monday: closed.
const week = [
  { day: 6, open: '11:00', close: '00:30' },
  { day: 0, open: '11:00', close: '23:30' },
];
// A time written in IST, converted to the UTC instant it really is.
const ist = (iso) => new Date(`${iso}+05:30`);

// 2026-12-26 is a Saturday, 2026-12-27 a Sunday, 2026-12-28 a Monday.
t('Saturday 10:00 — before opening',      isOpenNow(week, TZ, ist('2026-12-26T10:00')), false);
t('Saturday 11:00 — the moment it opens', isOpenNow(week, TZ, ist('2026-12-26T11:00')), true);
t('Saturday 23:59 — still Saturday',      isOpenNow(week, TZ, ist('2026-12-26T23:59')), true);
t('Sunday 00:10 — Saturday’s late window',isOpenNow(week, TZ, ist('2026-12-27T00:10')), true);
t('Sunday 00:30 — the moment it shuts',   isOpenNow(week, TZ, ist('2026-12-27T00:30')), false);
t('Sunday 09:00 — shut, not yet open',    isOpenNow(week, TZ, ist('2026-12-27T09:00')), false);
t('Sunday 20:00 — open',                  isOpenNow(week, TZ, ist('2026-12-27T20:00')), true);
t('Monday 20:00 — no row, so closed',     isOpenNow(week, TZ, ist('2026-12-28T20:00')), false);

// The branch's clock, not the device's. The same instant is Sunday 20:00 in
// Mumbai and Sunday 14:30 in London; only the first is open.
t('read on the restaurant’s clock, not the reader’s',
  isOpenNow(week, TZ, new Date('2026-12-27T14:30:00Z')), true);
t('the same instant against a London branch',
  isOpenNow(week, 'Europe/London', new Date('2026-12-27T14:30:00Z')), true);
t('an hour when Mumbai is open and London is not',
  // 06:00 UTC = 11:30 IST (open) = 06:00 London (shut)
  [isOpenNow(week, TZ, new Date('2026-12-27T06:00:00Z')),
   isOpenNow(week, 'Europe/London', new Date('2026-12-27T06:00:00Z'))], [true, false]);

t('today’s row shows even while shut', todayWindow(week, TZ, ist('2026-12-27T09:00'))?.open, '11:00');
t('a day with no row has none',        todayWindow(week, TZ, ist('2026-12-28T09:00')), null);
t('empty hours are simply unknown',    isOpenNow([], TZ, ist('2026-12-27T20:00')), false);
t('null hours do not throw',           isOpenNow(null, TZ, ist('2026-12-27T20:00')), false);
t('a nonsense timezone falls back instead of crashing',
  typeof isOpenNow(week, 'Not/AZone', ist('2026-12-27T20:00')), 'boolean');

t('11:00 reads as morning',  formatClock('11:00'), '11:00 am');
t('23:30 reads as evening',  formatClock('23:30'), '11:30 pm');
t('00:30 is half past twelve at night', formatClock('00:30'), '12:30 am');
t('12:00 is noon, not midnight',        formatClock('12:00'), '12:00 pm');


// Direct Google review form links, safe legacy Maps links, no arbitrary redirects.
t('Google Business Profile review form', googleReviewHref('https://g.page/r/test/review'), 'https://g.page/r/test/review');
t('Google Place ID review form', googleReviewHref('https://search.google.com/local/writereview?placeid=ChIJExample'), 'https://search.google.com/local/writereview?placeid=ChIJExample');
t('legacy Google review form', googleReviewHref('https://g.page/restaurant/review'), 'https://g.page/restaurant/review');
t('Maps short share link', googleReviewHref('https://maps.app.goo.gl/test123'), 'https://maps.app.goo.gl/test123');
t('Google Maps listing', googleReviewHref('https://www.google.com/maps/place/Restaurant'), 'https://www.google.com/maps/place/Restaurant');
for (const invalid of [null, '', 'javascript:alert(1)', 'http://g.page/r/test/review', 'https://g.page.evil.example/r/test/review', 'https://g.page@evil.example/r/test/review', 'https://www.google.com/url?q=https://evil.example', 'https://g.page:8443/r/test/review', 'https://search.google.com/local/writereview']) {
  t('Refuses unsafe or malformed link: ' + invalid, googleReviewHref(invalid), null);
}

const { fallbackMessage, tableLabel, isFreshForStaff } = await import('../apps/web/src/lib/staff-voice-message.ts');
const now = Date.now();
const n = { id: '1', recipient_staff_id: 'waiter-1', event_key: 'item.ready', title: 'Ready',
  payload: { table_number: '1' }, created_at: new Date(now).toISOString(),
  read_at: null, acknowledged_at: null, dismissed_at: null, expires_at: null };
t('food ready includes exact table', fallbackMessage(n, 'en'), 'Table number 1, Food is ready. Please serve.');
t('additional order is distinct', fallbackMessage({ ...n, event_key: 'order.additional' }, 'en'), 'Table number 1, Additional order received.');
t('table number fallback accepts realtime label', tableLabel({ ...n, payload: { table_label: 'A2' } }), 'A2');
t('notification is only spoken to assigned staff', isFreshForStaff(n, 'waiter-2', now), false);
t('assigned staff receives fresh notification', isFreshForStaff(n, 'waiter-1', now), true);
t('stale notification is not spoken', isFreshForStaff({ ...n, created_at: new Date(now - 121000).toISOString() }, 'waiter-1', now), false);
t('acknowledged alert is not spoken', isFreshForStaff({ ...n, acknowledged_at: n.created_at }, 'waiter-1', now), false);
t('expired alert is not spoken', isFreshForStaff({ ...n, expires_at: n.created_at }, 'waiter-1', now), false);
t('Telugu ready voice has table number', fallbackMessage(n, 'te'), 'టేబుల్ నంబర్ 1, భోజనం సిద్ధంగా ఉంది. దయచేసి సర్వ్ చేయండి.');
t('Hindi delayed order includes table', fallbackMessage({...n,event_key:'order.delayed'}, 'hi'), 'टेबल नंबर 1, ऑर्डर में देरी हो रही है। कृपया देखें।');
t('Telugu table-free stock reminder', fallbackMessage({...n,event_key:'stock.low',payload:{}},'te'),'స్టాక్ తక్కువగా ఉంది.');
t('unsupported language stays silent', fallbackMessage(n, 'kn'), '');

console.log(`\n${pass + fail} checks · ${pass} passed${fail ? ` · ${fail} FAILED` : ''}`);
process.exit(fail ? 1 : 0);
