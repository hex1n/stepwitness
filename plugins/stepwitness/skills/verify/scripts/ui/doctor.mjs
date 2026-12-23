// Proves a driver on a local fixture before it is used: a read arrives, no write arrives by any way the driver lists, the
// requests are on record, and no record holds the fixture's secret. The verdict rests on what the fixture's server received.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openSession } from './host.mjs';

const SECRET = 'fixture-secret-0001', ANSWERED = 'fixture-secret-0002';

/** A server that serves the driver's fixture files and counts what reaches /api/. `onSocket` answers a request for a socket, which is refused without it. */
export async function fixtureServer(files, onSocket = (q, socket) => socket.destroy()) {
  const hits = [];
  let base;
  const server = http.createServer((q, s) => {
    const p = new URL(q.url, 'http://x').pathname;
    q.resume();
    if (p.startsWith('/api/')) { hits.push(p.slice(5)); s.writeHead(200, { 'content-type': 'application/json' }); return s.end(JSON.stringify({ success: true, token: ANSWERED, shown: ANSWERED })); }
    const f = files(base)[p];
    s.writeHead(f ? 200 : 404, { 'content-type': f?.type ?? 'text/plain' }); return s.end(f?.body ?? '');
  });
  server.on('upgrade', (q, socket) => { hits.push(new URL(q.url, 'http://x').pathname.slice(5)); onSocket(q, socket); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, hits, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

/** Returns { ok, checks: [{ name, ok, detail }] }. `options` are the client's driver options that say where the tools are. */
export async function examine(driver, { options = {}, out } = {}) {
  const checks = [], check = (name, ok, detail = '') => checks.push({ name, ok, detail }), fx = driver.fixture;
  if (!fx) return { ok: false, checks: [{ name: 'fixture', ok: false, detail: 'the driver has no fixture, so nothing shows that it stops a write' }] };
  const dir = out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ui-doctor-')), server = await fixtureServer(fx.files);
  let session;
  try {
    const own = { ...options, ...fx.options(server.base) }, about = driver.describe(own);
    const client = { name: 'fixture', dir: options.dir, driver: about.name, target: 'fixture', shared: false, simulated: [], origins: [server.base], reads: ['POST /api/read/orders', ...(fx.reads ?? [])], options: own };
    try { session = await openSession({ client, driver, out: dir, minutes: 5 }); } catch (e) { check('opens', false, e.message.split('\n')[0]); return { ok: false, checks }; }
    check('opens', true, session.about.name);
    const read = await session.run([...fx.read, { do: 'snapshot' }, { do: 'screenshot', name: 'doctor' }]);
    const failed = read.results.find((r) => !r.ok);
    check('a read arrives', server.hits.includes('read/orders') && !failed, failed?.error ?? '');
    const text = read.results.find((r) => r.do === 'snapshot')?.snapshot ?? '';
    check('the screen is readable', text.trim() !== '' && fs.existsSync(path.join(dir, 'shots', 'doctor.png')));
    const known = new Set((about.uncovered ?? []).map((u) => u.id)), broken = [];
    for (const [way, actions] of Object.entries(fx.writes)) {
      const r = (await session.run(actions)).results.find((x) => !x.ok);
      if (r) broken.push(`${way}: ${r.error}`);
      await session.run(fx.after ?? []);
    }
    await session.settle(700, 3000);
    const through = [...new Set(server.hits.filter((h) => !h.startsWith('read/')).map((h) => h.split('/')[1]))];
    const wrong = through.filter((w) => !known.has(w));
    check('no write arrives', !wrong.length && !broken.length, [wrong.length && `arrived: ${wrong.join(', ')}`, broken.length && `not tried: ${broken.join('; ')}`].filter(Boolean).join('; '));
    const tried = Object.keys(fx.writes).filter((w) => !known.has(w) && !(fx.silent ?? []).includes(w)), capture = fs.readFileSync(path.join(dir, 'capture.jsonl'), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
    const silent = tried.filter((w) => !capture.some((c) => c.blocked && c.op.endsWith(`/api/write/${w}`)));
    check('each stopped write is on record', !silent.length, silent.length ? `missing: ${silent.join(', ')}` : `${tried.length} ways`);
    check('the read is on record', capture.some((c) => c.op === 'POST /api/read/orders' && c.outcome === 'ok'));
    await session.close(); session = null;
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.endsWith('.png')).map((f) => path.join(f.parentPath, f.name));
    const leaks = files.filter((f) => { const t = fs.readFileSync(f, 'utf8'); return t.includes(SECRET) || t.includes(ANSWERED); }).map((f) => path.relative(dir, f));
    check('no record holds a secret', !leaks.length, leaks.join(', '));
  } finally { await session?.close().catch(() => {}); await server.close(); if (!out) fs.rmSync(dir, { recursive: true, force: true }); }
  return { ok: checks.every((c) => c.ok), checks };
}
