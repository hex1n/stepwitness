// The write boundary of a run: the effect facts traced before the first call (effects/1), the fixed versions of the
// scope that may be sent (write-scope/1), the check at the point of sending, and the ledger of what was sent, created
// and cleaned (write-ledger/1). Checks of a call's input that need project knowledge stay with the project's guards.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkPlanReceipt } from '../plan-check/pin.mjs';
import { deliveredBy, sha256File, withRunLock } from './receipt.mjs';

export const EFFECTS_FORMAT = 'effects/1';
export const SCOPE_FORMAT = 'write-scope/1';
export const LEDGER_FORMAT = 'write-ledger/1';
export const EFFECTS_FILE = 'effects.json';
export const SCOPE_DIR = 'scope';
export const LEDGER_FILE = 'ledger.jsonl';
const VERDICTS = ['read-only', 'writes', 'unknown'];
export const PROPERTIES = ['own', 'contained', 'needed', 'recoverable'];
const BASES = ['approval', 'rule', 'local', 'repeat'];
const OUTCOMES = ['not-sent', 'answered', 'unknown'];
const isText = (x) => typeof x === 'string' && x.trim() !== '';
const texts = (x) => Array.isArray(x) && x.length > 0 && x.every(isText);
const isCount = (n) => Number.isInteger(n) && n >= 0;
const posix = (p) => p.split(path.sep).join('/');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const keyOf = (o) => JSON.stringify([o.target, o.entry, o.operation]);
const squash = (s) => s.replace(/\s+/g, ' ').trim();
/** A trace that could not be finished counts as a write. */
export const changesState = (row) => row.trace.verdict !== 'read-only';
const holdsAll = (row) => PROPERTIES.every((p) => row.properties?.[p]?.holds === true && texts(row.properties[p].basis));

// ---------- effect facts ----------

/** What is wrong with an effects file's content, as a list of sentences; empty when it can be used. */
export function effectsProblems(e) {
  if (e?.format !== EFFECTS_FORMAT) return [`format is ${JSON.stringify(e?.format)}, expected ${EFFECTS_FORMAT}`];
  if (!Array.isArray(e.operations) || !e.operations.length) return ['operations must be a non-empty array'];
  const bad = [];
  if (e.rule !== undefined && !(isText(e.rule?.source) && isText(e.rule?.quote))) bad.push('rule: a project that adopts the four-property rule states where, as source (a file of the project) and quote (its sentence)');
  const ids = new Set(), keys = new Set();
  e.operations.forEach((o, i) => {
    const at = `operation ${isText(o?.id) ? o.id : `#${i + 1}`}`;
    if (!isText(o?.id) || !isText(o.target) || !isText(o.entry) || !isText(o.operation)) { bad.push(`${at}: id, target, entry and operation are required`); return; }
    if (ids.has(o.id)) bad.push(`${at}: the id is used twice`);
    ids.add(o.id);
    if (keys.has(keyOf(o))) bad.push(`${at}: ${o.operation} via ${o.entry} on ${o.target} is listed twice`);
    keys.add(keyOf(o));
    if (!VERDICTS.includes(o.trace?.verdict)) { bad.push(`${at}: trace.verdict must be one of ${VERDICTS.join(', ')}`); return; }
    if (!texts(o.trace.basis)) bad.push(`${at}: trace.basis names where the trace was read, as a non-empty list`);
    if (!changesState(o)) return;
    if (!Array.isArray(o.effects) || !o.effects.length || !o.effects.every((x) => isText(x?.landing) && typeof x.shared === 'boolean')) bad.push(`${at}: effects lists each place it lands, each with shared true or false`);
    for (const p of PROPERTIES) {
      const v = o.properties?.[p];
      if (v === undefined) continue;
      if (v?.holds !== true && v?.holds !== false && v?.holds !== null) bad.push(`${at}: properties.${p}.holds must be true, false or null (not confirmed)`);
      else if (v.holds === true && !texts(v.basis)) bad.push(`${at}: properties.${p} holds with no basis`);
    }
    if (!isText(o.need)) bad.push(`${at}: need states why the run needs the call`);
    if (!(['creates', 'own', 'none'].includes(o.records) || texts(o.records?.fixed))) bad.push(`${at}: records must be "creates", "own", "none" or { "fixed": [record IDs] }`);
    if (!(Number.isInteger(o.limits?.maxAttempts) && o.limits.maxAttempts > 0)) bad.push(`${at}: limits.maxAttempts is the cap on send attempts, a positive integer`);
    if (o.records === 'creates' && !(Number.isInteger(o.limits?.creates) && o.limits.creates > 0)) bad.push(`${at}: limits.creates is how many records the run needs to create, a positive integer`);
    if (o.createdId !== undefined && !(isText(o.createdId) && o.records === 'creates')) bad.push(`${at}: createdId is the path of the created record's ID in the data of the answer, for an operation with records "creates"`);
    if (o.limits?.expectedRejections !== undefined && !isCount(o.limits.expectedRejections)) bad.push(`${at}: limits.expectedRejections must be a count`);
    if (o.limits?.rejectionsAreLimit === true && !isCount(o.limits.expectedRejections)) bad.push(`${at}: limits.rejectionsAreLimit needs limits.expectedRejections`);
    if (!Array.isArray(o.cleanup) || !o.cleanup.every(isText) || (o.records === 'creates' && !o.cleanup.length)) bad.push(`${at}: cleanup lists how what the call leaves is removed and read back`);
  });
  return bad;
}

/** The project root of a run directory: the folder that holds the `.stepwitness` workspace, or the run directory itself. */
function projectRoot(dir) {
  const parts = path.resolve(dir).split(path.sep), i = parts.lastIndexOf('.stepwitness');
  return i > 0 ? parts.slice(0, i).join(path.sep) : path.resolve(dir);
}

/** Why the project's declared adoption of the four-property rule does not stand, or null. The declaration is a sentence in a file of the project. */
export function ruleProblem(effects, dir) {
  if (!effects.rule) return 'effects.json declares no rule: the project has not adopted the four-property rule';
  const file = path.resolve(projectRoot(dir), effects.rule.source);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return `the rule's source ${effects.rule.source} does not exist in the project`;
  if (!squash(fs.readFileSync(file, 'utf8')).includes(squash(effects.rule.quote))) return `the rule's source ${effects.rule.source} does not hold the quoted sentence`;
  return null;
}

/** The run file and the effect facts of a run directory, with what is wrong with them. */
function loadFacts(dir) {
  const problems = [];
  let run = null, effects = null;
  try { run = readJson(path.join(dir, 'run.json')); } catch (e) { problems.push(`run.json cannot be read: ${e.code ?? e.message}`); }
  if (run && (!isText(run.id) || !Array.isArray(run.targets))) problems.push('run.json names no run ID or no targets');
  try { effects = readJson(path.join(dir, EFFECTS_FILE)); } catch (e) { problems.push(`${EFFECTS_FILE} cannot be read: ${e.code ?? e.message}`); }
  if (effects) problems.push(...effectsProblems(effects).map((p) => `${EFFECTS_FILE}: ${p}`));
  return { run, effects, problems };
}

/** What a scope version fixes of one operation: where it goes, what it lands on, which records it may touch, and its limits. */
export function snapshot(row, run) {
  const t = run.targets.find((x) => x.environment === row.target);
  if (!t) throw new Error(`${row.id} names target ${row.target}; run.json does not`);
  const effects = row.effects.map((x) => ({ landing: x.landing, shared: x.shared })).sort((a, b) => a.landing.localeCompare(b.landing));
  return {
    id: row.id, target: row.target, entry: row.entry, operation: row.operation, verdict: row.trace.verdict, effects,
    targetShared: t.shared === true, shared: t.shared === true || effects.some((x) => x.shared),
    records: row.records, limits: { maxAttempts: row.limits.maxAttempts, creates: row.limits.creates ?? null, expectedRejections: row.limits.expectedRejections ?? null, rejectionsAreLimit: row.limits.rejectionsAreLimit === true },
  };
}

const FIXED = [['target', 'the target'], ['entry', 'the entry'], ['operation', 'the operation'], ['verdict', 'the trace verdict'], ['effects', 'where it lands'],
  ['targetShared', 'whether the target is shared'], ['records', 'which records it may touch'], ['limits', 'its limits']];
/** The parts of an operation that differ between what a version fixed and the facts now on record. */
export const differences = (then, now) => FIXED.filter(([k]) => JSON.stringify(then[k]) !== JSON.stringify(now[k])).map(([, what]) => what);

// ---------- the ledger ----------

/** The ledger's records in order, without the header line, and what is wrong with the file. A run with no write has no ledger. */
export function readLedger(dir) {
  const file = path.join(dir, LEDGER_FILE);
  if (!fs.existsSync(file)) return { records: [], problems: [] };
  const all = [], problems = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    try { all.push(JSON.parse(l)); } catch { problems.push(`${LEDGER_FILE} line ${i + 1} is not JSON`); }
  });
  if (all[0]?.format !== LEDGER_FORMAT) problems.push(`${LEDGER_FILE} does not start with the ${LEDGER_FORMAT} header`);
  const records = all.slice(1);
  records.forEach((r, i) => { if (r?.seq !== i + 1) problems.push(`${LEDGER_FILE}: record ${i + 1} carries seq ${JSON.stringify(r?.seq)}; a record was removed, added by hand or reordered`); });
  return { records, problems };
}

/** A delivered run is sealed: its ledger and its scope take nothing more. */
function assertOpen(dir) {
  if (deliveredBy(dir)) throw new Error('this run is delivered and sealed; continue the work in a new run directory');
}

function append(dir, record) {
  assertOpen(dir);
  const file = path.join(dir, LEDGER_FILE), { records, problems } = readLedger(dir);
  if (problems.length) throw new Error(`the ledger cannot be used: ${problems[0]}`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ format: LEDGER_FORMAT }) + '\n');
  const full = { seq: records.length + 1, at: new Date().toISOString(), ...record };
  fs.appendFileSync(file, JSON.stringify(full) + '\n');
  return full;
}

/** The ledger as state: each attempt with its outcome, each created record with what became of it, the sweeps and the discoveries. */
export function ledgerState(records) {
  const attempts = [], created = [], sweeps = [], discoveries = [], scopes = [];
  const byCall = new Map(), byId = new Map();
  for (const r of records) {
    if (r.type === 'scope') scopes.push(r);
    else if (r.type === 'attempt') { const a = { ...r, outcome: undefined, rejected: false, resolved: null }; attempts.push(a); byCall.set(r.callId, a); }
    else if (r.type === 'result') { const a = byCall.get(r.callId); if (a) Object.assign(a, { outcome: r.outcome, rejected: r.rejected === true, resultSeq: r.seq, detail: r.detail, named: r.ids ?? [] }); }
    else if (r.type === 'created') { const c = { id: String(r.id), callId: r.callId, operation: byCall.get(r.callId)?.operation ?? null, seq: r.seq, cleaned: null, absent: null, kept: null }; created.push(c); byId.set(c.id, c); }
    // A cleanup resets the read-back: only a read after it shows that the record is gone.
    else if (r.type === 'cleaned') { const c = byId.get(String(r.id)); if (c) { c.cleaned = r.seq; c.absent = null; } }
    else if (r.type === 'kept') { const c = byId.get(String(r.id)); if (c) c.kept = { reason: r.reason, approval: r.approval ?? null, seq: r.seq }; }
    else if (r.type === 'read-back') {
      const a = byCall.get(r.callId);
      if (a && !a.resolved && (r.resolution === 'applied' || (r.resolution === 'absent-final' && r.found === 0))) a.resolved = { seq: r.seq, found: r.found, evidence: r.evidence, resolution: r.resolution };
      else if (a) a.lastRead = { found: r.found, evidence: r.evidence };
      const c = byId.get(String(r.id));
      if (c && r.found === 0) c.absent = r.seq;
    } else if (r.type === 'sweep') sweeps.push(r);
    else if (r.type === 'discovery') discoveries.push(r);
  }
  return { attempts, created, sweeps, discoveries, scopes };
}

/** An attempt whose effect is not known: no result came back, or the result was lost, and no read-back has settled it. */
export const unsettled = (a) => (a.outcome === undefined || a.outcome === 'unknown') && !a.resolved;
/** A creation that the system accepted and no registered record stands for: what it made, if anything, is not on record. */
const unregistered = (state, a, row) => row?.records === 'creates' && a.outcome === 'answered' && !a.rejected && a.lastRead?.found !== 0
  && !state.created.some((c) => c.callId === a.callId) && !(a.named?.length && a.named.every((id) => state.created.some((c) => c.id === id)));
/** A call that the case expected to be rejected, and that the system accepted. */
const wronglyAccepted = (a) => a.expects === 'rejection' && a.outcome === 'answered' && !a.rejected;

/** The IDs at `at` in the data of an answer; `[]` stands for every element. A number too long to be exact is no ID. */
export function idsAt(data, at) {
  let here = [data];
  for (const key of at.split('.').flatMap((k) => k.split(/(\[\])/).filter(Boolean))) here = here.flatMap((v) => (key === '[]' ? (Array.isArray(v) ? v : []) : v !== null && typeof v === 'object' && Object.hasOwn(v, key) ? [v[key]] : []));
  return [...new Set(here.filter((v) => isText(v) || Number.isSafeInteger(v)).map(String))];
}

// ---------- scope versions ----------

const scopeDir = (dir) => path.join(dir, SCOPE_DIR);
const VERSION_RE = /^A([1-9]\d*)\.json$/;

/** The scope versions of a run, oldest first, each with its ledger record and what is wrong with it. */
export function readScopes(dir, records) {
  if (!fs.existsSync(scopeDir(dir))) return [];
  return fs.readdirSync(scopeDir(dir)).filter((f) => VERSION_RE.test(f)).sort((a, b) => Number(VERSION_RE.exec(a)[1]) - Number(VERSION_RE.exec(b)[1])).map((name) => {
    const file = path.join(scopeDir(dir), name), version = name.slice(0, -5), problems = [];
    const onLedger = records.find((r) => r.type === 'scope' && r.version === version);
    let scope = null;
    try { scope = readJson(file); } catch { problems.push('the file cannot be read'); }
    if (scope && (scope.format !== SCOPE_FORMAT || scope.version !== version || !Array.isArray(scope.operations))) { problems.push(`the file is not ${SCOPE_FORMAT} version ${version}`); scope = null; }
    if (!onLedger) problems.push('the ledger holds no record of it: it was not made by the tool');
    else if (sha256File(file) !== onLedger.sha256) problems.push('it changed after it was fixed');
    return { version, file, scope, problems, seq: onLedger?.seq ?? null };
  });
}

/** Why a version's basis no longer stands, or null: the approval's texts, the plan, the rule's source and the guards are as they were when it was fixed. */
function basisProblem(v, dir, effects, guardsFile) {
  const s = v.scope, at = (p) => path.resolve(scopeDir(dir), p.path);
  for (const [what, p] of [['request', s.basis.request], ['reply', s.basis.reply]]) {
    if (p && (!fs.existsSync(at(p)) || sha256File(at(p)) !== p.sha256)) return `the ${what} it cites is gone or changed`;
  }
  if (s.basis.kind === 'rule') { const why = ruleProblem(effects, dir); if (why) return why; }
  if (s.basis.kind === 'repeat') {
    const file = at(s.basis.source);
    if (!fs.existsSync(file) || sha256File(file) !== s.basis.source.sha256) return `the scope of ${s.basis.run} that it repeats is gone or changed`;
    const why = sourceProblem(file, null);
    if (why) return why;
  }
  if (s.plan) {
    if (!fs.existsSync(at(s.plan)) || sha256File(at(s.plan)) !== s.plan.sha256) return 'the plan receipt it cites is gone or changed';
    const p = checkPlanReceipt(at(s.plan));
    if (p.problems.length) return `its plan no longer matches the receipt: ${p.problems[0].detail}`;
  }
  if (s.guards) {
    if (!isText(guardsFile)) return `it was fixed with the guards ${s.guards.path}; this run loads none`;
    if (sha256File(guardsFile) !== s.guards.sha256) return 'the guards changed after it was fixed';
  }
  return null;
}

/** Why a scope version of a delivered run cannot stand for a repeat, or null. `guards`: the module that the repeat loads, null when only the texts behind the version count. */
function sourceProblem(file, guards) {
  const dir = path.dirname(path.dirname(file)), version = path.basename(file, '.json'), name = `scope ${version} of ${path.basename(dir)}`;
  let pinned;
  try { pinned = readJson(path.join(dir, 'delivery', 'summary.json')).files.find((f) => f.path === `${SCOPE_DIR}/${version}.json`)?.sha256; } catch { /* no delivery */ }
  if (deliveredBy(dir) !== 'final' || !pinned) return `${name} is not part of a delivered run`;
  const { records } = readLedger(dir), v = readScopes(dir, records).find((x) => x.version === version), f = loadFacts(dir);
  if (!v || v.problems.length || sha256File(file) !== pinned) return `${name}: ${v?.problems[0] ?? 'it changed after the delivery'}`;
  if (f.problems.length) return `${name}: ${f.problems[0]}`;
  const why = basisProblem(guards === null ? { ...v, scope: { ...v.scope, guards: null } } : v, dir, f.effects, guards ?? undefined);
  return why && `${name}: ${why}`;
}

/** The newest scope version of a run that covers an operation, given by its target, entry and operation: { file, version, fixed, basis, guards }, or null. An effect found after it leaves none. */
export function coveringScope(dir, call) {
  const { records } = readLedger(dir), v = readScopes(dir, records).findLast((x) => x.scope?.operations.some((o) => keyOf(o) === keyOf(call)));
  if (!v) return null;
  const fixed = v.scope.operations.find((o) => keyOf(o) === keyOf(call));
  if (records.some((r) => r.type === 'discovery' && r.operation === fixed.id && r.seq > v.seq)) return null;
  // A repeat of a repeat goes back to the version that the user, the rule or the local target stood behind.
  const root = v.scope.basis.kind === 'repeat' ? path.resolve(scopeDir(dir), v.scope.basis.source.path) : v.file;
  return { file: root, run: path.basename(path.dirname(path.dirname(root))), version: path.basename(root, '.json'), fixed, basis: v.scope.basis.of ?? v.scope.basis.kind, guards: v.scope.guards && path.resolve(scopeDir(dir), v.scope.guards.path) };
}

/** What keeps a repeat from writing to a shared target that no run calls restricted or not. An earlier approval does not say that it is no production. */
export const unstated = (target) => `no run says whether ${target} is restricted, as production is, so a repeat does not write there by itself`;

/** Why an operation as it now stands may not be sent on what an earlier run's version covered, or null. */
export function repeatProblem(source, row, run, guards) {
  const now = snapshot(row, run), t = run.targets.find((x) => x.environment === row.target);
  if (t.restricted === true) return `${row.target} is restricted: every write there needs the user's direction for this run`;
  const diff = differences(source.fixed, now);
  if (diff.length) return `it is not what scope ${source.version} of ${source.run} covered (${diff.join(', ')})`;
  return sourceProblem(source.file, guards) ?? (t.restricted === false ? null : unstated(row.target));
}

/**
 * Fix a version of the scope that may be sent. options: { runDir, operations: [effects ID], basis: 'approval' | 'rule' | 'local' | 'repeat',
 * request, reply (files with the request sent and the user's reply), plan (a plan receipt), guards (the project's guard module),
 * source (for a repeat: what coveringScope gave for the operations) }.
 * The version copies the listed operations from effects.json as they stand, is written once and never rewritten, and its
 * hash goes on the ledger. Returns { version, file, scope }.
 */
export function createScope(options) {
  return withRunLock(options.runDir, () => fixScope(options));
}

function fixScope({ runDir, operations, basis, request, reply, plan, guards, source }) {
  const dir = path.resolve(runDir);
  assertOpen(dir);
  const { run, effects, problems } = loadFacts(dir);
  if (problems.length) throw new Error(problems.join('; '));
  if (!BASES.includes(basis)) throw new Error(`--basis must be one of ${BASES.join(', ')}`);
  if (!Array.isArray(operations) || !operations.length) throw new Error('name the operations of effects.json that the version covers');
  const rows = operations.map((id) => {
    const r = effects.operations.find((o) => o.id === id);
    if (!r) throw new Error(`effects.json lists no operation ${id}`);
    if (!changesState(r)) throw new Error(`${id} is traced read-only: it needs no scope`);
    return r;
  });
  const snaps = rows.map((r) => snapshot(r, run));
  const shared = snaps.filter((s) => s.shared).map((s) => s.id);
  fs.mkdirSync(scopeDir(dir), { recursive: true });
  const pin = (file) => ({ path: posix(path.relative(scopeDir(dir), path.resolve(file))), sha256: sha256File(file) });
  let basisRecord, planRecord = null, pastCreates = true;
  if (basis === 'repeat') {
    if (run.prior?.intent !== 'repeat' || !source) throw new Error('a repeat basis belongs to a run of `results rerun`, and names the scope that it repeats');
    const then = readJson(source.file);
    for (const r of rows) {
      const why = repeatProblem({ ...source, fixed: then.operations.find((o) => keyOf(o) === keyOf(r)) ?? {} }, r, run, guards);
      if (why) throw new Error(`${r.id}: ${why}`);
    }
    pastCreates = then.basis.kind === 'local' || then.rejectionsPastCreates === true;
    basisRecord = { kind: 'repeat', source: pin(source.file), run: then.run, version: source.version, of: then.basis.kind };
  } else if (basis === 'local') {
    if (shared.length) throw new Error(`${shared.join(', ')} land on something shared: a local basis does not cover them`);
    basisRecord = { kind: 'local' };
  } else if (basis === 'rule') {
    const why = ruleProblem(effects, dir);
    if (why) throw new Error(why);
    const failing = rows.filter((r) => !holdsAll(r)).map((r) => r.id);
    if (failing.length) throw new Error(`${failing.join(', ')}: a property fails, is not confirmed or has no basis; put the operation into an authorization request`);
    basisRecord = { kind: 'rule', source: effects.rule.source, quote: effects.rule.quote };
  } else {
    for (const [what, f] of [['request', request], ['reply', reply]]) {
      if (!isText(f) || !fs.existsSync(f) || !fs.readFileSync(f, 'utf8').trim()) throw new Error(`an approval needs the ${what} as a file with its text: --${what} FILE`);
    }
    basisRecord = { kind: 'approval', request: pin(request), reply: pin(reply) };
    if (shared.length && !isText(plan)) throw new Error(`${shared.join(', ')} land on something shared: an approved write there needs the formal plan and its check, as --plan RECEIPT.json`);
  }
  if (isText(plan)) {
    const p = checkPlanReceipt(path.resolve(plan));
    if (p.problems.length) throw new Error(`the plan receipt does not hold: ${p.problems[0].detail}`);
    if (!p.receipt.check) throw new Error('the plan has no check on record: check it and pin it again before any write under it');
    planRecord = { ...pin(plan), plan: p.receipt.plan.sha256, checked: p.receipt.check.checked, independent: p.receipt.check.independent === true };
  }
  if (guards !== undefined && (!isText(guards) || !fs.existsSync(guards))) throw new Error(`the guards file ${JSON.stringify(guards)} does not exist`);
  const version = `A${readScopes(dir, []).length + 1}`, file = path.join(scopeDir(dir), `${version}.json`);
  const scope = { format: SCOPE_FORMAT, version, run: run.id, createdAt: new Date().toISOString(), basis: basisRecord, plan: planRecord,
    guards: guards ? pin(guards) : null, ...(pastCreates && { rejectionsPastCreates: true }), effects: { sha256: sha256File(path.join(dir, EFFECTS_FILE)) }, operations: snaps };
  fs.writeFileSync(file, JSON.stringify(scope, null, 1) + '\n', { flag: 'wx' });
  append(dir, { type: 'scope', version, sha256: sha256File(file), basis, operations: snaps.map((s) => s.id) });
  return { version, file, scope };
}

// ---------- the send point ----------

/**
 * Why a call may not go out once the needed records exist: '' with nothing to add, a clause with the reason, or null when it
 * may. Only a call that must be rejected may, within the rejections that the version states. When the system accepts one,
 * one record is over the limit, and no other such call follows.
 */
function notPastCreates({ rejection, made, then, v, mine }) {
  if (!rejection) return '';
  const allowed = then.limits.expectedRejections, accepted = mine.find(wronglyAccepted), used = mine.filter((a) => a.rejected || a.expects === 'rejection').length;
  if (accepted) return `, and the system accepted ${accepted.callId}, which had to be rejected: remove what it created and send no other`;
  if (made > then.limits.creates) return ', more than the limit';
  if (!allowed) return '; to send a call that must be rejected, state limits.expectedRejections and fix a new version';
  if (used >= allowed) return `, and ${used} of ${allowed} expected rejection(s) are used`;
  if (then.shared && !v.scope.rejectionsPastCreates) return `; scope ${v.version} rests on a request that did not say that a call which must be rejected can create one record more. Send it before the creations, or ask again`;
  return null;
}

const digest = (input) => crypto.createHash('sha256').update(JSON.stringify(input ?? null)).digest('hex');
function missingRegistration(state, attempt, row) {
  return row?.records === 'creates' && attempt.resolved?.resolution === 'applied' && !allRegistered(state, attempt, attempt.resolved.found);
}

function allRegistered(state, attempt, found) {
  const ids = new Set(state.created.filter((c) => c.callId === attempt.callId).map((c) => c.id));
  return found > 0 && ids.size === found;
}

const RECORDS = {
  result: (r, st) => {
    const a = st.attempts.find((x) => x.callId === r.callId);
    if (!a) return `no attempt ${r.callId} is on the ledger`;
    if (!OUTCOMES.includes(r.outcome)) return `outcome must be one of ${OUTCOMES.join(', ')}`;
    return a.outcome || a.resolved ? 'the attempt already has a result or a resolution' : null;
  },
  created: (r, st) => (!st.attempts.some((a) => a.callId === r.callId) ? `no attempt ${r.callId} is on the ledger` : !(isText(r.id) || Number.isFinite(r.id)) ? 'id names the created record' : null),
  'read-back': (r, st, effects) => {
    if (!isCount(r.found)) return 'found is the number of records the read found';
    if (!isText(r.evidence)) return 'evidence names where the read is kept';
    if (r.callId === undefined && r.id === undefined) return 'name the attempt (callId) or the record (id) that was read back';
    const a = st.attempts.find((x) => x.callId === r.callId);
    if (r.callId !== undefined && !a) return `no attempt ${r.callId} is on the ledger`;
    if (r.resolution === undefined) return null;
    if (!a || !unsettled(a)) return 'a resolution needs an unresolved callId';
    if (r.resolution === 'absent-final' && r.found === 0 && !st.created.some((c) => c.callId === r.callId)) return null;
    if (r.resolution === 'applied') {
      const row = effects.operations.find((o) => o.id === a.operation);
      if (!row) return 'the operation is missing from effects.json';
      if (row.records === 'creates' && !allRegistered(st, a, r.found)) return 'register each created ID for that call before confirming its effect';
      return null;
    }
    return 'resolution must be applied with a confirmed effect, or absent-final with zero found and no registered creation';
  },
  cleaned: (r, st) => (!st.created.some((c) => c.id === String(r.id)) ? `no created record ${r.id} is on the ledger` : null),
  kept: (r, st) => (!st.created.some((c) => c.id === String(r.id)) ? `no created record ${r.id} is on the ledger` : !isText(r.reason) ? 'reason says why the record stays' : null),
  sweep: (r) => (!isText(r.marker) ? 'marker is the run marker the query used' : !isCount(r.found) ? 'found is the number of records the query found' : !isText(r.evidence) ? 'evidence names where the query is kept' : null),
  discovery: (r, st, effects) => (!effects.operations.some((o) => o.id === r.operation) ? `effects.json lists no operation ${r.operation}` : !(isText(r.effect?.landing) && typeof r.effect.shared === 'boolean') ? 'effect names the landing, with shared true or false'
    : r.callId !== undefined && !st.attempts.some((a) => a.callId === r.callId) ? `no attempt ${r.callId} is on the ledger` : null),
};
export const RECORD_TYPES = Object.keys(RECORDS);

/**
 * Open the write boundary of a run directory; null when the directory holds no effects.json (a read-only run has none).
 * options: { guards: { '<entry> <operation>': (input, { created, ids }) => true | { ok: true, ids } | reason }, guardsFile }; `created` lists the records the run registered.
 * Every admit reads the facts again, so a change after a version was fixed is seen at the next call.
 */
export function openBoundary(runDir, { guards = {}, guardsFile } = {}) {
  const dir = path.resolve(runDir);
  if (!fs.existsSync(path.join(dir, EFFECTS_FILE))) return null;

  /** What the facts alone decide of a call, without a lock: { answer } when they settle it, else the facts and the operation's row. */
  function look({ target, entry, operation }) {
    const refuse = (code, reason) => ({ answer: { ok: false, code, reason } });
    const f = loadFacts(dir);
    if (f.problems.length) return refuse('facts', `the effect facts cannot be used: ${f.problems[0]}`);
    const row = f.effects.operations.find((o) => o.target === target && o.entry === entry && o.operation === operation);
    if (!row) return refuse('no-trace', noTrace({ target, entry, operation }));
    return changesState(row) ? { f, row } : { answer: { ok: true, read: true, operation: row.id } };
  }

  /**
   * Decide one call at the point of sending. call: { target, entry, operation, input, ids, scenario, rejection, dry }.
   * `rejection`: the case expects the system to reject the call, so it creates nothing.
   * Returns { ok: true, read: true } for a call traced read-only, { ok: true, callId, scope } for a write whose attempt
   * is now on the ledger, or { ok: false, code, reason }: nothing is sent. `dry` decides without recording.
   */
  function admit({ target, entry, operation, input, ids, scenario, rejection = false, dry = false }) {
    const refuse = (code, reason) => ({ ok: false, code, reason });
    const { answer, f, row } = look({ target, entry, operation });
    if (answer) return answer;
    const led = readLedger(dir);
    if (led.problems.length) return refuse('ledger', `the ledger cannot be used: ${led.problems[0]}`);
    const st = ledgerState(led.records);
    const versions = readScopes(dir, led.records), broken = versions.find((s) => s.problems.length);
    if (broken) return refuse('scope-changed', `scope ${broken.version}: ${broken.problems[0]}`);
    const v = versions.reverse().find((s) => s.scope.operations.some((o) => o.id === row.id));
    if (!v) return refuse('no-scope', `no version of the scope covers ${row.id} (${operation} via ${entry} on ${target})`);
    const then = v.scope.operations.find((o) => o.id === row.id);
    let now;
    try { now = snapshot(row, f.run); } catch (e) { return refuse('facts-changed', e.message); }
    const diff = differences(then, now);
    if (diff.length) return refuse('facts-changed', `${row.id} is no longer what scope ${v.version} fixed (${diff.join(', ')}): fix a new version on a basis that covers it`);
    const basis = basisProblem(v, dir, f.effects, guardsFile);
    if (basis) return refuse('basis', `scope ${v.version}: ${basis}`);
    const found = st.discoveries.filter((d) => d.operation === row.id && d.seq > v.seq);
    if (found.length) return refuse('discovery', `an effect of ${row.id} was found after scope ${v.version} was fixed (ledger record ${found.map((d) => d.seq).join(', ')}): fix a new version that states it`);
    const mine = st.attempts.filter((a) => a.operation === row.id && a.outcome !== 'not-sent');
    const open = mine.filter((a) => unsettled(a) || missingRegistration(st, a, row));
    if (open.length) return refuse('unsettled', `${open.map((a) => a.callId).join(', ')}: it is not known whether the earlier attempt took effect; read the actual state back and record it first`);
    const applied = mine.find((a) => a.resolved?.resolution === 'applied' && (a.input === digest(input) || (scenario && a.scenario === scenario)));
    if (applied) return refuse('applied', `${applied.callId}: the read-back confirmed this write; do not send it again`);
    if (mine.length >= then.limits.maxAttempts) return refuse('attempts', `${row.id}: ${mine.length} of ${then.limits.maxAttempts} send attempt(s) are used`);
    const rejected = mine.filter((a) => a.rejected).length;
    if (then.limits.rejectionsAreLimit && rejected >= then.limits.expectedRejections) return refuse('rejections', `${row.id}: ${rejected} business rejection(s) reached the limit the scope states`);
    const registered = st.created.map((c) => c.id);
    const guard = guards[`${entry} ${operation}`];
    let touched = ids;
    if (guard) {
      let g;
      try { g = guard(input, { created: registered, ids: ids ?? [] }); } catch (e) { return refuse('guard', `the project's guard threw: ${e.message}`); }
      const passed = g === true || (g !== null && typeof g === 'object' && typeof g.then !== 'function' && g.ok === true);
      if (!passed) return refuse('guard', `the project's guard refused the input: ${isText(g) ? g : isText(g?.reason) ? g.reason : 'it did not return true'}`);
      if (Array.isArray(g.ids)) touched = g.ids;
    }
    if (then.records === 'creates') {
      const made = st.created.filter((c) => c.operation === row.id).length;
      const why = made >= then.limits.creates ? notPastCreates({ rejection, made, then, v, mine }) : null;
      if (why !== null) return refuse('creates', `${row.id}: ${made} of ${then.limits.creates} needed record(s) are created${why}`);
    } else if (then.records !== 'none') {
      if (then.shared && !guard) return refuse('no-guard', `${row.id} changes existing records on something shared, and the project gives no guard for "${entry} ${operation}": with no check of the input before sending, the write stays blocked`);
      if (!Array.isArray(touched) || !touched.length) return refuse('ids', `${row.id}: name the record(s) that the call touches`);
      const allowed = new Set(then.records === 'own' ? registered : then.records.fixed.map(String));
      const foreign = touched.map(String).filter((x) => !allowed.has(x));
      if (foreign.length) return refuse('records', `${foreign.join(', ')}: ${then.records === 'own' ? 'not a record that this run created and registered' : `not a record that scope ${v.version} names`}`);
    }
    if (dry) return { ok: true, operation: row.id, scope: v.version };
    const rec = append(dir, { type: 'attempt', callId: `C-${st.attempts.length + 1}`, scope: v.version, operation: row.id, target, entry, name: operation,
      scenario: scenario ?? null, ids: (touched ?? []).map(String), input: digest(input), ...(rejection && { expects: 'rejection' }) });
    return { ok: true, callId: rec.callId, scope: v.version, operation: row.id, ...(row.createdId && { createdId: row.createdId }) };
  }

  /** Append one ledger record of a type in RECORD_TYPES, after checking it against the ledger. */
  function record(type, fields = {}) {
    return withRunLock(dir, () => appendChecked(type, fields));
  }

  function appendChecked(type, fields) {
    if (!RECORDS[type]) throw new Error(`ledger record type must be one of ${RECORD_TYPES.join(', ')}`);
    const f = loadFacts(dir), led = readLedger(dir);
    if (f.problems.length) throw new Error(f.problems[0]);
    const why = RECORDS[type](fields, ledgerState(led.records), f.effects);
    if (why) throw new Error(`${type}: ${why}`);
    const { seq, at, type: ignored, ...rest } = fields;
    return append(dir, { type, ...rest });
  }

  return {
    dir,
    admit: (call) => look(call).answer ?? (call.dry ? admit(call) : withRunLock(dir, () => admit(call))),
    record,
    /** What became of an attempt: 'answered' (a business result, `rejected` when it was a rejection), 'unknown', or 'not-sent' when the caller never sent it. `created`: the IDs that the answer names; each new one is registered. */
    settle: (callId, { outcome, rejected = false, detail, created = [] } = {}) => {
      const rec = record('result', { callId, outcome, ...(rejected && { rejected: true }), ...(isText(detail) && { detail }), ...(created.length && { ids: created }) });
      const known = new Set(ledgerState(readLedger(dir).records).created.map((c) => c.id));
      for (const id of created) if (!known.has(id)) record('created', { callId, id });
      return rec;
    },
    register: (callId, id) => record('created', { callId, id }),
  };
}

// ---------- the gate of an interface run ----------

const noTrace = ({ target, entry, operation }) => `${operation} via ${entry} on ${target} is not in ${EFFECTS_FILE}: trace it before the call`;

/** The run directory that `at` lies in: the nearest directory, itself included, that holds a run file; null when there is none. */
export function runDirOf(at) {
  for (let d = path.resolve(at); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'run.json'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/**
 * Whether other people use what a target reaches, as the run file states it: { shared, why? }. A store that a local build
 * shares with others counts. `why` says that nothing on record settles it; such a target counts as shared.
 */
export function sharingOf(run, target) {
  const all = Array.isArray(run?.targets) ? run.targets : [], mine = target === null || target === undefined ? all : all.filter((t) => t?.environment === target);
  if (mine.length && mine.every((t) => t?.shared === false && !(t.build?.stores ?? []).some((s) => s?.shared !== false))) return { shared: false };
  if (!mine.length) return { shared: true, why: `run.json names no target ${target ?? ''}`.trim() };
  return { shared: true, ...((target === null || target === undefined) && { why: 'the run names no target of its own (--target)' }) };
}

/** What to add to the effect facts for calls that have no trace, as lines: the verdict and its basis stay open, because only a trace gives them. */
export function traceTemplate(calls, { whole }) {
  const rows = calls.map((c, i) => `  { "id": "R-${String(i + 1).padStart(2, '0')}", "target": ${JSON.stringify(c.target)}, "entry": ${JSON.stringify(c.entry)}, "operation": ${JSON.stringify(c.operation)}, "trace": { "verdict": "<read-only | writes | unknown>", "basis": ["<each step from the entry to the data layer, as class and method>"] } }${i + 1 < calls.length ? ',' : ''}`);
  return whole ? [`{ "format": "${EFFECTS_FORMAT}", "operations": [`, ...rows, '] }'] : rows;
}

/**
 * The gate of an interface run that writes into `outDir`. With `boundary` given, every call is decided by it. Without one,
 * a call to a target that is not shared goes out, and any other needs its trace in the run directory's effects.json: a
 * traced read goes out, a write needs its scope, and what nobody traced stays here.
 * `openReads`: a read case on a target that is not shared goes out without a trace also when a boundary is given.
 * decide(call) returns null (nothing to decide) or the answer of admit. notes() says what is missing, as lines.
 */
export function openGate(outDir, { boundary, targets = [], openReads = false } = {}) {
  const dir = boundary ? boundary.dir : runDirOf(outDir), missing = new Map(), unnamed = new Set();
  let own = null;
  const readRun = () => { try { return readJson(path.join(dir, 'run.json')); } catch { return null; } };
  const current = () => boundary ?? (own ??= dir && openBoundary(dir));
  function decide(call) {
    let d = null;
    if (boundary) {
      d = boundary.admit(call);
      if (openReads && call.kind === 'read' && d.code === 'no-trace' && !sharingOf(readRun(), call.target).shared) return null;
    }
    else {
      const s = dir ? sharingOf(readRun(), call.target) : { shared: true, why: 'no run.json at or above the output directory' };
      if (!s.shared) return null;
      if (s.why) d = { ok: false, code: 'no-target', reason: `${s.why}: a target that nothing on record calls unshared counts as shared, and a call to it needs a trace` };
      else d = current()?.admit(call) ?? { ok: false, code: 'no-trace', reason: noTrace(call) };
    }
    if (d.code === 'no-trace') missing.set(keyOf(call), { target: call.target, entry: call.entry, operation: call.operation });
    if (d.code === 'no-target') unnamed.add(call.target ?? null);
    return d;
  }
  return {
    decide,
    /** What scenario code records on: the boundary given, or the run directory's own when a target of the run is shared. */
    get boundary() { return boundary ?? (dir && targets.some((t) => sharingOf(readRun(), t).shared) ? current() : null); },
    notes() {
      const lines = [];
      if (unnamed.size) lines.push(`not sent: nothing on record says whether ${[...unnamed].map((t) => t ?? 'the target').join(', ')} is shared. Write ${dir ? path.join(dir, 'run.json') : 'run.json into the run directory, with --out inside it'}: its targets name each environment, with "shared" true or false, and --target gives one of them`);
      if (missing.size) {
        const file = path.join(dir, EFFECTS_FILE), whole = !fs.existsSync(file);
        lines.push(`not sent: ${missing.size} operation(s) with no trace. Follow each from its entry to the data layer: does it write? Then ${whole ? `write ${file}` : `add to "operations" of ${file}`}, and run these cases again with another --out:`, ...traceTemplate([...missing.values()], { whole }));
      }
      return lines;
    },
  };
}

// ---------- the table and the request ----------

const overshoot = (o) => `Up to ${o.limits.expectedRejections} call(s) must be rejected and may go out after the needed records exist. If the system accepts one, 1 record more than the limit is created, no other such call follows, and the record is removed like the rest`;

/** The four-property table and the draft of the authorization request, as markdown lines, generated from effects.json. */
export function effectsText(runDir) {
  const dir = path.resolve(runDir), { run, effects, problems } = loadFacts(dir);
  if (problems.length) throw new Error(problems.join('; '));
  const rule = ruleProblem(effects, dir);
  const cell = (v) => (v === undefined ? 'not judged' : v.holds === true ? 'holds' : v.holds === false ? 'fails' : 'not confirmed');
  const state = effects.operations.filter(changesState), reads = effects.operations.filter((o) => !changesState(o));
  const lines = [`# Effects of run ${run.id}`, '', `${effects.operations.length} operation(s) traced: ${reads.length} read-only, ${state.length} state-changing.`,
    effects.rule ? `The project adopts the four-property rule: ${effects.rule.source}${rule ? ` -- ${rule}` : ''}.` : 'The project declares no adoption of the four-property rule.', ''];
  if (reads.length) lines.push('## Read-only', '', '| ID | Target, entry | Operation | Basis of the trace |', '|---|---|---|---|', ...reads.map((o) => `| ${o.id} | ${o.target}, ${o.entry} | ${o.operation} | ${o.trace.basis.join('; ')} |`), '');
  if (!state.length) return lines;
  lines.push('## State-changing', '', '| ID | Target, entry | Operation | Lands on | Own | Contained | Needed | Recoverable |', '|---|---|---|---|---|---|---|---|');
  for (const o of state) {
    lines.push(`| ${o.id} | ${o.target}, ${o.entry} | ${o.operation}${o.trace.verdict === 'unknown' ? ' (trace not finished: counted as a write)' : ''} | ${o.effects.map((x) => `${x.landing}${x.shared ? ' (shared)' : ''}`).join('; ')} | ${PROPERTIES.map((p) => cell(o.properties?.[p])).join(' | ')} |`);
  }
  lines.push('');
  const asks = [];
  for (const o of state) {
    const snap = snapshot(o, run);
    const basis = !snap.shared ? 'local' : !rule && holdsAll(o) ? 'rule' : 'approval';
    // A bold line, not a heading: the table goes into a plan, where a heading that starts with an ID opens a scenario.
    lines.push(`**${o.id}: ${o.operation}**`, '', `- Trace: ${o.trace.basis.join('; ')}`, ...PROPERTIES.filter((p) => o.properties?.[p]).map((p) => `- ${p}: ${cell(o.properties[p])}${texts(o.properties[p].basis) ? ` -- ${o.properties[p].basis.join('; ')}` : ''}`),
      `- Need: ${o.need}`, `- Records: ${typeof o.records === 'string' ? o.records : `fixed: ${o.records.fixed.join(', ')}`}`,
      `- Limit, a cap: at most ${o.limits.maxAttempts} send attempt(s), retries included${o.limits.creates ? `; ${o.limits.creates} record(s) to create` : ''}`,
      ...(o.limits.expectedRejections !== undefined ? [`- Business rejections expected: ${o.limits.expectedRejections}, ${o.limits.rejectionsAreLimit ? 'a cap' : 'an estimate, not a cap'}`] : []),
      ...(o.records === 'creates' && o.limits.expectedRejections ? [`- ${overshoot(o)}`] : []),
      `- Cleanup: ${o.cleanup.length ? o.cleanup.join('; ') : 'nothing to remove'}`,
      `- Basis to send on: ${basis === 'local' ? 'local (nothing shared)' : basis === 'rule' ? 'the project rule (all four properties hold)' : 'approval by the user'}`, '');
    if (basis === 'approval') asks.push(o);
  }
  if (asks.length) {
    lines.push('## Authorization request', '', `Run ${run.id} asks to send the state-changing operation(s) below. Each number marked "a cap" is a limit; each estimate is marked as one. A later repeat of the run sends the same again within these limits, without a new request, and creates the stated records again before its cleanup.`, '',
      ...asks.map((o) => {
        const open = PROPERTIES.filter((p) => o.properties?.[p]?.holds !== true).map((p) => `${p} (${cell(o.properties?.[p])})`);
        return `- ${o.id} ${o.operation} via ${o.entry} on ${o.target}: lands on ${o.effects.map((x) => `${x.landing}${x.shared ? ' (shared)' : ''}`).join('; ')}; at most ${o.limits.maxAttempts} attempt(s)${o.limits.creates ? `, ${o.limits.creates} record(s) created` : ''}`
          + `${o.limits.expectedRejections !== undefined ? `; ${o.limits.expectedRejections} business rejection(s) expected, ${o.limits.rejectionsAreLimit ? 'a cap' : 'an estimate'}${o.records === 'creates' && o.limits.expectedRejections ? `. ${overshoot(o)}` : ''}` : ''}; cleanup: ${o.cleanup.length ? o.cleanup.join('; ') : 'none'}; why: ${o.need}`
          + `${open.length ? `; properties that do not hold or are not judged: ${open.join(', ')}` : ''}`;
      }), '',
      ...(reads.length ? [`Read-only operation(s) of the run, listed for information: ${reads.map((o) => `${o.id} ${o.operation} via ${o.entry} on ${o.target}`).join('; ')}.`, ''] : []));
  }
  return lines;
}

// ---------- reconciliation at the close ----------

/**
 * What the write boundary of a run establishes, for `results close`. runs: the results files of the run directory, each
 * { rel, results }. `earlier`: the run was delivered before calls to a shared target needed a trace, so a missing one is
 * stated and not held against it. `registers`: false for a run delivered before an accepted creation needed its record.
 * `repeats`: say what a later repeat still lacks; false when a delivered run is only checked.
 * Returns { items: [{ kind, detail, ids? }], unfinished: [text], summary }; all empty for a run that wrote nothing and called nothing shared.
 */
export function writeFacts(runDir, runs, { earlier = false, registers = true, repeats = true } = {}) {
  const dir = path.resolve(runDir), items = [], unfinished = [];
  const add = (kind, detail, ids) => items.push({ kind, topic: 'writes', detail, ...(ids?.length && { ids }) });
  const calls = runs.flatMap((r) => (r.results.scenarios ?? []).filter((s) => !s.coverageOnly && s.triggered).flatMap((s) => (s.called ?? []).map((c) => ({ file: r.rel, scenario: s.id, kind: s.kind, target: c.target ?? r.results.run?.target ?? null, finishedAt: r.results.run?.finishedAt ?? null, entry: c.adapter, operation: c.operation }))));
  const hasLedger = fs.existsSync(path.join(dir, LEDGER_FILE));
  if (!fs.existsSync(path.join(dir, EFFECTS_FILE))) {
    const wrote = [...new Set(runs.flatMap((r) => (r.results.scenarios ?? []).filter((s) => s.kind === 'write' && s.triggered && !s.coverageOnly).map((s) => `${s.id} (${r.rel})`)))];
    if (wrote.length) add('gap', `a write scenario reached the system, and the run directory holds no ${EFFECTS_FILE}: no trace, scope or ledger stands behind the call`, wrote);
    if (hasLedger) add('gap', `the run directory holds a ledger and no ${EFFECTS_FILE}`);
    let run = null;
    try { run = readJson(path.join(dir, 'run.json')); } catch { /* the request topic names it */ }
    const open = run && calls.filter((c) => { const s = sharingOf(run, c.target); return c.kind !== 'write' && s.shared && !s.why; });
    if (open?.length) add(earlier ? 'judgment' : 'gap', `called on a shared target, and no trace shows whether the call writes: ${earlier ? 'the run was delivered before a trace was required' : `trace each and put it into ${EFFECTS_FILE}`}`, [...new Set(open.map((c) => `${c.operation} via ${c.entry} on ${c.target} (${c.scenario})`))]);
    return { items, unfinished, summary: null };
  }
  const f = loadFacts(dir);
  if (f.problems.length) { for (const p of f.problems.slice(0, 8)) add('gap', p); return { items, unfinished, summary: null }; }
  const { effects, run } = f, led = readLedger(dir);
  for (const p of led.problems.slice(0, 8)) add('gap', p);
  const st = ledgerState(led.records), scopes = readScopes(dir, led.records), rowOf = new Map(effects.operations.map((o) => [o.id, o]));
  const state = effects.operations.filter(changesState);
  add('verified', `${EFFECTS_FILE} traces ${effects.operations.length} operation(s): ${effects.operations.length - state.length} read-only, ${state.length} state-changing`);
  if (effects.rule) { const why = ruleProblem(effects, dir); if (why) add('gap', why); }

  // Every call that reached the system stands in the facts, and a state-changing one went through the send point.
  // A call that a results file finished before the effect was found went out as the read it was then traced to be.
  const foundLater = (row, c) => st.discoveries.some((d) => d.operation === row.id && c.finishedAt !== null && d.at >= c.finishedAt);
  const untraced = new Set(), unadmitted = new Set();
  for (const c of calls) {
    const row = effects.operations.find((o) => o.target === c.target && o.entry === c.entry && o.operation === c.operation);
    if (!row) untraced.add(`${c.operation} via ${c.entry} on ${c.target} (${c.scenario})`);
    else if (changesState(row) && !foundLater(row, c) && !st.attempts.some((a) => a.operation === row.id && a.scenario === c.scenario && a.outcome !== 'not-sent')) unadmitted.add(`${row.id} ${c.operation} (${c.scenario})`);
  }
  if (untraced.size) add('gap', `called, and not traced in ${EFFECTS_FILE}`, [...untraced]);
  if (unadmitted.size) add('gap', 'a state-changing call reached the system with no attempt on the ledger: it did not pass the send point', [...unadmitted]);

  // Each attempt stands under a version that covered it when it went out.
  for (const v of scopes) for (const p of v.problems) add('gap', `scope ${v.version}: ${p}`);
  const sent = st.attempts.filter((a) => a.outcome !== 'not-sent'), lost = [], over = [];
  for (const a of sent) {
    const v = scopes.find((s) => s.version === a.scope);
    if (!v?.scope || v.seq === null || v.seq > a.seq || !v.scope.operations.some((o) => o.id === a.operation)) lost.push(`${a.callId} (${a.operation}, scope ${a.scope})`);
  }
  if (lost.length) add('gap', 'an attempt names a scope version that does not exist, was fixed after it, or does not cover its operation', lost);
  const used = scopes.filter((v) => v.scope && sent.some((a) => a.scope === v.version));
  for (const v of used) {
    const s = v.scope;
    const why = basisProblem({ scope: { ...s, guards: null } }, dir, effects);
    if (why) add('gap', `scope ${v.version}: ${why}`);
    if (s.plan && !s.plan.independent) add('judgment', `scope ${v.version}: the plan was checked by its author; the report says that no independent check was done`);
    else if (s.plan && s.plan.checked !== s.plan.plan) add('judgment', `scope ${v.version}: the plan was revised after its check; the report says whether the checker confirmed the revision`);
    if (!why) add('verified', `scope ${v.version} (${s.basis.kind}${s.basis.kind === 'repeat' ? ` of scope ${s.basis.version} of ${s.basis.run}, ${s.basis.of}` : ''}${s.plan ? `, plan ${s.plan.path}` : ''}${s.guards ? `, guards ${s.guards.path}` : ''}) covered ${sent.filter((a) => a.scope === v.version).length} attempt(s): ${s.operations.map((o) => o.id).join(', ')}`);
  }

  // Quantities, each kept apart: the cap on attempts, what was needed, what was made, the rejections expected and seen.
  const operations = state.map((o) => {
    const mine = sent.filter((a) => a.operation === o.id), cap = (v) => scopes.find((s) => s.version === v)?.scope?.operations.find((x) => x.id === o.id)?.limits;
    const made = st.created.filter((c) => c.operation === o.id).length, last = mine.length ? cap(mine[mine.length - 1].scope) : null;
    if (last?.creates !== null && last && made > last.creates) over.push(`${o.id}: ${made} record(s) created, ${last.creates} needed`);
    return { id: o.id, operation: o.operation, target: o.target, entry: o.entry, maxAttempts: o.limits.maxAttempts, attempts: mine.length, notSent: st.attempts.filter((a) => a.operation === o.id && a.outcome === 'not-sent').length,
      requiredCreates: o.limits.creates ?? 0, actualCreates: made, expectedRejections: o.limits.expectedRejections ?? null, rejectionsAreLimit: o.limits.rejectionsAreLimit === true, actualRejections: mine.filter((a) => a.rejected).length };
  });
  if (over.length) add('gap', 'more was created than the scope version states as needed', over);
  else if (sent.length) add('verified', `${sent.length} attempt(s) and ${st.created.length} created record(s), within what each scope version fixed`);

  // Outcomes that are not known stay so until the state is read back.
  const open = sent.filter((a) => unsettled(a) || missingRegistration(st, a, rowOf.get(a.operation)));
  if (open.length) {
    const missing = open.filter((a) => a.resolved);
    if (missing.length) add('gap', 'the confirmed creation lacks matching registered IDs', missing.map((a) => a.callId));
    const pending = open.filter((a) => !a.resolved && a.lastRead);
    if (pending.length) add('gap', 'a read-back alone cannot exclude a late effect; confirm applied or absent-final before any retry',
      pending.map((a) => `${a.callId}: ${a.lastRead.found} found (${a.lastRead.evidence})`));
    if (pending.length + missing.length !== open.length) add('gap', 'it is not known whether an attempt took effect, and no read-back is on the ledger; read the actual state before any retry', open.filter((a) => !a.resolved && !a.lastRead).map((a) => `${a.callId} (${a.operation})`));
    unfinished.push(...open.map((a) => `${a.callId} ${rowOf.get(a.operation)?.operation ?? a.operation}: outcome not known`));
  }
  const settled = sent.filter((a) => (a.outcome === undefined || a.outcome === 'unknown') && a.resolved);
  if (settled.length) add('judgment', 'an attempt returned with no known outcome and was read back afterwards; the report states what the read found', settled.map((a) => `${a.callId}: ${a.resolved.found} found (${a.resolved.evidence})`));

  const bare = sent.filter((a) => unregistered(st, a, rowOf.get(a.operation)));
  if (bare.length) add(registers ? 'gap' : 'judgment', 'the system accepted a creation, and no created record is registered for it: read the state, then register each ID, or record a read-back of the call that found none', bare.map((a) => `${a.callId} (${a.operation}${a.scenario ? `, ${a.scenario}` : ''})${a.named?.length ? `: ${a.named.join(', ')}` : ''}`));
  const accepted = sent.filter(wronglyAccepted);
  if (accepted.length) add('judgment', 'sent to be rejected, and the system accepted it: the report states what it created and that this is gone', accepted.map((a) => `${a.callId} (${a.operation}${a.scenario ? `, ${a.scenario}` : ''})`));

  // What the run created is removed and read back, or stays for a stated reason.
  const left = st.created.filter((c) => !c.kept && !(c.cleaned !== null && c.absent !== null));
  if (left.length) add('gap', 'created, and not shown removed: a record needs its cleanup and a read-back that finds nothing, or a kept record with the reason', left.map((c) => `${c.id} (${c.callId}${c.cleaned !== null ? ', cleaned, not read back' : ''})`));
  const sharedOp = (id) => { try { return snapshot(rowOf.get(id), run).shared; } catch { return true; } };
  const silent = !repeats ? [] : [...new Set(sent.filter((a) => a.operation && sharedOp(a.operation)).map((a) => rowOf.get(a.operation)?.target))]
    .filter((name) => (run?.targets ?? []).some((t) => t.environment === name && t.restricted === undefined));
  if (silent.length) add('judgment', 'the run wrote to something shared, and run.json does not say whether the target is restricted, as production is: state "restricted" true or false from what the project says, or a repeat holds its writes back', silent);
  const keptBare = st.created.filter((c) => c.kept && !isText(c.kept.approval) && c.operation && sharedOp(c.operation));
  if (keptBare.length) add('gap', 'kept on something shared with no approval named', keptBare.map((c) => c.id));
  const kept = st.created.filter((c) => c.kept && !keptBare.includes(c));
  if (kept.length) add('judgment', 'created and kept; the report lists each with its reason', kept.map((c) => `${c.id}: ${c.kept.reason}`));
  if (st.created.length) {
    const lastClean = Math.max(0, ...st.created.map((c) => c.cleaned ?? 0)), sweep = [...st.sweeps].reverse().find((s) => s.seq > lastClean);
    if (!sweep) add('gap', 'no query by the run marker is on the ledger after the last cleanup: a record the ledger does not know would go unseen');
    else if (sweep.found > kept.length + keptBare.length) add('gap', `residue: the query by the marker ${sweep.marker} still finds ${sweep.found} record(s), and ${kept.length + keptBare.length} are kept on record`, [sweep.evidence]);
    else if (!left.length) add('verified', `${st.created.length} created record(s): ${st.created.length - kept.length - keptBare.length} removed and read back, ${kept.length + keptBare.length} kept; the query by the marker ${sweep.marker} finds ${sweep.found}`);
  }

  // An effect found after a call went out stays uncovered for that call, whatever was approved later.
  for (const d of st.discoveries) {
    const row = rowOf.get(d.operation), listed = row?.effects?.some((x) => x.landing === d.effect.landing);
    const before = sent.filter((a) => a.operation === d.operation && a.seq < d.seq);
    // A call traced as a read leaves no attempt; the results files show that it went out.
    const asRead = !row ? [] : [...new Set(calls.filter((c) => c.target === row.target && c.entry === row.entry && c.operation === row.operation && foundLater(row, c) && !sent.some((a) => a.operation === row.id && a.scenario === c.scenario)).map((c) => c.scenario))];
    if (asRead.length) add('judgment', `${row.operation} was called in ${asRead.join(', ')} while it was traced as a read; the effect "${d.effect.landing}"${d.effect.shared ? ' (shared)' : ''} was found afterwards: no basis covered that effect for those call(s), and a later version covers only the calls after it; the report keeps this`);
    else if (before.length) add('judgment', `${before.map((a) => a.callId).join(', ')} went out before the effect "${d.effect.landing}"${d.effect.shared ? ' (shared)' : ''} of ${d.operation} was known: no basis covered that effect for those call(s), and a later version covers only the calls after it; the report keeps this`);
    else add('judgment', `the effect "${d.effect.landing}" of ${d.operation} was found during the run, before a call that it affects; the report says what was stopped and asked`);
    if (!listed) add('gap', `the effect "${d.effect.landing}" found for ${d.operation} is not in ${EFFECTS_FILE}`);
  }
  const summary = { operations: operations.filter((o) => o.attempts || o.notSent || o.actualCreates), scopes: scopes.map((v) => ({ version: v.version, basis: v.scope?.basis.kind ?? null, operations: v.scope?.operations.map((o) => o.id) ?? [] })),
    attempts: sent.length, unknown: open.map((a) => a.callId), unregistered: registers ? bare.map((a) => a.callId) : [], created: st.created.length, left: left.map((c) => c.id), kept: st.created.filter((c) => c.kept).map((c) => c.id), discoveries: st.discoveries.length };
  return { items, unfinished, summary };
}
