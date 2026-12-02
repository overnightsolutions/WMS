/**
 * Tenant-isolation tests: two companies, and every kind of attempt by one to see or change the other's data.
 * Run against a THROWAWAY database whose name ends in _test:
 *   createdb wms_test
 *   DATABASE_URL=postgres://localhost/wms_test npm test
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

const tag = 'isotest-' + Date.now();
let base = '', server: any, pool: any, idB = 0;
const T: Record<string, string> = {};
type A = [string | null, string, string, unknown?];

async function call(token: string | null, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
async function ok(...a: A) { const r = await call(...a); assert.equal(r.status, 200, `${a[1]} ${a[2]} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; }
async function notFound(...a: A) { const r = await call(...a); assert.equal(r.status, 400, `${a[1]} ${a[2]} should fail, got ${r.status}`); assert.match(r.body?.error ?? '', /not found/i, `${a[1]} ${a[2]}: ${r.body?.error}`); }
async function status(code: number, ...a: A) { const r = await call(...a); assert.equal(r.status, code, `${a[1]} ${a[2]} -> ${r.status} ${JSON.stringify(r.body)}`); return r; }
const login = async (email: string, password: string) => (await ok(null, 'POST', '/auth/login', { email, password })).token as string;
const qty = async (t: string, sku: string) => (await ok(t, 'GET', '/reports/stock')).filter((r: any) => r.sku === sku).reduce((n: number, r: any) => n + r.qty, 0);
const mail = (n: string) => `${n}-${tag}@iso.test`;

before(async () => {
  if (!/_test$/.test((process.env.DATABASE_URL || '').split('?')[0])) throw new Error('Refusing to run: DATABASE_URL must point at a database whose name ends in _test');
  process.env.JWT_SECRET = 'test-secret';
  const m = await import('../src/index'); pool = m.pool;
  await (await import('../src/migrate')).migrate(pool); // tests build the schema from the real migrations
  server = m.app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const c of ['a', 'b']) T['admin' + c.toUpperCase()] = (await ok(null, 'POST', '/auth/signup', { company: `${tag}-${c}`, email: mail(c), password: 'password-' + c })).token;
  idB = (await pool.query('select id from companies where name=$1', [`${tag}-b`])).rows[0].id;
  const a = T.adminA, b = T.adminB;
  await ok(a, 'POST', '/items', { sku: 'WID-1', name: 'Widget', barcode: '1000001' });
  await ok(a, 'POST', '/items', { sku: 'GAD-2', name: 'Gadget', barcode: '1000002' });
  await ok(a, 'POST', '/locations', { code: 'A-01-01' });
  await ok(a, 'POST', '/orders', { type: 'PO', ref: 'Supplier A', lines: [{ item: 'WID-1', qty: 10 }] }); // number 1
  await ok(a, 'POST', '/orders', { type: 'SO', ref: 'Customer A', lines: [{ item: 'WID-1', qty: 3 }] });  // number 2
  await ok(a, 'POST', '/receive', { orderNo: 1, item: 'WID-1', qty: 10 });
  await ok(a, 'POST', '/putaway', { item: 'WID-1', to: 'A-01-01', qty: 10 });
  // Company B deliberately reuses A's SKU and barcode: allowed, because uniqueness is per company.
  await ok(b, 'POST', '/items', { sku: 'WID-1', name: 'B Widget', barcode: '1000001' });
  await ok(b, 'POST', '/locations', { code: 'B-01-01' });
  await ok(a, 'POST', '/users', { email: mail('worker'), password: 'worker-pass-1', role: 'worker' });
  T.workerA = await login(mail('worker'), 'worker-pass-1');
});
after(async () => {
  try { await pool.query('delete from companies where name like $1', [tag + '-%']); }
  finally { server.closeAllConnections?.(); server.close(); await pool.end(); }
});

test('missing, malformed, wrongly signed and unknown-user tokens are rejected', async () => {
  await status(401, null, 'GET', '/items');
  await status(401, 'not-a-token', 'GET', '/items');
  await status(401, jwt.sign({ id: 1 }, 'some-other-secret'), 'GET', '/items');
  await status(401, jwt.sign({ id: 2147483000 }, 'test-secret'), 'GET', '/items');
  assert.equal((await call(null, 'POST', '/auth/login', { email: mail('a'), password: 'wrong' })).status, 400);
  assert.equal((await ok(null, 'POST', '/auth/login', { email: mail('a'), password: 'password-a' })).company, `${tag}-a`);
});

test('master data is separate, and the same SKU/barcode can exist in both companies', async () => {
  const [ia, ib] = [await ok(T.adminA, 'GET', '/items'), await ok(T.adminB, 'GET', '/items')];
  assert.deepEqual(ia.map((i: any) => i.sku).sort(), ['GAD-2', 'WID-1']);
  assert.deepEqual(ib.map((i: any) => i.name), ['B Widget']);
  assert.equal(ia.find((i: any) => i.sku === 'WID-1').name, 'Widget');
  const [la, lb] = [await ok(T.adminA, 'GET', '/locations'), await ok(T.adminB, 'GET', '/locations')];
  assert.ok(la.some((l: any) => l.code === 'A-01-01') && !la.some((l: any) => l.code === 'B-01-01'));
  assert.ok(lb.some((l: any) => l.code === 'B-01-01') && !lb.some((l: any) => l.code === 'A-01-01'));
});

test('orders are numbered per company and not visible across companies', async () => {
  assert.deepEqual((await ok(T.adminA, 'GET', '/orders')).map((o: any) => o.number).sort(), [1, 2]);
  assert.deepEqual(await ok(T.adminB, 'GET', '/orders'), []);
  assert.equal((await ok(T.adminB, 'POST', '/orders', { type: 'PO', ref: 'Supplier B', lines: [{ item: 'WID-1', qty: 5 }] })).number, 1);
  assert.equal((await ok(T.adminB, 'GET', '/orders')).length, 1);
  assert.equal((await ok(T.adminA, 'GET', '/orders')).length, 2);
});

test("company B sees none of A's stock or movements", async () => {
  assert.equal(await qty(T.adminA, 'WID-1'), 10);
  assert.deepEqual(await ok(T.adminB, 'GET', '/reports/stock'), []);
  assert.deepEqual(await ok(T.adminB, 'GET', '/reports/movements'), []);
  assert.ok((await ok(T.adminA, 'GET', '/reports/movements')).length >= 2);
});

test("company B cannot act on A's bins, items or orders", async () => {
  const b = T.adminB;
  await notFound(b, 'POST', '/putaway', { item: 'WID-1', to: 'A-01-01', qty: 1 });          // A's bin
  await notFound(b, 'POST', '/putaway', { item: 'GAD-2', to: 'B-01-01', qty: 1 });          // A's item
  await notFound(b, 'POST', '/receive', { orderNo: 2, item: 'WID-1', qty: 1 });             // A's order number
  await notFound(b, 'POST', '/pick', { orderNo: 2, from: 'B-01-01', item: 'WID-1', qty: 1 });
  await notFound(b, 'POST', '/orders/2/advance', {});
  await notFound(b, 'POST', '/adjust', { bin: 'A-01-01', item: 'WID-1', qty: 0, reason: 'LOST' });
  await notFound(b, 'POST', '/orders', { type: 'SO', ref: 'x', lines: [{ item: 'GAD-2', qty: 1 }] });
  assert.equal(await qty(T.adminA, 'WID-1'), 10, "A's stock must be untouched");
});

test('users are separate and B cannot change or delete A\'s users', async () => {
  const au = await ok(T.adminA, 'GET', '/users'), bu = await ok(T.adminB, 'GET', '/users');
  assert.equal(au.length, 2); assert.equal(bu.length, 1); assert.equal(bu[0].email, mail('b'));
  const w = au.find((u: any) => u.email === mail('worker'));
  await notFound(T.adminB, 'PATCH', '/users/' + w.id, { role: 'admin' });
  await notFound(T.adminB, 'PATCH', '/users/' + w.id, { password: 'hacked-password' });
  await notFound(T.adminB, 'DELETE', '/users/' + w.id);
  await login(mail('worker'), 'worker-pass-1');                                              // password unchanged
  await status(403, T.workerA, 'GET', '/users');                                             // still a worker
});

test('CSV import is scoped to the importing company', async () => {
  const r = await ok(T.adminB, 'POST', '/import', { rows: [{ line: 2, sku: 'WID-1', bin: 'B-01-01', qty: '5' }, { line: 3, sku: 'NEW-9', name: 'B New', barcode: '1000002', bin: 'B-01-01', qty: '2' }] });
  assert.equal(r.applied, true); assert.deepEqual(r.errors, []);                             // barcode 1000002 is A's, still free for B
  assert.equal(await qty(T.adminB, 'WID-1'), 5);
  assert.equal(await qty(T.adminA, 'WID-1'), 10);
  assert.equal((await ok(T.adminA, 'GET', '/items')).some((i: any) => i.sku === 'NEW-9'), false);
  const dup = await ok(T.adminB, 'POST', '/import', { rows: [{ line: 2, sku: 'OTHER', name: 'x', barcode: '1000001' }] }); // clashes inside B itself
  assert.equal(dup.applied, false); assert.equal(dup.errors.length, 1);
});

test('cycle counts are isolated, and the same count number can exist in both companies', async () => {
  const ca = await ok(T.adminA, 'POST', '/counts', { scope: '' });
  assert.equal(ca.number, 1);
  assert.deepEqual(await ok(T.adminB, 'GET', '/counts'), []);
  const b = T.adminB;
  await notFound(b, 'GET', '/counts/1'); await notFound(b, 'GET', '/counts/1/bins');
  await notFound(b, 'POST', '/counts/1/entry', { item: 'WID-1', bin: 'B-01-01', qty: 1 });
  await notFound(b, 'POST', '/counts/1/approve', {}); await notFound(b, 'POST', '/counts/1/cancel', {});
  assert.equal((await ok(b, 'POST', '/counts', { scope: '' })).number, 1);                  // B's own count 1
  await ok(b, 'POST', '/counts/1/entry', { item: 'WID-1', bin: 'B-01-01', qty: 4 });
  await ok(b, 'POST', '/counts/1/approve', {});
  assert.equal(await qty(T.adminB, 'WID-1'), 4);
  assert.equal(await qty(T.adminA, 'WID-1'), 10, "approving B's count must not touch A");
  assert.equal((await ok(T.adminA, 'GET', '/counts')).find((c: any) => c.number === 1).status, 'OPEN');
});

test('workers are blocked from admin routes but can count blind', async () => {
  const w = T.workerA;
  await status(403, w, 'POST', '/items', { sku: 'X', name: 'X' });
  await status(403, w, 'POST', '/locations', { code: 'X' });
  await status(403, w, 'POST', '/orders', { type: 'PO', ref: 'x', lines: [{ item: 'WID-1', qty: 1 }] });
  await status(403, w, 'POST', '/users', { email: mail('x'), password: 'password-x' });
  await status(403, w, 'POST', '/adjust', { bin: 'A-01-01', item: 'WID-1', qty: 0, reason: 'LOST' });
  await status(403, w, 'POST', '/import', { rows: [{ line: 2, sku: 'WID-1' }] });
  await status(403, w, 'POST', '/counts', { scope: '' });
  await status(403, w, 'GET', '/reports/movements');
  await status(403, w, 'GET', '/counts/1');                                                  // would reveal expected quantities
  await status(403, w, 'POST', '/counts/1/approve', {});
  await ok(w, 'GET', '/orders');
  const bins = await ok(w, 'GET', '/counts/1/bins'); assert.ok(bins.length >= 1); assert.ok(!('expected' in bins[0]));
  await ok(w, 'POST', '/counts/1/entry', { item: 'WID-1', bin: 'A-01-01', qty: 9 });
  const ap = await ok(T.adminA, 'POST', '/counts/1/approve', {});
  assert.equal(ap.lost, 1);
  assert.equal(await qty(T.adminA, 'WID-1'), 9);
  assert.equal(await qty(T.adminB, 'WID-1'), 4, 'B unaffected by A\'s approval');
});

test('a company id sent by the client is ignored', async () => {
  await ok(T.adminA, 'POST', '/items', { sku: 'SNEAK-1', name: 'Sneaky', company_id: idB, companyId: idB });
  await ok(T.adminA, 'POST', '/users', { email: mail('sneak'), password: 'sneak-pass-1', role: 'worker', company_id: idB });
  assert.ok((await ok(T.adminA, 'GET', '/items')).some((i: any) => i.sku === 'SNEAK-1'));
  assert.ok(!(await ok(T.adminB, 'GET', '/items')).some((i: any) => i.sku === 'SNEAK-1'));
  assert.ok((await ok(T.adminA, 'GET', '/users')).some((u: any) => u.email === mail('sneak')));
  assert.ok(!(await ok(T.adminB, 'GET', '/users')).some((u: any) => u.email === mail('sneak')));
});

test('deleted users and demoted admins lose access immediately; each company keeps an admin', async () => {
  const a = T.adminA;
  await ok(a, 'POST', '/users', { email: mail('tmp'), password: 'tmp-password-1', role: 'worker' });
  const tmp = await login(mail('tmp'), 'tmp-password-1');
  await ok(tmp, 'GET', '/items');
  let users = await ok(a, 'GET', '/users');
  await ok(a, 'DELETE', '/users/' + users.find((u: any) => u.email === mail('tmp')).id);
  await status(401, tmp, 'GET', '/items');
  await ok(a, 'POST', '/users', { email: mail('admin2'), password: 'admin2-pass-1', role: 'admin' });
  const adm2 = await login(mail('admin2'), 'admin2-pass-1'); await ok(adm2, 'GET', '/users');
  users = await ok(a, 'GET', '/users');
  await ok(a, 'PATCH', '/users/' + users.find((u: any) => u.email === mail('admin2')).id, { role: 'worker' });
  await status(403, adm2, 'GET', '/users');
  const me = users.find((u: any) => u.email === mail('a')).id;
  assert.match((await status(400, a, 'PATCH', '/users/' + me, { role: 'worker' })).body.error, /at least one admin/i);
  assert.match((await status(400, a, 'DELETE', '/users/' + me)).body.error, /own account/i);
  assert.equal((await ok(T.adminB, 'GET', '/users')).length, 1, "B's users unaffected");
});

test('items and bins can be deleted only by their own admin, and only when never used', async () => {
  const a = T.adminA, b = T.adminB;
  await ok(a, 'POST', '/items', { sku: 'TMP-1', name: 'Temp' }); await ok(a, 'POST', '/locations', { code: 'TMP-BIN' });
  await notFound(b, 'DELETE', '/items/TMP-1'); await notFound(b, 'DELETE', '/locations/TMP-BIN');
  await status(403, T.workerA, 'DELETE', '/items/TMP-1'); await status(403, T.workerA, 'DELETE', '/locations/TMP-BIN');
  await ok(a, 'DELETE', '/items/TMP-1'); await ok(a, 'DELETE', '/locations/TMP-BIN');
  assert.ok(!(await ok(a, 'GET', '/items')).some((i: any) => i.sku === 'TMP-1'));
  assert.match((await status(400, a, 'DELETE', '/items/WID-1')).body.error, /stock|history/i);
  assert.match((await status(400, a, 'DELETE', '/locations/A-01-01')).body.error, /stock|history/i);
  assert.match((await status(400, a, 'DELETE', '/locations/RECV')).body.error, /built-in/i);
  assert.ok((await ok(b, 'GET', '/items')).some((i: any) => i.sku === 'WID-1'), "B's WID-1 untouched");
});
