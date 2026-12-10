// Interface-check core: call adapters, compare, judge, and write results with evidence.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FORMAT, countStatuses, coverage, hiddenTotals, summaryLines } from '../results/results.mjs';

// The results format, counts and coverage are shared by every layer; re-exported for existing importers.
export { FORMAT, STATUSES, countStatuses, coverage, hiddenTotals, loadInventory, summaryLines } from '../results/results.mjs';
const RULE_KEYS = new Set(['paths', 'ignore', 'unordered', 'keys', 'commonKeysOnly']);
const OUTCOMES = new Set(['ok', 'error', 'unavailable']);

// ---------- adapters ----------

/** Load an adapter config file: { name: { command: [exe, ...args], cwd?, timeoutMs? } }; cwd defaults to the file's directory. */
export function loadAdapters(file) {
  const dir = path.dirname(path.resolve(file));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const [name, a] of Object.entries(raw)) {
    if (!Array.isArray(a.command) || !a.command.length) throw new Error(`adapter ${name}: "command" must be a non-empty array`);
    out[name] = { command: a.command, cwd: path.resolve(dir, a.cwd ?? '.'), timeoutMs: a.timeoutMs ?? 60000 };
  }
  return out;
}

/**
 * Run one adapter process for one request. Resolves (never rejects) to
 * { usable, outcome?, code?, message?, data?, category?, reason?, stdout, exitCode, durationMs }.
 * stderr passes through to the terminal and is never stored.
 */
export function callAdapter(adapter, request) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false, stdout = '', timedOut = false, timer;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, ...r, durationMs: Date.now() - started });
    };
    const tooling = (reason, extra = {}) => done({ usable: false, category: 'tooling', reason, ...extra });
    let child;
    try {
      child = spawn(adapter.command[0], adapter.command.slice(1), { cwd: adapter.cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    } catch (e) {
      return tooling(`adapter did not start: ${e.message}`);
    }
    timer = setTimeout(() => { timedOut = true; child.kill(); }, adapter.timeoutMs ?? 60000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', (e) => tooling(`adapter did not start: ${e.message}`));
    child.on('close', (code, signal) => {
      if (timedOut) return tooling(`adapter timed out after ${adapter.timeoutMs ?? 60000} ms`, { exitCode: code });
      if (code !== 0) return tooling(`adapter exited with ${code ?? signal}`, { exitCode: code });
      let out;
      try { out = JSON.parse(stdout); } catch { return tooling('adapter stdout is not one JSON value', { exitCode: 0 }); }
      const bad = checkOutput(out);
      if (bad) return tooling(`adapter output invalid: ${bad}`, { exitCode: 0 });
      stdout = out;
      if (out.outcome === 'unavailable') return done({ usable: false, category: 'environment', reason: out.reason ?? 'target unavailable', exitCode: 0 });
      done({ usable: true, outcome: out.outcome, code: out.code, message: out.message, data: out.data, exitCode: 0 });
    });
    child.stdin.on('error', () => {}); // an adapter may exit without reading its input
    child.stdin.end(JSON.stringify(request));
  });
}

function checkOutput(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'not an object';
  if (!OUTCOMES.has(o.outcome)) return `outcome must be one of ${[...OUTCOMES].join('/')}`;
  if (o.outcome === 'ok' && !('data' in o)) return 'outcome ok needs "data"';
  if (o.outcome === 'error' && !['string', 'number'].includes(typeof o.code)) return 'outcome error needs a string or number "code"';
  if (o.outcome !== 'unavailable' && !('raw' in o)) return 'missing "raw"';
  return null;
}

// ---------- comparison ----------

export function checkRules(rules = {}) {
  for (const k of Object.keys(rules)) if (!RULE_KEYS.has(k)) throw new Error(`unknown compare rule "${k}"`);
  for (const [p, ks] of Object.entries(rules.keys ?? {})) if (!Array.isArray(ks)) throw new Error(`compare rule keys."${p}" must be an array of key names`);
  return rules;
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
 * hidden?: [{ rule: 'ignore'|'paths', path, count }] }. `hidden` counts keys that `ignore` or `paths` skipped
 * while the two sides differed there (a key on one side only, or unequal values); it is present only when nonempty.
 */
export function diff(expected, actual, rules = {}) {
  checkRules(rules);
  const only = rules.paths?.length ? rules.paths : null;
  const ignore = rules.ignore ?? [];
  const unordered = new Set(rules.unordered ?? []);
  const keep = rules.keys ?? {};
  const sides = { e: new Set(), a: new Set() };
  const hidden = new Map();
  // The rule that skips a key pattern, or null when the key is compared; ignore wins over paths.
  const skippedBy = (pat) => {
    const q = ignore.find((x) => under(pat, x));
    if (q !== undefined) return { rule: 'ignore', path: q };
    if (only && !only.some((x) => under(pat, x) || under(x, pat))) return { rule: 'paths', path: pat };
    return null;
  };

  // final is false while unordered matching tries candidate pairs, so trials record no hidden difference and no one-sided key.
  function walk(e, a, conc, pat, out, final = true) {
    const te = typeOf(e), ta = typeOf(a);
    if (te !== ta) return out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    if (te === 'object') {
      const listed = Object.hasOwn(keep, pat) ? keep[pat] : null;
      for (const k of [...new Set([...Object.keys(e), ...Object.keys(a)])].sort()) {
        if (listed && !listed.includes(k)) continue;
        const cp = join(pat, k), cc = join(conc, k);
        const skip = skippedBy(cp);
        if (skip) {
          if (final && (!(k in a) || !(k in e) || !same(e[k], a[k]))) {
            const key = `${skip.rule}\u0000${skip.path}`;
            hidden.set(key, { ...skip, count: (hidden.get(key)?.count ?? 0) + 1 });
          }
          continue;
        }
        if (!(k in a)) { if (!rules.commonKeysOnly) out.push({ path: cc, kind: 'missing', expected: e[k] }); else if (final) sides.e.add(cp); continue; }
        if (!(k in e)) { if (!rules.commonKeysOnly) out.push({ path: cc, kind: 'extra', actual: a[k] }); else if (final) sides.a.add(cp); continue; }
        walk(e[k], a[k], cc, cp, out, final);
      }
    } else if (te === 'array') {
      const cp = pat + '[]';
      if (unordered.has(pat)) {
        // A maximum matching, so element order cannot change the verdict: under commonKeysOnly one element can
        // fit several partners, and taking the first would leave another element without its only partner.
        // Identical elements pair first, so two equal lists in another order report no one-sided key and no hidden difference.
        const tried = e.map(() => new Map());
        const fits = (i, k) => {
          if (!tried[i].has(k)) { const t = []; walk(e[i], a[k], '', cp, t, false); tried[i].set(k, t.length === 0); }
          return tried[i].get(k);
        };
        const owner = a.map(() => -1);
        const place = (i, seen) => {
          for (let k = 0; k < a.length; k++) if (owner[k] < 0 && same(e[i], a[k])) { owner[k] = i; return true; }
          for (let k = 0; k < a.length; k++) if (owner[k] < 0 && fits(i, k)) { owner[k] = i; return true; }
          for (let k = 0; k < a.length; k++) {
            if (owner[k] < 0 || seen.has(k) || !fits(i, k)) continue;
            seen.add(k);
            if (place(owner[k], seen)) { owner[k] = i; return true; }
          }
          return false;
        };
        const alone = e.map((_, i) => i).filter((i) => !place(i, new Set()));
        for (const i of alone) out.push({ path: `${conc}[${i}]`, kind: 'unmatched', expected: e[i] });
        owner.forEach((i, k) => {
          if (i < 0) out.push({ path: `${conc}[${k}]`, kind: 'unmatched', actual: a[k] });
          else if (final) walk(e[i], a[k], `${conc}[${i}]`, cp, [], true);
        });
        return;
      }
      if (e.length !== a.length) out.push({ path: conc || '$', kind: 'length', expected: e.length, actual: a.length });
      for (let i = 0; i < Math.min(e.length, a.length); i++) walk(e[i], a[i], `${conc}[${i}]`, cp, out, final);
    } else if (e !== a) {
      out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    }
  }

  const diffs = [];
  walk(expected, actual, '', '', diffs);
  const h = [...hidden.values()].sort((x, y) => x.rule.localeCompare(y.rule) || x.path.localeCompare(y.path));
  return { diffs, onlyInExpected: [...sides.e].sort(), onlyInActual: [...sides.a].sort(), ...(h.length && { hidden: h }) };
}

/** Compare two business results ({ outcome: ok, data } or { outcome: error, code, message? }). Data paths are relative to data. */
export function compareResults(expected, actual, rules = {}) {
  if (expected.outcome !== actual.outcome) {
    return { diffs: [{ path: 'outcome', kind: 'value', expected: describe(expected), actual: describe(actual) }], onlyInExpected: [], onlyInActual: [] };
  }
  if (expected.outcome === 'error') {
    const diffs = [];
    if (expected.code !== actual.code) diffs.push({ path: 'code', kind: 'value', expected: expected.code, actual: actual.code });
    if (expected.message !== undefined && expected.message !== actual.message) diffs.push({ path: 'message', kind: 'value', expected: expected.message, actual: actual.message });
    return { diffs, onlyInExpected: [], onlyInActual: [] };
  }
  return diff(expected.data, actual.data, rules);
}

const describe = (r) => (r.outcome === 'error' ? `error ${r.code}` : r.outcome);
const resultOf = (obs) => (obs.outcome === 'ok' ? { outcome: 'ok', data: obs.data } : { outcome: 'error', code: obs.code, message: obs.message });

// ---------- verdicts ----------

/** Equivalence of target and reference observations (expectation source: derived). */
export function judgeReference(target, reference, { compare = {}, expectedErrors = [], basis } = {}) {
  const base = { source: 'derived', ...(basis && { basis }), diffs: [], onlyInExpected: [], onlyInActual: [], flags: [] };
  const down = [['target', target], ['reference', reference]].filter(([, o]) => !o.usable);
  if (down.length) {
    const category = down.some(([, o]) => o.category === 'tooling') ? 'tooling' : 'environment';
    const reason = down.map(([side, o]) => `${side}: ${o.reason}`).join('; ')
      + (down.length === 2 ? '; neither side was observed, so agreement is not established' : '');
    return { ...base, status: 'blocked', category, reason };
  }
  const r = compareResults(resultOf(reference), resultOf(target), compare);
  const v = { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed' };
  if (v.status === 'passed' && target.outcome === 'error' && !expectedErrors.includes(target.code)) {
    v.flags = ['both-failed'];
    v.reason = `target and reference returned business error ${target.code}; equivalence holds, the shared fault needs its own issue`;
  }
  return v;
}

/** Check one observation against a stated value (source: specified or derived; basis required). */
export function judgeValue(obs, { source = 'specified', basis, value, compare = {} }) {
  if (!basis) throw new Error(`a ${source} expectation needs a basis`);
  const base = { source, basis, flags: [], diffs: [], onlyInExpected: [], onlyInActual: [] };
  if (!obs.usable) return { ...base, status: 'blocked', category: obs.category, reason: obs.reason };
  const r = compareResults(value, resultOf(obs), compare);
  return { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed' };
}

/** Check one observation against a pinned baseline file; writes it, with its provenance, only when update is true. */
export function judgeObserved(obs, { baselineFile, update = false, compare = {}, target = null }) {
  const base = { source: 'observed', basis: baselineFile, flags: [], diffs: [], onlyInExpected: [], onlyInActual: [] };
  if (!obs.usable) return { ...base, status: 'blocked', category: obs.category, reason: obs.reason };
  const current = { request: obs.request, result: resultOf(obs) };
  const old = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null;
  let v;
  if (!old) v = { ...base, status: 'unverified', reason: 'no baseline; this observation is recorded only' };
  else if (JSON.stringify(old.request) !== JSON.stringify(current.request)) v = { ...base, status: 'unverified', reason: 'baseline request differs; not comparable' };
  else {
    const r = compareResults(old.result, current.result, compare);
    v = { ...base, ...r, status: r.diffs.length ? 'failed' : 'passed' };
    if (r.diffs.length) v.reason = 'behavior changed since the baseline; correctness is open';
  }
  if (update) {
    fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
    fs.writeFileSync(baselineFile, JSON.stringify({ recordedAt: new Date().toISOString(), target, ...current }, null, 1) + '\n');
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

/**
 * Record that `name` owns its file name in `taken`; the other name when a different one already owns it.
 * File names fold every character `safeName` replaces, and letter case on some file systems.
 */
function fileTakenBy(taken, name) {
  const key = safeName(name).toLowerCase();
  const other = taken.get(key);
  if (other !== undefined && other !== name) return other;
  taken.set(key, name);
  return null;
}

/** Remarks given up front (basis, pending decision, sample change) must be an array of strings. */
export function checkRemarks(remarks, where) {
  if (remarks !== undefined && !(Array.isArray(remarks) && remarks.every((r) => typeof r === 'string'))) throw new Error(`${where}: remarks must be an array of strings`);
}

/**
 * Open a run. options: { outDir, adapters, target, selection, grep (RegExp), allowWrites, updateBaseline,
 * baselineDir, layer = 'interface', log = console.log }.
 * run.scenario(meta, body) runs one scenario; run.finish(inventory?) writes results.json and returns { results, exitCode }.
 */
export function openRun(options) {
  const o = { layer: 'interface', log: console.log, allowWrites: false, updateBaseline: false, ...options };
  const startedAt = new Date().toISOString();
  const scenarios = [];
  const declared = new Set();
  const ids = new Set();
  const idFiles = new Map();
  fs.mkdirSync(path.join(o.outDir, 'evidence'), { recursive: true });

  async function scenario(meta, body) {
    const { id, title, kind, covers = [] } = meta;
    if (!id || !title) throw new Error('a scenario needs id and title');
    if (kind !== 'read' && kind !== 'write') throw new Error(`scenario ${id}: kind must be read or write`);
    checkRemarks(meta.remarks, `scenario ${id}`);
    if (ids.has(id)) throw new Error(`duplicate scenario id ${id}`);
    ids.add(id);
    const sameFile = fileTakenBy(idFiles, id);
    if (sameFile !== null) throw new Error(`scenario ids ${sameFile} and ${id} map to the same evidence and baseline file name ${safeName(id)}; rename one`);
    covers.forEach((c) => declared.add(c));
    if (o.grep && !o.grep.test(id)) return null;
    const started = Date.now();
    const evidence = { id, title, calls: [], checks: [] };
    const checks = [], remarks = [...(meta.remarks ?? [])];
    const baselineFiles = new Map();
    let thrown = null;

    const s = {
      remark: (text) => remarks.push(text),
      async call(adapterName, operation, input) {
        const obs = await invoke(adapterFor(adapterName), adapterName, operation, input);
        logCall(obs);
        if (!obs.usable) throw new Blocked(obs.category, `${adapterName} ${operation}: ${obs.reason}`);
        return obs;
      },
      check(name, obs, expectation) {
        const { type, compare = {} } = expectation;
        let v;
        if (type === 'observed') {
          if (!o.baselineDir) throw new Error('observed expectations need baselineDir');
          const sameBaseline = fileTakenBy(baselineFiles, name);
          if (sameBaseline !== null) throw new Blocked('plan', `checks "${sameBaseline}" and "${name}" of ${id} map to the same baseline file name ${safeName(name)}.json; rename one`);
          v = judgeObserved(obs, { baselineFile: path.join(o.baselineDir, safeName(id), safeName(name) + '.json'), update: o.updateBaseline, compare, target: o.target ?? null });
        } else if (type === 'specified' || type === 'derived') {
          v = judgeValue(obs, { source: type, basis: expectation.basis, value: expectation.value, compare });
        } else throw new Error(`scenario ${id}: unknown expectation type ${type}`);
        return record(name, v, type === 'observed' ? undefined : expectation.value);
      },
      async compare(name, target, reference, opts = {}) {
        // Both sides run concurrently; evidence keeps target before reference.
        const ta = adapterFor(target.adapter), ra = adapterFor(reference.adapter);
        const [t, r] = await Promise.all([
          invoke(ta, target.adapter, target.operation, target.input),
          invoke(ra, reference.adapter, reference.operation, reference.input),
        ]);
        logCall(t);
        logCall(r);
        const v = record(name, judgeReference(t, r, { basis: `reference ${reference.adapter} ${reference.operation}`, ...opts }));
        if (v.status === 'blocked') throw new Blocked(v.category, v.reason);
        return { target: t, reference: r };
      },
    };

    function adapterFor(adapterName) {
      const adapter = o.adapters?.[adapterName];
      if (!adapter) throw new Blocked('plan', `no adapter named ${adapterName}`);
      return adapter;
    }

    async function invoke(adapter, adapterName, operation, input) {
      const obs = await callAdapter(adapter, { caseId: id, operation, input });
      obs.request = { adapter: adapterName, operation, input };
      return obs;
    }

    function logCall(obs) {
      const { adapter, operation, input } = obs.request;
      evidence.calls.push({ adapter, operation, input, exitCode: obs.exitCode, durationMs: obs.durationMs, reason: obs.reason, stdout: obs.stdout });
    }

    function record(name, v, expected) {
      const c = { name, ...v };
      checks.push(c);
      evidence.checks.push(expected === undefined ? c : { ...c, expected });
      return c;
    }

    if (kind === 'write' && !o.allowWrites) {
      thrown = 'skip';
    } else {
      try { await body(s); } catch (e) {
        thrown = e instanceof Blocked ? e : { category: 'tooling', reason: `scenario code threw: ${e.message}` };
      }
    }
    const triggered = evidence.calls.some((c) => c.stdout && typeof c.stdout === 'object' && (c.stdout.outcome === 'ok' || c.stdout.outcome === 'error'));
    const verdict = thrown === 'skip'
      ? { status: 'skipped', reason: 'write scenario; writes are not allowed in this run' }
      : aggregate(checks, thrown);
    if (verdict.status === 'failed' && thrown && thrown !== 'skip') remarks.push(`later step blocked: ${thrown.reason}`);
    const evidencePath = `evidence/${safeName(id)}.json`;
    fs.writeFileSync(path.join(o.outDir, evidencePath), JSON.stringify(evidence, null, 1) + '\n');
    const entry = {
      id, title, layer: o.layer, kind, status: verdict.status,
      ...(verdict.category && { category: verdict.category }),
      ...(verdict.reason && { reason: verdict.reason }),
      expectationSources: [...new Set(checks.map((c) => c.source))],
      covers, triggered, durationMs: Date.now() - started, evidence: evidencePath,
      flags: [...new Set([...checks.flatMap((c) => c.flags ?? []), ...(checks.some((c) => c.hidden) ? ['hidden-differences'] : [])])], remarks,
      checks: checks.map(({ name, status, source, basis, diffs, onlyInExpected, onlyInActual, hidden, reason }) =>
        ({ name, status, source, ...(basis && { basis }), ...(reason && { reason }), diffs, onlyInExpected, onlyInActual, ...(hidden && { hidden }) })),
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
    };
    fs.writeFileSync(path.join(o.outDir, 'results.json'), JSON.stringify(results, null, 1) + '\n');
    for (const line of summaryLines(results)) o.log(line);
    const exitCode = scenarios.length && scenarios.every((x) => x.status === 'passed') ? 0 : 1;
    return { results, exitCode };
  }

  return { scenario, finish };
}
