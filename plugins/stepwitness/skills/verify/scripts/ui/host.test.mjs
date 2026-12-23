import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { clientProblems, createScrubber, loadDriver, openSession, operationsOf, outcomeOf, paramsOf } from './host.mjs';
import { examine, fixtureServer } from './doctor.mjs';
import { withoutBrowser } from '../testing/browser.mjs';
import { parseArgs, prepared, report } from './cli.mjs';
import { closeRun } from '../results/close.mjs';
import { readActions } from '../results/results.mjs';
import { runCheck } from '../capture-check/core.mjs';
import { PROPERTIES, createScope, readLedger } from '../results/boundary.mjs';

const here = import.meta.dirname, made = [], tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
/** Every record of a session as one text. */
const recordsOf = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile() && !f.endsWith('.png')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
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
  assert.equal(outcomeOf({ status: 200, body: '{"errorCode":"DENIED"}' }, two).outcome, 'unavailable'); // nothing says success
  assert.equal(outcomeOf({ status: 200, body: '<html></html>' }).outcome, 'ok');
  assert.equal(outcomeOf({ status: 200, body: '<html></html>' }, two).outcome, 'unavailable');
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
  const all = recordsOf(s.out);
  for (const v of ['hidden-value-1', 'pw-123456', 'Bearer-1234567', 'from-the-answer', '555-0100']) assert.ok(!all.includes(v), v);
  assert.match(all, /list of orders for \*\*\*/);
});

test('an answer keeps no secret when it is cut, and one without named fields keeps only its length', async () => {
  const secret = { phone: '555-0100', accessToken: 'token-in-answer' }, xml = '<user><phone>555-0100</phone><token>token-in-answer</token></user>';
  const long = JSON.stringify({ rows: [secret], pad: 'x'.repeat(210_000), end: 1 }), bodies = [long, xml, 'phone 555-0100', '"token-in-answer"', '5550100', 'true', '[]', `${xml}${' '.repeat(210_000)}`];
  const d = fake({ answer: (r) => ({ status: 200, body: bodies[JSON.parse(r.body).n] }) }), s = await start(d, { client: { redact: ['phone'] } });
  await s.run(bodies.map((_, n) => ({ do: 'click', request: post(`${APP}/orders/query`, { n }) })));
  await s.close();
  for (const v of ['555-0100', '5550100', 'token-in-answer']) assert.ok(!recordsOf(s.out).includes(v), v);
  const kept = lines(path.join(s.out, 'requests.jsonl')).map((l) => l.response);
  assert.match(kept[0].head, /^\{"rows":\[\{"phone":"\*\*\*","accessToken":"\*\*\*"\}\],"pad":"xxx/);
  assert.deepEqual([kept[0].truncated, kept[0].head.length, kept[0].length], [true, 2000, long.length]);
  for (const n of [1, 2, 3, 4, 7]) assert.deepEqual(Object.keys(kept[n]), ['omitted', 'length'], bodies[n].slice(0, 40));
  assert.deepEqual([kept[1].length, kept[5], kept[6]], [xml.length, true, []]);
});

test('JSON text inside a value is read for its field names, in the answer, the parameters and the message; text with nothing to hide stays as it was', async () => {
  const inner = '{ "phone": "555-0100", "list": [{"accessToken":"token-in-text"}], "n": 1 }', plain = '{ "page": 1,  "size": 20 }';
  const d = fake({ answer: () => ({ status: 200, body: JSON.stringify({ ok: false, msg: inner, data: JSON.stringify(JSON.stringify({ phone: '555-0100' })), note: 'seen token-in-text', plain }) }) });
  const s = await start(d, { client: { redact: ['phone'], outcome: { success: 'ok', message: 'msg' } } });
  const form = { method: 'POST', url: `${APP}/orders/query?q=${encodeURIComponent(inner)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ biz: inner, plain }).toString() };
  const r = await s.run([{ do: 'click', control: 'C1', value: inner, request: form }]);
  await s.close();
  for (const v of ['555-0100', 'token-in-text']) assert.ok(!(recordsOf(s.out) + JSON.stringify(r)).includes(v), v);
  const [kept] = lines(path.join(s.out, 'requests.jsonl')), hidden = { phone: '***', list: [{ accessToken: '***' }], n: 1 };
  for (const text of [kept.params.q, kept.params.biz, kept.response.msg, kept.message]) assert.deepEqual(JSON.parse(text), hidden);
  assert.deepEqual([JSON.parse(JSON.parse(kept.response.data)), kept.response.note], [{ phone: '***' }, 'seen ***']);
  assert.deepEqual([kept.params.plain, kept.response.plain], [plain, plain]);
});

test('the names of secrets cover a session key and a new password, and a flag about one stays readable', () => {
  const s = createScrubber();
  assert.deepEqual(s.value({ session_key: 'k1', sessionId: 'i1', newPassword: 'p1', user_pwd: 'p2', needPassword: true, session: { page: 1 }, passwordless: 'yes' }),
    { session_key: '***', sessionId: '***', newPassword: '***', user_pwd: '***', needPassword: true, session: '***', passwordless: 'yes' });
});

test('a value that the driver calls secret is hidden from the first request on, and a short one where it stands alone', async () => {
  const base = fake(), d = { ...base, open: async (options, onRequest, hooks) => {
    hooks.secret('cookie-of-login'); hooks.secret('ab1', { whole: true });
    (await onRequest(post(`${APP}/orders/query`, { sid: 'cookie-of-login', p: 'ab1', note: 'grab1' }))).done({ status: 200, body: '{}' });
    return base.open(options, onRequest);
  } };
  const s = await start(d);
  assert.deepEqual(lines(path.join(s.out, 'requests.jsonl'))[0].params, { sid: '***', p: '***', note: 'grab1' });
});

test('an opening that fails does not print a secret of the address', async () => {
  const d = { ...fake(), open: async (o) => { throw new Error(`${o.url} did not open`); } };
  await assert.rejects(start(d, { client: { options: { url: `${APP}/home?token=token-in-address&x=1` } } }), (e) => e.message === `${APP}/home?token=***&x=1 did not open`);
});

test('a driver of the project may name its first screen in its own way', async () => {
  assert.equal((await (await start(fake(), { client: { options: { url: '/orders/list?id=1' } } })).opening()).where, 'home');
});

test('a session with other stand-ins, or on another target, does not add to the records of the one before', async () => {
  const out = path.join(tmp(), 'ui'), go = { do: 'click', request: post(`${APP}/orders/query`, {}) }, open = (client = {}) => openSession({ client: { ...CLIENT, ...client }, driver: fake(), out }), head = () => lines(path.join(out, 'capture.jsonl'))[0];
  await open();
  await (await open({ simulated: ['login'] })).run([go]); // nothing was on record yet, so the header follows
  assert.deepEqual(head().simulated, ['login']);
  const before = fs.readFileSync(path.join(out, 'capture.jsonl'), 'utf8');
  for (const other of [{ simulated: [] }, { simulated: ['login', 'stock'] }, { simulated: ['login'], target: 'staging' }]) await assert.rejects(open(other), /another client name/);
  assert.equal(fs.readFileSync(path.join(out, 'capture.jsonl'), 'utf8'), before);
  await open({ simulated: ['login'] });
});

test('a session that kept only an action and its snapshot is evidence too, so other stand-ins do not take it over', async () => {
  const out = path.join(tmp(), 'ui'), open = (simulated) => openSession({ client: { ...CLIENT, simulated }, driver: fake(), out });
  await (await open(['login'])).run([{ do: 'click', control: 'C1' }]);
  await assert.rejects(open([]), /another client name/);
  assert.deepEqual(lines(path.join(out, 'capture.jsonl'))[0].simulated, ['login']);
});

test('a driver whose open() is no promise works, and its failure is cleaned too', async () => {
  const at = { options: { url: `${APP}/?token=token-in-address` } };
  assert.equal((await (await start({ ...fake(), open: () => ({ where: () => 'here' }) })).opening()).where, 'here');
  await assert.rejects(start({ ...fake(), open: (o) => { throw new Error(o.url); } }, { client: at }), (e) => !e.message.includes('token-in-address'));
});

test('an answer that comes late belongs to the action that sent the request, and one that never comes is on record', async () => {
  const held = [], d = { ...fake(), open: async (options, onRequest) => ({ ...await fake().open(options, onRequest), act: async (a) => { if (a.request) held.push(await onRequest(a.request)); } }) }, s = await start(d);
  const a = await s.run([{ do: 'click', label: 'A', control: 'C1', matchRequest: { op: 'POST /orders/query', params: { n: 1 } }, request: post(`${APP}/orders/query`, { n: 1 }) }]); // waits as long as the session does for an answer
  assert.deepEqual([a.results[0].requests, a.notes.length], [[], 1]);
  assert.match(a.notes[0], /^waiting: 1 request/);
  held[0].done({ status: 200, body: '{}' });
  const b = await s.run([{ do: 'click', label: 'B', control: 'C2' }]);
  assert.deepEqual(b.results[0].requests, []);
  assert.match(b.notes[0], /^late: POST \/orders\/query .* ended as ok, capture\.jsonl:2/);
  assert.equal(lines(path.join(s.out, 'capture.jsonl'))[1].label, 'A');
  assert.match(lines(path.join(s.out, 'actions.jsonl'))[2].evidence, /^snapshots/);
  const c = s.run([{ do: 'click', request: post(`${APP}/orders/query`, { n: 2 }) }]);
  while (held.length < 2) await new Promise((r) => setTimeout(r, 5));
  await s.close(); await c;
  assert.deepEqual(lines(path.join(s.out, 'capture.jsonl')).slice(1).map((l) => l.outcome), ['ok', 'unavailable']);
});

test('a delayed send cannot prove the next control, and only a unique match can replace a snapshot', async () => {
  const matchRequest = { op: 'POST /orders/query', params: { filter: 'tea' } };
  const search = post(`${APP}/orders/query`, { filter: 'tea', page: 1 });
  const other = post(`${APP}/orders/query`, { filter: 'rice' });
  const s = await start(fake());
  const r = await s.run([
    { do: 'fill', control: 'query', value: 'tea', label: 'search', matchRequest },
    { do: 'click', control: 'other', label: 'unrelated', request: search },
    { do: 'click', control: 'list', label: 'matched', matchRequest, request: [search, other] },
    { do: 'click', control: 'duplicate', matchRequest, request: [search, search] },
    { do: 'click', control: 'wrong', matchRequest, request: other },
    { do: 'click', control: 'wrong-op', matchRequest, request: post(`${APP}/orders/save`, { filter: 'tea' }) },
  ]);
  await s.close();
  const actions = lines(path.join(s.out, 'actions.jsonl')).slice(1);
  const capture = lines(path.join(s.out, 'capture.jsonl')).slice(1);
  assert.deepEqual(actions.map((a) => a.evidence), ['snapshots/001.txt', 'snapshots/002.txt', 'capture.jsonl:3', 'snapshots/003.txt', 'snapshots/004.txt', 'snapshots/005.txt']);
  assert.deepEqual(capture.map((c) => c.label), [undefined, 'matched', undefined, undefined, undefined, undefined, undefined]);
  assert.equal(r.results[1].requests[0].params.filter, 'tea');
  assert.equal(capture.at(-1).blocked, true);
});

test('two callers of one open session keep separate action windows', async () => {
  const s = await start(fake());
  const click = (n) => ({ do: 'click', control: 'C' + n, matchRequest: { op: 'POST /orders/query', params: { n } }, request: post(APP + '/orders/query', { n }) });
  const [first, second] = await Promise.all([s.run([click(1)]), s.run([click(2)]), s.close()]);
  const replies = [first, second];
  await assert.rejects(s.run([click(3)]), /closed/);
  assert.deepEqual(replies.map((r) => r.results[0].requests.map((q) => q.params.n)), [[1], [2]]);
  assert.deepEqual(lines(path.join(s.out, 'actions.jsonl')).slice(1).map((x) => [x.control, x.evidence]), [['C1', 'capture.jsonl:2'], ['C2', 'capture.jsonl:3']]);
});

test('the records feed the existing tools: actions count for the inventory and the capture is judged', async () => {
  const s = await start(fake()), rules = path.join(s.out, 'rules.json');
  await s.run([{ do: 'fill', control: 'C1', value: 'x', matchRequest: { op: 'POST /orders/query', params: { page: 1 } }, request: post(`${APP}/orders/query`, { page: 1 }) }, { do: 'click', control: 'C2' }, { do: 'click', control: 'C3', skipped: 'it deletes a record' }]);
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
const guards = { 'shop POST /orders/save': (input) => input.n === 1 };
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
  const d = fake(), s = await start(d, { runDir, allowWrites: true, guards, client: { outcome: { success: 'ok' } } });
  const r = await s.run([save, save]);
  assert.equal(d.sent.length, 1);
  assert.match(r.results[1].requests[0].reason, /1 of 1 send attempt/);
  assert.deepEqual(readLedger(runDir).records.filter((x) => x.type !== 'scope').map((x) => [x.type, x.outcome]), [['attempt', undefined], ['result', 'answered']]);
});

test('a write whose answer is lost stays unknown on the ledger', async () => {
  const runDir = writable();
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const s = await start(fake({ answer: () => ({ error: 'reset' }) }), { runDir, allowWrites: true, guards });
  await s.run([save]);
  assert.equal(readLedger(runDir).records.at(-1).outcome, 'unknown');
});

test('a settlement conflict preserves the answer without permitting replay', async () => {
  const runDir = writable(), lock = runDir + '.stepwitness-lock';
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const d = fake({ answer: () => {
    fs.writeFileSync(lock, String(process.pid), { flag: 'ax' });
    return { status: 200, body: '{"success":true,"id":17}' };
  } });
  const s = await start(d, { runDir, allowWrites: true, guards, client: { outcome: { success: 'success' } } });
  const r = await s.run([save]);
  fs.unlinkSync(lock);
  const [kept] = lines(path.join(s.out, 'requests.jsonl'));
  assert.deepEqual([kept.response.id, kept.callId, kept.outcome], [17, 'C-1', 'ok']);
  assert.match(kept.ledgerError, /busy/);
  assert.match(r.notes.join(' '), /reconcile C-1/);
  const retry = await s.run([save]);
  await s.close();
  assert.match(retry.results[0].requests[0].reason, /not known/);
  assert.deepEqual(readLedger(runDir).records.map((x) => x.type), ['scope', 'attempt']);
});

test('a page write needs its own guard, even for a local create', async () => {
  const runDir = writable(), d = fake();
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const s = await start(d, { runDir, allowWrites: true });
  await s.run([save]);
  await s.close();
  assert.deepEqual(d.sent, []);
  assert.deepEqual(readLedger(runDir).records.map((r) => r.type), ['scope']);
});

test('a missing business answer never allows a second submission', async () => {
  for (const body of ['[]', '', '<html>Login</html>', 'null', '{"success":', '{}', '{"success":{}}', '{"success":"pending"}']) {
    const runDir = writable(), file = path.join(runDir, 'effects.json'), effects = JSON.parse(fs.readFileSync(file));
    effects.operations[1].limits.maxAttempts = 2;
    fs.writeFileSync(file, JSON.stringify(effects));
    createScope({ runDir, operations: ['E-02'], basis: 'local' });
    const d = fake({ answer: () => ({ status: 200, body }) });
    const s = await start(d, { runDir, allowWrites: true, guards, client: { outcome: { success: 'success' } } });
    await s.run([save, save]);
    await s.close();
    assert.deepEqual([d.sent.length, readLedger(runDir).records.at(-1).outcome], [1, 'unknown'], body);
  }
  assert.equal(outcomeOf({ status: 204 }).outcome, 'ok');
});

test('writes without a business rule stay unknown unless that operation declares 204', async () => {
  for (const [status, writeStatus, outcome] of [[200, {}, 'unknown'], [401, {}, 'unknown'], [204, {}, 'unknown'], [204, { 'POST /orders/save': 204 }, 'answered']]) {
    const runDir = writable(), d = fake({ answer: () => ({ status, body: status === 204 ? '' : '<html>Login</html>' }) });
    createScope({ runDir, operations: ['E-02'], basis: 'local' });
    const s = await start(d, { runDir, allowWrites: true, guards, client: { writeStatus } });
    await s.run([save]);
    await s.close();
    assert.equal(readLedger(runDir).records.at(-1).outcome, outcome);
  }
});

test('a live session prevents sealing and a delivered run takes no UI files', async () => {
  const runDir = writable(), out = path.join(runDir, 'ui', CLIENT.name), report = path.join(runDir, 'report.md');
  fs.writeFileSync(report, 'local');
  const seal = () => closeRun({ run: runDir, mode: 'final', report, log: () => {} });
  const open = () => openSession({ client: CLIENT, driver: fake(), out, runDir });
  const s = await open();
  assert.throws(seal, /active.*session/);
  await s.close();
  seal();
  const before = recordsOf(runDir);
  await assert.rejects(open(), /sealed/);
  await assert.rejects(s.run([{ do: 'snapshot' }]), /closed/);
  assert.equal(recordsOf(runDir), before);
});

test('a session whose process was killed is named with its files, the ledger comes first, and nothing is removed', () => {
  const runDir = writable(), dir = tmp(), cli = path.join(here, 'cli.mjs'), report = path.join(runDir, 'report.md'), at = (f) => path.join(runDir, 'ui', 'c', f);
  fs.writeFileSync(report, 'local');
  fs.writeFileSync(path.join(dir, 'mine.mjs'), `export default { describe: () => ({ name: 'mine', needs: [] }), open: async () => ({ where: () => 'x', snapshot: async () => 'x', close: async () => {}, act: async () => {} }) };`);
  fs.writeFileSync(path.join(dir, 'clients.json'), JSON.stringify({ c: { driver: './mine.mjs', target: 't', shared: false, simulated: [] } }));
  const call = (cmd, ...a) => spawnSync(process.execPath, [cli, cmd, '--run', runDir, '--client', 'c', ...a], { encoding: 'utf8' }), open = () => call('open', '--clients', path.join(dir, 'clients.json'));
  // A process that has ended stands for the killed session: its number answers no signal.
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  fs.mkdirSync(path.join(runDir, 'ui', 'c'), { recursive: true });
  for (const f of ['active.json', 'open.json']) fs.writeFileSync(at(f), JSON.stringify({ pid }));
  const said = (text) => { for (const f of ['active.json', 'open.json']) assert.ok(text.includes(at(f).split(path.sep).join('/')), text); assert.match(text, new RegExp(`process ${pid}`)); };
  for (const r of [open(), call('do', '[]'), call('close')]) { assert.equal(r.status, 2); said(r.stderr); assert.match(r.stderr, /no write ledger.*Then remove/); }
  createScope({ runDir, operations: ['E-02'], basis: 'local' });
  const r = open();
  said(r.stderr);
  assert.match(r.stderr, /First reconcile \S+ledger\.jsonl: a write that it sent may have no known outcome.*Then remove/);
  assert.throws(() => closeRun({ run: runDir, mode: 'final', report, log: () => {} }), (e) => { said(e.message); return /interrupted.*First reconcile/.test(e.message); });
  assert.ok(fs.existsSync(at('active.json')) && fs.existsSync(at('open.json')));
  // A marker cut short names no process, and the files are named all the same.
  for (const f of ['active.json', 'open.json']) fs.writeFileSync(at(f), '');
  assert.match(open().stderr, /names no process.*active\.json/);
  // A live owner is told apart: the session is to be closed, and no file is to be removed.
  fs.writeFileSync(at('active.json'), JSON.stringify({ pid: process.pid }));
  assert.match(open().stderr, new RegExp(`is open in this run \\(process ${process.pid}\\); close it first`));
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
  if (!r.checks[0].ok && /needs/.test(r.checks[0].detail)) return withoutBrowser(t, r.checks[0].detail);
  assert.deepEqual(r.checks.filter((c) => !c.ok), []);
});

test('a new page whose document was stopped does not hold the session; one that opened is left with closePage', async (t) => {
  const page = `<button onclick="window.open('/file.xlsx')">template</button><button onclick="window.open('/help')">help</button><button onclick="document.title = 'clicked'">next</button>`;
  const server = await fixtureServer(() => ({ '/start': { type: 'text/html', body: page }, '/help': { type: 'text/html', body: '<h1>help text</h1>' }, '/file.xlsx': { type: 'text/plain', body: 'x' } })), name = (n) => ({ do: 'click', target: { role: 'button', name: n } });
  let s;
  try {
    try { s = await start(await loadDriver({ driver: 'web' }), { client: { origins: [server.base], reads: ['GET /help'], options: { url: `${server.base}/start`, proxy: 'direct' } } }); } catch (e) { if (/needs/.test(e.message)) return withoutBrowser(t, e.message); throw e; }
    const a = await s.run([name('template'), name('next'), { do: 'closePage' }]);
    assert.deepEqual(a.results.map((x) => x.ok), [true, true, false]);
    assert.match(a.where, /\/start$/);
    const b = await s.run([name('help'), { do: 'snapshot' }, { do: 'closePage' }, name('next')]);
    assert.deepEqual(b.results.map((x) => x.ok), [true, true, true, true]);
    assert.match(b.results[1].snapshot, /help text/);
  } finally { await s?.close(); await server.close(); }
});

/** A server's side of a socket: `/api/live` breaks after a while without an answer, `/api/open` opens and stays silent. */
const sockets = (q, socket) => {
  socket.on('error', () => {}).on('end', () => socket.end()).resume();
  if (!q.url.endsWith('/open')) return setTimeout(() => socket.destroy(), 1800);
  const accept = createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
};

test('a page: reconnecting to the same address preserves each handshake and an ambiguous pair stays unknown', async (t) => {
  const page = `<h1>ready</h1><button onclick="connect()">connect</button><button onclick="connect(); connect()">pair</button>
    <p id="count"></p><script>let opened=0; function connect(){
      const s=new WebSocket(location.origin.replace('http','ws')+'/api/live');
      s.onopen=()=>{document.querySelector('h1').textContent='opened';document.getElementById('count').textContent='connections '+(++opened)};
      s.onclose=()=>{document.querySelector('h1').textContent='closed'};
    }</script>`;
  let count = 0, held;
  const server = await fixtureServer(() => ({ '/start': { type: 'text/html', body: page } }), (q, socket) => {
    count++;
    if (count === 1) return socket.destroy();
    if (count === 3) { held = socket; setTimeout(() => socket.destroy(), 700); return; }
    sockets({ url: '/open', headers: q.headers }, socket);
  });
  let s;
  try {
    try { s = await start(await loadDriver({ driver: 'web' }), { client: { origins: [server.base], reads: ['WS /api/live'], outcome: { success: 'success' }, options: { url: server.base + '/start', proxy: 'direct' } } }); }
    catch (e) { if (/needs/.test(e.message)) return withoutBrowser(t, e.message); throw e; }
    const click = (name) => ({ do: 'click', target: { role: 'button', name, exact: true } });
    const first = await s.run([click('connect'), { do: 'snapshot' }]);
    assert.match(first.results[1].snapshot, /closed/);
    const second = await s.run([click('connect'), { do: 'snapshot' }]);
    assert.match(second.results[1].snapshot, /opened/);
    assert.deepEqual(second.results[0].requests.map((q) => q.outcome), ['ok']);
    const pair = await s.run([click('pair'), { do: 'wait', target: { text: 'connections 2' } }]);
    assert.deepEqual(pair.results.map((r) => r.ok), [true, true]);
    await s.close();
    assert.equal(count, 4);
    assert.deepEqual(lines(path.join(s.out, 'capture.jsonl')).slice(1).map((c) => c.outcome), ['unavailable', 'ok', 'unavailable', 'unavailable']);
  } finally { held?.destroy(); await s?.close(); await server.close(); }
});

test('a page: no record holds a typed password or the login, and a socket that fails is not on record as open', async (t) => {
  const page = `<input type="password" aria-label="pin" placeholder="six digits" oninput="fetch('/api/check?v=' + this.value).catch(() => {})"><input type="password" aria-label="old" value="fill-9"><input aria-label="name">
<button onclick="fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ p: document.querySelector('input').value }) })">sign in</button>
<input aria-label="six" placeholder="n" value="270615"><iframe title="inner" src="/inner"></iframe>
<button onclick="new WebSocket(location.origin.replace('http', 'ws') + '/api/live')">live</button><button onclick="new WebSocket(location.origin.replace('http', 'ws') + '/api/open')">open</button><button onclick="new Worker('/w.js')">work</button><script>const x = new XMLHttpRequest(); x.open('GET', '/api/start?s=' + document.cookie.split('=')[1], false); try { x.send(); } catch {}</script>`; // it holds the page until it is on record, so it comes before the page is open
  const server = await fixtureServer(() => ({ '/start': { type: 'text/html', body: page }, '/inner': { type: 'text/html', body: '<input type="password" aria-label="far" value="in-9">' }, '/w.js': { type: 'text/javascript', body: '' } }), sockets), dir = tmp(), name = (n) => ({ do: 'click', target: { role: 'button', name: n, exact: true } }), field = (n) => ({ label: n, exact: true });
  fs.writeFileSync(path.join(dir, 'cookie.txt'), 'sid=login-cookie-1');
  let s;
  try {
    try { s = await start(await loadDriver({ driver: 'web' }), { client: { dir, origins: [server.base], reads: ['POST /api/login', 'GET /inner', 'WS /api/live', 'WS /api/open'], options: { url: `${server.base}/start`, proxy: 'direct', cookies: { file: 'cookie.txt', url: server.base } } } }); } catch (e) { if (/needs/.test(e.message)) return withoutBrowser(t, e.message); throw e; }
    const r = await s.run([{ do: 'fill', target: field('pin'), value: '270615', control: 'C1' }, { do: 'fill', target: field('name'), value: 'Ann', control: 'C2' }, name('sign in'), { do: 'snapshot' }, name('live'), name('open'), name('work')]);
    assert.deepEqual(r.results.map((x) => x.ok), Array(7).fill(true));
    assert.deepEqual([r.results[0], r.results[2]].map((x) => x.requests.map((q) => q.params)), [[{ v: '***' }], [{ p: '***' }]]);
    assert.match(r.results[3].snapshot, /name.*: Ann/);
    assert.match(r.results[3].snapshot, /"six"[^\n]*\n[^\n]*\n\s*- text: "270615"/); // a field of another kind keeps its value, also when it is the same
    assert.deepEqual(r.results.slice(4, 6).map((x) => x.requests.map((q) => [q.operations[0], q.outcome])), [[['WS /api/live', 'unavailable']], [['WS /api/open', 'ok']]]);
    assert.match(r.notes.join(), /worker: the page started .*w\.js/);
    assert.deepEqual(lines(path.join(s.out, 'actions.jsonl')).slice(1).map((a) => a.value), ['***', 'Ann']);
    assert.deepEqual(lines(path.join(s.out, 'requests.jsonl'))[0].params, { s: '***' });
    const all = recordsOf(s.out);
    for (const v of ['fill-9', 'in-9', 'login-cookie-1']) assert.ok(!all.includes(v), v);
    assert.equal(all.split('270615').length - 1, fs.readdirSync(path.join(s.out, 'snapshots')).length); // once in each snapshot, in the field that is no password
  } finally { await s?.close(); await server.close(); }
});

test('the command line answers each caller with its own actions, leaves no file of them, and prints no secret of the address', async () => {
  const dir = tmp(), run = path.join(dir, 'run'), cli = path.join(here, 'cli.mjs');
  fs.writeFileSync(path.join(dir, 'mine.mjs'), `export default { describe: () => ({ name: 'mine', needs: [] }), open: async (o, ask, hooks) => ({ where: () => o.url, snapshot: async () => 'x', close: async () => {}, act: async (a) => { if (a.do === 'slow') await new Promise((r) => setTimeout(r, 2500)); else hooks.secret(a.value, { whole: true }); } }) };`);
  fs.writeFileSync(path.join(dir, 'clients.json'), JSON.stringify({ c: { driver: './mine.mjs', target: 't', shared: false, simulated: [], options: { url: `${APP}/?token=token-in-address` } } }));
  const p = spawn(process.execPath, [cli, 'open', '--clients', path.join(dir, 'clients.json'), '--client', 'c', '--run', run]); let out = '';
  const ended = new Promise((r) => p.on('close', r));
  await new Promise((r) => { p.stdout.on('data', (d) => { out += d; if (/ready/.test(out)) r(); }); p.stderr.on('data', (d) => { out += d; }); ended.then(r); });
  assert.match(out, /ready/);
  const call = (...a) => spawnSync(process.execPath, [cli, ...a, '--run', run, '--client', 'c'], { encoding: 'utf8' });
  const did = call('do', JSON.stringify([{ do: 'fill', control: 'C1', value: 'pw-7' }]));
  assert.equal(did.status, 0, did.stderr);
  const later = (steps) => new Promise((r) => { const q = spawn(process.execPath, [cli, 'do', JSON.stringify(steps), '--run', run, '--client', 'c']); let o = ''; q.stdout.on('data', (x) => { o += x; }); q.on('close', () => r(o)); });
  const slow = later([{ do: 'slow' }]);
  const at = (f) => fs.existsSync(path.join(run, 'ui', 'c', 'steps', f));
  for (const until = Date.now() + 1000; !at('002.claim') && !at('002.json') && Date.now() < until;) await new Promise((r) => setTimeout(r, 5));
  while (at('002.json')) await new Promise((r) => setTimeout(r, 5)); // now the session took the first list, and it is at it for a while
  const [one, two] = await Promise.all([slow, later([{ do: 'quick', value: 'v' }])]);
  assert.match(one, /^ok slow/); assert.match(two, /^ok quick/);
  assert.equal(call('close').status, 0);
  await ended;
  assert.ok(!`${out}${did.stdout}`.includes('token-in-address'));
  assert.ok(!recordsOf(run).includes('pw-7'));
  assert.deepEqual(fs.readdirSync(path.join(run, 'ui', 'c', 'steps')).sort(), ['001.claim', '001.out.json', '002.claim', '002.out.json', '003.claim', '003.out.json', '004.claim', '004.out.json']);
});

test('the command line closes the client when the opening breaks after the driver opened it', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'mine.mjs'), `export default { describe: () => ({ name: 'mine', needs: [] }), open: async () => ({ where: () => { throw new Error('screen not ready'); }, close: async () => console.log('client closed') }) };`);
  fs.writeFileSync(path.join(dir, 'clients.json'), JSON.stringify({ c: { driver: './mine.mjs', target: 't', shared: false, simulated: [] } }));
  const r = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'open', '--clients', path.join(dir, 'clients.json'), '--client', 'c', '--run', path.join(dir, 'run')], { encoding: 'utf8' });
  assert.deepEqual([r.status, /client closed/.test(r.stdout), /screen not ready/.test(r.stderr)], [2, true, true]);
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

test('a browser test without a browser skips with its reason, and fails in CI', () => {
  const skipped = [], t = { skip: (why) => skipped.push(why) };
  for (const env of [{}, { CI: '' }, { CI: 'false' }]) withoutBrowser(t, 'needs Chrome', env);
  assert.deepEqual(skipped, ['needs Chrome', 'needs Chrome', 'needs Chrome']);
  assert.throws(() => withoutBrowser(t, 'needs Chrome', { CI: 'true' }), /may not skip in CI: needs Chrome/);
});
