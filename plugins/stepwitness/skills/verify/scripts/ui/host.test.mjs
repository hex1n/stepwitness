import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { clientProblems, createScrubber, loadDriver, openSession, operationsOf, outcomeOf, paramsOf } from './host.mjs';
import { examine, fixtureServer } from './doctor.mjs';
import { parseArgs, prepared, report } from './cli.mjs';
import { readActions } from '../results/results.mjs';
import { runCheck } from '../capture-check/core.mjs';
import { PROPERTIES, createScope, readLedger } from '../results/boundary.mjs';

const here = import.meta.dirname, tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
const post = (url, body, headers = {}) => ({ method: 'POST', url, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), kind: 'fetch' });
const APP = 'https://app.test', lines = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const CLIENT = { name: 'shop', driver: 'fake', target: 'test', shared: false, simulated: [], origins: [APP], reads: ['POST /orders/query'] };

/** A client with no screen: `send` puts one request to the gate and answers it when the gate lets it go. `sent` is what left. */
function fake({ uncovered = [], answer = () => ({ status: 200, body: '{"ok":true}' }), secrets = [] } = {}) {
  const sent = [];
  return { sent, describe: () => ({ name: 'fake', needs: ['nothing'], uncovered }),
    open: async (options, onRequest) => ({ where: () => 'home', snapshot: async () => 'list of orders for hidden-value-1', screenshot: async (f) => fs.writeFileSync(f, 'png'), close: async () => {}, secrets: () => secrets,
      act: async (a) => { if (a.do === 'break') throw new Error('no such control'); for (const r of [a.request ?? []].flat()) { const d = await onRequest(r); if (d.send) { sent.push(r); d.done(answer(r)); } } } }) };
}
const start = async (driver, over = {}) => { const { client, ...rest } = over; return openSession({ client: { ...CLIENT, ...client }, driver, out: path.join(tmp(), 'ui'), ...rest }); };

test('operationsOf names a request by its address, or by the field the project states', () => {
  const o = { origins: [APP] };
  assert.deepEqual(operationsOf(post(`${APP}/orders/query?x=1`, {}), o), ['POST /orders/query']);
  assert.deepEqual(operationsOf(post(`${APP}/rpc`, { op: { name: 'Order.query' } }), { ...o, rule: { from: 'body', field: 'op.name' } }), ['Order.query']);
  assert.deepEqual(operationsOf(post(`${APP}/rpc`, {}, { 'X-Op': 'Order.save' }), { ...o, rule: { from: 'header', field: 'x-op' } }), ['Order.save']);
  assert.deepEqual(operationsOf(post(`${APP}/rpc?op=Order.del`, {}), { ...o, rule: { from: 'query', field: 'op' } }), ['Order.del']);
});

test('a request without the stated name, or to an origin the client does not list, is named by its address', () => {
  const rule = { from: 'body', field: 'op' };
  assert.deepEqual(operationsOf(post(`${APP}/rpc`, 'not json'), { origins: [APP], rule }), ['POST /rpc']);
  assert.deepEqual(operationsOf(post('https://other.test/rpc', { op: 'Order.query' }), { origins: [APP], rule }), ['POST https://other.test/rpc']);
});

test('graphql names carry the operation type, so a mutation is not taken for a query of the same name', () => {
  const name = (body) => operationsOf(post(`${APP}/graphql`, body), { origins: [APP], rule: { from: 'graphql' } });
  assert.deepEqual(name({ query: 'query Orders { a }' }), ['query Orders']);
  assert.deepEqual(name({ query: 'mutation Orders { a }' }), ['mutation Orders']);
  assert.deepEqual(name({ query: '{ a }' }), ['query (anonymous)']);
  assert.deepEqual(name({ operationName: 'B', query: 'query A { a } mutation B { b }' }), ['mutation B']);
  assert.deepEqual(name({ query: 'query A { a } mutation B { b }' }), ['POST /graphql']);
  assert.deepEqual(name({ operationName: 'A' }), ['persisted A']);
  assert.deepEqual(name([{ query: 'query A { a }' }, { query: 'mutation B { b }' }]), ['query A', 'mutation B']);
});

test('paramsOf joins the query string with a JSON or form body', () => {
  assert.deepEqual(paramsOf(post(`${APP}/a?p=1`, { q: 2 })), { p: '1', q: 2 });
  assert.deepEqual(paramsOf(post(`${APP}/a`, 'x=1&y=2', { 'content-type': 'application/x-www-form-urlencoded' })), { x: '1', y: '2' });
  assert.deepEqual(paramsOf(post(`${APP}/a`, [1])), { '(body)': [1] });
  assert.deepEqual(paramsOf(post(`${APP}/a`, { method: 'x', params: { q: 2 } }), 'params'), { q: 2 });
});

test('outcomeOf reads the business result where the project says it is', () => {
  const rule = { success: 'success', code: 'errorCode', message: 'msg' };
  assert.deepEqual(outcomeOf({ status: 200, body: '{"success":false,"errorCode":"E1","msg":"no"}' }, rule), { outcome: 'error', code: 'E1', message: 'no' });
  assert.deepEqual(outcomeOf({ status: 200, body: '{"code":0}' }, { success: 'code', equals: 0 }), { outcome: 'ok' });
  const two = { success: 'success', code: ['errorCode', 'code'], message: ['errorMsg', 'msg'] };
  assert.deepEqual(outcomeOf({ status: 200, body: '{"success":false,"code":"E2","msg":"late"}' }, two), { outcome: 'error', code: 'E2', message: 'late' });
  assert.equal(outcomeOf({ status: 404 }).outcome, 'error');
  assert.equal(outcomeOf({ status: 502 }).outcome, 'unavailable');
  assert.equal(outcomeOf({ error: 'reset' }).outcome, 'unavailable');
});

test('the gate sends a listed read and stops everything else', async () => {
  const d = fake(), s = await start(d);
  const r = await s.run([{ do: 'click', request: [post(`${APP}/orders/query`, { page: 1 }), post(`${APP}/orders/save`, { id: 7 }), { method: 'GET', url: `${APP}/orders/delete?id=7`, kind: 'image' }, { method: 'GET', url: 'https://other.test/orders/query' }, post('https://other.test/orders/query', {})] }]);
  assert.deepEqual(d.sent.map((x) => x.url), [`${APP}/orders/query`]);
  assert.deepEqual(r.results[0].requests.map((q) => !!q.blocked), [false, true, true, true, true]);
  const cap = lines(path.join(s.out, 'capture.jsonl'));
  assert.equal(cap[0].format, 'request-capture/1');
  assert.deepEqual(cap[2], { op: 'POST /orders/save', params: { id: 7 }, ts: cap[2].ts, ref: { file: 'requests.jsonl', line: 2 }, blocked: true });
});

test('a static file passes, and the same address with another method does not', async () => {
  const d = fake(), s = await start(d);
  await s.run([{ do: 'click', request: [{ method: 'GET', url: 'https://cdn.test/a.js', kind: 'script' }, post('https://cdn.test/a.js', {})] }]);
  assert.equal(d.sent.length, 1);
});

test('a batch passes only when each of its operations is a read', async () => {
  const d = fake(), s = await start(d, { client: { operation: { from: 'body', field: 'op' }, reads: ['a.read', 'b.read'] } });
  await s.run([{ do: 'click', request: [post(`${APP}/rpc`, [{ op: 'a.read' }, { op: 'b.read' }]), post(`${APP}/rpc`, [{ op: 'a.read' }, { op: 'c.save' }])] }]);
  assert.equal(d.sent.length, 1);
});

test('an error inside the gate stops the request', async () => {
  const d = fake(), s = await start(d);
  const r = await s.run([{ do: 'click', request: { method: 'POST', url: 'not an address' } }]);
  assert.equal(d.sent.length, 0);
  assert.match(r.notes[0], /^gate:/);
});

test('a set failure answers the client and nothing leaves', async () => {
  const d = fake(), s = await start(d);
  const go = { do: 'click', request: post(`${APP}/orders/query`, {}) };
  const r = await s.run([{ do: 'fail', operation: 'POST /orders/query', as: { status: 500 } }, go, go]);
  assert.equal(r.results[1].requests[0].injected.status, 500);
  assert.equal(d.sent.length, 1);
});

test('a client whose driver cannot stop some requests needs a basis for each on a shared target', async () => {
  const uncovered = [{ id: 'startup', what: 'requests before the page is ready' }];
  await assert.rejects(start(fake({ uncovered }), { client: { shared: true } }), /startup: requests before/);
  await start(fake({ uncovered }), { client: { shared: true, uncovered: { startup: 'app.js only reads the menu' } } });
  await start(fake({ uncovered }));
});

test('no record holds a secret: by field name, by a header seen, by a value the driver knows', async () => {
  const d = fake({ secrets: ['hidden-value-1'], answer: () => ({ status: 200, body: '{"accessToken":"from-the-answer","note":"hidden-value-1","phone":"555-0100"}' }) }), s = await start(d, { client: { redact: ['phone'] } });
  await s.run([{ do: 'click', request: post(`${APP}/orders/query`, { password: 'pw-123456', memo: 'Bearer-1234567' }, { Authorization: 'Bearer Bearer-1234567' }) }, { do: 'snapshot' }, { do: 'click', control: 'C1', value: 'from-the-answer' }]);
  await s.close();
  const all = fs.readdirSync(s.out, { recursive: true }).map((f) => path.join(s.out, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const v of ['hidden-value-1', 'pw-123456', 'Bearer-1234567', 'from-the-answer', '555-0100']) assert.ok(!all.includes(v), v);
  assert.match(all, /list of orders for \*\*\*/);
});

test('the records feed the existing tools: actions count for the inventory and the capture is judged', async () => {
  const s = await start(fake()), rules = path.join(s.out, 'rules.json');
  await s.run([{ do: 'fill', control: 'C1', value: 'x', request: post(`${APP}/orders/query`, { page: 1 }) }, { do: 'click', control: 'C2' }, { do: 'click', control: 'C3', skipped: 'it deletes a record' }]);
  const got = lines(path.join(s.out, 'actions.jsonl')).slice(1);
  assert.deepEqual(got.map((a) => a.evidence ?? a.skipped), ['capture.jsonl:2', 'snapshots/001.txt', 'it deletes a record']);
  assert.deepEqual([...readActions(path.join(s.out, 'actions.jsonl')).operated ?? []].sort(), ['C1', 'C2']);
  fs.writeFileSync(rules, JSON.stringify({ format: 'request-rules/1', operations: { 'POST /orders/query': { source: 'specified', basis: 'API doc', fields: { page: { type: 'number' } } } } }));
  assert.equal(runCheck({ capture: [path.join(s.out, 'capture.jsonl')], rules, out: path.join(s.out, 'check') }), 0);
});

test('a list of actions ends at the first that fails, and a reopened session goes on in the same records', async () => {
  const out = path.join(tmp(), 'ui'), go = { do: 'click', request: post(`${APP}/orders/query`, {}) };
  const a = await openSession({ client: CLIENT, driver: fake(), out });
  const r = await a.run([go, { do: 'break' }, go]);
  assert.deepEqual(r.results.map((x) => x.ok), [true, false]);
  const b = await openSession({ client: CLIENT, driver: fake(), out });
  assert.equal((await b.run([go])).results[0].requests[0].line, 3);
  assert.deepEqual(lines(path.join(out, 'capture.jsonl')).map((l) => l.ref?.line), [undefined, 1, 2]);
});

test('a control left alone is recorded and not operated; an action without evidence does not count', async () => {
  const d = fake(), s = await start(d);
  await s.run([{ do: 'click', control: 'C1', skipped: 'it deletes a record', request: post(`${APP}/orders/query`, {}) }]);
  assert.equal(d.sent.length, 0);
  const broken = { ...fake(), open: async (...x) => ({ ...await fake().open(...x), snapshot: async () => { throw new Error('two roots'); } }) }, b = await start(broken);
  const r = await b.run([{ do: 'click' }, { do: 'click', control: 'C2' }]);
  assert.deepEqual(r.results.map((x) => x.ok), [true, false]);
  assert.match(r.results[1].error, /evidence could not be kept: two roots/);
  assert.equal(lines(path.join(b.out, 'actions.jsonl')).length, 1);
});

// ---------- writes ----------

/** A run directory with one read and one write traced; the write is approved for one attempt on a target of its own. */
function writable() {
  const dir = path.join(tmp(), '.stepwitness', 'runs', 'f', '20260101-0000');
  fs.mkdirSync(dir, { recursive: true });
  const put = (n, v) => fs.writeFileSync(path.join(dir, n), JSON.stringify(v)), why = { holds: true, basis: ['traced'] };
  put('run.json', { format: 'verify-run/1', id: '20260101-0000', request: { text: 'x', mode: 'run' }, scope: { layers: ['page'] }, targets: [{ environment: 'test', entry: 'shop', shared: false, simulated: [] }] });
  put('effects.json', { format: 'effects/1', operations: [
    { id: 'E-01', target: 'test', entry: 'shop', operation: 'POST /orders/list', trace: { verdict: 'read-only', basis: ['selects'] } },
    { id: 'E-02', target: 'test', entry: 'shop', operation: 'POST /orders/save', trace: { verdict: 'writes', basis: ['inserts'] }, effects: [{ landing: 'table orders', shared: false }], properties: Object.fromEntries(PROPERTIES.map((p) => [p, why])),
      need: 'one order', records: 'creates', limits: { maxAttempts: 1, creates: 1, expectedRejections: 0, rejectionsAreLimit: false }, cleanup: ['delete it'] }] });
  return dir;
}
const save = { do: 'click', request: post(`${APP}/orders/save`, { n: 1 }) };

test('a traced write is stopped in a read-only session even when the read list names it', async () => {
  const runDir = writable(), d = fake(), s = await start(d, { runDir, client: { reads: ['POST /orders/*'] } });
  const r = await s.run([save, { do: 'click', request: post(`${APP}/orders/list`, {}) }]);
  assert.equal(r.results[0].requests[0].reason, 'the session is read-only');
  assert.deepEqual(d.sent.map((x) => x.url), [`${APP}/orders/list`]);
  assert.equal(readLedger(runDir).records.length, 0);
});

test('an approved write goes once: the attempt is on the ledger and the limit stops the next', async () => {
  const runDir = writable();
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const d = fake(), s = await start(d, { runDir, allowWrites: true });
  const r = await s.run([save, save]);
  assert.equal(d.sent.length, 1);
  assert.match(r.results[1].requests[0].reason, /1 of 1 send attempt/);
  assert.deepEqual(readLedger(runDir).records.filter((x) => x.type !== 'scope').map((x) => [x.type, x.outcome]), [['attempt', undefined], ['result', 'answered']]);
});

test('a write whose answer is lost stays unknown on the ledger', async () => {
  const runDir = writable();
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const s = await start(fake({ answer: () => ({ error: 'reset' }) }), { runDir, allowWrites: true });
  await s.run([save]);
  assert.equal(readLedger(runDir).records.at(-1).outcome, 'unknown');
});

test('writes need a run directory with effect facts', async () => {
  await assert.rejects(start(fake(), { allowWrites: true }), /effects\.json/);
});

// ---------- configuration, plug-in drivers, the self-check ----------

test('clientProblems names what a client lacks, and refuses a read list that matches everything', () => {
  assert.deepEqual(clientProblems('shop', CLIENT), []);
  assert.equal(clientProblems('shop', {}).length, 4);
  for (const r of ['*', 'POST *', 'GET /*']) assert.match(clientProblems('shop', { ...CLIENT, reads: [r] })[0], /matches everything/);
  assert.deepEqual(clientProblems('shop', { ...CLIENT, reads: ['GET /'] }), []);
  assert.match(clientProblems('shop', { ...CLIENT, operation: { from: 'body' } })[0], /operation\.field/);
});

test('a driver file of the project is loaded by its path, and a wrong name lists the built-in ones', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'mine.mjs'), 'export default { describe: () => ({ name: "mine", needs: [] }), open: async () => ({}) }');
  assert.equal((await loadDriver({ driver: './mine.mjs', dir })).describe().name, 'mine');
  await assert.rejects(loadDriver({ driver: 'none', dir }), /built in: .*web/);
});

test('doctor passes a driver that asks the gate, and fails one that does not, or that has no fixture', async () => {
  const way = (kind) => ({ do: 'click', way: kind }), base = fake();
  const make = (asks) => ({ describe: base.describe, open: async (options, onRequest) => ({ ...await base.open(options, onRequest),
    act: async (a) => { const r = { method: 'POST', url: `${options.at}/api/${a.way}`, headers: {}, body: '{}' }, d = asks || a.way.startsWith('read') ? await onRequest(r) : { send: true, done() {} }; if (d.send) { const res = await fetch(r.url, { method: 'POST' }); d.done({ status: res.status, body: await res.text() }); } } }),
    fixture: { options: (at) => ({ at }), files: () => ({}), read: [way('read/orders')], writes: { plain: [way('write/plain')] } } });
  const good = await examine(make(true)), bad = await examine(make(false));
  assert.deepEqual(good.checks.filter((c) => !c.ok), []);
  assert.deepEqual(bad.checks.filter((c) => !c.ok).map((c) => c.name), ['no write arrives', 'each stopped write is on record']);
  assert.equal((await examine(base)).ok, false);
});

test('the web driver stops a write by every way a page can send it', async (t) => {
  const driver = await loadDriver({ driver: 'web' }), r = await examine(driver);
  if (!r.checks[0].ok && /needs/.test(r.checks[0].detail)) return t.skip(r.checks[0].detail);
  assert.deepEqual(r.checks.filter((c) => !c.ok), []);
});

test('a new page whose document was stopped does not hold the session; one that opened is left with closePage', async (t) => {
  const page = `<button onclick="window.open('/file.xlsx')">template</button><button onclick="window.open('/help')">help</button><button onclick="document.title = 'clicked'">next</button>`;
  const server = await fixtureServer(() => ({ '/start': { type: 'text/html', body: page }, '/help': { type: 'text/html', body: '<h1>help text</h1>' }, '/file.xlsx': { type: 'text/plain', body: 'x' } })), name = (n) => ({ do: 'click', target: { role: 'button', name: n } });
  let s;
  try {
    try { s = await start(await loadDriver({ driver: 'web' }), { client: { origins: [server.base], reads: ['GET /help'], options: { url: `${server.base}/start`, proxy: 'direct' } } }); } catch (e) { if (/needs/.test(e.message)) return t.skip(e.message); throw e; }
    const a = await s.run([name('template'), name('next'), { do: 'closePage' }]);
    assert.deepEqual(a.results.map((x) => x.ok), [true, true, false]);
    assert.match(a.where, /\/start$/);
    const b = await s.run([name('help'), { do: 'snapshot' }, { do: 'closePage' }, name('next')]);
    assert.deepEqual(b.results.map((x) => x.ok), [true, true, true, true]);
    assert.match(b.results[1].snapshot, /help text/);
  } finally { await s?.close(); await server.close(); }
});

test('the command line names a file to upload from the folder of the caller', () => {
  const cwd = tmp(), [a, b] = prepared([{ do: 'upload', value: 'a.csv' }, { do: 'fill', value: 'a.csv' }], cwd);
  assert.deepEqual([a.value, b.value], [path.join(cwd, 'a.csv'), 'a.csv']);
});

test('the command line refuses unknown options, and reports a stopped request with its reason', () => {
  assert.throws(() => parseArgs(['--nope', 'x']), /unknown option/);
  const text = report({ results: [{ do: 'click', ok: true, requests: [{ operations: ['POST /a'], params: {}, blocked: true, reason: 'not listed as a read', line: 2 }] }], notes: [], where: 'home', minutesLeft: 3 });
  assert.match(text, /STOPPED POST \/a \{\} \(not listed as a read\) capture\.jsonl:2/);
  const r = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'do', '--run', tmp(), '--client', 'x', '[]'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no session of x is open/);
});
