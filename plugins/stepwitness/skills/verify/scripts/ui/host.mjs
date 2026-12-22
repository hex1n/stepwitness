// The host of a user-interface session. It owns everything that does not depend on the kind of client: which request
// may leave, the record of requests and actions, the removal of secrets, and the timebox. A driver (drivers/*.mjs, or a
// file of the project) only opens the client, operates it, and asks `onRequest` before each request leaves.
//
// Driver contract (default export):
//   describe(options) -> { name, needs: [text], uncovered: [{ id, what }] }     uncovered: requests of the client that the driver cannot stop
//   open(options, onRequest, hooks) -> session                          onRequest({ method, url, headers, body, kind }) -> decision
//   session: snapshot({ within, depth }) -> text, act(action), screenshot(file), where() -> text, secrets() -> [text], close()
//   fixture (for `doctor`): { files(base), options(base, tools), clean(options)?, read, writes: { channel: [action] }, show }
// A decision is { send: true, done(result) }, { send: false, reason } or { send: false, answer: { status, body } | 'offline' }.
// After a sent request ends, the driver calls done({ status, body } | { error }) once.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBoundary } from '../results/boundary.mjs';

export const CLIENTS_FILE = 'clients.json';
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
const at = (value, dotted) => dotted.split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), value);
const HIDDEN = '***';
const STATIC = /\.(m?js|css|map|wasm|png|jpe?g|gif|svg|ico|webp|avif|bmp|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav)$/i;
const SECRET_NAME = /^(.*[-_.])?(\w*token|password|passwd|pwd|\w*secret|(set-)?cookies?|authorization|credentials?|session(id)?|api[-_]?key|access[-_]?key|private[-_]?key|ticket)$/i;
const BODY_MAX = 200_000;

// ---------- what a request is ----------

/** The parameters of a request as one object: the query string, then the fields of a JSON or form body. `field` names the part of a JSON body that holds them, for a protocol that wraps them. */
export function paramsOf(request, field) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  if (!isText(request.body)) return params;
  const json = parse(request.body);
  if (isObject(json) && field && isObject(at(json, field))) return { ...params, ...at(json, field) };
  if (isObject(json)) return { ...params, ...json };
  if (json !== undefined) return { ...params, '(body)': json };
  const type = headerOf(request, 'content-type') ?? '';
  if (/x-www-form-urlencoded/i.test(type)) return { ...params, ...Object.fromEntries(new URLSearchParams(request.body)) };
  return { ...params, '(body)': `${request.body.length} characters of ${type || 'an unnamed type'}` };
}

const headerOf = (request, name) => Object.entries(request.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

function graphqlName(item) {
  const text = typeof item?.query === 'string' ? item.query.replace(/#[^\n]*/g, '') : null;
  if (!text) return isText(item?.operationName) ? `persisted ${item.operationName}` : null;
  const found = [...text.matchAll(/(?:^|\})\s*(query|mutation|subscription)\b\s*([A-Za-z_]\w*)?/g)].map((m) => ({ type: m[1], name: m[2] ?? '(anonymous)' }));
  if (!found.length && /^\s*\{/.test(text)) return 'query (anonymous)';
  const mine = isText(item.operationName) ? found.filter((f) => f.name === item.operationName) : found;
  return mine.length === 1 ? `${mine[0].type} ${mine[0].name}` : null;
}

/**
 * The operation names of one request; a batch has several. The project states where the name is:
 *   { "from": "path" } (default), { "from": "body", "field": "a.b" }, { "from": "header", "field": "x-op" },
 *   { "from": "query", "field": "op" } or { "from": "graphql" }.
 * A request without such a name, or to an origin the client does not list, is named by its method and its address.
 */
export function operationsOf(request, { rule = {}, origins = [] } = {}) {
  const u = new URL(request.url), known = origins.includes(u.origin), byAddress = `${request.method} ${known ? '' : u.origin}${u.pathname}`;
  if (!known || (rule.from ?? 'path') === 'path') return [byAddress];
  if (rule.from === 'header') return [headerOf(request, rule.field) || byAddress];
  if (rule.from === 'query') return [u.searchParams.get(rule.field) || byAddress];
  const body = isText(request.body) ? parse(request.body) : undefined;
  const items = Array.isArray(body) && body.length ? body : [body];
  return items.map((item) => {
    const name = rule.from === 'graphql' ? graphqlName(item) : isObject(item) ? at(item, rule.field) : undefined;
    return isText(name) ? name : byAddress;
  });
}

/** A pattern of the read list: the operation's name, where `*` stands for any text. */
const matches = (pattern, name) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name);

/** What an answer means: by the project's fields when it names them, otherwise by the HTTP status. */
export function outcomeOf(result, rule = {}) {
  if (result.error || result.status === undefined) return { outcome: 'unavailable', reason: String(result.error ?? 'no answer') };
  if (result.status >= 500) return { outcome: 'unavailable', reason: `HTTP ${result.status}` };
  if (result.status >= 400) return { outcome: 'error', code: result.status };
  const json = parse(result.body ?? ''), of = (fields) => [fields ?? []].flat().map((f) => at(json, f)).find((v) => v !== undefined && v !== null);
  if (rule.success && isObject(json)) {
    const ok = of(rule.success), good = rule.equals === undefined ? ok === true : ok === rule.equals;
    if (ok === undefined) return { outcome: 'ok' };
    if (!good) return { outcome: 'error', code: of(rule.code) ?? String(ok), ...(isText(of(rule.message)) && { message: of(rule.message) }) };
  }
  return { outcome: 'ok' };
}

// ---------- what is kept out of every record ----------

/** Removes secrets by the name of their field, and every known secret value wherever it stands. */
export function createScrubber(patterns = []) {
  const names = patterns.map((p) => new RegExp(p, 'i')), values = new Set();
  const learn = (v) => { if (typeof v === 'string' && v.length >= 8) { values.add(v); const e = encodeURIComponent(v); if (e !== v) values.add(e); } };
  const text = (s) => { let out = String(s); for (const v of [...values].sort((a, b) => b.length - a.length)) out = out.split(v).join(HIDDEN); return out; };
  const learnFrom = (v) => {
    if (Array.isArray(v)) v.forEach(learnFrom);
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) { if (SECRET_NAME.test(k)) learn(x); learnFrom(x); }
  };
  const clean = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(clean);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_NAME.test(k) || names.some((n) => n.test(k)) ? (x === null || x === '' ? x : HIDDEN) : clean(x)]));
  };
  return { learn, value: (v) => { learnFrom(v); return clean(v); }, text };
}

// ---------- the project's clients ----------

/** What is wrong with one client of clients.json, as a list of sentences. */
export function clientProblems(name, c) {
  const bad = [], say = (s) => bad.push(`client ${name}: ${s}`);
  if (!isObject(c)) return [`client ${name}: must be an object`];
  if (!isText(c.driver)) say('driver is the name of a built-in driver or the path of a driver file');
  if (!isText(c.target)) say('target is the environment, as run.json names it');
  if (typeof c.shared !== 'boolean') say('shared is true or false: whether other people use what the client reaches');
  if (!Array.isArray(c.simulated) || !c.simulated.every(isText)) say('simulated lists what a stand-in replaces on the way of this client; an empty list states that nothing is');
  if (c.reads !== undefined && (!Array.isArray(c.reads) || !c.reads.every(isText))) say('reads lists operation names');
  for (const r of Array.isArray(c.reads) ? c.reads : []) if (isText(r) && r.includes('*') && r.replace(/^(GET|HEAD|POST|PUT|PATCH|DELETE|WS)\s+/, '').replace(/[*/\s]/g, '') === '') say(`reads: "${r}" matches everything; name the operations`);
  const rule = c.operation ?? {};
  if (!['path', 'body', 'header', 'query', 'graphql'].includes(rule.from ?? 'path')) say('operation.from is path, body, header, query or graphql');
  if (['body', 'header', 'query'].includes(rule.from) && !isText(rule.field)) say(`operation.field names the ${rule.from} field that holds the operation`);
  if (c.params !== undefined && !isText(c.params)) say('params names the field of a JSON body that holds the parameters');
  for (const p of c.redact ?? []) try { new RegExp(p); } catch { say(`redact: "${p}" is not a regular expression`); }
  return bad;
}

export function loadClient(file, name) {
  const all = JSON.parse(fs.readFileSync(file, 'utf8')), c = all[name];
  if (!c) throw new Error(`${file} has no client "${name}"; it has ${Object.keys(all).join(', ') || 'none'}`);
  const bad = clientProblems(name, c);
  if (bad.length) throw new Error(bad.join('\n'));
  return { ...c, name, dir: path.dirname(path.resolve(file)) };
}

/** A built-in driver by name, or a driver file by its path from the folder of clients.json. */
export async function loadDriver(client) {
  const own = /[\\/]|\.m?js$/.test(client.driver);
  const file = own ? path.resolve(client.dir ?? '.', client.driver) : path.join(import.meta.dirname, 'drivers', `${client.driver}.mjs`);
  if (!fs.existsSync(file)) throw new Error(own ? `no driver file ${file}` : `no built-in driver "${client.driver}"; built in: ${fs.readdirSync(path.join(import.meta.dirname, 'drivers')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).join(', ')}`);
  const driver = (await import(pathToFileURL(file).href)).default;
  for (const f of ['describe', 'open']) if (typeof driver?.[f] !== 'function') throw new Error(`${file}: the default export has no ${f}()`);
  return driver;
}

// ---------- the session ----------

const HOST_ACTIONS = ['snapshot', 'screenshot', 'fail', 'restore', 'wait'];

/**
 * Open a session. options: { client, driver, out, runDir, allowWrites, guards, guardsFile, minutes, scenario }.
 * `out` receives requests.jsonl (the raw record), capture.jsonl (request-capture/1), actions.jsonl (control-actions/1),
 * snapshots/, shots/ and session.json.
 */
export async function openSession({ client, driver, out, runDir, allowWrites = false, guards = {}, guardsFile, minutes = 30, scenario }) {
  const about = driver.describe({ ...client.options, dir: client.dir });
  const simulated = [...new Set([...client.simulated, ...(about.simulated ?? [])])]; // what the driver itself replaces counts too
  const loose = (about.uncovered ?? []).filter((u) => !isText(client.uncovered?.[u.id]));
  if (client.shared && loose.length) throw new Error(`driver ${about.name} cannot stop these requests of the client:\n${loose.map((u) => `  ${u.id}: ${u.what}`).join('\n')}\nOn a shared target, trace them first and give the basis of each as uncovered.<id> of client "${client.name}"`);
  const boundary = runDir ? openBoundary(runDir, { guards, guardsFile }) : null;
  if (allowWrites && !boundary) throw new Error('--allow-writes needs a run directory with effects.json and a fixed scope');

  fs.mkdirSync(path.join(out, 'snapshots'), { recursive: true });
  fs.mkdirSync(path.join(out, 'shots'), { recursive: true });
  const file = (n) => path.join(out, n), lines = (n) => (fs.existsSync(file(n)) ? fs.readFileSync(file(n), 'utf8').split('\n').filter(Boolean).length : 0);
  const count = { requests: lines('requests.jsonl'), capture: lines('capture.jsonl'), snapshots: fs.readdirSync(file('snapshots')).length };
  const add = (n, value) => fs.appendFileSync(file(n), `${JSON.stringify(value)}\n`);
  if (!count.capture) { add('capture.jsonl', { format: 'request-capture/1', client: client.name, target: client.target, simulated }); count.capture = 1; }
  if (!lines('actions.jsonl')) add('actions.jsonl', { format: 'control-actions/1' });

  const scrub = createScrubber(client.redact), startedAt = new Date(), end = startedAt.getTime() + minutes * 60_000;
  const origins = client.origins ?? (client.options?.url ? [new URL(client.options.url).origin] : []);
  const start = client.options?.url ? new URL(client.options.url) : null;
  const seen = [], notes = [], failures = [];
  let inflight = 0, quietSince = Date.now(), label;

  function verdict(operation, params, single) {
    if (boundary) {
      const call = { target: client.target, entry: client.name, operation, input: params, scenario };
      const d = boundary.admit({ ...call, dry: true });
      if (d.ok && d.read) return { send: true };
      if (d.code !== 'no-trace') {
        if (!allowWrites) return { send: false, reason: 'the session is read-only' };
        if (!d.ok) return { send: false, reason: d.reason };
        if (!single) return { send: false, reason: 'a batch that holds a write is not sent' };
        const sent = boundary.admit(call);
        return sent.ok ? { send: true, callId: sent.callId } : { send: false, reason: sent.reason };
      }
    }
    return (client.reads ?? []).some((r) => matches(r, operation)) ? { send: true } : { send: false, reason: 'not listed as a read' };
  }

  function keep(entry, extra = {}) {
    const line = ++count.requests, { params, response, ...rest } = entry;
    const raw = { seq: line, ...rest, params: scrub.value(params), ...(response !== undefined && { response: scrub.value(response) }) };
    add('requests.jsonl', { ...raw, url: scrub.text(raw.url) });
    for (const op of entry.operations) {
      add('capture.jsonl', { op, params: raw.params, ts: entry.at, ref: { file: 'requests.jsonl', line }, ...(label && { label }),
        ...(entry.blocked ? { blocked: true } : { outcome: entry.outcome, ...(entry.code !== undefined && { code: entry.code }), ...(entry.message && { message: scrub.text(entry.message) }), ...(entry.reason && { reason: scrub.text(entry.reason) }) }), ...extra });
      count.capture++;
    }
    seen.push({ line: count.capture, operations: entry.operations, params: raw.params, status: entry.status, outcome: entry.outcome, code: entry.code, blocked: entry.blocked, reason: entry.reason, injected: entry.injected });
  }

  /** The gate: every request of the client comes here before it leaves. A failure of the gate itself stops the request. */
  async function onRequest(request) {
    const u = new URL(request.url);
    if (['data:', 'blob:', 'about:'].includes(u.protocol)) return { send: true, done() {} };
    if (request.method === 'GET' && STATIC.test(u.pathname)) return { send: true, done() {} };
    for (const [k, v] of Object.entries(request.headers ?? {})) if (SECRET_NAME.test(k)) { scrub.learn(v); scrub.learn(String(v).replace(/^\w+\s+/, '')); }
    const opening = start && request.kind === 'document' && request.method === 'GET' && u.origin === start.origin && u.pathname === start.pathname;
    const operations = operationsOf(request, { rule: client.operation, origins }), params = paramsOf(request, client.params);
    const base = { at: new Date().toISOString(), operations, method: request.method, url: `${u.origin}${u.pathname}`, params };
    const planned = failures.find((f) => f.left > 0 && operations.includes(f.operation));
    if (planned) { planned.left--; keep({ ...base, blocked: true, injected: planned.as, reason: 'a failure set by the session' }, { injected: true }); return { send: false, answer: planned.as }; }
    let callId;
    if (!opening) for (const op of operations) {
      const v = verdict(op, params, operations.length === 1);
      if (!v.send) { keep({ ...base, blocked: true, reason: v.reason }); return { send: false, reason: v.reason }; }
      callId = v.callId;
    }
    inflight++;
    const sent = Date.now();
    let over = false;
    return { send: true, callId, done(result) {
      if (over) return;
      over = true; inflight--; quietSince = Date.now();
      const o = outcomeOf(result, client.outcome);
      // A write whose answer is lost stays unknown on the ledger: nothing sends it again before a read-back.
      if (callId) boundary.settle(callId, o.outcome === 'unavailable' ? { outcome: 'unknown', detail: scrub.text(o.reason) } : { outcome: 'answered', rejected: o.outcome === 'error' });
      if (opening && o.outcome === 'ok') return;
      const body = result.body ?? '', json = body.length <= BODY_MAX ? parse(body) : undefined;
      keep({ ...base, status: result.status, ...o, ms: Date.now() - sent, ...(callId && { callId }), response: json ?? (body ? { head: body.slice(0, 2000), truncated: body.length > 2000 } : undefined) });
    } };
  }
  const hooks = {
    /** A value that no record may hold, such as a login code that the client has just received. */
    secret: (value) => scrub.learn(value),
    note: (kind, text) => notes.push(`${kind}: ${scrub.text(text).slice(0, 300)}`),
    /** A request that the server's answer started, such as a redirect. It is part of the operation that was let through; an unlisted one is reported. */
    followed: (request) => { const [op] = operationsOf(request, { rule: client.operation, origins }); if (!verdictOnly(op)) notes.push(`redirect: ${scrub.text(op)} is not listed as a read; trace where the operation redirects`); },
  };
  const verdictOnly = (op) => (client.reads ?? []).some((r) => matches(r, op));

  const session = await driver.open({ ...client.options, dir: client.dir }, async (r) => { try { return await onRequest(r); } catch (e) { notes.push(`gate: ${scrub.text(e.message)}`); return { send: false, reason: `the gate failed: ${e.message}` }; } }, hooks);
  const learn = async () => { for (const s of await session.secrets?.() ?? []) scrub.learn(s); };
  await learn();
  const record = (extra = {}) => fs.writeFileSync(file('session.json'), `${JSON.stringify({ client: client.name, driver: about.name, target: client.target, shared: client.shared, simulated, uncovered: (about.uncovered ?? []).map((u) => ({ ...u, basis: client.uncovered?.[u.id] ?? null })), allowWrites, ...(session.facts && { facts: session.facts }), startedAt: startedAt.toISOString(), timeboxMinutes: minutes, ...extra }, null, 1)}\n`);
  record();

  /** Wait until no request is under way for a moment; a page that polls does not hold the session longer than `max`. */
  async function settle(quiet = 300, max = 8000) {
    const until = Date.now() + max; quietSince = Date.now();
    while (Date.now() < until && (inflight || Date.now() - quietSince < quiet)) await new Promise((r) => setTimeout(r, 50));
  }
  async function snapshot({ within, depth } = {}) {
    await learn();
    const text = scrub.text(await session.snapshot({ within, depth })), name = `snapshots/${String(++count.snapshots).padStart(3, '0')}.txt`;
    fs.writeFileSync(file(name), text);
    return { name, text };
  }

  async function one(a) {
    if (a.do === 'snapshot') { const s = await snapshot(a); return { evidence: s.name, snapshot: s.text }; }
    if (a.do === 'screenshot') { if (!/^[\w.-]+$/.test(a.name ?? '')) throw new Error('screenshot needs a name of letters, digits, dots and dashes'); await session.screenshot(file(`shots/${a.name}.png`)); return { evidence: `shots/${a.name}.png` }; }
    if (a.do === 'fail') {
      if (!isText(a.operation)) throw new Error('fail needs the operation');
      if (a.as !== undefined && a.as !== 'offline' && !Number.isInteger(a.as?.status)) throw new Error('fail: as is "offline" or { status, body }');
      failures.push({ operation: a.operation, as: a.as ?? 'offline', left: a.times ?? 1 }); return {};
    }
    if (a.do === 'restore') { failures.length = 0; return {}; }
    if (a.do === 'wait' && a.ms !== undefined) { await new Promise((r) => setTimeout(r, Math.min(a.ms, 30_000))); return {}; }
    await session.act(a);
    return {};
  }

  /** Run a list of actions in order; the first that fails ends the list. An action with `control` goes on record for the inventory. */
  async function run(actions) {
    if (!Array.isArray(actions)) throw new Error('the steps are a list of actions');
    const results = [], note0 = notes.length;
    for (const a of actions) {
      if (!isObject(a) || !isText(a.do)) throw new Error('each action is an object with "do"');
      if (Date.now() >= end) { results.push({ do: a.do, ok: false, error: 'the timebox is over' }); break; }
      if (a.control && isText(a.skipped)) { add('actions.jsonl', { control: a.control, skipped: a.skipped }); results.push({ do: a.do, control: a.control, ok: true, skipped: true, requests: [] }); continue; }
      const from = seen.length;
      label = a.label ?? label;
      let r;
      try { r = { ok: true, ...await one(a) }; } catch (e) { r = { ok: false, error: scrub.text(e.message).replace(/\u001b\[\d*m/g, '').split('\n').slice(0, 3).join(' ').slice(0, 400) }; }
      if (!HOST_ACTIONS.includes(a.do)) await settle();
      const requests = seen.slice(from);
      if (a.control && r.ok) try {
        const evidence = requests.length ? `capture.jsonl:${requests.at(-1).line}` : r.evidence ?? (await snapshot()).name;
        add('actions.jsonl', { control: a.control, action: a.do, ...(a.value !== undefined && { value: scrub.value(a.value) }), evidence });
      } catch (e) { r = { ok: false, error: `the action was done, and its evidence could not be kept: ${scrub.text(e.message).split('\n')[0]}` }; }
      results.push({ do: a.do, ...(a.control && { control: a.control }), ...r, requests });
      if (!r.ok) break;
    }
    return { results, notes: notes.slice(note0), where: scrub.text(await session.where()), minutesLeft: Math.max(0, Math.round((end - Date.now()) / 60_000)) };
  }

  let closed = false;
  async function close(reason) {
    if (closed) return;
    closed = true;
    try { await session.close(); } finally { record({ endedAt: new Date().toISOString(), ...(reason && { endedEarly: reason }) }); }
  }
  return { run, close, settle, out, about, get over() { return Date.now() >= end; }, opening: () => ({ requests: seen.slice(), notes: notes.slice() }) };
}
