// Interface-check core: call adapters, compare, judge, and write results with evidence.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const FORMAT = 'scenario-results/1';
export const STATUSES = ['passed', 'failed', 'blocked', 'unverified', 'skipped'];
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

/**
 * Structural diff of expected vs actual under rules { paths, ignore, unordered, keys, commonKeysOnly }.
 * Returns { diffs: [{ path, kind, expected?, actual? }], onlyInExpected: [pattern], onlyInActual: [pattern] }.
 */
export function diff(expected, actual, rules = {}) {
  checkRules(rules);
  const only = rules.paths?.length ? rules.paths : null;
  const ignore = rules.ignore ?? [];
  const unordered = new Set(rules.unordered ?? []);
  const keep = rules.keys ?? {};
  const sides = { e: new Set(), a: new Set() };
  const visible = (pat) => !ignore.some((q) => under(pat, q))
    && (!only || only.some((q) => under(pat, q) || under(q, pat)));

  function walk(e, a, conc, pat, out) {
    const te = typeOf(e), ta = typeOf(a);
    if (te !== ta) return out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    if (te === 'object') {
      const listed = Object.hasOwn(keep, pat) ? keep[pat] : null;
      for (const k of [...new Set([...Object.keys(e), ...Object.keys(a)])].sort()) {
        if (listed && !listed.includes(k)) continue;
        const cp = join(pat, k), cc = join(conc, k);
        if (!visible(cp)) continue;
        if (!(k in a)) { if (rules.commonKeysOnly) sides.e.add(cp); else out.push({ path: cc, kind: 'missing', expected: e[k] }); continue; }
        if (!(k in e)) { if (rules.commonKeysOnly) sides.a.add(cp); else out.push({ path: cc, kind: 'extra', actual: a[k] }); continue; }
        walk(e[k], a[k], cc, cp, out);
      }
    } else if (te === 'array') {
      const cp = pat + '[]';
      if (unordered.has(pat)) {
        const free = a.map((_, i) => i);
        e.forEach((x, i) => {
          const j = free.findIndex((k) => { const t = []; walk(x, a[k], '', cp, t); return t.length === 0; });
          if (j < 0) out.push({ path: `${conc}[${i}]`, kind: 'unmatched', expected: x });
          else free.splice(j, 1);
        });
        for (const k of free) out.push({ path: `${conc}[${k}]`, kind: 'unmatched', actual: a[k] });
        return;
      }
      if (e.length !== a.length) out.push({ path: conc || '$', kind: 'length', expected: e.length, actual: a.length });
      for (let i = 0; i < Math.min(e.length, a.length); i++) walk(e[i], a[i], `${conc}[${i}]`, cp, out);
    } else if (e !== a) {
      out.push({ path: conc || '$', kind: 'value', expected: e, actual: a });
    }
  }

  const diffs = [];
  walk(expected, actual, '', '', diffs);
  return { diffs, onlyInExpected: [...sides.e].sort(), onlyInActual: [...sides.a].sort() };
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
    v.reason = `both sides returned business error ${target.code}; equivalence holds, the shared fault needs its own issue`;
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
  fs.mkdirSync(path.join(o.outDir, 'evidence'), { recursive: true });

  async function scenario(meta, body) {
    const { id, title, kind, covers = [] } = meta;
    if (!id || !title) throw new Error('a scenario needs id and title');
    if (kind !== 'read' && kind !== 'write') throw new Error(`scenario ${id}: kind must be read or write`);
    checkRemarks(meta.remarks, `scenario ${id}`);
    if (ids.has(id)) throw new Error(`duplicate scenario id ${id}`);
    ids.add(id);
    covers.forEach((c) => declared.add(c));
    if (o.grep && !o.grep.test(id)) return null;
    const started = Date.now();
    const evidence = { id, title, calls: [], checks: [] };
    const checks = [], remarks = [...(meta.remarks ?? [])];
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
      flags: [...new Set(checks.flatMap((c) => c.flags ?? []))], remarks,
      checks: checks.map(({ name, status, source, basis, diffs, onlyInExpected, onlyInActual, reason }) =>
        ({ name, status, source, ...(basis && { basis }), ...(reason && { reason }), diffs, onlyInExpected, onlyInActual })),
    };
    scenarios.push(entry);
    const first = checks.find((c) => c.status === 'failed')?.diffs[0];
    const why = entry.reason ?? (first && `${first.path} (${first.kind}): expected ${JSON.stringify(first.expected)}, actual ${JSON.stringify(first.actual)}`);
    o.log(`${entry.status.toUpperCase().padEnd(10)} ${id}  ${title}${entry.flags.length ? ` [${entry.flags.join(',')}]` : ''}${why ? `  -- ${why}` : ''}`);
    return entry;
  }

  function finish(inventory) {
    const results = {
      format: FORMAT,
      run: { startedAt, finishedAt: new Date().toISOString(), target: o.target ?? null, selection: o.selection ?? (o.grep ? String(o.grep) : 'all'), allowWrites: o.allowWrites, declaredCovers: [...declared].sort() },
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

// ---------- counts and coverage ----------

export function countStatuses(scenarios) {
  const c = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const x of scenarios) c[x.status]++;
  c.passedBothFailed = scenarios.filter((x) => x.status === 'passed' && x.flags?.includes('both-failed')).length;
  c.selected = scenarios.length;
  return c;
}

/** Load and validate an inventory file: { items: [{ id, kind: operation|control, name, triggers? }] }. */
export function loadInventory(file) {
  const inv = JSON.parse(fs.readFileSync(file, 'utf8'));
  const seen = new Set();
  for (const it of inv.items ?? []) {
    if (!it.id || !it.name || !['operation', 'control'].includes(it.kind)) throw new Error(`inventory item ${JSON.stringify(it)}: needs id, name and kind operation|control`);
    if (seen.has(it.id)) throw new Error(`inventory: duplicate id ${it.id}`);
    seen.add(it.id);
  }
  return inv;
}

/**
 * tested/total per item kind, overall and per layer. An item is tested once a scenario that covers it
 * reached the system (triggered). Without an inventory the total is only the IDs scenarios declare.
 */
export function coverage(scenarios, inventory, declared = []) {
  const items = inventory
    ? inventory.items
    : [...new Set([...declared, ...scenarios.flatMap((s) => s.covers)])].sort().map((id) => ({ id, kind: 'operation', name: id }));
  const known = new Set(items.map((i) => i.id));
  const tally = (list) => {
    const out = {};
    for (const kind of ['operation', 'control']) {
      const ofKind = items.filter((i) => i.kind === kind);
      if (!ofKind.length) continue;
      const tested = ofKind.filter((i) => list.some((s) => s.triggered && s.covers.includes(i.id)));
      out[kind] = { tested: tested.length, total: ofKind.length, untested: ofKind.filter((i) => !tested.includes(i)).map((i) => i.id) };
    }
    return out;
  };
  const layers = [...new Set(scenarios.map((s) => s.layer))].sort();
  const controls = items.filter((i) => i.kind === 'control');
  return {
    basis: inventory ? 'inventory' : 'scenarios-only: total counts only the IDs the scenarios declare, not the full scope',
    ...tally(scenarios),
    byLayer: Object.fromEntries(layers.map((l) => [l, tally(scenarios.filter((s) => s.layer === l))])),
    uncovered: items.filter((i) => !scenarios.some((s) => s.covers.includes(i.id)) && !declared.includes(i.id)).map((i) => i.id),
    unknownCovers: [...new Set(scenarios.flatMap((s) => s.covers).filter((c) => !known.has(c)))],
    ...(controls.some((c) => c.triggers) && {
      operationsWithoutControl: items.filter((i) => i.kind === 'operation' && !controls.some((c) => c.triggers?.includes(i.id))).map((i) => i.id),
    }),
  };
}

export function summaryLines(results) {
  const c = results.counts, cov = results.coverage;
  const lines = [`selected ${c.selected}: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}${c.passedBothFailed ? ` (passed includes ${c.passedBothFailed} where both sides failed the business operation)` : ''}`];
  const fmt = (t) => ['operation', 'control'].filter((k) => t[k]).map((k) => `${k}s ${t[k].tested}/${t[k].total}${t[k].untested.length ? ` untested: ${t[k].untested.join(', ')}` : ''}`).join('; ');
  lines.push(`coverage (${cov.basis}): ${fmt(cov) || 'no items'}`);
  for (const [layer, t] of Object.entries(cov.byLayer)) if (Object.keys(cov.byLayer).length > 1) lines.push(`  ${layer}: ${fmt(t)}`);
  if (cov.uncovered.length) lines.push(`no scenario covers: ${cov.uncovered.join(', ')}`);
  if (cov.unknownCovers.length) lines.push(`covers not in inventory: ${cov.unknownCovers.join(', ')}`);
  if (cov.operationsWithoutControl?.length) lines.push(`operations no control triggers: ${cov.operationsWithoutControl.join(', ')}`);
  return lines;
}
