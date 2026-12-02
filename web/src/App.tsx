import { useEffect, useState, useCallback, FormEvent } from 'react';
import { parseCsv, toRows } from './csv';

type Row = Record<string, any>;
const getToken = () => localStorage.getItem('wms_token') || '';
async function api(path: string, body?: unknown, method?: string) {
  const headers: Record<string, string> = { Authorization: 'Bearer ' + getToken() }; if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api' + path, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (r.status === 401 && !path.startsWith('/auth')) { localStorage.removeItem('wms_token'); window.dispatchEvent(new Event('wms-logout')); }
  if (!r.ok) throw new Error(j.error); return j;
}
function useData(path: string) {
  const [d, setD] = useState<Row[]>([]); const load = useCallback(() => { api(path).then(setD).catch(() => {}); }, [path]);
  useEffect(load, [load]); return [d, load] as const;
}
function Table({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p>Nothing here yet.</p>;
  const cols = Object.keys(rows[0]).filter(k => typeof rows[0][k] !== 'object');
  return <div className="tbl"><table><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c}>{String(r[c] ?? '')}</td>)}</tr>)}</tbody></table></div>;
}
/** Keyboard-wedge scanners type the code then press Enter: Enter moves focus to the next field. */
function Scan(p: { label: string; v: string; set: (s: string) => void; type?: string }) {
  return <label>{p.label}<input value={p.v} type={p.type} inputMode={p.type ? 'numeric' : undefined} autoComplete="off"
    onChange={e => p.set(e.target.value)}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const f = e.currentTarget.closest('form')!.elements; const i = Array.prototype.indexOf.call(f, e.currentTarget); (f[i + 1] as HTMLElement)?.focus(); } }} /></label>;
}
function Action({ title, fields, run, done, button }: { title: string; fields: [string, string, string?][]; run: (v: Row) => Promise<unknown>; done: () => void; button: string }) {
  const [v, setV] = useState<Row>({}); const [m, setM] = useState<{ ok: boolean; t: string } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try { await run(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'qty' || k === 'orderNo' ? Number(x) : x]))); setM({ ok: true, t: 'Done' }); setV({}); done(); }
    catch (x: any) { setM({ ok: false, t: x.message }); }
  };
  return <section><h2>{title}</h2>{m && <div className={'msg ' + (m.ok ? 'ok' : 'err')}>{m.t}</div>}
    <form onSubmit={submit}>{fields.map(([k, l, t]) => <Scan key={k} label={l} type={t} v={v[k] ?? ''} set={s => setV({ ...v, [k]: s })} />)}
      <button className="act">{button}</button></form></section>;
}

function Main({ user, logout }: { user: string; logout: () => void }) {
  const admin = localStorage.getItem('wms_role') === 'admin';
  const tabs = admin ? ['Receive', 'Putaway', 'Pick', 'Ship', 'Count', 'Orders', 'Stock', 'Movements', 'Review counts', 'Adjust', 'Import', 'Setup', 'Users'] : ['Receive', 'Putaway', 'Pick', 'Ship', 'Count'];
  const [tab, setTab] = useState('Receive');
  const [orders, loadO] = useData('/orders'); const [stock, loadS] = useData('/reports/stock'); const [moves, loadM] = useData('/reports/movements');
  const refresh = () => { loadO(); loadS(); loadM(); };
  const po = orders.filter(o => o.type === 'PO'), so = orders.filter(o => o.type === 'SO');
  const next: Row = { PICKED: 'Pack', PACKED: 'Load on dock', LOADED: 'Ship' };
  return <><nav><b style={{ color: '#fff', padding: '10px' }}>{localStorage.getItem('wms_company')}</b>{tabs.map(t =>
    <button key={t} className={t === tab ? 'on' : ''} onClick={() => { setTab(t); refresh(); }}>{t}</button>)}
    <button style={{ marginLeft: 'auto' }} onClick={logout}>Sign out {user}</button></nav><main>
    {tab === 'Receive' && <><Action title="Receive goods" button="Receive" done={refresh} run={v => api('/receive', v)}
      fields={[['orderNo', 'Purchase order #', 'number'], ['item', 'Scan item'], ['qty', 'Quantity', 'number']]} />
      <section><h2>Open purchase orders</h2><Table rows={po.filter(o => o.status === 'OPEN').map(({ lines, ...r }) => r)} /></section></>}
    {tab === 'Putaway' && <><Action title="Put away to bin" button="Put away" done={refresh} run={v => api('/putaway', v)}
      fields={[['item', 'Scan item'], ['to', 'Scan bin'], ['qty', 'Quantity', 'number']]} />
      <section><h2>Waiting in receiving</h2><Table rows={stock.filter(s => s.kind === 'RECV')} /></section></>}
    {tab === 'Pick' && <><Action title="Pick for order" button="Confirm pick" done={refresh} run={v => api('/pick', v)}
      fields={[['orderNo', 'Sales order #', 'number'], ['from', 'Scan bin'], ['item', 'Scan item'], ['qty', 'Quantity', 'number']]} />
      <section><h2>Open sales orders</h2>{so.filter(o => o.status === 'OPEN').map(o => <div key={o.number}><b>#{o.number} {o.ref}</b>
        <Table rows={o.lines} /></div>)}</section></>}
    {tab === 'Ship' && <section><h2>Pack, load and ship</h2>{so.filter(o => next[o.status]).map(o => <div key={o.number}>
      <b>#{o.number} {o.ref}</b> ({o.status})<button className="act" onClick={() => api(`/orders/${o.number}/advance`, {}).then(refresh)}>{next[o.status]}</button></div>)}
      {!so.some(o => next[o.status]) && <p>No picked orders yet.</p>}</section>}
    {tab === 'Users' && admin && <Users me={user} />}
    {tab === 'Setup' && admin && <Setup />}
    {tab === 'Import' && admin && <Import done={refresh} />}
    {tab === 'Count' && <Count />}
    {tab === 'Review counts' && admin && <Review done={refresh} />}
    {tab === 'Adjust' && admin && <Adjust done={refresh} />}
    {tab === 'Orders' && admin && <NewOrder done={refresh} orders={orders} />}
    {tab === 'Stock' && admin && <section><h2>Stock on hand</h2><Table rows={stock} /></section>}
    {tab === 'Movements' && admin && <section><h2>Latest movements</h2><Table rows={moves} /></section>}
  </main></>;
}

function NewOrder({ done, orders }: { done: () => void; orders: Row[] }) {
  const [type, setType] = useState('SO'); const [ref, setRef] = useState(''); const [item, setItem] = useState(''); const [qty, setQty] = useState('');
  const [err, setErr] = useState('');
  const create = async (e: FormEvent) => { e.preventDefault(); setErr('');
    try { await api('/orders', { type, ref, lines: [{ item, qty: Number(qty) }] }); setRef(''); setItem(''); setQty(''); done(); } catch (x: any) { setErr(x.message); } };
  return <><section><h2>New order (one line; add more lines via the API)</h2>{err && <div className="msg err">{err}</div>}
    <form onSubmit={create}><select value={type} onChange={e => setType(e.target.value)}><option value="SO">Sales order (outbound)</option><option value="PO">Purchase order (inbound)</option></select>
      <Scan label="Reference / customer" v={ref} set={setRef} /><Scan label="Item SKU or barcode" v={item} set={setItem} /><Scan label="Quantity" type="number" v={qty} set={setQty} />
      <button className="act">Create order</button></form></section>
    <section><h2>All orders</h2><Table rows={orders.map(({ lines, ...r }) => r)} /></section></>;
}

function Count() {
  const [counts, load] = useData('/counts'); const open = counts.filter(c => c.status === 'OPEN');
  const [no, setNo] = useState(''); const [bins, setBins] = useState<Row[]>([]);
  const sel = open.some(c => String(c.number) === no) ? no : String(open[0]?.number ?? '');
  const loadBins = useCallback(() => { if (sel) api(`/counts/${sel}/bins`).then(setBins).catch(() => {}); }, [sel]);
  useEffect(loadBins, [loadBins]);
  if (!open.length) return <section><h2>Cycle count</h2><p>No count is open. An admin starts one under Review counts.</p></section>;
  return <><section><h2>Cycle count</h2><label>Count<select value={sel} onChange={e => setNo(e.target.value)}>
      {open.map(c => <option key={c.number} value={c.number}>#{c.number} - {c.scope}</option>)}</select></label>
      <p>Count what is physically in the bin. Enter the total for each item; entering it again replaces the earlier number.</p></section>
    <Action title="Enter what you counted" button="Save count" done={() => { load(); loadBins(); }} run={v => api(`/counts/${sel}/entry`, v)}
      fields={[['bin', 'Scan bin'], ['item', 'Scan item'], ['qty', 'Quantity counted', 'number']]} />
    <section><h2>Bins in this count</h2><Table rows={bins} /></section></>;
}
function Review({ done }: { done: () => void }) {
  const [counts, load] = useData('/counts'); const [scope, setScope] = useState(''); const [sel, setSel] = useState(''); const [lines, setLines] = useState<Row[]>([]);
  const [zero, setZero] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const loadLines = useCallback(() => { if (sel) api('/counts/' + sel).then(setLines).catch(() => setLines([])); else setLines([]); }, [sel]);
  useEffect(loadLines, [loadLines]);
  const run = async (p: Promise<any>, ok: (r: any) => string) => { try { const r = await p; setMsg({ ok: true, t: ok(r) }); load(); loadLines(); done(); } catch (x: any) { setMsg({ ok: false, t: x.message }); } };
  const c = counts.find(k => String(k.number) === sel); const isOpen = c?.status === 'OPEN';
  const uncounted = lines.filter(l => l.counted == null).length;
  const changes = lines.filter(l => (l.counted != null || zero) && (l.counted ?? 0) !== l.system).length;
  return <>{msg && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.t}</div>}
    <section><h2>Start a cycle count</h2><p>Takes a snapshot of the stock in storage bins. Staff then count blind on the Count tab.</p>
      <Scan label="Only bins starting with (blank = all bins)" v={scope} set={setScope} />
      <button className="act" onClick={() => run(api('/counts', { scope }), r => { setSel(String(r.number)); return `Count #${r.number} started with ${r.lines} lines.`; })}>Start count</button></section>
    <section><h2>Review a count</h2><label>Count<select value={sel} onChange={e => { setSel(e.target.value); setMsg(null); }}><option value="">Choose a count</option>
      {counts.map(k => <option key={k.number} value={k.number}>#{k.number} - {k.scope} - {k.status} ({k.counted}/{k.lines} counted)</option>)}</select></label>
      {sel && <><Table rows={lines} />
        {isOpen && <><label style={{ display: 'block', margin: '8px 0' }}><input type="checkbox" style={{ width: 'auto' }} checked={zero} onChange={e => setZero(e.target.checked)} /> Treat {uncounted} uncounted line(s) as zero</label>
          <button className="act" onClick={() => { if (window.confirm(`Apply ${changes} change(s) to stock? This cannot be undone.`)) run(api(`/counts/${sel}/approve`, { zeroUncounted: zero }), r => `Approved: ${r.adjusted} lines adjusted (+${r.gained} / -${r.lost} units), ${r.skipped} skipped.`); }}>Approve and update stock</button>
          <button className="sm" onClick={() => { if (window.confirm('Cancel this count? No stock will change.')) run(api(`/counts/${sel}/cancel`, {}), () => 'Count cancelled.'); }}>Cancel count</button></>}</>}
    </section></>;
}
const REASONS = ['CORRECTION', 'DAMAGED', 'LOST', 'FOUND', 'EXPIRED'];
function Adjust({ done }: { done: () => void }) {
  const [f, setF] = useState({ bin: '', item: '', qty: '', reason: 'CORRECTION', note: '' }); const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const submit = async (e: FormEvent) => { e.preventDefault();
    try { const r = await api('/adjust', { ...f, qty: Number(f.qty) }); setMsg({ ok: true, t: `${r.sku} in ${r.bin}: ${r.before} to ${r.after}` }); setF({ ...f, item: '', qty: '', note: '' }); done(); }
    catch (x: any) { setMsg({ ok: false, t: x.message }); } };
  return <section><h2>Adjust stock</h2><p>Set the true quantity of an item in a bin. The change and reason are kept in Movements.</p>
    {msg && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.t}</div>}
    <form onSubmit={submit}><Scan label="Scan bin" v={f.bin} set={bin => setF({ ...f, bin })} /><Scan label="Scan item" v={f.item} set={item => setF({ ...f, item })} />
      <Scan label="Actual quantity now in the bin" type="number" v={f.qty} set={qty => setF({ ...f, qty })} />
      <label>Reason<select value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })}>{REASONS.map(r => <option key={r} value={r}>{r[0] + r.slice(1).toLowerCase()}</option>)}</select></label>
      <Scan label="Note (optional)" v={f.note} set={note => setF({ ...f, note })} /><button className="act">Adjust stock</button></form></section>;
}
function Import({ done }: { done: () => void }) {
  const [rows, setRows] = useState<Row[]>([]); const [cols, setCols] = useState<string[]>([]); const [res, setRes] = useState<Row | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null); const [busy, setBusy] = useState(false);
  const run = async (data: Row[], dry: boolean) => {
    setBusy(true);
    try { const out = await api('/import', { rows: data, dry }); setRes(out); if (out.applied) { setMsg({ ok: true, t: 'Import complete.' }); done(); } }
    catch (x: any) { setMsg({ ok: false, t: x.message }); }
    setBusy(false);
  };
  const pick = async (f?: File) => {
    if (!f) return; setMsg(null); setRes(null); setRows([]);
    if (/\.xlsx?$/i.test(f.name)) return setMsg({ ok: false, t: 'Please save the spreadsheet as CSV first (File > Save As > CSV), then upload that.' });
    const r = toRows(parseCsv(await f.text()));
    if ('error' in r) return setMsg({ ok: false, t: r.error });
    setCols(r.cols); setRows(r.data); run(r.data, true);
  };
  const template = () => { const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['sku,name,barcode,bin,qty\nWID-1,Widget,1000001,A-01-01,50\nGAD-2,Gadget,,A-01-02,20\n'], { type: 'text/csv' })); a.download = 'wms-import-template.csv'; a.click(); };
  const bad = res && res.errors.length > 0;
  return <section><h2>Import items and opening stock</h2>
    <p>Upload a CSV with a header row. Required column: <b>sku</b>. Optional: <b>name</b> (needed for new items), <b>barcode</b>, <b>bin</b>, <b>qty</b>. New bins are created automatically.
      Quantities are <b>added</b> to stock, so load opening stock only once.</p>
    <button className="sm" onClick={template}>Download template</button>
    <input type="file" accept=".csv,.txt,text/csv" onChange={e => pick(e.target.files?.[0])} />
    {msg && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.t}</div>}
    {rows.length > 0 && <p>Read {rows.length} rows. Columns found: {cols.join(', ')}</p>}
    {res && <div className={'msg ' + (bad ? 'err' : 'ok')}>{bad
      ? <><b>{res.errors.length} problem(s). Nothing was imported.</b><ul>{res.errors.slice(0, 20).map((e: Row, i: number) => <li key={i}>Line {e.line}: {e.message}</li>)}</ul>{res.errors.length > 20 && <p>...and {res.errors.length - 20} more.</p>}</>
      : <>{res.applied ? 'Imported' : 'Ready to import'}: {res.created} new items, {res.matched} existing items matched, {res.binsCreated} new bins, {res.units} units of stock.</>}</div>}
    {res && !bad && !res.applied && <button className="act" disabled={busy} onClick={() => run(rows, false)}>Import {rows.length} rows</button>}
  </section>;
}
function Setup() {
  const [items, loadI] = useData('/items'); const [locs, loadL] = useData('/locations');
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const del = async (path: string, label: string, reload: () => void) => {
    if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;
    try { await api(path, undefined, 'DELETE'); setMsg({ ok: true, t: `${label} deleted` }); reload(); } catch (x: any) { setMsg({ ok: false, t: x.message }); }
  };
  const list = (rows: Row[], cols: string[], key: string, base: string, reload: () => void, can: (r: Row) => boolean) => rows.length === 0 ? <p>Nothing here yet.</p> :
    <div className="tbl"><table><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}<th></th></tr></thead><tbody>{rows.map(r => <tr key={r[key]}>{cols.map(c => <td key={c}>{r[c]}</td>)}
      <td>{can(r) && <button className="sm" onClick={() => del(base + encodeURIComponent(r[key]), r[key], reload)}>Delete</button>}</td></tr>)}</tbody></table></div>;
  return <>{msg && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.t}</div>}
    <Action title="Add an item" button="Add item" done={loadI} run={v => api('/items', v)}
      fields={[['sku', 'SKU'], ['name', 'Name'], ['barcode', 'Barcode (blank = use SKU)']]} />
    <section><h2>Items</h2><p>An item can be deleted only if it has never had stock or orders.</p>{list(items, ['sku', 'name', 'barcode'], 'sku', '/items/', loadI, () => true)}</section>
    <Action title="Add a storage bin" button="Add bin" done={loadL} run={v => api('/locations', v)}
      fields={[['code', 'Bin code, e.g. A-01-01'], ['barcode', 'Barcode (blank = use code)']]} />
    <section><h2>Locations</h2>{list(locs, ['code', 'barcode', 'kind'], 'code', '/locations/', loadL, r => r.kind === 'STORAGE')}</section></>;
}
function Users({ me }: { me: string }) {
  const [users, load] = useData('/users'); const [f, setF] = useState({ email: '', password: '', role: 'worker' });
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const run = async (p: Promise<unknown>, ok: string) => { try { await p; setMsg({ ok: true, t: ok }); load(); return true; } catch (x: any) { setMsg({ ok: false, t: x.message }); return false; } };
  return <>{msg && <div className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.t}</div>}
    <section><h2>Add a user</h2><form onSubmit={async e => { e.preventDefault(); if (await run(api('/users', f), 'User added')) setF({ ...f, email: '', password: '' }); }}>
      <label>Email<input value={f.email} type="email" autoCapitalize="none" onChange={e => setF({ ...f, email: e.target.value })} /></label>
      <label>Password (8+ characters)<input type="password" value={f.password} autoComplete="new-password" onChange={e => setF({ ...f, password: e.target.value })} /></label>
      <label>Role<select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}><option value="worker">Worker: receive, put away, pick, ship</option><option value="admin">Admin: everything, plus reports, setup and users</option></select></label>
      <button className="act">Add user</button></form></section>
    <section><h2>People with access</h2><div className="tbl"><table><thead><tr><th>User</th><th>Role</th><th></th></tr></thead><tbody>
      {users.map(u => <tr key={u.id}><td>{u.email}{u.email === me && ' (you)'}</td>
        <td><select value={u.role} onChange={e => run(api('/users/' + u.id, { role: e.target.value }, 'PATCH'), 'Role updated')}><option value="worker">worker</option><option value="admin">admin</option></select></td>
        <td><button className="sm" onClick={() => { const p = window.prompt('New password for ' + u.email + ' (8+ characters)'); if (p) run(api('/users/' + u.id, { password: p }, 'PATCH'), 'Password changed'); }}>Reset password</button>
          {u.email !== me && <button className="sm" onClick={() => { if (window.confirm('Delete ' + u.email + '?')) run(api('/users/' + u.id, undefined, 'DELETE'), 'User deleted'); }}>Delete</button>}</td></tr>)}
    </tbody></table></div></section></>;
}
function Login({ onIn }: { onIn: (u: string) => void }) {
  const [mode, setMode] = useState<'in' | 'up'>('in'); const [f, setF] = useState({ company: '', email: '', password: '' }); const [err, setErr] = useState('');
  const go = async (e: FormEvent) => { e.preventDefault(); setErr('');
    try { const r = await api(mode === 'in' ? '/auth/login' : '/auth/signup', f);
      for (const [k, v] of Object.entries({ token: r.token, user: r.email, role: r.role, company: r.company })) localStorage.setItem('wms_' + k, v as string);
      onIn(r.email); } catch (x: any) { setErr(x.message); } };
  return <main style={{ maxWidth: 380, marginTop: 60 }}><section><h2>{mode === 'in' ? 'Sign in' : 'Create your warehouse account'}</h2>{err && <div className="msg err">{err}</div>}
    <form onSubmit={go}>{mode === 'up' && <label>Company name<input value={f.company} onChange={e => setF({ ...f, company: e.target.value })} autoFocus /></label>}
      <label>Email<input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} autoCapitalize="none" autoComplete="email" /></label>
      <label>Password{mode === 'up' && ' (8+ characters)'}<input type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} /></label>
      <button className="act">{mode === 'in' ? 'Sign in' : 'Create account'}</button></form>
    <button type="button" className="sm" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setErr(''); }}>{mode === 'in' ? 'New here? Create an account' : 'Have an account? Sign in'}</button></section></main>;
}
export default function App() {
  const [user, setUser] = useState(getToken() ? localStorage.getItem('wms_user') : null);
  useEffect(() => { const f = () => setUser(null); window.addEventListener('wms-logout', f); return () => window.removeEventListener('wms-logout', f); }, []);
  if (!user) return <Login onIn={setUser} />;
  return <Main user={user} logout={() => { localStorage.removeItem('wms_token'); setUser(null); }} />;
}
