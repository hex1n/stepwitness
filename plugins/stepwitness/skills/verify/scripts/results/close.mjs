// Close a run: reconcile what the request asked for with what the tools left in the run directory, and write the
// delivery summary and the facts a report quotes. Preview, final and check share one reconciliation.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recheckResults } from '../interface-check/recheck.mjs';
import { FORMAT, STATUSES, countStatuses, coverage, hiddenTotals, loadInventory } from './results.mjs';
import { checkRunId, sha256File, toolIdentity } from './receipt.mjs';

export const RUN_FORMAT = 'verify-run/1';
export const DELIVERY_FORMAT = 'verify-delivery/1';
export const RUN_FILE = 'run.json';
const OUT_DIR = 'delivery';
const LAYERS = ['page', 'interface'];
const MODES = ['run', 'plan', 'harness'];
const posix = (p) => p.split(path.sep).join('/');
const isText = (x) => typeof x === 'string' && x.trim() !== '';
/** Whether `child` is `parent` or lies under it. A path on another drive is outside. */
const inside = (parent, child) => { const rel = path.relative(parent, child); return !rel.startsWith('..') && !path.isAbsolute(rel); };

// ---------- the run file ----------

/** What is wrong with a run file's content, as a list of sentences; empty when it can be used. */
export function runProblems(run) {
  const bad = [];
  if (!run || typeof run !== 'object' || Array.isArray(run)) return ['it is not an object'];
  if (run.format !== RUN_FORMAT) bad.push(`format is ${JSON.stringify(run.format)}, expected ${RUN_FORMAT}`);
  try { checkRunId(run.id); } catch (e) { bad.push(`id: ${e.message}`); }
  if (!isText(run.request?.text)) bad.push('request.text holds the request as the user put it');
  if (!MODES.includes(run.request?.mode)) bad.push(`request.mode is one of ${MODES.join(', ')}`);
  const layers = run.scope?.layers;
  if (!Array.isArray(layers) || !layers.length || layers.some((l) => !LAYERS.includes(l))) bad.push(`scope.layers lists the layers the request names: ${LAYERS.join(', ')}`);
  if (run.scope?.inventory !== undefined && !isText(run.scope.inventory)) bad.push('scope.inventory is a path relative to the run directory');
  for (const x of run.scope?.exclusions ?? []) if (!isText(x?.what) || !isText(x?.reason)) bad.push('each of scope.exclusions needs what and reason');
  if (!Array.isArray(run.targets) || !run.targets.length) bad.push('targets lists each environment and entry the run used');
  for (const t of Array.isArray(run.targets) ? run.targets : []) if (!isText(t?.environment) || !isText(t?.entry) || typeof t.shared !== 'boolean') bad.push('each target needs environment, entry and shared (true or false)');
  return bad;
}

function loadRun(dir) {
  const file = path.join(dir, RUN_FILE);
  if (!fs.existsSync(file)) return { run: null, problems: [`${RUN_FILE} is missing: the request, its layers and the targets are not on record`] };
  let run;
  try { run = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { run: null, problems: [`${RUN_FILE} is not JSON: ${e.message}`] }; }
  const problems = runProblems(run).map((p) => `${RUN_FILE}: ${p}`);
  return { run: problems.length ? null : run, problems };
}

// ---------- evidence the run left ----------

function walk(dir, skip, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (skip(f)) continue;
    if (e.isDirectory()) walk(f, skip, out); else if (e.isFile()) out.push(f);
  }
  return out;
}

/** Results files of the run: every `*results.json` in the shared format that is not a merge, each judged again where it can be. */
function loadResults(dir, files, runId) {
  return files.filter((f) => /results\.json$/i.test(path.basename(f))).flatMap((file) => {
    let results;
    try { results = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
    if (results?.format !== FORMAT || results.run?.merged) return [];
    const layers = [...new Set((results.scenarios ?? []).map((s) => s.layer))];
    const tool = results.receipt?.tool?.name ?? null;
    // The recheck reads interface-check evidence; a file of another tool is held to its receipt when it has one.
    const rechecked = tool === 'interface-check' || (!tool && layers.every((l) => l === 'interface'));
    let problems = [];
    if (rechecked) {
      try { problems = recheckResults(file, { runId }).problems; } catch (e) { problems = [{ code: 'recheck-failed', detail: e.message }]; }
    } else if (!results.receipt) problems = [{ code: 'no-receipt', detail: 'the file has no receipt' }];
    return [{ file, rel: posix(path.relative(dir, file)), results, layers, tool, rechecked, problems }];
  });
}

const SECRET_PATTERNS = [
  ['cookie header', /\b(?:set-)?cookie["']?\s*[:=]\s*["']?[^\s"';,]{8,}/i],
  ['authorization header', /\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/],
  ['credential field', /["']?(?:password|passwd|secret|access_?token|refresh_?token|session_?id|jsessionid|access_?key_?secret)["']?\s*[:=]\s*["'][^"'\s]{6,}["']/i],
];
const SCAN_MAX = 4 * 1024 * 1024;

/** Scan the run's text files for credentials. A hit names the file, the line and the kind, never the matched text. */
function scanSecrets(dir, files) {
  const hits = [];
  let scanned = 0;
  for (const file of files) {
    if (fs.statSync(file).size > SCAN_MAX) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue;
    scanned++;
    buf.toString('utf8').split('\n').forEach((line, i) => {
      for (const [kind, re] of SECRET_PATTERNS) if (re.test(line)) hits.push(`${posix(path.relative(dir, file))}:${i + 1} (${kind})`);
    });
  }
  return { hits, scanned };
}

/** The `.stepwitness` directory the run lies in, or null. */
function workspaceOf(dir) {
  const parts = dir.split(path.sep);
  const i = parts.lastIndexOf('.stepwitness');
  return i < 0 ? null : parts.slice(0, i + 1).join(path.sep);
}

function ignoreState(workspace) {
  const file = path.join(workspace, '.gitignore');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()) : null;
  if (!lines?.includes('*')) return { ok: false, detail: '.stepwitness/.gitignore is missing or does not hold the line *' };
  const root = path.dirname(workspace);
  if (spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' }).status !== 0) return { ok: true, detail: '.stepwitness/.gitignore holds *; the workspace is not in a Git work tree' };
  const add = spawnSync('git', ['-C', root, 'add', '--dry-run', '-A', '--', '.stepwitness'], { encoding: 'utf8' });
  const would = (add.stdout ?? '').split('\n').filter((l) => l.trim());
  if (would.length) return { ok: false, detail: `git add --dry-run -A -- .stepwitness would add ${would.length} path(s)` };
  return { ok: true, detail: '.stepwitness/.gitignore holds *, and Git would add nothing from the workspace' };
}

/**
 * One record per scenario ID out of all the attempts the results files hold: the first attempt that reached the
 * system, or the first attempt when none did. A later attempt is a diagnosis: it is listed and never replaces a verdict.
 * The same ID twice in one file is no retry; it is reported.
 */
function attemptsOf(all) {
  const byId = new Map(), repeated = new Set();
  for (const s of [...all].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const list = byId.get(s.id) ?? [];
    if (list.some((x) => x.file === s.file)) repeated.add(`${s.id} in ${s.file}`);
    byId.set(s.id, [...list, s]);
  }
  const records = [], retried = [];
  for (const [id, list] of byId) {
    const counted = list.find((s) => s.triggered) ?? list[0];
    records.push(counted);
    if (list.length > 1) retried.push({ id, counted: counted.file, attempts: list.map((s) => ({ file: s.file, status: s.status, ...(s.category && { category: s.category }), triggered: !!s.triggered })) });
  }
  return { records, retried, repeated: [...repeated] };
}

// ---------- reconciliation ----------

/**
 * Reconcile a run directory. Each item is one of:
 *   verified  a fact the tool checked against the evidence;
 *   judgment  a fact with evidence whose meaning is the executor's to state in the report;
 *   gap       something the request or the run calls for that has no evidence behind it;
 *   n-a       a check that does not apply, with the reason.
 * `unfinished` lists work the request called for that was not completed and is stated as such.
 */
function reconcile({ dir, outDir, request, outside }) {
  const items = [];
  const add = (kind, topic, detail, ids) => items.push({ kind, topic, detail, ...(ids?.length && { ids }) });
  const { run, problems: runBad } = loadRun(dir);
  for (const p of runBad) add('gap', 'request', p);
  const workspace = workspaceOf(dir);
  if (run && !outside) {
    const tail = path.join('.stepwitness', 'runs', ...run.id.split('/'));
    const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    if (!fold(dir).endsWith(fold(path.sep + tail))) add('gap', 'request', `the directory is not .stepwitness/runs/${run.id} of a workspace; pass --outside only for a path the user named`);
  }

  const files = walk(dir, (f) => f === outDir);
  const runs = loadResults(dir, files, run?.id);
  const { records, retried, repeated } = attemptsOf(runs.flatMap((r) => (r.results.scenarios ?? []).map((s) => ({ ...s, file: r.rel, startedAt: r.results.run?.startedAt ?? '' }))));
  const judged = records.filter((s) => !s.coverageOnly);

  // The caller's copy of the request, when one is given: the run must be the answer to it.
  if (request) {
    if (!run) add('gap', 'request', 'the caller named a request; this directory records none to compare');
    else {
      if (request.id !== undefined && request.id !== run.id) add('gap', 'request', `the caller's request is run ${JSON.stringify(request.id)}; this directory is run ${JSON.stringify(run.id)}`);
      if (isText(request.text) && request.text.trim() !== run.request.text.trim()) add('gap', 'request', 'the request text on record differs from the one the caller gave');
      for (const l of request.layers ?? []) if (!run.scope.layers.includes(l)) add('gap', 'request', `the caller's request names the ${l} layer; the run's scope does not`);
      if (!items.some((i) => i.topic === 'request')) add('verified', 'request', 'the run answers the request the caller gave');
    }
  }

  // Each layer the request names has results behind it, or the run says why not.
  for (const layer of run?.scope.layers ?? []) {
    const ofLayer = judged.filter((s) => s.layer === layer);
    const excluded = (run.scope.exclusions ?? []).find((x) => x.what === `layer:${layer}`);
    if (ofLayer.length) add('verified', 'layers', `${layer} layer: ${ofLayer.length} scenario(s) in ${[...new Set(ofLayer.map((s) => s.file))].join(', ')}`);
    else if (excluded) add('judgment', 'layers', `${layer} layer was not run: ${excluded.reason}`);
    else add('gap', 'layers', `the request names the ${layer} layer; the run directory holds no results of it`);
  }
  if (run && !judged.length) add('gap', 'verdicts', 'nothing was judged: no scenario is selected');
  else if (!run && !runs.length) add('gap', 'verdicts', 'the directory holds no results file of any tool; a report in it has no tool evidence behind its verdicts');
  else if (judged.length && judged.every((s) => s.status === 'skipped')) add('gap', 'verdicts', 'every selected scenario was skipped; the run verified nothing');

  // What stands behind the verdicts.
  for (const r of runs) {
    if (!r.problems.length) { add('verified', 'evidence', `${r.rel}: ${r.rechecked ? 'every verdict follows from the evidence the run kept' : 'the receipt holds'}`); continue; }
    const none = r.problems.some((p) => p.code === 'no-receipt');
    add('gap', 'evidence', none ? `${r.rel} has no receipt: a hand-written file or one of an earlier version; it cannot be rechecked by the current standard` : `${r.rel} does not agree with its evidence`,
      r.problems.filter((p) => p.code !== 'no-receipt').map((p) => `${p.code}${p.id ? ` ${p.id}` : ''}${p.check ? ` / ${p.check}` : ''}`));
  }
  if (repeated.length) add('gap', 'verdicts', 'a scenario ID appears twice in one results file', repeated);
  const unsourced = judged.filter((s) => s.status === 'passed' && !(s.expectationSources ?? []).length).map((s) => s.id);
  if (unsourced.length) add('gap', 'verdicts', 'passed with no expectation source', unsourced);
  const failed = judged.filter((s) => s.status === 'failed');
  const sceneless = failed.filter((s) => !s.evidence || !fs.existsSync(path.resolve(dir, path.dirname(s.file), s.evidence))).map((s) => s.id);
  if (sceneless.length) add('gap', 'failures', 'a failure has no evidence file of its first scene', sceneless);
  else if (failed.length) add('verified', 'failures', `${failed.length} failure(s), each with the evidence of the attempt that is counted`);
  for (const r of retried) add('judgment', 'attempts', `${r.id} was attempted ${r.attempts.length} times; counted: ${r.counted}`, r.attempts.map((a) => `${a.status}${a.category ? ` (${a.category})` : ''} in ${a.file}`));

  // Scope and coverage.
  let inventory;
  if (run?.scope.inventory !== undefined) {
    const invFile = path.resolve(dir, run.scope.inventory);
    try { inventory = loadInventory(invFile); } catch (e) { add('gap', 'scope', `the inventory ${run.scope.inventory} cannot be used: ${e.code ?? e.message}`); }
  } else if (run) {
    if (isText(run.scope.noInventory)) add('judgment', 'scope', `no inventory: ${run.scope.noInventory}; the totals count only what the scenarios declare`);
    else add('gap', 'scope', 'no inventory is on record, and no reason for running without one; the totals count only what the scenarios declare');
  }
  const declared = [...new Set(runs.flatMap((r) => r.results.run?.declaredCovers ?? []))];
  const cov = records.length || inventory ? coverage(records, inventory, declared) : null;
  const perOperation = (inventory?.items ?? []).filter((i) => i.kind === 'operation').map((i) => {
    const cases = judged.filter((s) => s.covers?.includes(i.id));
    // `declared`: a case of a table the run read covers the operation, whether or not that case ran.
    return { id: i.id, name: i.name, reached: !cov.operation.untested.includes(i.id), declared: declared.includes(i.id), cases: { judged: cases.filter((s) => s.status === 'passed' || s.status === 'failed').length, total: cases.length } };
  });
  if (cov?.byDeclaration?.length) add('judgment', 'scope', 'counted as reached because a scenario declares it, with no call named for it in the inventory', cov.byDeclaration);

  // Repeatable checks belong to the project's scenarios, not to one run.
  if (workspace) {
    const cases = [...new Set(runs.flatMap((r) => (r.results.receipt?.inputs ?? []).filter((i) => i.role === 'cases').map((i) => path.resolve(path.dirname(r.file), i.path))))];
    const inRun = cases.filter((f) => inside(dir, f)).map((f) => posix(path.relative(dir, f)));
    if (inRun.length) add('gap', 'repeatable checks', 'a case table lies in the run directory; checks to run again belong under scenarios/', inRun);
    else if (cases.length) add('verified', 'repeatable checks', `the case table(s) are kept outside the run directory, as required: ${cases.map((f) => posix(path.relative(workspace, f))).join(', ')}`);
    const ig = ignoreState(workspace);
    add(ig.ok ? 'verified' : 'gap', 'workspace', ig.detail);
  } else add('n-a', 'workspace', 'the run directory is outside a .stepwitness workspace; its ignore rules are not checked here');
  const secrets = scanSecrets(dir, files);
  if (secrets.hits.length) add('gap', 'credentials', 'text that looks like a credential is in the run directory', secrets.hits.slice(0, 20));
  else add('verified', 'credentials', `${secrets.scanned} text file(s) scanned, no credential pattern found; this covers the files, not what a session printed`);

  // Work the request called for that is not done, stated as such.
  const unfinished = [
    ...STATUSES.filter((s) => s !== 'passed' && s !== 'failed').flatMap((st) => judged.filter((s) => s.status === st).map((s) => `${s.id}: ${st}${s.reason ? ` -- ${s.reason}` : ''}`)),
    ...['operation', 'control'].flatMap((k) => (cov?.[k]?.untested ?? []).map((id) => `${k} ${id}: not reached`)),
    ...(run?.scope.exclusions ?? []).map((x) => `${x.what}: left out -- ${x.reason}`),
  ];
  const gaps = items.filter((i) => i.kind === 'gap');
  const completeness = gaps.length ? 'unverifiable' : unfinished.length ? 'verified-with-unfinished' : 'verified-complete';
  return { run, runs, records, judged, retried, cov, perOperation, items, gaps, unfinished, completeness, files, counts: countStatuses(records), hidden: hiddenTotals(records) };
}

function factsText(r) {
  const MEANS = {
    'verified-complete': 'every verdict has evidence behind it, and nothing the request called for is left undone',
    'verified-with-unfinished': 'what ran has evidence behind it; some of what the request called for is not done (see Unfinished)',
    unverifiable: 'at least one gap: something the request or the run calls for has no evidence behind it',
  };
  const c = r.counts, lines = [`Run ${r.run?.id ?? '(no run file)'}: ${r.completeness} -- ${MEANS[r.completeness]}`, ''];
  if (r.run) {
    lines.push(`- Request (${r.run.request.mode}; layers ${r.run.scope.layers.join(', ')}): ${r.run.request.text}`);
    lines.push(`- Targets: ${r.run.targets.map((t) => `${t.environment} via ${t.entry} (${t.shared ? 'shared' : 'not shared'})`).join('; ')}`);
  }
  lines.push(`- Results files: ${r.runs.map((x) => `${x.rel} [${x.results.receipt ? `${x.results.receipt.tool.name} ${x.results.receipt.tool.version ?? 'unversioned'}` : 'no receipt'}]`).join('; ') || 'none'}`);
  lines.push(`- Scenarios: selected ${c.selected}: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}`);
  for (const kind of ['operation', 'control']) if (r.cov?.[kind]) lines.push(`- Reached, ${kind}s: ${r.cov[kind].tested}/${r.cov[kind].total}${r.cov[kind].untested.length ? `; not reached: ${r.cov[kind].untested.join(', ')}` : ''}`);
  for (const o of r.perOperation) lines.push(`  - ${o.id}: ${o.reached ? 'reached' : 'not reached'}; cases judged ${o.cases.judged}/${o.cases.total}${o.cases.total ? '' : o.declared ? ' (a case covers it and did not run)' : ' (no case covers it)'}`);
  for (const h of r.hidden) lines.push(`- Hidden by compare rules: ${h.rule} ${h.path || '$'} -- ${h.count} difference(s) in ${h.scenarios} scenario(s)`);
  const part = (title, list) => { if (list.length) { lines.push('', title); for (const l of list) lines.push(`- ${l}`); } };
  const show = (i) => `${i.topic}: ${i.detail}${i.ids ? ` -- ${i.ids.slice(0, 8).join('; ')}${i.ids.length > 8 ? `; and ${i.ids.length - 8} more` : ''}` : ''}`;
  part('Gaps (no evidence behind something the request or the run calls for):', r.gaps.map(show));
  part('Unfinished (run first each case that you meant to run and that has not run; state the rest in the report, each with its reason):', r.unfinished);
  part('For the report to state (evidence exists; the meaning is yours):', r.items.filter((i) => i.kind === 'judgment').map(show));
  part('Checked against the evidence:', r.items.filter((i) => i.kind === 'verified').map(show));
  part('Not applicable:', r.items.filter((i) => i.kind === 'n-a').map(show));
  return lines.join('\n') + '\n';
}

const pin = (dir, files) => files.map((f) => ({ path: posix(path.relative(dir, f)), sha256: sha256File(f) })).sort((a, b) => a.path.localeCompare(b.path));

/**
 * Close a run. options: { run (the run directory), mode: 'preview' | 'final' | 'check', report?, request? (the caller's
 * copy: { id?, text?, layers? }), outside = false, log }.
 * preview writes delivery/summary.json and delivery/facts.md. final also needs the report, pins every file of the
 * directory and seals it. check writes nothing: it reconciles again and compares a sealed directory with what was pinned.
 * Returns { summary, exitCode }: 0 when nothing is a gap, 1 otherwise. Business failures do not change the exit code.
 */
export function closeRun({ run: input, mode = 'preview', report, request, outside = false, log = console.log }) {
  if (!['preview', 'final', 'check'].includes(mode)) throw new Error(`mode is preview, final or check, not ${mode}`);
  if (!isText(input) || !fs.existsSync(input) || !fs.statSync(input).isDirectory()) throw new Error(`run directory ${JSON.stringify(input)} does not exist`);
  const dir = fs.realpathSync(input);
  const outDir = path.join(dir, OUT_DIR);
  const summaryFile = path.join(outDir, 'summary.json');
  const prior = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : null;
  const sealed = prior?.mode === 'final';
  if (sealed && mode !== 'check') throw new Error('this run is delivered and sealed; check it with --check, and continue the work in a new run directory');
  let reportFile = null;
  if (mode === 'final') {
    if (report === undefined) throw new Error('--final needs --report: the report that is delivered');
    reportFile = path.resolve(report);
    if (!fs.existsSync(reportFile) || !fs.statSync(reportFile).isFile()) throw new Error(`report ${report} is not a file`);
    const real = fs.realpathSync(reportFile);
    if (inside(outDir, real)) throw new Error('the report cannot be a file this tool writes');
    if (!inside(dir, real)) throw new Error('the report is outside the run directory');
    if (!fs.readFileSync(real, 'utf8').trim()) throw new Error('the report is empty');
  }

  const r = reconcile({ dir, outDir, request, outside });
  if (mode === 'check') {
    if (!sealed) r.items.push({ kind: 'gap', topic: 'delivery', detail: 'this run has no formal delivery: close --final has not sealed it' });
    else {
      const now = new Map(pin(dir, r.files).map((f) => [f.path, f.sha256]));
      const then = new Map(prior.files.map((f) => [f.path, f.sha256]));
      const changed = [...then].filter(([p, h]) => now.get(p) !== h).map(([p]) => `${p}: ${now.has(p) ? 'changed' : 'gone'}`);
      const added = [...now.keys()].filter((p) => !then.has(p)).map((p) => `${p}: added`);
      if (changed.length || added.length) r.items.push({ kind: 'gap', topic: 'delivery', detail: 'the directory differs from what was delivered', ids: [...changed, ...added] });
      else r.items.push({ kind: 'verified', topic: 'delivery', detail: `delivered ${prior.generatedAt}; the report and every pinned file are unchanged` });
    }
    r.gaps = r.items.filter((i) => i.kind === 'gap');
    if (r.gaps.length) r.completeness = 'unverifiable';
  }
  const summary = {
    format: DELIVERY_FORMAT, mode, generatedAt: new Date().toISOString(), tool: toolIdentity('results close', fileURLToPath(import.meta.url)),
    run: r.run && { id: r.run.id, request: r.run.request, scope: r.run.scope, targets: r.run.targets },
    completeness: r.completeness,
    results: r.runs.map((x) => ({ path: x.rel, layers: x.layers, tool: x.tool, runId: x.results.receipt?.runId ?? null, target: x.results.run?.target ?? null, judgedAgain: x.rechecked, problems: x.problems })),
    counts: r.counts, coverage: r.cov, perOperation: r.perOperation, retried: r.retried, hidden: r.hidden,
    items: r.items, unfinished: r.unfinished,
  };
  const text = factsText(r);
  if (mode !== 'check') {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'facts.md'), text);
    if (mode === 'final') {
      summary.report = { path: posix(path.relative(dir, reportFile)), sha256: sha256File(reportFile) };
      summary.files = pin(dir, walk(dir, (f) => f === outDir));
    }
    fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1) + '\n');
  }
  for (const line of text.trimEnd().split('\n')) log(line);
  if (mode === 'final') log(`delivered: ${summary.report.path}; the run directory is sealed`);
  return { summary, exitCode: r.gaps.length ? 1 : 0 };
}
