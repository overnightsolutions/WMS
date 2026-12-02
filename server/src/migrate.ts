import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';

export function migrationsDir() {
  const d = [path.join(__dirname, '..', 'db', 'migrations'), path.join(__dirname, '..', '..', 'db', 'migrations')].find(f => fs.existsSync(f));
  if (!d) throw new Error('db/migrations folder not found');
  return d;
}

/**
 * Applies db/migrations/NNN_name.sql files in order, each in its own transaction, and remembers what ran.
 * - Only one app instance migrates at a time (advisory lock).
 * - A failing file rolls back completely and stops the start-up, so a half-upgraded database is never served.
 * - A file that was edited after it ran is refused: always add a NEW numbered file instead.
 * - A database created by hand from the old schema.sql is recognised, and 001 is recorded as already applied.
 */
export async function migrate(pool: Pool, opts: { dir?: string; table?: string; baseline?: string | null } = {}) {
  const dir = opts.dir ?? migrationsDir(), table = opts.table ?? 'schema_migrations';
  const baseline = opts.baseline === undefined ? '001_initial.sql' : opts.baseline;
  if (!/^[a-z_0-9]+$/.test(table)) throw new Error('Bad migrations table name');
  const sum = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
  const files = fs.readdirSync(dir).filter(f => /^\d{3}_.+\.sql$/.test(f)).sort();
  const c = await pool.connect();
  try {
    await c.query('select pg_advisory_lock(727001)');
    await c.query(`create table if not exists ${table}(name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const done = new Map<string, string>((await c.query(`select name,checksum from ${table}`)).rows.map(r => [r.name, r.checksum] as [string, string]));
    if (baseline && !done.size && (await c.query(`select to_regclass('public.companies') t`)).rows[0].t) {
      if (!(await c.query(`select to_regclass('public.count_lines') t`)).rows[0].t) throw new Error('This database predates migrations and is missing tables. Recreate it (development) or ask for help.');
      await c.query(`insert into ${table}(name,checksum) values($1,$2)`, [baseline, sum(baseline)]); done.set(baseline, sum(baseline));
      console.log('Existing database found: recorded', baseline, 'as already applied');
    }
    for (const f of files) {
      if (done.has(f)) {
        if (done.get(f) !== sum(f)) throw new Error(`Migration ${f} was changed after it was applied. Never edit an applied migration; add a new numbered file instead.`);
        continue;
      }
      console.log('Applying migration', f);
      try { await c.query('BEGIN'); await c.query(fs.readFileSync(path.join(dir, f), 'utf8')); await c.query(`insert into ${table}(name,checksum) values($1,$2)`, [f, sum(f)]); await c.query('COMMIT'); }
      catch (e: any) { await c.query('ROLLBACK'); throw new Error(`Migration ${f} failed: ${e.message}`); }
    }
  } finally { try { await c.query('select pg_advisory_unlock(727001)'); } finally { c.release(); } }
}
