import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { Pool, PoolClient } from 'pg';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://localhost/wms' });
const app = express();
app.use(cors(), express.json({ limit: '2mb' }));

type Ctx = { cid: number; uid: number; email: string; role: string };

/** Each request runs in one transaction tagged with the company id (used by the optional RLS policies in db/rls.sql). */
async function tx<T>(cid: number | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (cid) await c.query(`select set_config('app.company_id', $1, true)`, [String(cid)]);
    const r = await fn(c); await c.query('COMMIT'); return r;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const fail = (res: Response, e: any) => res.status(400).json({ error: e.code === '23505' ? 'That already exists' : e.message });
/** Public route (signup/login): no company yet. */
const pub = (fn: (c: PoolClient, req: Request) => Promise<unknown>) => (req: Request, res: Response) =>
  tx(null, c => fn(c, req)).then(r => res.json(r)).catch(e => fail(res, e));
/** Signed-in route: the company comes from the database row of the signed-in user, never from the request. */
const route = <T>(fn: (c: PoolClient, x: Ctx, req: Request) => Promise<T>) => (req: Request, res: Response) => {
  const x = (req as any).ctx as Ctx; tx(x.cid, c => fn(c, x, req)).then(r => res.json(r)).catch(e => fail(res, e));
};
async function one(c: PoolClient, sql: string, p: unknown[], what = 'Record') {
  const r = await c.query(sql, p); if (!r.rows[0]) throw new Error(`${what} not found`); return r.rows[0];
}

// --- Auth
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
const SECRET = process.env.JWT_SECRET || (console.warn('JWT_SECRET not set: using a temporary secret, so logins reset on restart'), crypto.randomBytes(32).toString('hex'));
const hash = (pw: string, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
const verify = (pw: string, stored: string) => { const [salt, k] = stored.split(':'); const a = Buffer.from(k, 'hex'), b = crypto.scryptSync(pw, salt, 64); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const tokenFor = (u: { id: number }) => jwt.sign({ id: u.id }, SECRET, { expiresIn: '12h' });

app.post('/auth/signup', pub(async (c, r) => {
  const { company, email, password } = r.body; const em = String(email || '').trim().toLowerCase();
  if (!String(company || '').trim()) throw new Error('Company name required');
  if (!EMAIL.test(em)) throw new Error('A valid email is required');
  if (String(password || '').length < 8) throw new Error('Password needs 8+ characters');
  const co = (await c.query('insert into companies(name) values($1) returning id,name', [company.trim()])).rows[0];
  const u = (await c.query(`insert into users(company_id,email,password_hash,role) values($1,$2,$3,'admin') returning id,email,role`, [co.id, em, hash(password)])).rows[0];
  for (const kind of ['RECV', 'PACK', 'DOCK']) await c.query('insert into locations(company_id,code,barcode,kind) values($1,$2,$2,$2)', [co.id, kind]);
  return { token: tokenFor(u), email: u.email, role: u.role, company: co.name };
}));
app.post('/auth/login', pub(async (c, r) => {
  const u = (await c.query('select u.*, co.name company from users u join companies co on co.id=u.company_id where u.email=$1', [String(r.body.email || '').trim().toLowerCase()])).rows[0];
  if (!u || !verify(String(r.body.password || ''), u.password_hash)) throw new Error('Wrong email or password');
  return { token: tokenFor(u), email: u.email, role: u.role, company: u.company };
}));
app.use(async (req, res, next) => {
  try {
    const t = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET) as { id: number };
    const u = (await pool.query('select id,email,role,company_id from users where id=$1', [t.id])).rows[0]; // read live: role changes and deletions apply at once
    if (!u) throw new Error('gone');
    (req as any).ctx = { cid: u.company_id, uid: u.id, email: u.email, role: u.role } as Ctx; next();
  } catch { res.status(401).json({ error: 'Please sign in' }); }
});
const adminOnly = (req: Request, res: Response, next: NextFunction) =>
  (req as any).ctx.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' });

// --- Users (this company only)
const adminCount = async (c: PoolClient, cid: number) => Number((await c.query(`select count(*) from users where company_id=$1 and role='admin'`, [cid])).rows[0].count);
app.get('/users', adminOnly, route(async (c, x) => (await c.query('select id,email,role from users where company_id=$1 order by email', [x.cid])).rows));
app.post('/users', adminOnly, route(async (c, x, r) => {
  const { email, password, role } = r.body; const em = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(em) || String(password || '').length < 8) throw new Error('A valid email and a password of 8+ characters are required');
  return (await c.query('insert into users(company_id,email,password_hash,role) values($1,$2,$3,$4) returning id,email,role', [x.cid, em, hash(password), role === 'admin' ? 'admin' : 'worker'])).rows[0];
}));
app.patch('/users/:id', adminOnly, route(async (c, x, r) => {
  const u = await one(c, 'select * from users where id=$1 and company_id=$2', [Number(r.params.id), x.cid], 'User'); const { role, password } = r.body;
  if (role && role !== u.role) {
    if (!['admin', 'worker'].includes(role)) throw new Error('Role must be admin or worker');
    if (u.role === 'admin' && (await adminCount(c, x.cid)) <= 1) throw new Error('Keep at least one admin');
    await c.query('update users set role=$2 where id=$1', [u.id, role]);
  }
  if (password) { if (String(password).length < 8) throw new Error('Password needs 8+ characters'); await c.query('update users set password_hash=$2 where id=$1', [u.id, hash(password)]); }
  return { ok: true };
}));
app.delete('/users/:id', adminOnly, route(async (c, x, r) => {
  const u = await one(c, 'select * from users where id=$1 and company_id=$2', [Number(r.params.id), x.cid], 'User');
  if (u.id === x.uid) throw new Error("You can't delete your own account");
  if (u.role === 'admin' && (await adminCount(c, x.cid)) <= 1) throw new Error('Keep at least one admin');
  await c.query('delete from users where id=$1', [u.id]); return { ok: true };
}));

// --- Stock helpers (all scoped by company)
const findItem = (c: PoolClient, x: Ctx, code: string) => one(c, 'select * from items where company_id=$1 and (barcode=$2 or sku=$2)', [x.cid, code], 'Item');
const findLoc = (c: PoolClient, x: Ctx, code: string) => one(c, 'select * from locations where company_id=$1 and (barcode=$2 or code=$2)', [x.cid, code], 'Location');
const special = async (c: PoolClient, x: Ctx, kind: string) => (await one(c, 'select id from locations where company_id=$1 and kind=$2', [x.cid, kind], kind + ' location')).id as number;
const findOrder = (c: PoolClient, x: Ctx, no: number, type: string, status?: string) =>
  one(c, `select * from orders where company_id=$1 and number=$2 and type=$3 ${status ? `and status='${status}'` : ''}`, [x.cid, no, type], type === 'PO' ? 'Purchase order' : 'Sales order');

/** Every stock change goes through here: updates stock and writes the ledger. null = outside the warehouse. */
async function move(c: PoolClient, x: Ctx, item: number, from: number | null, to: number | null, qty: number, reason: string, ref: string) {
  if (!(qty > 0)) throw new Error('Quantity must be positive');
  if (from) {
    const r = await c.query('update stock set qty=qty-$4 where company_id=$1 and item_id=$2 and location_id=$3 and qty>=$4', [x.cid, item, from, qty]);
    if (!r.rowCount) throw new Error('Not enough stock at that location');
  }
  if (to) await c.query(`insert into stock(company_id,item_id,location_id,qty) values($1,$2,$3,$4)
    on conflict(item_id,location_id) do update set qty=stock.qty+$4`, [x.cid, item, to, qty]);
  await c.query('insert into movements(company_id,item_id,from_loc,to_loc,qty,reason,ref) values($1,$2,$3,$4,$5,$6,$7)', [x.cid, item, from, to, qty, reason, ref]);
}

// --- Setup data
app.get('/items', route(async (c, x) => (await c.query('select sku,name,barcode from items where company_id=$1 order by sku', [x.cid])).rows));
app.post('/items', adminOnly, route(async (c, x, r) => {
  const sku = String(r.body.sku || '').trim(), name = String(r.body.name || '').trim(); if (!sku || !name) throw new Error('SKU and name required');
  return (await c.query('insert into items(company_id,sku,name,barcode) values($1,$2,$3,$4) returning sku,name,barcode', [x.cid, sku, name, String(r.body.barcode || '').trim() || sku])).rows[0];
}));
app.get('/locations', route(async (c, x) => (await c.query('select code,barcode,kind from locations where company_id=$1 order by code', [x.cid])).rows));
app.post('/locations', adminOnly, route(async (c, x, r) => {
  const code = String(r.body.code || '').trim(); if (!code) throw new Error('Bin code required');
  return (await c.query(`insert into locations(company_id,code,barcode) values($1,$2,$3) returning code,barcode,kind`, [x.cid, code, String(r.body.barcode || '').trim() || code])).rows[0];
}));

app.delete('/items/:sku', adminOnly, route(async (c, x, r) => { // only items that were never used can be deleted
  const it = await one(c, 'select * from items where company_id=$1 and sku=$2', [x.cid, r.params.sku], 'Item');
  const u = (await c.query(`select (select count(*) from stock where item_id=$1 and qty>0) stock, (select count(*) from movements where item_id=$1) moves,
    (select count(*) from order_lines where item_id=$1) orders, (select count(*) from count_lines where item_id=$1) counts`, [it.id])).rows[0];
  if (+u.stock) throw new Error(`${it.sku} still has stock, so it can't be deleted`);
  if (+u.moves || +u.orders || +u.counts) throw new Error(`${it.sku} has order or stock history, so it can't be deleted`);
  await c.query('delete from stock where item_id=$1', [it.id]); await c.query('delete from items where id=$1', [it.id]); return { ok: true };
}));
app.delete('/locations/:code', adminOnly, route(async (c, x, r) => { // storage bins only, and only if never used
  const l = await one(c, 'select * from locations where company_id=$1 and code=$2', [x.cid, r.params.code], 'Location');
  if (l.kind !== 'STORAGE') throw new Error(`${l.code} is a built-in location and can't be deleted`);
  const u = (await c.query(`select (select count(*) from stock where location_id=$1 and qty>0) stock, (select count(*) from movements where from_loc=$1 or to_loc=$1) moves,
    (select count(*) from count_lines where location_id=$1) counts`, [l.id])).rows[0];
  if (+u.stock) throw new Error(`${l.code} still has stock, so it can't be deleted`);
  if (+u.moves || +u.counts) throw new Error(`${l.code} has stock history, so it can't be deleted`);
  await c.query('delete from stock where location_id=$1', [l.id]); await c.query('delete from locations where id=$1', [l.id]); return { ok: true };
}));

// --- CSV import: items + opening stock in one file. All-or-nothing; ?dry check rolls back.
class Dry { constructor(public result: unknown) {} }
type ImpRow = { line: number; sku?: string; name?: string; barcode?: string; bin?: string; qty?: string | number };
async function doImport(c: PoolClient, x: Ctx, rows: ImpRow[]) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('The file has no data rows');
  if (rows.length > 5000) throw new Error('Please import 5,000 rows or fewer at a time');
  const items = new Map<string, { id: number }>(), byBarcode = new Map<string, string>(), bins = new Map<string, { id: number; kind: string }>();
  for (const i of (await c.query('select id,sku,barcode from items where company_id=$1', [x.cid])).rows) { items.set(i.sku, i); byBarcode.set(i.barcode, i.sku); }
  for (const l of (await c.query('select id,code,kind from locations where company_id=$1', [x.cid])).rows) bins.set(l.code, l);
  const clean = rows.map(r => ({ line: r.line, sku: String(r.sku ?? '').trim(), name: String(r.name ?? '').trim(), barcode: String(r.barcode ?? '').trim(), bin: String(r.bin ?? '').trim(), qty: String(r.qty ?? '').trim() }));
  const nameOf = (sku: string) => clean.find(o => o.sku === sku && o.name)?.name || '';
  const errors: { line: number; message: string }[] = [], seen = new Map<string, string>();
  const err = (line: number, message: string) => errors.push({ line, message });
  for (const r of clean) {
    if (!r.sku) { err(r.line, 'SKU is missing'); continue; }
    if (!items.has(r.sku) && !nameOf(r.sku)) err(r.line, `New item ${r.sku} needs a name`);
    const bc = r.barcode || (items.has(r.sku) ? '' : r.sku);
    if (bc) { const owner = byBarcode.get(bc) ?? seen.get(bc); if (owner && owner !== r.sku) err(r.line, `Barcode ${bc} is already used by ${owner}`); seen.set(bc, r.sku); }
    if (r.qty !== '') { const q = Number(r.qty); if (!Number.isInteger(q) || q < 0) err(r.line, 'Quantity must be a whole number, 0 or more'); else if (q > 0 && !r.bin) err(r.line, 'A quantity needs a bin'); }
    const b = bins.get(r.bin); if (b && b.kind !== 'STORAGE') err(r.line, `${r.bin} is a reserved location`);
  }
  const out = { applied: false, created: 0, matched: 0, binsCreated: 0, units: 0, errors };
  if (errors.length) return out;
  const touched = new Set<string>();
  for (const r of clean) {
    let it = items.get(r.sku);
    if (!it) {
      it = (await c.query('insert into items(company_id,sku,name,barcode) values($1,$2,$3,$4) returning id', [x.cid, r.sku, nameOf(r.sku), r.barcode || r.sku])).rows[0];
      items.set(r.sku, it!); touched.add(r.sku); out.created++;
    } else {
      if (!touched.has(r.sku)) { touched.add(r.sku); out.matched++; }
      if (r.name || r.barcode) await c.query(`update items set name=coalesce(nullif($3,''),name), barcode=coalesce(nullif($4,''),barcode) where id=$1 and company_id=$2`, [it.id, x.cid, r.name, r.barcode]);
    }
    const q = Number(r.qty || 0);
    if (q > 0) {
      let b = bins.get(r.bin);
      if (!b) { b = (await c.query(`insert into locations(company_id,code,barcode) values($1,$2,$2) returning id,kind`, [x.cid, r.bin])).rows[0]; bins.set(r.bin, b!); out.binsCreated++; }
      await move(c, x, it!.id, null, b!.id, q, 'OPENING', 'IMPORT'); out.units += q;
    }
  }
  out.applied = true; return out;
}
app.post('/import', adminOnly, (req: Request, res: Response) => {
  const x = (req as any).ctx as Ctx;
  tx(x.cid, async c => { const r = await doImport(c, x, req.body.rows); if (req.body.dry || !r.applied) throw new Dry({ ...r, applied: false }); return r; })
    .then(r => res.json(r)).catch(e => e instanceof Dry ? res.json(e.result) : fail(res, e));
});

// --- Orders (PO = purchase/inbound, SO = sales/outbound). Numbers count up per company.
app.get('/orders', route(async (c, x) => (await c.query(`select o.number,o.type,o.ref,o.status,o.created_at,
  coalesce(json_agg(json_build_object('sku',i.sku,'name',i.name,'qty',l.qty,'done',l.done_qty) order by l.id),'[]') lines
  from orders o join order_lines l on l.order_id=o.id join items i on i.id=l.item_id where o.company_id=$1 group by o.id order by o.number desc`, [x.cid])).rows));
app.post('/orders', adminOnly, route(async (c, x, r) => {
  const lines = (r.body.lines || []) as { item: string; qty: number }[];
  if (!['PO', 'SO'].includes(r.body.type) || !String(r.body.ref || '').trim() || !lines.length) throw new Error('Type, reference and at least one line required');
  await c.query('select pg_advisory_xact_lock($1)', [x.cid]);
  const n = (await c.query('select coalesce(max(number),0)+1 n from orders where company_id=$1', [x.cid])).rows[0].n;
  const o = await one(c, 'insert into orders(company_id,number,type,ref) values($1,$2,$3,$4) returning number,type,ref,status', [x.cid, n, r.body.type, r.body.ref.trim()]);
  const oid = (await one(c, 'select id from orders where company_id=$1 and number=$2', [x.cid, n])).id;
  for (const l of lines) {
    if (!(l.qty > 0)) throw new Error('Line quantities must be positive');
    await c.query('insert into order_lines(company_id,order_id,item_id,qty) values($1,$2,$3,$4)', [x.cid, oid, (await findItem(c, x, l.item)).id, l.qty]);
  }
  return o;
}));

// --- Receiving: goods land in RECV, then are put away to a bin
app.post('/receive', route(async (c, x, r) => {
  const { orderNo, item, qty } = r.body; const it = await findItem(c, x, item), o = await findOrder(c, x, orderNo, 'PO');
  await one(c, 'update order_lines set done_qty=done_qty+$3 where order_id=$1 and item_id=$2 and done_qty+$3<=qty returning id', [o.id, it.id, qty], 'Open line (or over-receipt)');
  await move(c, x, it.id, null, await special(c, x, 'RECV'), qty, 'RECEIVE', `PO${o.number}`);
  if (!(await c.query('select 1 from order_lines where order_id=$1 and done_qty<qty', [o.id])).rowCount) await c.query(`update orders set status='RECEIVED' where id=$1`, [o.id]);
  return { ok: true };
}));
app.post('/putaway', route(async (c, x, r) => {
  const it = await findItem(c, x, r.body.item), to = await findLoc(c, x, r.body.to);
  if (to.kind !== 'STORAGE') throw new Error('Putaway target must be a storage bin');
  await move(c, x, it.id, await special(c, x, 'RECV'), to.id, r.body.qty, 'PUTAWAY', to.code); return { ok: true };
}));

// --- Outbound: pick (bin -> PACK) -> pack -> load (PACK -> DOCK) -> ship (DOCK -> out)
app.post('/pick', route(async (c, x, r) => {
  const { orderNo, item, from, qty } = r.body; const it = await findItem(c, x, item), bin = await findLoc(c, x, from), o = await findOrder(c, x, orderNo, 'SO', 'OPEN');
  await one(c, 'update order_lines set done_qty=done_qty+$3 where order_id=$1 and item_id=$2 and done_qty+$3<=qty returning id', [o.id, it.id, qty], 'Open line (or over-pick)');
  await move(c, x, it.id, bin.id, await special(c, x, 'PACK'), qty, 'PICK', `SO${o.number}`);
  if (!(await c.query('select 1 from order_lines where order_id=$1 and done_qty<qty', [o.id])).rowCount) await c.query(`update orders set status='PICKED' where id=$1`, [o.id]);
  return { ok: true };
}));
const next: Record<string, string> = { PICKED: 'PACKED', PACKED: 'LOADED', LOADED: 'SHIPPED' };
app.post('/orders/:no/advance', route(async (c, x, r) => {
  const o = await findOrder(c, x, Number(r.params.no), 'SO'); const to = next[o.status]; if (!to) throw new Error(`Cannot advance from ${o.status}`);
  const lines = (await c.query('select item_id, done_qty from order_lines where order_id=$1', [o.id])).rows;
  const [pack, dock] = [await special(c, x, 'PACK'), await special(c, x, 'DOCK')];
  for (const l of lines) {
    if (to === 'LOADED') await move(c, x, l.item_id, pack, dock, l.done_qty, 'LOAD', `SO${o.number}`);
    if (to === 'SHIPPED') await move(c, x, l.item_id, dock, null, l.done_qty, 'SHIP', `SO${o.number}`);
  }
  await c.query('update orders set status=$2 where id=$1', [o.id, to]); return { status: to };
}));

// --- Stock adjustment (admin): set the true quantity of an item in a bin
const REASONS = ['CORRECTION', 'DAMAGED', 'LOST', 'FOUND', 'EXPIRED'];
app.post('/adjust', adminOnly, route(async (c, x, r) => {
  const { item, bin, qty, reason, note } = r.body; const q = Number(qty);
  if (!Number.isInteger(q) || q < 0) throw new Error('Quantity must be a whole number, 0 or more');
  if (!REASONS.includes(reason)) throw new Error('Choose a reason');
  const it = await findItem(c, x, item), loc = await findLoc(c, x, bin);
  const before = (await c.query('select qty from stock where company_id=$1 and item_id=$2 and location_id=$3 for update', [x.cid, it.id, loc.id])).rows[0]?.qty ?? 0;
  const d = q - before; if (!d) throw new Error('That is already the recorded quantity');
  const ref = `${reason}${note ? ': ' + String(note).slice(0, 100) : ''}`;
  if (d > 0) await move(c, x, it.id, null, loc.id, d, 'ADJUST', ref); else await move(c, x, it.id, loc.id, null, -d, 'ADJUST', ref);
  return { sku: it.sku, bin: loc.code, before, after: q };
}));

// --- Cycle counts: admin starts one (snapshot of storage bins), staff count blind, admin reviews variances and approves
const findCount = (c: PoolClient, x: Ctx, no: number, status?: string, lock = false) =>
  one(c, `select * from counts where company_id=$1 and number=$2 ${status ? `and status='${status}'` : ''} ${lock ? 'for update' : ''}`, [x.cid, no], 'Count');
app.get('/counts', route(async (c, x) => (await c.query(`select k.number, coalesce(nullif(k.scope,''),'All bins') scope, k.status, k.created_at, count(l.id) lines, count(l.counted) counted
  from counts k left join count_lines l on l.count_id=k.id where k.company_id=$1 group by k.id order by k.number desc`, [x.cid])).rows));
app.post('/counts', adminOnly, route(async (c, x, r) => {
  const scope = String(r.body.scope || '').trim();
  await c.query('select pg_advisory_xact_lock($1,$2)', [x.cid, 2]);
  const n = (await c.query('select coalesce(max(number),0)+1 n from counts where company_id=$1', [x.cid])).rows[0].n;
  const k = await one(c, 'insert into counts(company_id,number,scope,created_by) values($1,$2,$3,$4) returning id,number', [x.cid, n, scope, x.uid]);
  const ins = await c.query(`insert into count_lines(company_id,count_id,item_id,location_id,expected)
    select $1,$2,s.item_id,s.location_id,s.qty from stock s join locations l on l.id=s.location_id
    where s.company_id=$1 and s.qty>0 and l.kind='STORAGE' and starts_with(l.code,$3)`, [x.cid, k.id, scope]);
  if (!ins.rowCount) throw new Error('No stock found in those bins');
  return { number: k.number, lines: ins.rowCount };
}));
app.get('/counts/:no/bins', route(async (c, x, r) => { // what staff see: bins and progress only, never expected quantities
  const k = await findCount(c, x, Number(r.params.no));
  return (await c.query(`select l.code bin, count(cl.counted) counted, count(*) total from count_lines cl join locations l on l.id=cl.location_id
    where cl.count_id=$1 group by l.code order by l.code`, [k.id])).rows;
}));
app.post('/counts/:no/entry', route(async (c, x, r) => { // total counted for one item in one bin; entering it again replaces the earlier number
  const k = await findCount(c, x, Number(r.params.no), 'OPEN', true);
  const it = await findItem(c, x, r.body.item), bin = await findLoc(c, x, r.body.bin); const q = Number(r.body.qty);
  if (!Number.isInteger(q) || q < 0) throw new Error('Quantity must be a whole number, 0 or more');
  if (bin.kind !== 'STORAGE' || !bin.code.startsWith(k.scope)) throw new Error('That bin is not part of this count');
  await c.query(`insert into count_lines(company_id,count_id,item_id,location_id,expected,counted)
    values($1,$2,$3,$4,(select coalesce(sum(qty),0) from stock where company_id=$1 and item_id=$3 and location_id=$4),$5)
    on conflict(count_id,item_id,location_id) do update set counted=$5`, [x.cid, k.id, it.id, bin.id, q]);
  return { ok: true };
}));
app.get('/counts/:no', adminOnly, route(async (c, x, r) => {
  const k = await findCount(c, x, Number(r.params.no));
  return (await c.query(`select l.code bin, i.sku, i.name, cl.expected, cl.counted, coalesce(s.qty,0) system,
    case when $2 = 'APPROVED' then cl.applied when cl.counted is null then null else cl.counted - coalesce(s.qty,0) end change
    from count_lines cl join items i on i.id=cl.item_id join locations l on l.id=cl.location_id
    left join stock s on s.item_id=cl.item_id and s.location_id=cl.location_id where cl.count_id=$1 order by l.code,i.sku`, [k.id, k.status])).rows;
}));
app.post('/counts/:no/approve', adminOnly, route(async (c, x, r) => { // sets each counted line to what was counted (change measured against stock right now)
  const k = await findCount(c, x, Number(r.params.no), 'OPEN', true);
  const lines = (await c.query(`select cl.id,cl.item_id,cl.location_id,cl.counted,coalesce(s.qty,0) sys from count_lines cl
    left join stock s on s.item_id=cl.item_id and s.location_id=cl.location_id where cl.count_id=$1`, [k.id])).rows;
  const out = { adjusted: 0, gained: 0, lost: 0, skipped: 0 };
  for (const l of lines) {
    const counted = l.counted ?? (r.body.zeroUncounted ? 0 : null);
    if (counted === null) { out.skipped++; continue; }
    const d = counted - l.sys;
    if (d > 0) { await move(c, x, l.item_id, null, l.location_id, d, 'COUNT', `CNT${k.number}`); out.gained += d; }
    else if (d < 0) { await move(c, x, l.item_id, l.location_id, null, -d, 'COUNT', `CNT${k.number}`); out.lost += -d; }
    if (d) out.adjusted++;
    await c.query('update count_lines set applied=$2 where id=$1', [l.id, d]);
  }
  await c.query(`update counts set status='APPROVED', closed_at=now() where id=$1`, [k.id]);
  return out;
}));
app.post('/counts/:no/cancel', adminOnly, route(async (c, x, r) => {
  const k = await findCount(c, x, Number(r.params.no), 'OPEN', true);
  await c.query(`update counts set status='CANCELLED', closed_at=now() where id=$1`, [k.id]); return { ok: true };
}));

// --- Reports
app.get('/reports/stock', route(async (c, x) => (await c.query(`select i.sku,i.name,l.code location,l.kind,s.qty from stock s
  join items i on i.id=s.item_id join locations l on l.id=s.location_id where s.company_id=$1 and s.qty>0 order by i.sku,l.code`, [x.cid])).rows));
app.get('/reports/movements', adminOnly, route(async (c, x) => (await c.query(`select m.id,m.created_at,i.sku,f.code "from",t.code "to",m.qty,m.reason,m.ref from movements m
  join items i on i.id=m.item_id left join locations f on f.id=m.from_loc left join locations t on t.id=m.to_loc where m.company_id=$1 order by m.id desc limit 200`, [x.cid])).rows));

export { app, pool }; // src/main.ts starts the server; tests import the app directly
