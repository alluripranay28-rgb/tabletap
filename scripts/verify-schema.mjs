#!/usr/bin/env node
/**
 * Applies the local auth stubs and then every migration, in order, to a
 * throwaway in-process Postgres (PGlite). A migration that does not execute
 * is a migration that does not exist, so this runs before anything is called
 * finished.
 *
 * Usage: npm run db:verify
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'supabase', 'migrations');
const stubsFile = join(root, 'supabase', 'tests', '00_local_stubs.sql');

const db = await PGlite.create({ extensions: { pg_trgm, btree_gist, pgcrypto } });

const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

async function apply(label, sql) {
  const started = Date.now();
  try {
    await db.exec(sql);
    console.log(`${green('  ok')} ${label} ${dim(`${Date.now() - started}ms`)}`);
    return true;
  } catch (err) {
    console.log(`${red('fail')} ${label}`);
    console.log(`      ${red(err.message)}`);
    if (err.position) {
      const pos = Number(err.position);
      const upto = sql.slice(0, pos);
      const line = upto.split('\n').length;
      const context = sql.split('\n').slice(Math.max(0, line - 4), line + 2);
      console.log(dim(`      at line ${line}:`));
      for (const l of context) console.log(dim(`        ${l}`));
    }
    return false;
  }
}

console.log('\nApplying local stubs');
if (!(await apply('00_local_stubs.sql', await readFile(stubsFile, 'utf8')))) {
  process.exit(1);
}

console.log('\nApplying migrations');
const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
let failed = 0;
for (const f of files) {
  const ok = await apply(f, await readFile(join(migrationsDir, f), 'utf8'));
  if (!ok) { failed++; break; }  // stop at the first failure: later files depend on it
}

if (failed) {
  console.log(`\n${red(`${failed} migration(s) failed`)}\n`);
  process.exit(1);
}

// A schema that applies but has no tables would also "pass", so count things.
const counts = await db.query(`
  select
    (select count(*) from pg_tables where schemaname = 'public')                        as tables,
    (select count(*) from pg_views  where schemaname = 'public')                        as views,
    (select count(*) from pg_policies where schemaname = 'public')                      as policies,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public','app') and p.prokind = 'f')                          as functions,
    (select count(*) from pg_trigger where not tgisinternal)                            as triggers,
    (select count(*) from pg_indexes where schemaname = 'public')                       as indexes
`);
const c = counts.rows[0];
console.log(`\n${green('All migrations applied.')}`);
console.log(`  tables ${c.tables} · views ${c.views} · policies ${c.policies}`);
console.log(`  functions ${c.functions} · triggers ${c.triggers} · indexes ${c.indexes}`);

// Any public table without RLS is a tenant-isolation hole.
const unprotected = await db.query(`
  select tablename from pg_tables t
  where schemaname = 'public'
    and not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t.tablename and c.relrowsecurity
    )
  order by tablename
`);
if (unprotected.rows.length) {
  console.log(`\n${red(`${unprotected.rows.length} table(s) without row level security:`)}`);
  for (const r of unprotected.rows) console.log(`    ${r.tablename}`);
  process.exit(1);
}
console.log(`  ${green('every public table has RLS enabled')}`);

/**
 * Grants the guest path depends on.
 *
 * RLS decides which rows a caller sees; a missing GRANT means they see no
 * table at all, and the failure looks nothing like a policy problem. These
 * are the privileges a scanned QR needs, asserted rather than assumed.
 */
const guestGrants = await db.query(`
  select
    has_schema_privilege('anon', 'app', 'USAGE')                                   as app_schema,
    has_function_privilege('anon', 'app.session_billing_eligible(uuid)', 'EXECUTE') as gate_fn,
    has_table_privilege('anon', 'v_session_bill_preview', 'SELECT')                as bill_view,
    has_table_privilege('anon', 'realtime_events', 'SELECT')                       as event_ledger,
    has_table_privilege('anon', 'orders', 'SELECT')                                as orders_read,
    not has_table_privilege('anon', 'orders', 'INSERT')                            as orders_not_writable,
    has_function_privilege('anon', 'place_order(uuid,text,jsonb,double precision,double precision,double precision,text)', 'EXECUTE') as place_order,
    has_function_privilege('anon', 'create_service_request(uuid,uuid,text)', 'EXECUTE')  as service_request,
    has_function_privilege('anon', 'request_bill(uuid)', 'EXECUTE')                 as request_bill
`);
const missing = Object.entries(guestGrants.rows[0]).filter(([, ok]) => ok !== true);
if (missing.length) {
  console.log(`\n${red('the guest path is missing privileges:')}`);
  for (const [name] of missing) console.log(`    ${name}`);
  process.exit(1);
}
console.log(`  ${green('the guest path has exactly the privileges it needs')}\n`);
await db.close();
