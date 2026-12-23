// Interface-check core: call adapters, compare, judge, and write results with evidence.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORMAT, countStatuses, coverage, hiddenTotals, summaryLines } from '../results/results.mjs';
import { refused, stdioFiles } from '../results/child.mjs';
import { idsAt, openGate } from '../results/boundary.mjs';
import { assertNotSealed, buildReceipt, checkRunId, pinFile, toolIdentity } from '../results/receipt.mjs';
import { ReadValue, fillReads, keysOf, valueAt } from './reads.mjs';

// The results format, counts and coverage are shared by every layer; re-exported for existing importers.
export { FORMAT, STATUSES, countStatuses, coverage, hiddenTotals, loadInventory, summaryLines } from '../results/results.mjs';
const RULE_KEYS = new Set(['paths', 'ignore', 'unordered', 'keys', 'commonKeysOnly']);
const OUTCOMES = new Set(['ok', 'error', 'unavailable']);

// ---------- adapters ----------

/** Load an adapter config file: { name: { command: [exe, ...args], cwd?, timeoutMs?, target?, simulated? } }; cwd defaults to the file's directory. */
export function loadAdapters(file) {
  const dir = path.dirname(path.resolve(file));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const [name, a] of Object.entries(raw)) {
    if (!Array.isArray(a.command) || !a.command.length) throw new Error(`adapter ${name}: "command" must be a non-empty array`);
    if (a.simulated !== undefined && !(Array.isArray(a.simulated) && a.simulated.every((x) => typeof x === 'string' && x.trim()))) throw new Error(`adapter ${name}: "simulated" lists what a stand-in replaces on the way of this entry; an empty list states that nothing is`);
    out[name] = { command: a.command, cwd: path.resolve(dir, a.cwd ?? '.'), timeoutMs: a.timeoutMs ?? 60000, ...(typeof a.target === 'string' && a.target && { target: a.target }), ...(a.simulated && { simulated: a.simulated }) };
  }
  return out;
}

/**
 * Run one adapter process for one request. Resolves (never rejects) to
 * { usable, outcome?, code?, message?, data?, category?, reason?, stdout, exitCode, durationMs }.
 * stderr passes through to the terminal and is never stored.
 */
export function callAdapter(adapter, request) {
  if (typeof adapter.fn === 'function') return callInProcess(adapter, request);
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false, stdout = '', timedOut = false, timer, files = null;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      files?.remove();
      resolve({ stdout, ...r, durationMs: Date.now() - started });
    };
    const tooling = (reason, extra = {}) => done({ usable: false, category: 'tooling', reason, ...extra });
    const start = (stdio) => spawn(adapter.command[0], adapter.command.slice(1), { cwd: adapter.cwd, stdio, windowsHide: true });
    let child;
    try {
      try { child = start(['pipe', 'pipe', 'inherit']); } catch (e) {
        // Nothing started, so the request was not sent and starting again sends it once.
        if (!refused(e)) throw e;
        files = stdioFiles(JSON.stringify(request));
        child = start([files.stdio[0], files.stdio[1], 'inherit']);
      }
    } catch (e) {
      return tooling(`adapter did not start: ${e.message}`);
    }
    timer = setTimeout(() => { timedOut = true; child.kill(); }, adapter.timeoutMs ?? 60000);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d) => { stdout += d; });
    child.on('error', (e) => tooling(`adapter did not start: ${e.message}`));
    child.on('close', (code, signal) => {
      if (files && !settled) stdout = files.read('stdout');
      if (timedOut) return tooling(`adapter timed out after ${adapter.timeoutMs ?? 60000} ms`, { exitCode: code });
      if (code !== 0) return tooling(`adapter exited with ${code ?? signal}`, { exitCode: code });
      done(decodeOutput(stdout));
    });
    child.stdin?.on('error', () => {}); // an adapter may exit without reading its input
    child.stdin?.end(JSON.stringify(request));
  });
}

/** An in-process adapter { fn: async (request) => output }: the same output contract as a command, without a process. */
async function callInProcess(adapter, request) {
  const started = Date.now();
  let out;
  try {
    out = await adapter.fn(structuredClone(request));
  } catch (e) {
    const reason = `adapter threw: ${e?.message ?? String(e)}`;
    return { usable: false, category: 'tooling', reason, stdout: '', exitCode: null, durationMs: Date.now() - started };
  }
  let stdout = '';
  try { stdout = JSON.stringify(out) ?? ''; } catch { /* An unserializable result has no JSON value to decode. */ }
  return { ...decodeOutput(stdout), durationMs: Date.now() - started };
}

function decodeOutput(stdout) {
  const tooling = (reason) => ({ usable: false, category: 'tooling', reason, stdout, exitCode: 0 });
  let out;
  try { out = JSON.parse(stdout); } catch { return tooling('adapter stdout is not one JSON value'); }
  const bad = checkOutput(out);
  if (bad) return tooling(`adapter output invalid: ${bad}`);
  const base = { stdout: out, exitCode: 0 };
  if (out.outcome === 'unavailable') return { ...base, usable: false, category: 'environment', reason: out.reason ?? 'target unavailable', ...(out.sent === false && { sent: false }) };
  return { ...base, usable: true, outcome: out.outcome, code: out.code, message: out.message, data: out.data };
}

/**
 * The observation an evidence call record holds: what the call returned, read back from the record's `stdout`
 * (the adapter's parsed output, or raw text when it was not one valid output).
 */
export function observationOfCall(call) {
  const out = call.stdout;
  if (out && typeof out === 'object') {
    if (out.outcome === 'unavailable') return { usable: false, category: 'environment', reason: call.reason ?? out.reason ?? 'target unavailable' };
    return { usable: true, outcome: out.outcome, code: out.code, message: out.message, data: out.data };
  }
  return { usable: false, category: 'tooling', reason: call.reason ?? 'adapter output unusable' };
}

/** Whether an evidence call record shows a business response: the call reached the system and it answered. */
export const reachedSystem = (call) => !!call.stdout && typeof call.stdout === 'object' && (call.stdout.outcome === 'ok' || call.stdout.outcome === 'error');

function checkOutput(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'not an object';
  if (!OUTCOMES.has(o.outcome)) return `outcome must be one of ${[...OUTCOMES].join('/')}`;
  if (o.outcome === 'ok' && !('data' in o)) return 'outcome ok needs "data"';
  if (o.outcome === 'error' && !['string', 'number'].includes(typeof o.code)) return 'outcome error needs a string or number "code"';
  if (o.outcome !== 'unavailable' && !('raw' in o)) return 'missing "raw"';
  return null;
}

// ---------- comparison ----------

const strings = (x) => Array.isArray(x) && x.every((y) => typeof y === 'string');
const isPlainObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

/** Compare rules must have known names and the shapes the comparison reads; anything else is an error here, never at run time. */
export function checkRules(rules = {}) {
  if (!isPlainObject(rules)) throw new Error('compare rules must be an object');
  for (const k of Object.keys(rules)) if (!RULE_KEYS.has(k)) throw new Error(`unknown compare rule "${k}"`);
  for (const k of ['paths', 'ignore', 'unordered']) if (k in rules && !strings(rules[k])) throw new Error(`compare rule ${k} must be an array of paths`);
  if ('keys' in rules && !isPlainObject(rules.keys)) throw new Error('compare rule keys must be an object of path: [key]');
  for (const [p, ks] of Object.entries(rules.keys ?? {})) if (!strings(ks)) throw new Error(`compare rule keys."${p}" must be an array of key names`);
  if ('commonKeysOnly' in rules && typeof rules.commonKeysOnly !== 'boolean') throw new Error('compare rule commonKeysOnly must be true or false');
  return rules;
}

/** Why `v` is not a business result a check can compare against: { outcome: ok, data } or { outcome: error, code, message? }; null when it is one. */
export function resultProblem(v) {
  if (!isPlainObject(v)) return 'is not an object';
  if (v.outcome === 'ok') {
    if (!('data' in v)) return 'outcome ok needs "data"';
    const extra = Object.keys(v).filter((k) => k !== 'outcome' && k !== 'data');
    return extra.length ? `outcome ok takes only "data", not ${extra.join(', ')}` : null;
  }
  if (v.outcome === 'error') {
    if (!['string', 'number'].includes(typeof v.code)) return 'outcome error needs a string or number "code"';
    if ('message' in v && typeof v.message !== 'string') return '"message" must be a string';
    const extra = Object.keys(v).filter((k) => !['outcome', 'code', 'message'].includes(k));
    return extra.length ? `outcome error takes only "code" and "message", not ${extra.join(', ')}` : null;
  }
  return 'outcome must be ok or error';
}

// A rule path is a pattern: "a.b", "items[].id"; '' is the root.
const under = (p, q) => q === '' || p === q || p.startsWith(q + '.') || p.startsWith(q + '[');
const typeOf = (x) => (x === null ? 'null' : Array.isArray(x) ? 'array' : typeof x);
const join = (base, key) => (base ? `${base}.${key}` : key);
const same = (x, y) => { const t = []; walkPlain(x, y, t); return t.length === 0; };
// Deep equality with no rules, used to tell whether a key a rule skipped differed.
function walkPlain(e, a, out) {
  const te = typeOf(e), ta = typeOf(a);
  if (te !== ta) return out.push(1);
  if (te === 'object') {
    const ks = new Set([...Object.keys(e), ...Object.keys(a)]);
    for (const k of ks) { if (!(k in e) || !(k in a)) return out.push(1); walkPlain(e[k], a[k], out); if (out.length) return; }
  } else if (te === 'array') {
    if (e.length !== a.length) return out.push(1);
    for (let i = 0; i < e.length && !out.length; i++) walkPlain(e[i], a[i], out);
  } else if (e !== a) out.push(1);
}

/**
 * Structural diff of expected vs actual under rules { paths, ignore, unordered, keys, commonKeysOnly }.
 * Returns { diffs: [{ path, kind, expected?, actual? }], onlyInExpected: [pattern], onlyInActual: [pattern],
 * surface, hidden?: [{ rule: 'ignore'|'paths', path, count }], unjudged?: [pattern], unmatchedRules?: [rule] }.
 * `hidden` counts keys that `ignore` or `paths` skipped while the two sides differed there (a key on one side only,
 * or unequal values); it is present only when nonempty.
 * `surface` is the judged surface: the number of places where a change to `actual` alone can make a difference.
 * It counts each compared scalar, each array whose length (or, unordered, whose element count) is compared, each
 * compared key whose removal is a difference (no commonKeysOnly), each listed key that `actual` gaining would be a
 * difference, and each object where a key added to `actual` is a difference. When it is 0, no single change to
 * `actual` (a scalar changed, a key added or removed, an element added or removed) gives a difference: such a
 * comparison cannot fail. It counts places, not distinct failures: under unordered matching with commonKeysOnly a
 * changed element can pair with another, so a positive count is a strong sign, not a proof, that the check can fail.
 * `unjudged` lists the key patterns of `expected` that the rules left out of the comparison (skipped, not among
 * `keys`, or on the expected side only under commonKeysOnly): an expected value written there is never checked.
 * `unmatchedRules` lists rule entries that name nothing on either side ("paths:amuont", "keys:f.b"): usually a
 * misspelled path. Both are present only when nonempty.
 */
export function diff(expected, actual, rules = {}) {
  checkRules(rules);
  const only = rules.paths?.length ? rules.paths : null;
  const ignore = rules.ignore ?? [];
  const unordered = new Set(rules.unordered ?? []);
  const keep = rules.keys ?? {};
  // The rule that skips a key pattern, or null when the key is compared; ignore wins over paths.
  const skippedBy = (pat) => {
    const q = ignore.find((x) => under(pat, x));
    if (q !== undefined) return { rule: 'ignore', path: q };
    if (only && !only.some((x) => under(pat, x) || under(x, pat))) return { rule: 'paths', path: pat };
    return null;
  };

  // Every pattern either side has (objects, arrays and keys) and the keys seen under each object pattern: what a rule
  // entry has to name to apply to anything. Kept across all walks, unordered candidates included.
  const seenObjects = new Map(), seenArrays = new Set(), seenKeys = new Set();
  // A key added under the object pattern `pat` would be compared: no commonKeysOnly, no `keys` list there, and
  // neither `ignore` nor `paths` skips the patterns under it.
  const shapeJudged = (pat) => !rules.commonKeysOnly && !Object.hasOwn(keep, pat) && !ignore.some((x) => under(pat, x)) && (!only || only.some((x) => under(pat, x)));

  // A walk writes its diffs to `out` and the rest of what it found to `rec`: hidden differences, one-sided key
  // patterns, the judged surface and the expected patterns left unjudged.
  // Unordered matching walks every candidate pair into a record of its own and keeps the records of the pairs it chooses.
  function walk(e, a, conc, pat, out, rec) {
    const te = typeOf(e), ta = typeOf(a);
    rec.surface++;
    if (te !== ta) return out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    if (te === 'object') {
      rec.surface--;
      if (shapeJudged(pat)) rec.surface++;
      if (!seenObjects.has(pat)) seenObjects.set(pat, new Set());
      const listed = Object.hasOwn(keep, pat) ? keep[pat] : null;
      for (const k of [...new Set([...Object.keys(e), ...Object.keys(a)])].sort()) {
        seenObjects.get(pat).add(k);
        const cp = join(pat, k), cc = join(conc, k);
        seenKeys.add(cp);
        if (listed && !listed.includes(k)) { if (k in e) rec.unjudged.add(cp); continue; }
        const skip = skippedBy(cp);
        if (skip) {
          if (!(k in a) || !(k in e) || !same(e[k], a[k])) addHidden(rec, skip, 1);
          if (k in e) rec.unjudged.add(cp);
          continue;
        }
        if (!(k in a)) { if (!rules.commonKeysOnly) out.push({ path: cc, kind: 'missing', expected: e[k] }); else { rec.e.add(cp); rec.unjudged.add(cp); } continue; }
        if (!(k in e)) { if (!rules.commonKeysOnly) out.push({ path: cc, kind: 'extra', actual: a[k] }); else rec.a.add(cp); continue; }
        // Without commonKeysOnly the key's presence is judged too: removing it from `actual` is a difference.
        if (!rules.commonKeysOnly) rec.surface++;
        walk(e[k], a[k], cc, cp, out, rec);
      }
      // A listed key that neither side has is still judged: `actual` gaining it is a difference.
      if (listed && !rules.commonKeysOnly) for (const k of listed) if (!(k in e) && !(k in a) && !skippedBy(join(pat, k))) rec.surface++;
    } else if (te === 'array') {
      const cp = pat + '[]';
      seenArrays.add(pat);
      if (unordered.has(pat)) {
        // A pair fits when it has no difference under the rules. The pairing is the optimum of three goals in order:
        // the most pairs, so element order cannot change the verdict; then the most identical pairs; then the fewest
        // hidden differences. The optimum's value does not depend on order, so neither do the counts it reports.
        const fit = e.map((x) => a.map((y) => {
          const t = [], r = newRecord();
          walk(x, y, '', cp, t, r);
          return t.length ? null : { record: r, exact: same(x, y), cost: hiddenCount(r) };
        }));
        const owner = bestPairing(fit, e.length, a.length);
        const paired = new Set(owner.filter((i) => i >= 0));
        e.forEach((x, i) => { if (!paired.has(i)) out.push({ path: `${conc}[${i}]`, kind: 'unmatched', expected: x }); });
        owner.forEach((i, k) => {
          if (i < 0) out.push({ path: `${conc}[${k}]`, kind: 'unmatched', actual: a[k] });
          else mergeRecord(rec, fit[i][k].record);
        });
        return;
      }
      if (e.length !== a.length) out.push({ path: conc || '$', kind: 'length', expected: e.length, actual: a.length });
      for (let i = 0; i < Math.min(e.length, a.length); i++) walk(e[i], a[i], `${conc}[${i}]`, cp, out, rec);
    } else if (e !== a) {
      out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    }
  }

  const diffs = [], rec = newRecord();
  walk(expected, actual, '', '', diffs, rec);
  const h = [...rec.hidden.values()].sort((x, y) => x.rule.localeCompare(y.rule) || x.path.localeCompare(y.path));
  // A path, ignore or keys entry applies when it names a pattern either side has, or one above such a pattern.
  const named = (x) => [...seenKeys, ...seenObjects.keys(), ...seenArrays].some((p) => under(p, x));
  const unmatched = [
    ...(rules.paths ?? []).filter((x) => !named(x)).map((x) => `paths:${x}`),
    ...ignore.filter((x) => !named(x)).map((x) => `ignore:${x}`),
    ...[...unordered].filter((x) => !seenArrays.has(x)).map((x) => `unordered:${x}`),
    ...Object.entries(keep).flatMap(([p, ks]) => (seenObjects.has(p) ? ks.filter((k) => !seenObjects.get(p).has(k)).map((k) => `keys:${join(p, k)}`) : [`keys:${p}`])),
  ];
  return {
    diffs, onlyInExpected: [...rec.e].sort(), onlyInActual: [...rec.a].sort(), surface: rec.surface, ...(h.length && { hidden: h }),
    ...(rec.unjudged.size && { unjudged: [...rec.unjudged].sort() }), ...(unmatched.length && { unmatchedRules: unmatched }),
  };
}

const newRecord = () => ({ hidden: new Map(), e: new Set(), a: new Set(), unjudged: new Set(), surface: 0 });
function addHidden(rec, skip, count) {
  const key = `${skip.rule}\u0000${skip.path}`;
  rec.hidden.set(key, { rule: skip.rule, path: skip.path, count: (rec.hidden.get(key)?.count ?? 0) + count });
}
function mergeRecord(into, from) {
  for (const h of from.hidden.values()) addHidden(into, h, h.count);
  from.e.forEach((x) => into.e.add(x));
  from.a.forEach((x) => into.a.add(x));
  from.unjudged.forEach((x) => into.unjudged.add(x));
  into.surface += from.surface;
}
const hiddenCount = (rec) => [...rec.hidden.values()].reduce((n, h) => n + h.count, 0);

/**
 * The pairing of e (n elements) and a (m elements) that has the most pairs, then the most exact pairs, then the
 * fewest hidden differences: owner[k] is the e index paired with a[k], or -1. fit[i][k] is null when the two cannot
 * pair, else { exact, cost }. The three goals fold into one integer weight per pair, each level outweighing
 * everything below it, and the Hungarian method finds the maximum-weight assignment.
 */
function bestPairing(fit, n, m) {
  const owner = Array(m).fill(-1);
  if (!n || !m) return owner;
  const r = Math.min(n, m);
  let maxCost = 0;
  for (const row of fit) for (const f of row) if (f && f.cost > maxCost) maxCost = f.cost;
  const E = maxCost * r + 1, W = E * (r + 1);
  const weight = (i, k) => { const f = fit[i][k]; return f ? W + (f.exact ? E : 0) - f.cost : 0; };
  // Rows are the shorter side; a row assigned to a column it cannot pair with stays unpaired.
  const flip = n > m;
  const rows = flip ? m : n, cols = flip ? n : m;
  const w = (x, y) => (flip ? weight(y, x) : weight(x, y));
  const assign = hungarianMax(rows, cols, w);
  assign.forEach((y, x) => {
    if (y < 0 || w(x, y) === 0) return;
    if (flip) owner[x] = y; else owner[y] = x;
  });
  return owner;
}

/** Maximum-weight assignment of every row to a distinct column (rows <= cols): the column of each row. */
function hungarianMax(rows, cols, w) {
  // Minimum-cost form of the Hungarian method with potentials (1-indexed; column 0 is the free row's slot).
  const INF = Number.POSITIVE_INFINITY;
  const u = Array(rows + 1).fill(0), v = Array(cols + 1).fill(0), p = Array(cols + 1).fill(0), way = Array(cols + 1).fill(0);
  for (let i = 1; i <= rows; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = Array(cols + 1).fill(INF), used = Array(cols + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= cols; j++) {
        if (used[j]) continue;
        const cur = -w(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= cols; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const col = Array(rows).fill(-1);
  for (let j = 1; j <= cols; j++) if (p[j]) col[p[j] - 1] = j - 1;
  return col;
}

/** Compare two business results ({ outcome: ok, data } or { outcome: error, code, message? }). Data paths are relative to data. */
export function compareResults(expected, actual, rules = {}) {
  if (expected.outcome !== actual.outcome) {
    return { diffs: [{ path: 'outcome', kind: 'value', expected: describe(expected), actual: describe(actual) }], onlyInExpected: [], onlyInActual: [], surface: 1 };
  }
  if (expected.outcome === 'error') {
    const diffs = [];
    if (expected.code !== actual.code) diffs.push({ path: 'code', kind: 'value', expected: expected.code, actual: actual.code });
    if (expected.message !== undefined && expected.message !== actual.message) diffs.push({ path: 'message', kind: 'value', expected: expected.message, actual: actual.message });
    return { diffs, onlyInExpected: [], onlyInActual: [], surface: expected.message !== undefined ? 2 : 1 };
  }
  // The outcome is always compared and is not counted: the surface of an ok result is the surface of its data.
  return diff(expected.data, actual.data, rules);
}

/** A value with nothing in it: null, '', an empty array or object, or only such values all the way down. */
export const isEmptyValue = (x) => x === null || x === '' || (Array.isArray(x) ? x.every(isEmptyValue) : isPlainObject(x) && Object.values(x).every(isEmptyValue));

/**
 * The marks of a pass that judged little or nothing, from a comparison of two ok results (`r` is what compareResults
 * returned). They never change a status; the delivery lists such a pass apart from the others.
 * empty-surface: nothing of the data was compared, so no response could have failed the check.
 * rule-matches-nothing: a compare rule names nothing on either side (`r.unmatchedRules`).
 * unjudged-expectation (value checks only): the stated value has keys the rules leave out (`r.unjudged`).
 * empty-both (reference checks only): both sides returned empty data, so their agreement shows nothing about content.
 */
export function vacuityFlags(r, { expected, actual, kind }) {
  if (r.diffs.length || expected?.outcome !== 'ok' || actual?.outcome !== 'ok') return [];
  return [
    ...(r.surface === 0 ? ['empty-surface'] : []),
    ...(r.unmatchedRules ? ['rule-matches-nothing'] : []),
    ...(kind === 'value' && r.unjudged ? ['unjudged-expectation'] : []),
    ...(kind === 'reference' && isEmptyValue(expected.data) && isEmptyValue(actual.data) ? ['empty-both'] : []),
  ];
}
export const VACUITY_FLAGS = ['empty-surface', 'rule-matches-nothing', 'unjudged-expectation', 'empty-both'];

const describe = (r) => (r.outcome === 'error' ? `error ${r.code}` : r.outcome);
/** The business result of a usable observation: { outcome: ok, data } or { outcome: error, code, message }. */
export const resultOf = (obs) => (obs.outcome === 'ok' ? { outcome: 'ok', data: obs.data } : { outcome: 'error', code: obs.code, message: obs.message });

// ---------- verdicts ----------

/**
 * Where a stated (`specified` or `derived`) value came from. `target-code` is a value read from the code under test: a
 * check on it shows that the code agrees with itself and catches a later change, and says nothing about correctness.
 */
export const ORIGINS = ['document', 'user', 'reference-system', 'store-query', 'invariant', 'calculation', 'target-code'];

/** Equivalence of target and reference observations (expectation source: derived). */
export function judgeReference(target, reference, { compare = {}, expectedErrors = [], basis } = {}) {
  const base = { source: 'derived', ...(basis && { basis }), diffs: [], onlyInExpected: [], onlyInActual: [], flags: [] };
  const down = [['target', target], ['reference', reference]].filter(([, o]) => !o.usable);
  if (down.length) {
    const category = down.some(([, o]) => o.category === 'authorization') ? 'authorization' : down.some(([, o]) => o.category === 'tooling') ? 'tooling' : 'environment';
    const reason = down.map(([side, o]) => `${side}: ${o.reason}`).join('; ')
      + (down.length === 2 ? '; neither side was observed, so agreement is not established' : '');
    return { ...base, status: 'blocked', category, reason };
  }
  const r = compareResults(resultOf(reference), resultOf(target), compare);
  const v = { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed', flags: vacuityFlags(r, { expected: resultOf(reference), actual: resultOf(target), kind: 'reference' }) };
  if (v.status === 'passed' && target.outcome === 'error' && !expectedErrors.includes(target.code)) {
    v.flags = ['both-failed'];
    v.reason = `target and reference returned business error ${target.code}; equivalence holds, the shared fault needs its own issue`;
  }
  return v;
}

/** Check one observation against a stated value (source: specified or derived; basis required). */
export function judgeValue(obs, { source = 'specified', basis, value, compare = {}, from }) {
  if (!basis) throw new Error(`a ${source} expectation needs a basis`);
  if (from !== undefined && !ORIGINS.includes(from)) throw new Error(`expectation from ${JSON.stringify(from)}: use one of ${ORIGINS.join(', ')}`);
  const base = { source, basis, ...(from && { from }), flags: [], diffs: [], onlyInExpected: [], onlyInActual: [] };
  if (!obs.usable) return { ...base, status: 'blocked', category: obs.category, reason: obs.reason };
  const r = compareResults(value, resultOf(obs), compare);
  return { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed', flags: vacuityFlags(r, { expected: value, actual: resultOf(obs), kind: 'value' }) };
}

/**
 * Check one observation against a pinned baseline file; writes it, with its provenance and owner, only when update is true.
 * `scenario` and `check` name the owner: a baseline records them and is compared only when both match.
 */
export function judgeObserved(obs, { baselineFile, scenario, check, update = false, compare = {}, target = null }) {
  if (typeof scenario !== 'string' || typeof check !== 'string') throw new Error('an observed expectation needs the scenario id and check name its baseline belongs to');
  const base = { source: 'observed', basis: baselineFile, flags: [], diffs: [], onlyInExpected: [], onlyInActual: [] };
  if (!obs.usable) return { ...base, status: 'blocked', category: obs.category, reason: obs.reason };
  const current = { request: obs.request, result: resultOf(obs) };
  const old = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null;
  if (old && (old.scenario !== scenario || old.check !== check)) {
    // Another scenario or check owns this file (or it names no owner); comparing or overwriting it would mix the two.
    return { ...base, status: 'blocked', category: 'tooling',
      reason: `baseline file belongs to scenario ${JSON.stringify(old.scenario)} check ${JSON.stringify(old.check)}, not ${JSON.stringify(scenario)} ${JSON.stringify(check)}; it is neither compared nor overwritten` };
  }
  let v;
  if (!old) v = { ...base, status: 'unverified', reason: 'no baseline; this observation is recorded only' };
  else if (JSON.stringify(old.request) !== JSON.stringify(current.request)) v = { ...base, status: 'unverified', reason: 'baseline request differs; not comparable' };
  else {
    const r = compareResults(old.result, current.result, compare);
    // `baseline` is the result this verdict compared against; a run keeps it in the evidence so the verdict can be judged again.
    v = { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed', baseline: old.result, flags: vacuityFlags(r, { expected: old.result, actual: current.result, kind: 'observed' }) };
    if (r.diffs.length) v.reason = 'behavior changed since the baseline; correctness is open';
  }
  if (update) {
    fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
    fs.writeFileSync(baselineFile, JSON.stringify({ scenario, check, recordedAt: new Date().toISOString(), target, ...current }, null, 1) + '\n');
    v.reason = [v.reason, 'baseline written'].filter(Boolean).join('; ');
  }
  return v;
}

/** Scenario status from its checks: failed > blocked > unverified > passed. */
export function aggregate(checks, thrown) {
  const pick = (s) => checks.find((c) => c.status === s);
  const f = pick('failed');
  if (f) return { status: 'failed', reason: f.reason };
  if (thrown) return { status: 'blocked', category: thrown.category, reason: thrown.reason };
  const b = pick('blocked');
  if (b) return { status: 'blocked', category: b.category, reason: b.reason };
  if (!checks.length) return { status: 'unverified', reason: 'no expectation was checked' };
  const u = pick('unverified');
  if (u) return { status: 'unverified', reason: u.reason };
  return { status: 'passed', reason: checks.map((c) => c.reason).filter(Boolean).join('; ') || undefined };
}

// ---------- run ----------

class Blocked extends Error {
  constructor(category, reason) { super(reason); this.category = category; this.reason = reason; }
}

const safeName = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');

export const NAME_PREFIX_MAX = 40;
/**
 * The file name of a scenario id or check name: at most 40 characters of its readable safe form, `-`, then 16 hex
 * digits of the SHA-256 of the whole original name. The length is at most 57 whatever the name; the hash, not the
 * prefix, keeps names apart (the prefix folds characters and is cut, and some file systems fold letter case).
 * The original name lives inside the file, never only in the file name.
 */
export const fileName = (name) => `${safeName(name).slice(0, NAME_PREFIX_MAX)}-${crypto.createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16)}`;
/** The longest full path a run writes: Windows' 260-character limit less its terminating NUL, on every platform so a table runs anywhere. */
export const PATH_MAX = 259;
/** The files a case table's case writes: its evidence, and its baseline when the expectation is observed. */
export const caseFiles = ({ outDir, baselineDir, id, observed }) => [
  path.resolve(outDir, 'evidence', fileName(id) + '.json'),
  ...(observed ? [path.resolve(baselineDir, fileName(id), fileName('result') + '.json')] : []),
];

/**
 * Record that `name` owns its file name in `taken`; the other name when a different one already owns it.
 * With the hash in every name this fires only on a hash collision; it is kept so such a run stops instead of mixing files.
 */
export function fileTakenBy(taken, name) {
  const key = fileName(name).toLowerCase();
  const other = taken.get(key);
  if (other !== undefined && other !== name) return other;
  taken.set(key, name);
  return null;
}

/** Remarks given up front (basis, pending decision, sample change) must be an array of strings. */
/** A value as evidence will hold it, taken now: scenario code may change its own objects before the file is written. */
const asRecorded = (v) => { const text = JSON.stringify(v); return text === undefined ? undefined : JSON.parse(text); };

export function checkRemarks(remarks, where) {
  if (remarks !== undefined && !(Array.isArray(remarks) && remarks.every((r) => typeof r === 'string'))) throw new Error(`${where}: remarks must be an array of strings`);
}

/**
 * Open a run. options: { outDir, adapters, target, selection, grep (RegExp), allowWrites, updateBaseline,
 * baselineDir, layer = 'interface', log = console.log, runId, inputs: [{ role, path }], boundary, targets }.
 * run.scenario(meta, body) runs one scenario; run.finish(inventory?) writes results.json and returns { results, exitCode }.
 * With a runId the results carry a receipt: the run pins `inputs` when it opens and each evidence file when it is written.
 * Each call is in its evidence file as soon as it returns, so a scenario that dies midway leaves the calls that went out.
 * A call to a shared target is decided before it is sent, by the effects.json of the run directory that `outDir` lies in:
 * a call traced read-only goes out, a state-changing call goes out under a scope version with its attempt on the ledger,
 * and any other call is not sent and blocks the scenario. A target that no run.json calls unshared counts as shared. With a
 * `boundary` (the write boundary of the run directory) every call is decided so, whatever its target. `targets` maps an
 * adapter name to its environment when it is not `target`. `held` maps the ID of a scenario that may not be sent to the reason:
 * it is blocked and its body does not run. `openReads` lets a read on a target of the run's own go out untraced beside a boundary.
 */
export function openRun(options) {
  const o = { layer: 'interface', log: console.log, allowWrites: false, updateBaseline: false, ...options };
  // Admission and the resulting evidence must agree on each adapter's target.
  const targets = Object.fromEntries(Object.entries(o.adapters ?? {}).map(([name, adapter]) => [name, o.targets?.[name] ?? adapter.target]));
  const gate = openGate(o.outDir, { boundary: o.boundary, openReads: o.openReads, targets: [o.target ?? null, ...Object.values(targets).filter(Boolean)] });
  const receipted = o.runId !== undefined;
  if (receipted) checkRunId(o.runId);
  const startedAt = new Date().toISOString();
  const scenarios = [];
  const declared = new Set();
  const ids = new Set();
  const idFiles = new Map();
  const outDir = path.resolve(o.outDir);
  assertNotSealed(outDir);
  const pinnedInputs = !receipted ? [] : (o.inputs ?? []).map((i) => {
    if (typeof i?.role !== 'string' || !i.role || typeof i.path !== 'string' || !i.path) throw new Error('each input needs a role and a path');
    if (!fs.existsSync(i.path)) throw new Error(`input ${i.role}: ${i.path} does not exist`);
    return pinFile(i.path, outDir, { role: i.role });
  });
  const pinnedEvidence = [];
  fs.mkdirSync(path.join(o.outDir, 'evidence'), { recursive: true });

  async function scenario(meta, body) {
    const { id, title, kind, covers = [] } = meta;
    if (!id || !title) throw new Error('a scenario needs id and title');
    if (kind !== 'read' && kind !== 'write') throw new Error(`scenario ${id}: kind must be read or write`);
    checkRemarks(meta.remarks, `scenario ${id}`);
    if (ids.has(id)) throw new Error(`duplicate scenario id ${id}`);
    ids.add(id);
    const sameFile = fileTakenBy(idFiles, id);
    if (sameFile !== null) throw new Error(`scenario ids ${sameFile} and ${id} map to the same evidence and baseline file name ${fileName(id)}; rename one`);
    covers.forEach((c) => declared.add(c));
    if (o.grep && !o.grep.test(id)) return null;
    const evidenceFile = path.resolve(o.outDir, 'evidence', fileName(id) + '.json');
    if (evidenceFile.length > PATH_MAX) throw new Error(`scenario ${id}: its evidence path is ${evidenceFile.length} characters, over ${PATH_MAX}; use a shorter output directory`);
    const started = Date.now();
    const evidence = { id, title, calls: [], checks: [] };
    const checks = [], remarks = [...(meta.remarks ?? [])];
    const baselineFiles = new Map();
    const logged = new WeakMap(); // each observation of this scenario, with the place of its call in the evidence
    let thrown = null;

    const s = {
      remark: (text) => remarks.push(text),
      /** The write boundary of the run, or null: scenario code registers what it created and records read-backs and cleanup on it. */
      get boundary() { return gate.boundary; },
      /**
       * What an earlier call of this scenario returned at `path` of its data (all of it without a path), to use as it is in
       * an expectation or an input. The value comes from the record of the call, and the evidence keeps where it was read.
       */
      read(obs, path = '') {
        const call = logged.get(obs), keys = keysOf(path);
        if (call === undefined) throw new Error('s.read takes an observation that s.call or s.compare of this scenario returned, not a copy of one');
        const { adapter, operation, stdout } = evidence.calls[call], value = valueAt(stdout.data, keys);
        if (stdout.outcome !== 'ok' || value === undefined) throw new Blocked('tooling', `${adapter} ${operation}: its answer ${stdout.outcome === 'ok' ? `holds no ${path || 'data'}` : `is the business error ${stdout.code}`}, so there is nothing to read`);
        return new ReadValue(call, keys, value);
      },
      /** One call. opts: `ids`, the records that it touches; `rejection: true` when the system must reject it. */
      async call(adapterName, operation, input, opts = {}) {
        const obs = await invoke(adapterFor(adapterName), adapterName, operation, input, opts);
        logCall(obs);
        if (!obs.usable) throw new Blocked(obs.category, `${adapterName} ${operation}: ${obs.reason}`);
        return obs;
      },
      check(name, obs, expectation) {
        const { type, compare = {} } = expectation;
        const { value: wanted, reads } = fillReads(expectation.value);
        if (reads.length && type !== 'derived') throw new Blocked('plan', `check ${JSON.stringify(name)}: a value read in the run is derived, not ${type}`);
        if (reads.some((r) => r.call === obs?.callIndex)) throw new Blocked('plan', `check ${JSON.stringify(name)} expects a value read from the answer that it checks`);
        let v;
        if (type === 'observed') {
          if (!o.baselineDir) throw new Error('observed expectations need baselineDir');
          const sameBaseline = fileTakenBy(baselineFiles, name);
          if (sameBaseline !== null) throw new Blocked('plan', `checks "${sameBaseline}" and "${name}" of ${id} map to the same baseline file name ${fileName(name)}.json; rename one`);
          v = judgeObserved(obs, {
            baselineFile: path.join(o.baselineDir, fileName(id), fileName(name) + '.json'),
            scenario: id, check: name, update: o.updateBaseline, compare, target: o.target ?? null,
          });
        } else if (type === 'specified' || type === 'derived') {
          v = judgeValue(obs, { source: type, basis: expectation.basis, value: wanted, compare, ...(expectation.from !== undefined && { from: expectation.from }) });
        } else throw new Error(`scenario ${id}: unknown expectation type ${type}`);
        const { baseline, ...verdict } = v;
        const expected = type === 'observed' ? baseline : wanted;
        return record(name, verdict, { kind: type === 'observed' ? 'observed' : 'value', ...judgedFrom(obs), compare, ...(expected !== undefined && { expected }), ...(reads.length && { reads }) });
      },
      async compare(name, targetSide, referenceSide, opts = {}) {
        const [target, reference] = [targetSide, referenceSide].map((side) => { const { value, reads } = fillReads(side.input); return { ...side, input: value, reads }; });
        // Both sides run concurrently; evidence keeps target before reference.
        const ta = adapterFor(target.adapter), ra = adapterFor(reference.adapter);
        // Each side is decided on its own. When one side may not be sent, neither goes out: one half of a comparison
        // judges nothing, and a write would spend an attempt for it.
        const refusals = [target, reference].map((side) => decide(side.adapter, side.operation, side.input, { ids: side.ids, dry: true }));
        const stop = refusals.some((d) => d && !d.ok);
        const [t, r] = stop
          ? [target, reference].map((side, i) => notSent(side.adapter, side.operation, side.input, side.reads, refusals[i]?.ok === false ? refusals[i].reason : 'the other side of the comparison may not be sent'))
          : await Promise.all([
            invoke(ta, target.adapter, target.operation, target.input, { ids: target.ids, reads: target.reads }),
            invoke(ra, reference.adapter, reference.operation, reference.input, { ids: reference.ids, reads: reference.reads }),
          ]);
        logCall(t);
        logCall(r);
        const v = record(name, judgeReference(t, r, { basis: `reference ${reference.adapter} ${reference.operation}`, ...opts }),
          { kind: 'reference', calls: [t.callIndex, r.callIndex], compare: opts.compare ?? {}, expectedErrors: opts.expectedErrors ?? [] });
        if (v.status === 'blocked') throw new Blocked(v.category, v.reason);
        return { target: t, reference: r };
      },
    };

    function adapterFor(adapterName) {
      const adapter = o.adapters?.[adapterName];
      if (!adapter) throw new Blocked('plan', `no adapter named ${adapterName}`);
      return adapter;
    }

    // The decision on one call at the point of sending; null when nothing has to be decided.
    function decide(adapterName, operation, input, { ids, rejection = false, dry = false } = {}) {
      return gate.decide({ target: targets[adapterName] ?? o.target ?? null, entry: adapterName, operation, input, ids, scenario: id, kind, rejection, dry });
    }

    function notSent(adapterName, operation, input, reads, reason) {
      return { usable: false, category: 'authorization', reason: `not sent: ${reason}`, stdout: '', exitCode: null, durationMs: 0, notSent: true, reads, request: { adapter: adapterName, operation, input: asRecorded(input) } };
    }

    async function invoke(adapter, adapterName, operation, asked, opts = {}) {
      const { value: input, reads } = opts.reads ? { value: asked, reads: opts.reads } : fillReads(asked);
      const pass = decide(adapterName, operation, input, opts);
      if (pass && !pass.ok) return notSent(adapterName, operation, input, reads, pass.reason);
      const sent = asRecorded(input);
      const obs = await callAdapter(adapter, { caseId: id, operation, input });
      obs.request = { adapter: adapterName, operation, input: sent };
      obs.reads = reads;
      if (pass?.callId) {
        obs.callId = pass.callId;
        // A business result settles the attempt. Anything else leaves it unknown: a timeout does not show that nothing happened.
        // So does an adapter that never started, or one that states the request was not sent (`sent: false`).
        const neverStarted = !obs.usable && (/^adapter did not start/.test(obs.reason ?? '') || obs.sent === false);
        gate.boundary.settle(pass.callId, obs.usable ? { outcome: 'answered', rejected: obs.outcome === 'error', ...(obs.outcome === 'ok' && pass.createdId && { created: idsAt(obs.data, pass.createdId) }) } : { outcome: neverStarted ? 'not-sent' : 'unknown', detail: obs.reason });
      }
      return obs;
    }

    function logCall(obs) {
      const { adapter, operation, input } = obs.request;
      obs.callIndex = evidence.calls.length;
      logged.set(obs, obs.callIndex);
      // The answer is copied: scenario code may change the data it was given, and the record stays what came back.
      const target = targets[adapter];
      evidence.calls.push({ adapter, operation, ...(target && target !== o.target && { target }), input, ...(obs.reads?.length && { reads: obs.reads }), exitCode: obs.exitCode, durationMs: obs.durationMs, reason: obs.reason, stdout: asRecorded(obs.stdout), ...(obs.callId && { callId: obs.callId }), ...(obs.notSent && { notSent: true }) });
      fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 1) + '\n');
    }

    // What a check judged: the call whose observation it still is, or, for a value the scenario code built or
    // changed, that value itself. Evidence keeps one of the two so the verdict can be judged again.
    function judgedFrom(obs) {
      const call = Number.isInteger(obs?.callIndex) ? evidence.calls[obs.callIndex] : null;
      const judged = obs.usable ? { usable: true, ...resultOf(obs) } : { usable: false, category: obs.category, reason: obs.reason };
      if (call) {
        const kept = observationOfCall(call);
        const same = kept.usable === judged.usable && (!kept.usable || JSON.stringify(resultOf(kept)) === JSON.stringify(resultOf(obs)));
        if (same) return { calls: [obs.callIndex] };
      }
      return { calls: [], actual: judged, ...(call && { builtFrom: obs.callIndex }) };
    }

    // `kept` is what only the evidence file needs: the expectation, the rules and what was judged.
    function record(name, v, kept = {}) {
      const c = asRecorded({ name, ...v });
      checks.push(c);
      evidence.checks.push({ ...c, ...asRecorded(kept) });
      return c;
    }

    if (o.held?.has(id)) {
      thrown = new Blocked('authorization', `not sent: ${o.held.get(id)}`);
    } else if (kind === 'write' && !o.allowWrites) {
      thrown = 'skip';
    } else {
      try { await body(s); } catch (e) {
        thrown = e instanceof Blocked ? e : { category: 'tooling', reason: `scenario code threw: ${e.message}` };
      }
    }
    const triggered = evidence.calls.some(reachedSystem);
    // The operations this scenario really called and got a business response from, as distinct from the items it declares in `covers`.
    const called = [...new Map(evidence.calls.filter(reachedSystem).map((c) => [`${c.adapter} ${c.operation}`, { adapter: c.adapter, operation: c.operation, ...(targets[c.adapter] && { target: targets[c.adapter] }), ...(o.adapters?.[c.adapter]?.simulated && { simulated: o.adapters[c.adapter].simulated }) }])).values()];
    const verdict = thrown === 'skip'
      ? { status: 'skipped', reason: 'write scenario; writes are not allowed in this run' }
      : aggregate(checks, thrown);
    if (verdict.status === 'failed' && thrown && thrown !== 'skip') remarks.push(`later step blocked: ${thrown.reason}`);
    const evidencePath = `evidence/${fileName(id)}.json`;
    fs.writeFileSync(path.join(o.outDir, evidencePath), JSON.stringify(evidence, null, 1) + '\n');
    if (receipted) pinnedEvidence.push(pinFile(path.join(o.outDir, evidencePath), outDir, { id }));
    const entry = {
      id, title, layer: o.layer, kind, status: verdict.status,
      ...(verdict.category && { category: verdict.category }),
      ...(verdict.reason && { reason: verdict.reason }),
      expectationSources: [...new Set(checks.map((c) => c.source))],
      covers, triggered, called, durationMs: Date.now() - started, evidence: evidencePath,
      flags: [...new Set([...checks.flatMap((c) => c.flags ?? []), ...(checks.some((c) => c.hidden) ? ['hidden-differences'] : [])])], remarks,
      checks: checks.map(({ name, status, source, from, basis, diffs, onlyInExpected, onlyInActual, hidden, reason, flags, unjudged, unmatchedRules }) =>
        ({ name, status, source, ...(from && { from }), ...(basis && { basis }), ...(reason && { reason }), diffs, onlyInExpected, onlyInActual, ...(hidden && { hidden }),
          ...(flags?.length && { flags }), ...(flags?.includes('unjudged-expectation') && { unjudged }), ...(flags?.includes('rule-matches-nothing') && { unmatchedRules }) })),
    };
    scenarios.push(entry);
    const first = checks.find((c) => c.status === 'failed')?.diffs[0];
    const why = entry.reason ?? (first && `${first.path} (${first.kind}): expected ${JSON.stringify(first.expected)}, actual ${JSON.stringify(first.actual)}`);
    o.log(`${entry.status.toUpperCase().padEnd(10)} ${id}  ${title}${entry.flags.length ? ` [${entry.flags.join(',')}]` : ''}${why ? `  -- ${why}` : ''}`);
    return entry;
  }

  function finish(inventory) {
    const hidden = hiddenTotals(scenarios);
    const results = {
      format: FORMAT,
      run: { startedAt, finishedAt: new Date().toISOString(), target: o.target ?? null, selection: o.selection ?? (o.grep ? String(o.grep) : 'all'), allowWrites: o.allowWrites, declaredCovers: [...declared].sort(), ...(hidden.length && { hidden }) },
      counts: countStatuses(scenarios),
      coverage: coverage(scenarios, inventory, [...declared]),
      scenarios,
      ...(receipted && { receipt: buildReceipt({ tool: toolIdentity('interface-check', fileURLToPath(import.meta.url)), runId: o.runId, target: o.target ?? null, inputs: pinnedInputs, evidence: pinnedEvidence }) }),
    };
    fs.writeFileSync(path.join(o.outDir, 'results.json'), JSON.stringify(results, null, 1) + '\n');
    for (const line of [...summaryLines(results), ...gate.notes()]) o.log(line);
    const exitCode = scenarios.length && scenarios.every((x) => x.status === 'passed') ? 0 : 1;
    return { results, exitCode };
  }

  return { scenario, finish };
}
