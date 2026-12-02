import express from 'express';
import fs from 'fs';
import path from 'path';
import { app, pool } from './index';
import { migrate } from './migrate';

async function start() {
  await migrate(pool); // upgrades the database before serving anything
  const root = express();
  root.get('/health', async (_req, res) => { try { await pool.query('select 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } });
  root.use('/api', app); // the API lives under /api, same address as the web app, so no CORS or proxy is needed in production
  const web = process.env.WEB_DIR || path.join(__dirname, '..', 'public');
  if (fs.existsSync(path.join(web, 'index.html'))) {
    root.use(express.static(web));
    root.get('*', (_req, res) => res.sendFile(path.join(web, 'index.html')));
  } else console.log('No web build at', web, '- API only (use the Vite dev server for the UI)');
  const port = Number(process.env.PORT) || 3001;
  root.listen(port, () => console.log(`WMS listening on :${port}`));
}
start().catch(e => { console.error(e); process.exit(1); });
