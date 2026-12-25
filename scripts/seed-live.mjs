/**
 * Seeds a live Supabase project with the demo restaurant, and gives its six
 * staff a way to sign in.
 *
 * `supabase db query -f` cannot run seed.sql: it sends the file as one
 * prepared statement, and Postgres refuses more than one command in those.
 * node-postgres uses the simple query protocol, which allows a script. The
 * file still goes over the wire as it sits on disk — nothing is retyped.
 *
 * The part seed.sql cannot do is auth: `staff.auth_user_id` is left null
 * there, because creating an auth user needs the Admin API rather than SQL.
 * This links the two, so /login actually resolves to a staff row.
 *
 * Passwords are generated here and written to .demo-credentials.txt, which
 * is gitignored. They are demo credentials for a demo restaurant; they are
 * not printed to the terminal.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const dbUrl = process.env.SUPABASE_DB_URL;
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dbUrl || !projectUrl || !serviceKey) {
  console.error('needs SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const STAFF = [
  ['44444444-0000-0000-0000-000000000001', 'owner',   'owner@tabletap.demo',   'Ramesh Iyer'],
  ['44444444-0000-0000-0000-000000000002', 'manager', 'manager@tabletap.demo', 'Priya Nair'],
  ['44444444-0000-0000-0000-000000000003', 'cashier', 'cashier@tabletap.demo', 'Anil Kumar'],
  ['44444444-0000-0000-0000-000000000004', 'kitchen', 'kitchen@tabletap.demo', 'Chef Vikram'],
  ['44444444-0000-0000-0000-000000000005', 'waiter',  'waiter@tabletap.demo',  'Suresh Babu'],
  ['44444444-0000-0000-0000-000000000006', 'waiter',  'waiter2@tabletap.demo', 'Lakshmi Devi'],
  ['44444444-0000-0000-0000-000000000007', 'waiter',  'waiter3@tabletap.demo', 'Fatima Sheikh'],
];

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const already = await client.query(
  `select count(*)::int as n from restaurants
    where id = '22222222-0000-0000-0000-000000000001'`);
if (already.rows[0].n === 0) {
  await client.query(readFileSync('supabase/seed.sql', 'utf8'));
  console.log('seed applied');
} else {
  console.log('seed already present, left alone');
}

// --- auth users -------------------------------------------------------
async function admin(path, body, method = 'POST') {
  const res = await fetch(`${projectUrl}/auth/v1/${path}`, {
    method,
    headers: {
      apikey: serviceKey,
      authorization: `Bearer ${serviceKey}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, body: parsed, raw: text };
}

const existing = await admin('admin/users?per_page=200', null, 'GET');
const byEmail = new Map(
  (existing.body?.users ?? []).map((u) => [String(u.email).toLowerCase(), u.id]),
);

const lines = [
  'TableTap demo logins — generated, gitignored, for the demo restaurant only.',
  'Sign in at /login.',
  '',
];
let created = 0;

for (const [staffId, role, email, name] of STAFF) {
  let authId = byEmail.get(email);
  const password = `${randomBytes(12).toString('base64url')}Aa1!`;

  if (authId) {
    const r = await admin(`admin/users/${authId}`, { password, email_confirm: true }, 'PUT');
    if (!r.ok) { console.error(`could not reset ${role}: ${r.status} ${r.raw.slice(0, 200)}`); continue; }
  } else {
    const r = await admin('admin/users', { email, password, email_confirm: true });
    if (!r.ok) { console.error(`could not create ${role}: ${r.status} ${r.raw.slice(0, 200)}`); continue; }
    authId = r.body.id;
    created += 1;
  }

  await client.query('update staff set auth_user_id = $1 where id = $2', [authId, staffId]);
  lines.push(`${role.padEnd(8)} ${name.padEnd(14)} ${email.padEnd(24)} ${password}`);
}

writeFileSync('.demo-credentials.txt', lines.join('\n') + '\n', { mode: 0o600 });

const linked = await client.query(
  `select count(*)::int as n from staff where auth_user_id is not null`);
const tables = await client.query(
  `select t.label, t.seats, q.public_code
     from restaurant_tables t
     left join table_qr_codes q on q.table_id = t.id
    order by t.label limit 5`);

console.log(`auth users created: ${created}, staff linked: ${linked.rows[0].n}/7`);
console.log('scan URLs:', tables.rows
  .map((r) => `${r.label} -> /t/${r.public_code ?? '(no qr)'}`).join('  '));
console.log('credentials written to .demo-credentials.txt (gitignored, mode 600)');

await client.end();
