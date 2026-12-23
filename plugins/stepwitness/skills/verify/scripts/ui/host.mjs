// The host of a user-interface session. It owns everything that does not depend on the kind of client: which request
// may leave, the record of requests and actions, the removal of secrets, and the timebox. A driver (drivers/*.mjs, or a
// file of the project) only opens the client, operates it, and asks `onRequest` before each request leaves.
//
// Driver contract (default export):
//   describe(options) -> { name, needs: [text], uncovered: [{ id, what }] }     uncovered: requests of the client that the driver cannot stop
//   open(options, onRequest, hooks) -> session                          onRequest({ method, url, headers, body, kind }) -> decision
//   session: snapshot({ within, depth }) -> text, act(action), screenshot(file), where() -> text, secrets() -> [text], close()
//   fixture (for `doctor`): { files(base), options(base), read, writes: { channel: [action] }, show }
//   hooks: note(kind, text), followed(request), secret(value, { whole }) for a value that no record may hold
// A decision is { send: true, done(result) }, { send: false, reason } or { send: false, answer: { status, body } | 'offline' }.
// After a sent request ends, the driver calls done({ status, body } | { error }) once.
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertNotSealed, uiSession, withRunLock } from '../results/receipt.mjs';
import { openBoundary } from '../results/boundary.mjs';

export const CLIENTS_FILE = 'clients.json';
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
const at = (value, dotted) => dotted.split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), value);
const HIDDEN = '***';
const STATIC = /\.(m?js|css|map|wasm|png|jpe?g|gif|svg|ico|webp|avif|bmp|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav)$/i;
const SECRET_NAME = /^(.*[-_.])?(\w*token|\w*password|\w*passwd|\w*pwd|\w*secret|(set-)?cookies?|authorization|credentials?|session[-_]?(id|key)?|api[-_]?key|access[-_]?key|private[-_]?key|ticket)$/i;
const BODY_MAX = 200_000, HEAD_MAX = 2000;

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
  if (result.status >= 400 && !rule.success) return { outcome: 'error', code: result.status };
  const json = parse(result.body ?? ''), of = (fields) => [fields ?? []].flat().map((f) => at(json, f)).find((v) => v !== undefined && v !== null);
  if (rule.success) {
    const ok = isObject(json) ? of(rule.success) : undefined, good = rule.equals === undefined ? ok === true : ok === rule.equals;
    if (ok === undefined) return { outcome: 'unavailable', reason: `the answer has none of the fields that say success: ${[rule.success].flat().join(', ')}` };
    if (typeof ok !== typeof (rule.equals ?? true) || typeof ok === 'object') return { outcome: 'unavailable', reason: 'the business result has the wrong type' };
    if (good && result.status >= 400) return { outcome: 'unavailable', reason: 'conflicting HTTP and business result' };
    if (!good) return { outcome: 'error', code: of(rule.code) ?? String(ok), ...(isText(of(rule.message)) && { message: of(rule.message) }) };
  }
  return { outcome: 'ok' };
}

// ---------- what is kept out of every record ----------

/** What a text that is itself JSON holds, else undefined: services pass a whole object as the text of one field, and its fields have names too. */
const packed = (s) => (/^\s*["[{]/.test(s) ? parse(s) : undefined);

/** Removes secrets by the name of their field, also inside a value that is itself JSON text, and every known secret value wherever it stands. */
export function createScrubber(patterns = []) {
  const names = patterns.map((p) => new RegExp(p, 'i')), values = new Set(), whole = new Set();
  const learn = (v) => { if (typeof v === 'string' && v.length >= 8) { values.add(v); const e = encodeURIComponent(v); if (e !== v) values.add(e); } };
  const text = (s) => { let out = String(s); for (const v of [...values].sort((a, b) => b.length - a.length)) out = out.split(v).join(HIDDEN); return out; };
  const learnFrom = (v) => {
    if (typeof v === 'string') v = packed(v);
    if (typeof v === 'string') learnFrom(v);
    else if (Array.isArray(v)) v.forEach(learnFrom);
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) { if (SECRET_NAME.test(k)) learn(x); learnFrom(x); }
  };
  const clean = (v) => {
    if (typeof v === 'string') {
      if (whole.has(v)) return HIDDEN;
      // Written anew only when something in it was hidden: otherwise the record keeps the text as it was sent.
      const inner = packed(v), kept = inner === undefined ? undefined : clean(inner);
      return isDeepStrictEqual(kept, inner) ? text(v) : JSON.stringify(kept);
    }
    if (Array.isArray(v)) return v.map(clean);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_NAME.test(k) || names.some((n) => n.test(k)) ? (x === null || x === '' || typeof x === 'boolean' ? x : HIDDEN) : clean(x)]));
  };
  /** A value that is secret at any length. A short one is hidden where it is all of a text: inside a longer text it can be a common word. */
  const learnWhole = (v) => { if (typeof v === 'string' && v !== '') { whole.add(v); learn(v); } };
  return { learn, learnWhole, value: (v) => { learnFrom(v); return clean(v); }, text };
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
  if (c.writeStatus !== undefined && (!isObject(c.writeStatus) || Object.values(c.writeStatus).some((v) => v !== 204))) say('writeStatus maps an operation to its explicit HTTP 204 success contract');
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
export async function openSession(options) {
  const { runDir, out, client } = options;
  assertNotSealed(out);
  if (!runDir) return startSession(options);
  assertNotSealed(runDir);
  fs.mkdirSync(runDir, { recursive: true });
  const active = path.join(runDir, 'ui', client.name, 'active.json');
  withRunLock(runDir, () => {
    assertNotSealed(runDir);
    fs.mkdirSync(path.dirname(active), { recursive: true });
    try { fs.writeFileSync(active, JSON.stringify({ pid: process.pid }), { flag: 'ax' }); } catch (e) { throw e.code === 'EEXIST' ? new Error(uiSession(runDir, client.name).detail) : e; }
  });
  try {
    const session = await startSession(options);
    const { close } = session;
    let release;
    session.close = (reason) => release ??= close(reason).then(() => fs.unlinkSync(active));
    return session;
  } catch (e) {
    fs.unlinkSync(active);
    throw e;
  }
}

async function startSession({ client, driver, out, runDir, allowWrites = false, guards = {}, guardsFile, minutes = 30, scenario }) {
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
  const header = { format: 'request-capture/1', client: client.name, target: client.target, simulated };
  if (count.capture) {
    // The header speaks for all evidence of the client in this folder, so a session with other stand-ins cannot add to it.
    const evidence = count.capture > 1 || lines('actions.jsonl') > 1 || count.snapshots > 0 || fs.readdirSync(file('shots')).length > 0;
    const old = parse(fs.readFileSync(file('capture.jsonl'), 'utf8').split('\n')[0]) ?? {}, says = (h) => JSON.stringify([h.target, [...(h.simulated ?? [])].sort()]);
    if (says(old) !== says(header)) {
      if (evidence) throw new Error(`the records of client "${client.name}" in this run were made on target ${old.target} with the stand-ins ${JSON.stringify(old.simulated ?? [])}; now they are ${client.target} and ${JSON.stringify(simulated)}. Give this session another client name, or a new run directory`);
      count.capture = 0; fs.rmSync(file('capture.jsonl'));
    }
  }
  if (!count.capture) { add('capture.jsonl', header); count.capture = 1; }
  if (!lines('actions.jsonl')) add('actions.jsonl', { format: 'control-actions/1' });

  const scrub = createScrubber(client.redact), startedAt = new Date(), end = startedAt.getTime() + minutes * 60_000;
  const start = URL.canParse(client.options?.url ?? '') ? new URL(client.options.url) : null; // a driver of the project may name its screens in another way
  const origins = client.origins ?? (start ? [start.origin] : []);
  for (const [k, v] of start?.searchParams ?? []) if (SECRET_NAME.test(k)) scrub.learn(v);
  const seen = [], notes = [], failures = [];
  let closed = false;
  const waiting = new Set(); // what was sent and has no answer yet
  let quietSince = Date.now(), active, from = 0, turn = 0; // turn: the number of the action under way, so that a late answer is not taken for one of the next action

  function verdict(operation, params, single) {
    if (boundary) {
      const call = { target: client.target, entry: client.name, operation, input: params, scenario };
      const d = boundary.admit({ ...call, dry: true });
      if (d.ok && d.read) return { send: true };
      if (d.code !== 'no-trace') {
        if (!allowWrites) return { send: false, reason: 'the session is read-only' };
        if (!d.ok) return { send: false, reason: d.reason };
        if (typeof guards[`${client.name} ${operation}`] !== 'function') return { send: false, reason: 'a page write needs a guard for this operation' };
        if (!single) return { send: false, reason: 'a batch that holds a write is not sent' };
        const sent = boundary.admit(call);
        return sent.ok ? { send: true, callId: sent.callId } : { send: false, reason: sent.reason };
      }
    }
    return (client.reads ?? []).some((r) => matches(r, operation)) ? { send: true } : { send: false, reason: 'not listed as a read' };
  }

  /** The answer as the record holds it. Secrets go by the name of their field, so they go out before a long answer is cut, and an answer with no fields to read is kept by its length alone. */
  function recorded(body) {
    if (!body) return undefined;
    const json = parse(body);
    if (json === undefined || typeof json === 'string' || typeof json === 'number') return { omitted: 'not JSON with named fields, so a secret in it cannot be told apart', length: body.length };
    const clean = scrub.value(json);
    return body.length <= BODY_MAX ? clean : { head: JSON.stringify(clean).slice(0, HEAD_MAX), truncated: true, length: body.length };
  }

  function keep(entry, extra = {}) {
    const line = ++count.requests, { params, response, turn: sentIn, label: its, late, matched, ...rest } = entry;
    // The answer goes first, so that a secret it names is known when its message is written.
    const answer = response !== undefined && { response: scrub.value(response) };
    for (const k of ['message', 'reason']) if (rest[k]) rest[k] = scrub.value(rest[k]);
    const raw = { seq: line, ...rest, params: scrub.value(params), ...answer };
    add('requests.jsonl', { ...raw, url: scrub.text(raw.url) });
    for (const op of entry.operations) {
      add('capture.jsonl', { op, params: raw.params, ts: entry.at, ref: { file: 'requests.jsonl', line }, ...(its && { label: its }),
        ...(entry.blocked ? { blocked: true } : { outcome: entry.outcome, ...(entry.code !== undefined && { code: entry.code }), ...(rest.message && { message: rest.message }), ...(rest.reason && { reason: rest.reason }) }), ...extra });
      count.capture++;
    }
    seen.push({ turn: sentIn, late, matched, line: count.capture, operations: entry.operations, params: raw.params, status: entry.status, outcome: entry.outcome, code: entry.code, blocked: entry.blocked, reason: rest.reason, injected: entry.injected });
  }

  /** The gate: every request of the client comes here before it leaves. A failure of the gate itself stops the request. */
  async function onRequest(request) {
    if (closed) return { send: false, reason: 'the session is closed' };
    const u = new URL(request.url);
    if (['data:', 'blob:', 'about:'].includes(u.protocol)) return { send: true, done() {} };
    if (request.method === 'GET' && STATIC.test(u.pathname)) return { send: true, done() {} };
    for (const [k, v] of Object.entries(request.headers ?? {})) if (SECRET_NAME.test(k)) { scrub.learn(v); scrub.learn(String(v).replace(/^\w+\s+/, '')); }
    const opening = start && request.kind === 'document' && request.method === 'GET' && u.origin === start.origin && u.pathname === start.pathname;
    const operations = operationsOf(request, { rule: client.operation, origins }), params = paramsOf(request, client.params);
    const rule = active?.matchRequest;
    const matched = !!rule && operations.length === 1 && operations[0] === rule.op &&
      Object.entries(rule.params).every(([k, v]) => Object.hasOwn(params, k) && isDeepStrictEqual(params[k], v));
    if (matched) active.matches++;
    const base = { at: new Date().toISOString(), operations, method: request.method, url: `${u.origin}${u.pathname}`, params,
      turn: active?.turn, matched, label: matched ? active.label : undefined };
    const planned = failures.find((f) => f.left > 0 && operations.includes(f.operation));
    if (planned) { planned.left--; keep({ ...base, blocked: true, injected: planned.as, reason: 'a failure set by the session' }, { injected: true }); return { send: false, answer: planned.as }; }
    let callId;
    if (!opening) for (const op of operations) {
      const v = verdict(op, params, operations.length === 1);
      if (!v.send) { keep({ ...base, blocked: true, reason: v.reason }); return { send: false, reason: v.reason }; }
      callId = v.callId;
    }
    const sent = Date.now(), sending = { turn: base.turn, late: false, done };
    waiting.add(sending);
    return { send: true, callId, done };
    function done(result) {
      if (!waiting.delete(sending)) return;
      quietSince = Date.now();
      let o;
      if (!callId) o = outcomeOf(result, ['document', 'websocket'].includes(request.kind) ? undefined : client.outcome);
      else if (client.writeStatus?.[operations[0]] === 204 && result.status === 204 && !result.error) o = { outcome: 'ok' };
      else if (client.outcome?.success) o = outcomeOf(result, client.outcome);
      else o = { outcome: 'unavailable', reason: result.error ?? 'no business outcome rule for this write' };
      // A write whose answer is lost stays unknown on the ledger: nothing sends it again before a read-back.
      let ledgerError;
      if (callId) {
        try {
          boundary.settle(callId, o.outcome === 'unavailable' ? { outcome: 'unknown', detail: scrub.text(o.reason) } : { outcome: 'answered', rejected: o.outcome === 'error' });
        } catch (e) {
          ledgerError = scrub.text(e.message);
          notes.push(`ledger: reconcile ${callId} before any retry: ${ledgerError}`);
        }
      }
      if (opening && o.outcome === 'ok') return;
      keep({ ...base, late: sending.late, status: result.status, ...o, ms: Date.now() - sent, ...(callId && { callId }), ...(ledgerError && { ledgerError }), response: recorded(result.body) });
    }
  }
  const hooks = {
    /** A value that no record may hold, such as a cookie of the login. `whole` is for one that the user typed, which can be short. */
    secret: (value, { whole } = {}) => (whole ? scrub.learnWhole(value) : scrub.learn(value)),
    note: (kind, text) => notes.push(`${kind}: ${scrub.text(text).slice(0, 300)}`),
    /** A request that the server's answer started, such as a redirect. It is part of the operation that was let through; an unlisted one is reported. */
    followed: (request) => { const [op] = operationsOf(request, { rule: client.operation, origins }); if (!verdictOnly(op)) notes.push(`redirect: ${scrub.text(op)} is not listed as a read; trace where the operation redirects`); },
  };
  const verdictOnly = (op) => (client.reads ?? []).some((r) => matches(r, op));

  let session;
  try { session = await driver.open({ ...client.options, dir: client.dir }, async (r) => { try { return await onRequest(r); } catch (e) { notes.push(`gate: ${scrub.text(e.message)}`); return { send: false, reason: `the gate failed: ${e.message}` }; } }, hooks); } catch (e) { throw new Error(scrub.text(e.message)); }
  const learn = async () => { for (const s of await session.secrets?.() ?? []) scrub.learn(s); };
  const record = (extra = {}) => fs.writeFileSync(file('session.json'), `${JSON.stringify({ client: client.name, driver: about.name, target: client.target, shared: client.shared, simulated, uncovered: (about.uncovered ?? []).map((u) => ({ ...u, basis: client.uncovered?.[u.id] ?? null })), allowWrites, ...(session.facts && { facts: session.facts }), startedAt: startedAt.toISOString(), timeboxMinutes: minutes, ...extra }, null, 1)}\n`);
  try {
    await learn();
    record();
  } catch (e) {
    await close();
    throw e;
  }

  /** Wait until no request is under way for a moment; a page that polls does not hold the session longer than `max`. */
  async function settle(quiet = 300, max = 8000) {
    const until = Date.now() + max; quietSince = Date.now();
    while (Date.now() < until && (waiting.size || Date.now() - quietSince < quiet)) await new Promise((r) => setTimeout(r, 50));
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
      const match = a.matchRequest;
      if (match !== undefined && (!isText(match?.op) || !isObject(match.params) || !Object.keys(match.params).length)) {
        throw new Error('matchRequest needs an operation (op) and the parameters (params) that identify the request');
      }
      active = { turn: ++turn, label: a.label, matchRequest: match, matches: 0 };
      let r;
      try { r = { ok: true, ...await one(a) }; } catch (e) { r = { ok: false, error: scrub.text(e.message).replace(/\u001b\[\d*m/g, '').split('\n').slice(0, 3).join(' ').slice(0, 400) }; }
      if (!HOST_ACTIONS.includes(a.do)) await settle();
      const matches = active.matches;
      active = undefined;
      const ended = seen.slice(from), requests = ended.filter((q) => q.turn === turn), slow = [...waiting].filter((w) => w.turn === turn);
      from = seen.length;
      for (const q of ended) if (q.late) notes.push(`late: ${q.operations.join(' + ')} of an earlier action ended as ${q.outcome}, capture.jsonl:${q.line}`);
      if (slow.length) { for (const w of slow) w.late = true; notes.push(`waiting: ${slow.length} request(s) of "${a.do}" have no answer yet, so they are not among its requests`); }
      if (a.control && r.ok) try {
        const request = matches === 1 && requests.find((q) => q.matched);
        const evidence = request ? `capture.jsonl:${request.line}` : r.evidence ?? (await snapshot()).name;
        r.evidence = evidence;
        add('actions.jsonl', { control: a.control, action: a.do, ...(a.value !== undefined && { value: scrub.value(a.value) }), evidence });
      } catch (e) { r = { ok: false, error: `the action was done, and its evidence could not be kept: ${scrub.text(e.message).split('\n')[0]}` }; }
      results.push({ do: a.do, ...(a.control && { control: a.control }), ...r, requests });
      if (!r.ok) break;
    }
    return { results, notes: notes.slice(note0), where: scrub.text(await session.where()), minutesLeft: Math.max(0, Math.round((end - Date.now()) / 60_000)) };
  }

  async function close(reason) {
    if (closed) return;
    closed = true;
    try { await session.close(); } finally {
      for (const w of [...waiting]) w.done({ error: 'the session ended before an answer came' });
      record({ endedAt: new Date().toISOString(), ...(reason && { endedEarly: reason }) });
    }
  }
  // Each list needs its own uninterrupted sequence of actions, including evidence collection.
  let tail = Promise.resolve(), closing;
  function enqueue(actions) {
    if (closing) return Promise.reject(new Error('the session is closed'));
    const pending = tail.then(() => run(actions));
    tail = pending.catch(() => {});
    return pending;
  }

  const drain = (reason) => closing ??= tail.then(() => close(reason));
  return { run: enqueue, close: drain, settle, out, about, get over() { return Date.now() >= end; }, opening: async () => ({ requests: seen.slice(), notes: notes.slice(), where: scrub.text(await session.where()) }) };
}
