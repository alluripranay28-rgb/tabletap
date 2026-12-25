// k6 run -e APPROVED_STAGING_ONLY=YES -e RESTAURANTS=10 -e FIXTURE=/absolute/path/to/fixture.json scripts/load/staging-read.js
// Read-only workload: never creates a session/order/payment or sends a message.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';

const count = Number(__ENV.RESTAURANTS);
if (__ENV.APPROVED_STAGING_ONLY !== 'YES' || ![10, 25, 50, 100, 130].includes(count) || !__ENV.FIXTURE) {
  throw new Error('Explicit staging-only approval, fixture and restaurant stage required');
}
const fixture = JSON.parse(open(__ENV.FIXTURE));
if (fixture.environment !== 'staging' || fixture.appOrigin !== __ENV.STAGING_APP_ORIGIN
    || fixture.supabaseOrigin !== __ENV.STAGING_SUPABASE_ORIGIN
    || !fixture.appOrigin?.startsWith('https://') || !fixture.supabaseOrigin?.startsWith('https://')) {
  throw new Error('Fixture and separately supplied staging origins must match');
}
const restaurants = new SharedArray('staging restaurants', () => fixture.restaurants);
if (restaurants.length < count) throw new Error('Not enough isolated fixture restaurants');
for (let i = 0; i < count; i++) {
  const r = restaurants[i];
  if (r.guests?.length < 45 || r.staff?.length < 10 || !r.guests?.every(g => g.jwt && g.code)
      || !r.staff?.every(s => s.jwt && ['kitchen','waiter','cashier','owner'].includes(s.role))) {
    throw new Error('Each restaurant needs 45 guest and 10 staff staging identities');
  }
}
const durations = { ramp: __ENV.RAMP || '2m', sustain: __ENV.SUSTAIN || '5m' };
export const options = {
  scenarios: {
    restaurant_devices: {
      executor: 'ramping-vus', startVUs: 0,
      stages: [{ duration: durations.ramp, target: count * 55 },
        { duration: durations.sustain, target: count * 55 },
        { duration: '30s', target: 0 }],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    'http_req_duration{kind:api}': ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
  },
};

function rest(path, jwt, method = 'GET') {
  const res = http.request(method, fixture.supabaseOrigin + '/rest/v1/' + path,
    method === 'POST' ? '{}' : null, {
      headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
      tags: { kind: 'api', name: path.split('?')[0] },
      redirects: 0,
      timeout: '10s',
    });
  check(res, { 'API successful': r => r.status >= 200 && r.status < 300 });
  return res;
}
export default function () {
  const index = (exec.vu.idInTest - 1) % (count * 55);
  const restaurant = restaurants[Math.floor(index / 55)];
  const slot = index % 55;
  if (slot < 45) {
    const guest = restaurant.guests[slot];
    if (exec.vu.iterationInScenario % 10 === 0) {
      const scan = http.get(fixture.appOrigin + '/t/' + encodeURIComponent(guest.code),
        { tags: { kind: 'qr', name: 'QR menu' }, redirects: 0, timeout: '10s' });
      check(scan, { 'QR page successful': r => r.status === 200 });
    }
    rest('rpc/guest_session_snapshot', guest.jwt, 'POST');
  } else {
    const staff = restaurant.staff[slot - 45];
    if (staff.role === 'kitchen') rest('v_kitchen_queue?select=*', staff.jwt);
    else if (staff.role === 'waiter') {
      rest('v_waiter_worklist?select=*', staff.jwt);
      rest('v_floor_plan?select=table_id,label,state', staff.jwt);
    } else if (staff.role === 'cashier') {
      rest('v_cashier_queue?select=*', staff.jwt);
      rest('v_session_bill_preview?select=session_id,session_status,estimated_total_paise', staff.jwt);
      rest('payments?select=id,status&status=in.(requested,awaiting_verification)', staff.jwt);
      rest('cash_collections?select=id,status&status=eq.requested', staff.jwt);
    } else rest('v_floor_plan?select=table_id,label,state', staff.jwt);
  }
  sleep(10 + Math.random() * 10);
}
