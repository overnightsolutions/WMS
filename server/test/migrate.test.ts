/** Tests for the migration runner itself, using a scratch folder and its own history table. Same _test database as the isolation tests. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs'; import os from 'os'; import path from 'path';

const table = 'migtest_history';
let pool: any, migrate: any, dir = '';
const run = () => migrate(pool, { dir, table, baseline: null });
const w = (n: string, sql: string) => fs.writeFileSync(path.join(dir, n), sql);

before(async () => {
  if (!/_test$/.test((process.env.DATABASE_URL || '').split('?')[0])) throw new Error('Refusing to run: DATABASE_URL must point at a database whose name ends in _test');
  ({ pool } = await import('../src/index')); ({ migrate } = await import('../src/migrate'));
  await pool.query(`drop table if exists migtest_a, migtest_b, ${table}`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
});
after(async () => { try { await pool.query(`drop table if exists migtest_a, migtest_b, ${table}`); } finally { await pool.end(); } });

test('applies files in order, exactly once', async () => {
  w('001_a.sql', 'create table migtest_a(id int);'); w('002_b.sql', 'alter table migtest_a add column note text;');
  await run(); await run();                                                       // second run must do nothing
  assert.deepEqual((await pool.query(`select name from ${table} order by name`)).rows.map((r: any) => r.name), ['001_a.sql', '002_b.sql']);
  assert.equal((await pool.query(`select count(*) from information_schema.columns where table_name='migtest_a' and column_name='note'`)).rows[0].count, '1');
});
test('a failing migration rolls back completely and stops', async () => {
  w('003_bad.sql', 'create table migtest_b(id int); select 1/0;');
  await assert.rejects(run(), /003_bad\.sql failed/);
  assert.equal((await pool.query(`select to_regclass('public.migtest_b') t`)).rows[0].t, null);
  assert.equal((await pool.query(`select count(*) from ${table}`)).rows[0].count, '2');
  fs.unlinkSync(path.join(dir, '003_bad.sql'));
});
test('a new file is picked up later, and editing an applied file is refused', async () => {
  w('003_c.sql', 'create table migtest_b(id int);'); await run();
  assert.equal((await pool.query(`select count(*) from ${table}`)).rows[0].count, '3');
  w('001_a.sql', 'create table migtest_a(id int, sneaky int);');
  await assert.rejects(run(), /changed after/i);
});
