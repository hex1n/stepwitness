// Close a run: reconcile what the request asked for with what the tools left in the run directory, and write the
// delivery summary and the facts a report quotes. Preview, final and check share one reconciliation.
import fs from 'node:fs';
import { asFound, assessed, caseEdited, comparableStatus, declaredCases, dependenciesOf, judgedAgain, scenarioComparison, scenarioCounts, scenarioStates } from './assessment.mjs';
import { assertionText, assertionsOf, missingNumbers, scenarioSummary, scenarioTable } from './scenario-view.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recheckCapture } from '../capture-check/core.mjs';
import { recheckResults } from '../interface-check/recheck.mjs';
import { checkPlanReceipt } from '../plan-check/pin.mjs';
import { writeFacts } from './boundary.mjs';
import { runSync } from './child.mjs';
import { FORMAT, KINDS, STATUSES, basisCounts, countStatuses, coverage, hiddenTotals, loadInventory, planGaps, scenariosOf } from './results.mjs';
import { caseHashes, checkReceipt, checkRunId, deliveredBy, onlyLinksAdded, scopePinOf, sha256File, toolIdentity, uiSession, withRunLock } from './receipt.mjs';
import { conclusionLines, conclusionOf, withConclusion } from './conclusion.mjs';
import { changeLine, compareExpectations, editedScenarios, expectationsOfRun, madeBy, readLine } from './expectation.mjs';

export const RUN_FORMAT = 'verify-run/1';
export const DELIVERY_FORMAT = 'verify-delivery/1';
/**
 * What a close holds a run to, counted up when it asks for something new. A sealed run is checked by what its own close
 * asked for. 2: a call to a shared target has its trace. 3: the conclusion of the report comes from the close.
 * 4: a creation that the system accepted has its record registered. 5: an attempt that broke off gives way to the one that
 * finished it, and a scenario that only lacks a link is counted apart.
 */
const STANDARD = 5;
export const RUN_FILE = 'run.json';
export const OUT_DIR = 'delivery';
const LAYERS = ['page', 'interface'];
const MODES = ['run', 'plan', 'harness'];
const INTENTS = ['repeat', 'remaining', 'fix'];
export const posix = (p) => p.split(path.sep).join('/');
const isText = (x) => typeof x === 'string' && x.trim() !== '';
/** Whether `child` is `parent` or lies under it. A path on another drive is outside. */
export const inside = (parent, child) => { const rel = path.relative(parent, child); return !rel.startsWith('..') && !path.isAbsolute(rel); };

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
  if (run.plan !== undefined) {
    if (!isText(run.plan?.receipt)) bad.push('plan.receipt is the path of the plan receipt, relative to the run directory');
    if (!Array.isArray(run.plan?.selected) || !run.plan.selected.length || run.plan.selected.some((id) => !isText(id))) bad.push('plan.selected lists the IDs selected before execution');
    for (const x of run.plan?.notRun ?? []) if (!isText(x?.id) || !isText(x?.reason)) bad.push('each of plan.notRun needs id and reason');
  }
  if (run.exploration !== undefined) {
    const e = run.exploration, at = (x) => isText(x) && Number.isFinite(Date.parse(x));
    if (!at(e?.startedAt) || !at(e?.endedAt) || Date.parse(e.endedAt) < Date.parse(e.startedAt)) bad.push('exploration.startedAt and exploration.endedAt are times, in that order');
    if (!(e?.timeboxMinutes > 0)) bad.push('exploration.timeboxMinutes is the timebox that was set, in minutes');
    if (!isText(e?.record)) bad.push('exploration.record is the path of the anomaly list, relative to the run directory');
    if (e?.endedEarly !== undefined && !isText(e.endedEarly)) bad.push('exploration.endedEarly gives the reason the exploration ended before its timebox');
  }
  if (!Array.isArray(run.targets) || !run.targets.length) bad.push('targets lists each environment and entry the run used');
  for (const t of Array.isArray(run.targets) ? run.targets : []) {
    if (!isText(t?.environment) || !isText(t?.entry) || typeof t.shared !== 'boolean') bad.push('each target needs environment, entry and shared (true or false)');
    if (t?.simulated !== undefined && (!Array.isArray(t.simulated) || t.simulated.some((x) => !isText(x)))) bad.push('targets[].simulated lists each dependency that a stand-in replaces; an empty list states that none is');
    if (t?.restricted !== undefined && typeof t.restricted !== 'boolean') bad.push('targets[].restricted is true for production and for any other target where each write needs the user\'s direction');
    if (t?.version !== undefined && !isText(t.version)) bad.push('targets[].version is the version that ran, as text');
    if (t?.build === undefined) continue;
    const b = t.build;
    if (!Array.isArray(b?.stores) || b.stores.some((s) => !isText(s?.name) || typeof s.shared !== 'boolean')) bad.push('build.stores lists each store the local process connects to, as name and shared (true or false)');
    for (const k of ['changed', 'loaded', 'reached']) if (b?.[k] !== undefined && !isText(b[k])) bad.push(`build.${k} is the path of the evidence, relative to the run directory`);
    if (b?.verifiesChange !== undefined && typeof b.verifiesChange !== 'boolean') bad.push('build.verifiesChange is true or false');
  }
  if (run.prior !== undefined) {
    const p = run.prior;
    if (!isText(p?.run)) bad.push('prior.run is the path of the delivered run directory, relative to this run directory');
    if (!INTENTS.includes(p?.intent)) bad.push(`prior.intent is one of ${INTENTS.join(', ')}`);
    for (const x of p?.decisions ?? []) if (!isText(x)) bad.push('each of prior.decisions is a sentence');
    for (const x of p?.obligations ?? []) if (!isText(x?.id) || !isText(x?.state)) bad.push('each of prior.obligations needs id and state');
    for (const x of p?.notJudged ?? []) if (!isText(x?.id) || !isText(x?.reason)) bad.push('each of prior.notJudged needs id and reason');
    if (p?.fix !== undefined && !(isText(p.fix?.loaded) && isText(p.fix?.reached))) bad.push('prior.fix names the evidence that the fix is loaded and that this run reached it, as paths relative to the run directory');
  }
  if (run.expectationChanges !== undefined) {
    if (!Array.isArray(run.expectationChanges)) bad.push('expectationChanges lists the expectations changed since the last delivered run, as [{ id, check, reason, approvedBy? }]');
    else for (const x of run.expectationChanges) {
      if (!isText(x?.id) || !isText(x?.check) || !isText(x?.reason)) bad.push('each of expectationChanges needs id, check and reason');
      else if (x.approvedBy !== undefined && !isText(x.approvedBy)) bad.push('expectationChanges approvedBy names where the user approved the change');
    }
  }
  for (const x of run.interruptions ?? []) {
    const at = (v) => isText(v) && Number.isFinite(Date.parse(v));
    if (!at(x?.stoppedAt) || !at(x?.resumedAt) || Date.parse(x.resumedAt) < Date.parse(x.stoppedAt) || !isText(x.reason)) bad.push('each of interruptions needs stoppedAt and resumedAt, in that order, and reason');
  }
  return bad;
}

export function loadRun(dir) {
  const file = path.join(dir, RUN_FILE);
  if (!fs.existsSync(file)) return { run: null, problems: [`${RUN_FILE} is missing: the request, its layers and the targets are not on record`] };
  let run;
  try { run = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { run: null, problems: [`${RUN_FILE} is not JSON: ${e.message}`] }; }
  const problems = runProblems(run).map((p) => `${RUN_FILE}: ${p}`);
  return { run: problems.length ? null : run, problems };
}

// ---------- evidence the run left ----------

export function walk(dir, skip, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (skip(f)) continue;
    if (e.isDirectory()) walk(f, skip, out); else if (e.isFile()) out.push(f);
  }
  return out;
}

/** Results files of the run: every `*results.json` in the shared format that is not a merge, each judged again where it can be. */
export function loadResults(dir, files, runId) {
  return files.filter((f) => /results\.json$/i.test(path.basename(f))).flatMap((file) => {
    let results;
    try { results = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
    if (results?.format !== FORMAT || results.run?.merged) return [];
    const layers = [...new Set((results.scenarios ?? []).map((s) => s.layer))];
    const tool = results.receipt?.tool?.name ?? null;
    // An interface-check file is judged again from its evidence, a capture-check file from its capture and rules;
    // a file of another tool is held to its receipt.
    const byInterface = tool === 'interface-check' || (!tool && layers.every((l) => l === 'interface'));
    const rechecked = byInterface || tool === 'capture-check';
    let problems = [], vacuous = [], entriesById;
    try {
      if (byInterface) ({ problems, vacuous } = recheckResults(file, { runId }));
      else if (tool === 'capture-check') ({ problems, vacuous, entriesById } = recheckCapture(file, { runId }));
      else problems = results.receipt ? checkReceipt(results, file, { runId }) : [{ code: 'no-receipt', detail: 'the file has no receipt' }];
    } catch (e) { problems = [{ code: 'recheck-failed', detail: e.message }]; }
    const rel = posix(path.relative(dir, file));
    const pinnedInventory = results.receipt?.inputs?.find((i) => i.role === 'inventory');
    const records = (results.scenarios ?? []).map((s) => ({
      ...s, pinnedInventory, file: rel, startedAt: results.run?.startedAt ?? '', source: sourceOf(results, s.id), evidenceFile: s.evidence && path.resolve(path.dirname(file), s.evidence),
      ...(entriesById?.has(s.id) && { entries: entriesById.get(s.id) }),
    }));
    const expectations = expectationsOfRun(dir, records);
    const table = results.receipt?.inputs?.find((i) => i.role === 'cases');
    const changed = table && problems.some((p) => p.path === table.path && p.code.startsWith('input-'));
    const currentCases = changed ? caseHashes(path.resolve(path.dirname(file), table.path)) ?? {} : null;
    const pinnedCases = table?.cases ?? (table && !changed ? caseHashes(path.resolve(path.dirname(file), table.path)) : null);
    let declared = [];
    if (table) try { declared = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), table.path), 'utf8')).cases.map((c) => ({ id: c.id, covers: c.covers ?? [] })); } catch { /* a table that is gone or unreadable holds no case; its input problem is on record */ }
    return [{ file, rel, results, layers, declared, tool, rechecked, problems, vacuous, records, expectations, currentCases, pinnedCases, pinnedInventory, ...(table && { table: path.resolve(path.dirname(file), table.path) }) }];
  });
}

/**
 * What an attempt of a case ran from: the target, the adapter file, the script or the text of the case, and each other file
 * that it read but the inventory, as its receipt pins them. null when the receipt leaves one of these out: then nothing shows that two attempts ran the same case.
 */
function sourceOf(results, id) {
  const inputs = results.receipt?.inputs ?? [], has = (role) => inputs.some((i) => i.role === role);
  return has('adapters') && (has('script') || has('cases'))
    ? JSON.stringify([results.run?.target, ...inputs.filter((i) => i.role !== 'inventory').map((i) => `${i.role} ${i.cases?.[id] ?? i.sha256}`).sort()]) : null;
}

/** Results files whose inventory only got links between scenarios and checks since then, without the problem of that change. */
export const withoutLinkProblems = (results, scopePin) => results.map((r) => {
  const links = onlyLinksAdded(scopePin, r.pinnedInventory) ? r.problems.filter((p) => p.code === 'input-changed' && p.path === r.pinnedInventory.path) : [];
  return links.length ? { ...r, linksAdded: true, problems: r.problems.filter((p) => !links.includes(p)) } : r;
});

/** The counted records of a run directory, read without judging anything again: for runs that are only compared with. */
function recordsOf(dir, files, rule) {
  const all = files.filter((f) => /results\.json$/i.test(path.basename(f))).flatMap((file) => {
    let results;
    try { results = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
    if (results?.format !== FORMAT || results.run?.merged) return [];
    return (results.scenarios ?? []).map((s) => ({ ...s, file: posix(path.relative(dir, file)), startedAt: results.run?.startedAt ?? '', source: sourceOf(results, s.id), evidenceFile: s.evidence && path.resolve(path.dirname(file), s.evidence) }));
  });
  return attemptsOf(all, rule).records.filter((s) => !s.coverageOnly);
}

/** What differs in a delivered run directory from the files its final close pinned: empty when it is as delivered. */
function deliveredDiffers(priorDir, then) {
  const priorFiles = walk(priorDir, (f) => f === path.join(priorDir, OUT_DIR)), now = new Map(pin(priorDir, priorFiles).map((f) => [f.path, f.sha256]));
  const was = new Map((then.files ?? []).map((f) => [f.path, f.sha256]));
  return { priorFiles, differs: [...[...was].filter(([f, h]) => now.get(f) !== h).map(([f]) => `${f}: ${now.has(f) ? 'changed' : 'gone'}`), ...[...now.keys()].filter((f) => !was.has(f)).map((f) => `${f}: added`)] };
}

/** What a delivered run left open on the systems: attempts with no known outcome, accepted creations with no record, records left or kept. */
export function openObligations(dir) {
  const w = writeFacts(dir, [], { registers: (finalOf(dir)?.standard ?? 1) >= 4 }).summary;
  return [...new Set([...(w?.unknown ?? []), ...(w?.unregistered ?? []), ...(w?.left ?? []), ...(w?.kept ?? [])])];
}

const finalOf = (d) => { try { const x = JSON.parse(fs.readFileSync(path.join(d, OUT_DIR, 'summary.json'), 'utf8')); return x?.mode === 'final' ? x : null; } catch { return null; } };

export function intactDelivery(dir) {
  const summary = finalOf(dir);
  return !!summary && !deliveredDiffers(dir, summary).differs.length;
}

/**
 * The delivered run to compare this run's expectations with: prior.run when the run file names one, otherwise the
 * newest delivered run beside this directory, delivered before `before`, that judged a scenario this run judged.
 * A delivered run that differs from what it pinned is not used. Returns { dir, id, generatedAt } or { missing } or null.
 */
function expectationBaseline(dir, run, ids, before, skipped) {
  if (run?.prior) {
    const d = path.resolve(dir, run.prior.run), then = finalOf(d);
    if (fold(d) === fold(dir)) return null;
    if (!then) return { missing: deliveredBy(d) === 'earlier' ? `prior.run ${run.prior.run} was delivered by an earlier version, which pinned only its report: its expectations are not on record to compare` : null };
    if (deliveredDiffers(d, then).differs.length) return { missing: `prior.run ${run.prior.run} differs from what was delivered, so its expectations are not used to compare` };
    return { dir: d, id: then.run?.id ?? run.prior.run, generatedAt: then.generatedAt };
  }
  const parent = path.dirname(dir);
  let names = [];
  try { names = fs.readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(parent, e.name)); } catch { return null; }
  const delivered = names.filter((d) => fold(d) !== fold(dir)).map((d) => ({ d, then: finalOf(d) }))
    .filter((x) => x.then && isText(x.then.generatedAt) && (!before || x.then.generatedAt < before))
    .sort((a, b) => b.then.generatedAt.localeCompare(a.then.generatedAt));
  for (const { d, then } of delivered) {
    const { priorFiles, differs } = deliveredDiffers(d, then);
    if (!recordsOf(d, priorFiles).some((s) => ids.has(s.id))) continue;
    if (differs.length) { skipped.push(`${posix(path.relative(parent, d))}: differs from what was delivered`); continue; }
    return { dir: d, id: then.run?.id ?? path.basename(d), generatedAt: then.generatedAt, files: priorFiles };
  }
  return null;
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

const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
// In the C locale, because placeOf and ignoreState read what Git says.
const git = (cwd, ...args) => runSync('git', ['-C', cwd, ...args], { env: { ...process.env, LC_ALL: 'C' } });
/** What a failed Git command said: its first line, or why it did not start. */
const gitSaid = (r) => (r.error ? r.error.message : (r.stderr ?? '').trim().split(/\r?\n/)[0]) || `exit code ${r.status}`;

/** Whether `dir` or a directory above it holds a `.git` entry. */
function underGit(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/**
 * Where the workspace lies: null outside a Git work tree, { failed } with what Git said when it could not tell, else
 * { top, nested } with `nested` the workspace's path from the top when it is not `.stepwitness` at the top.
 * Only Git's own statement that no repository is there means "outside". A link to a missing repository says "not a git
 * repository: <path>", or in later versions "gitfile does not point to a valid repository", and that is a failure.
 */
function placeOf(workspace) {
  const dir = path.dirname(workspace);
  const r = git(dir, 'rev-parse', '--show-toplevel');
  if (r.status !== 0 || !r.stdout.trim()) {
    const outside = r.error ? !underGit(dir) : /not a git repository \(or any|must be run in a work tree/.test(r.stderr ?? '');
    return outside ? null : { failed: gitSaid(r) };
  }
  let top = path.resolve(r.stdout.trim());
  try { top = fs.realpathSync(top); } catch { /* keep the path Git gave */ }
  const rel = posix(path.relative(top, workspace));
  return { top, nested: fold(rel) === '.stepwitness' ? null : rel };
}

function ignoreState(workspace, place) {
  const file = path.join(workspace, '.gitignore');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()) : null;
  if (!lines?.includes('*')) return { ok: false, detail: '.stepwitness/.gitignore is missing or does not hold the line *' };
  if (!place) return { ok: true, detail: '.stepwitness/.gitignore holds *; the workspace is not in a Git work tree' };
  if (place.failed) return { ok: false, detail: `Git failed, so neither the place of the workspace nor what Git would add is checked: ${place.failed}` };
  // `git add --dry-run` gives the same answer and needs to write the index lock, which a sandbox refuses.
  const add = git(path.dirname(workspace), '--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--', '.stepwitness');
  if (add.status !== 0) return { ok: false, detail: `Git failed, so what it would add from the workspace is not checked: ${gitSaid(add)}` };
  const would = add.stdout.split('\0').filter(Boolean);
  if (would.length) return { ok: false, detail: `git add -A -- .stepwitness would add ${would.length} path(s)` };
  return { ok: true, detail: '.stepwitness/.gitignore holds *, and Git would add nothing from the workspace' };
}

/** Paths outside the workspace that Git neither tracks nor ignores and that were created since `since` (ms); null when Git failed. Git lists an untracked directory as one path. */
function strays(top, workspace, since) {
  // Without optional locks, so that the status does not rewrite the project's index.
  const r = git(top, '--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=normal');
  if (r.status !== 0) return null;
  return r.stdout.split('\0').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3)).filter((rel) => {
    const abs = path.resolve(top, rel);
    if (inside(workspace, abs) || inside(abs, workspace)) return false;
    try { return fs.statSync(abs).birthtimeMs >= since; } catch { return false; }
  });
}

// ---------- repeatable checks ----------

const CODE = /\.(?:[cm]?[jt]s|py|sh|ps1|rb)$/i;
/** A run directory's name starts with its time; code can also hold the time as digits only, as in a run marker. */
const STAMP = /^(\d{8})-(\d{4})/;

/**
 * Lines of scenario code that hold the ID or the time of a run of this workspace, as `path:line` from scenarios/.
 * Such code runs once: another run cannot pass its own ID. Comments may name a run. `files` are what this run used
 * under scenarios/; the code of their features is read.
 */
function boundToRun(workspace, runId, files) {
  const base = path.join(workspace, 'scenarios'), runsDir = path.join(workspace, 'runs');
  const features = [...new Set(files.filter((f) => inside(base, f)).map((f) => path.relative(base, f).split(path.sep)[0]))].map((n) => path.join(base, n)).filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
  if (!features.length) return [];
  const dirs = (d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const names = new Set([...(fs.existsSync(runsDir) ? dirs(runsDir).flatMap((f) => dirs(path.join(runsDir, f))) : []), ...(runId ? [runId.split('/').at(-1)] : [])]);
  const marks = [...names].flatMap((n) => { const m = STAMP.exec(n); return m ? [m[0], m[1] + m[2]] : []; });
  if (runId) marks.push(runId);
  const code = features.flatMap((d) => walk(d, (f) => path.basename(f) === 'node_modules')).filter((f) => CODE.test(f) && fs.statSync(f).size <= SCAN_MAX);
  return code.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((line, i) => {
    const text = /^\s*\/?\*/.test(line) ? '' : line.replace(/(^|\s)(\/\/|#).*$/, '');
    return marks.some((m) => text.includes(m)) ? [`${posix(path.relative(base, f))}:${i + 1}`] : [];
  })).sort();
}

// ---------- harness recipes ----------

const HARNESS_FILE = path.join('harness', 'HARNESS.md');
const VERIFIED = /\bverified\s+\d{4}-\d{2}-\d{2}\b/;

/** The entries that answered a call in this run: one per target and adapter of each results file. A file of an earlier tool version names no adapter. */
/** The (target, adapter) pairs that answered in a results file; a call that names its own target counts there. */
function entriesOf(results) {
  // A record that only counts coverage is no call of an entry.
  const reached = (results.scenarios ?? []).filter((s) => s.triggered && !s.coverageOnly);
  if (!reached.length) return [];
  const target = results.run?.target ?? null;
  const pairs = reached.flatMap((s) => (s.called ?? []).map((c) => [c.target ?? target, c.adapter]));
  return [...new Map((pairs.length ? pairs : [[target, null]]).map((p) => [JSON.stringify(p), p])).values()];
}

function usedEntries(runs) {
  const byKey = new Map();
  for (const r of runs) {
    for (const [target, adapter] of entriesOf(r.results)) {
      const key = JSON.stringify([target, adapter]);
      const e = byKey.get(key) ?? { target, adapter, files: [] };
      e.files.push(r.rel);
      byKey.set(key, e);
    }
  }
  return [...byKey.values()];
}

/** Preserve each declaration, including two sessions with the same name but different dependencies. */
function standInsOf(runs, run) {
  const by = new Map();
  for (const { records, results } of runs) {
    for (const s of records) {
      if (!s.triggered || s.coverageOnly) continue;
      for (const d of dependenciesOf(s, results.run ?? {}, run)) {
        if (!d.entry) continue;
        by.set(JSON.stringify([d.entry, d.target, d.simulated, d.stated]), d);
      }
    }
  }
  return [...by.values()];
}

/** A cited path as a file path: without its anchor, and decoded where it is a valid link. */
const plain = (c) => { const p = c.split('#')[0]; try { return decodeURI(p); } catch { return p; } };

/** The results file a cited record belongs to: the record itself, or the results file of the output directory that holds it. */
function resultsOfRecord(file, stop) {
  const read = (f) => { try { const x = JSON.parse(fs.readFileSync(f, 'utf8')); return x?.format === FORMAT && !x.run?.merged ? x : null; } catch { return null; } };
  if (/results\.json$/i.test(path.basename(file))) return read(file);
  for (let d = path.dirname(file); inside(stop, d) && d !== stop; d = path.dirname(d)) {
    const own = fs.readdirSync(d).filter((n) => /results\.json$/i.test(n)).map((n) => read(path.join(d, n))).filter(Boolean);
    if (own.length) return own[0];
  }
  return null;
}

/**
 * The claims of a harness file that a record of a run backs: each line that holds `verified YYYY-MM-DD` and cites a file
 * under runs/ that exists. A claim proves the entries that answered in the results file its record belongs to.
 * Returns { proven: [{ target, adapter | null, line }], dead: [numbers of the lines that cite no existing file] }.
 */
function harnessClaims(file, workspace) {
  const proven = [], dead = [];
  const runsDir = path.join(workspace, 'runs');
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((text, i) => {
    if (!VERIFIED.test(text)) return;
    const cited = [...text.matchAll(/\]\(([^)\s]+)\)|`([^`\s]+)`/g)].map((m) => m[1] ?? m[2]).filter((c) => /(^|[\\/])runs[\\/]/.test(c));
    if (!cited.length) return;
    const found = cited.flatMap((c) => [path.dirname(file), workspace, path.dirname(workspace)].map((base) => path.resolve(base, plain(c)))).filter((f) => inside(runsDir, f) && fs.existsSync(f) && fs.statSync(f).isFile());
    if (!found.length) { dead.push(i + 1); return; }
    for (const f of new Set(found)) {
      const results = resultsOfRecord(f, runsDir);
      if (!results) continue;
      for (const [target, adapter] of entriesOf(results)) proven.push({ target, adapter, line: i + 1 });
    }
  });
  return { proven, dead };
}

/**
 * The attempt that finished what `s` broke off, or undefined. `s` reached the system and stopped before a verdict, with no
 * check failed. The later one judged the same case from the same source. It made each call that `s` had made, as often and with
 * the same input, and each check that `s` had judged expected the same there.
 */
function finishedBy(s, ordered) {
  if (!s.triggered || s.status !== 'blocked' || !s.source || s.checks?.some((c) => c.status === 'failed')) return undefined;
  const stepsOf = (x) => {
    // Evidence that cannot be read shows no steps. The evidence check reports it.
    let kept;
    try { kept = JSON.parse(fs.readFileSync(x.evidenceFile, 'utf8')); } catch { return null; }
    if (![kept?.calls, kept?.checks].every((l) => Array.isArray(l) && l.every((v) => v && typeof v === 'object'))) return null;
    return [...(x.called ?? []).map((c) => ['called', c.target, c.adapter, c.operation, c.simulated]),
      ...kept.calls.map((c) => ['sent', c.target, c.adapter, c.operation, c.input]),
      ...kept.checks.map((c) => ['check', c.name, c.kind, c.source, c.basis, c.expected, c.compare])].map((v) => JSON.stringify(v));
  };
  const steps = stepsOf(s);
  if (!steps) return undefined;
  const repeats = (x) => {
    const left = stepsOf(x) ?? [];
    return steps.every((v) => { const i = left.indexOf(v); if (i >= 0) left.splice(i, 1); return i >= 0; });
  };
  return ordered.slice(ordered.indexOf(s) + 1).find((x) => x.id === s.id && x.layer === s.layer && x.source === s.source && x.file !== s.file
    && x.triggered && ['passed', 'failed'].includes(x.status) && repeats(x));
}

/**
 * One record per scenario ID out of all the attempts the results files hold: the first attempt that reached the
 * system, or the first attempt when none did. A later attempt is a diagnosis: it is listed and never replaces a verdict.
 * An attempt that broke off gave no verdict, so the one that finished it is counted, and both are listed.
 * The same ID twice in one file is no retry; it is reported. `resumed: false` counts as a delivery before standard 5 did,
 * where an attempt that broke off was counted too.
 */
export function attemptsOf(all, { resumed = true } = {}) {
  const byId = new Map(), repeated = new Set(), reached = new Map(), seen = new Set();
  const ordered = [...all].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const finished = new Map(!resumed ? [] : ordered.flatMap((s) => { const x = finishedBy(s, ordered); return x ? [[s, x]] : []; }));
  for (const s of all) if (s.triggered && !finished.has(s)) {
    if (!reached.has(s.id)) reached.set(s.id, new Set());
    reached.get(s.id).add(s.pathKey);
  }
  for (const s of ordered) {
    const pair = JSON.stringify([s.file, s.id]);
    if (seen.has(pair)) repeated.add(`${s.id} in ${s.file}`);
    seen.add(pair);
    const key = reached.get(s.id)?.size > 1 ? (finished.get(s) ?? s).pathKey : s.id;
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(s);
  }
  const records = [], retried = [];
  for (const list of byId.values()) {
    const { id } = list[0];
    const counted = list.find((s) => s.triggered && !finished.has(s)) ?? list[0], brokeOff = list.filter((s) => finished.has(s)).length;
    records.push(counted);
    if (list.length > 1) retried.push({ id, counted: counted.file, ...(brokeOff && { brokeOff }), attempts: list.map((s) => ({ file: s.file, status: s.status, ...(s.category && { category: s.category }), triggered: !!s.triggered })) });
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
function reconcile({ dir, outDir, request, outside, sealedAt = null, standard = STANDARD }) {
  const items = [];
  const add = (kind, topic, detail, ids) => items.push({ kind, topic, detail, ...(ids?.length && { ids }) });
  const { run, problems: runBad } = loadRun(dir);
  for (const p of runBad) add('gap', 'request', p);
  const workspace = workspaceOf(dir);
  const place = workspace ? placeOf(workspace) : null;
  if (run && !outside) {
    const tail = path.join('.stepwitness', 'runs', ...run.id.split('/'));
    if (!fold(dir).endsWith(fold(path.sep + tail))) add('gap', 'request', `the directory is not .stepwitness/runs/${run.id} of a workspace; pass --outside only for a path the user named`);
  }
  if (outside) add('judgment', 'workspace', `closed with --outside${place?.nested ? `; the run lies in ${place.nested}, which is not .stepwitness at the root of the repository` : ''}: the report quotes where the user named this path`);
  else if (place?.nested) add('gap', 'workspace', `the workspace is ${place.nested}; it belongs at the root of the repository as .stepwitness, where the next session looks for the harness and the scenarios`);

  const files = walk(dir, (f) => f === outDir);
  const inventoryFile = run?.scope.inventory !== undefined ? path.resolve(dir, run.scope.inventory) : null;
  // Read once for all that follows. A file that cannot be used is reported with the scope below.
  let inventory, scopePin, inventoryFault = null;
  if (inventoryFile) try { inventory = loadInventory(inventoryFile); scopePin = scopePinOf(inventoryFile); } catch (e) { inventoryFault = e; }
  const runs = withoutLinkProblems(loadResults(dir, files, run?.id), scopePin);
  const rule = { resumed: standard >= 5 };
  const { records, retried, repeated } = attemptsOf(runs.flatMap((r) => assessed(r, run)), rule);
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
  else if (judged.length && judged.every((s) => s.status === 'skipped' || (s.category === 'authorization' && !s.triggered))) add('gap', 'verdicts', 'every selected scenario was skipped or held back before it was sent; the run verified nothing');

  // What stands behind the verdicts.
  for (const r of runs) {
    if (r.linksAdded) add('judgment', 'evidence', `${r.rel}: the inventory got links between scenarios and checks after this ran, and nothing else in it changed: the evidence stands, and each link was chosen with the results in view`);
    // A delivered run read files kept outside its directory, such as the case table. Later work may change them; what the
    // run judged stays in its pinned evidence, so a later change there is stated, not a gap of the delivered run.
    if (sealedAt) {
      const later = r.problems.filter((p) => (p.code === 'input-changed' || p.code === 'input-missing') && !inside(dir, path.resolve(path.dirname(r.file), p.path)));
      if (later.length) {
        add('judgment', 'evidence', `${r.rel}: an input kept outside the run directory changed or went away after the delivery; the verdicts stand on the pinned evidence`, later.map((p) => `${p.code} ${p.path}`));
        r.problems = r.problems.filter((p) => !later.includes(p));
      }
    }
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
  if (inventoryFault) add('gap', 'scope', `the inventory ${run.scope.inventory} cannot be used: ${inventoryFault.code ?? inventoryFault.message}`);
  else if (run && !inventoryFile) {
    if (isText(run.scope.noInventory)) add('judgment', 'scope', `no inventory: ${run.scope.noInventory}; the totals count only what the scenarios declare`);
    else add('gap', 'scope', 'no inventory is on record, and no reason for running without one; the totals count only what the scenarios declare');
  }
  if (inventory && !scenariosOf(inventory).length) add('judgment', 'scope', 'the inventory holds no scenario: the counts show which operations and controls were reached, not that the feature is covered');
  const declared = [...new Set(runs.flatMap((r) => r.results.run?.declaredCovers ?? []))];
  const cov = records.length || inventory ? coverage(records, inventory, declared) : null;
  const perOperation = (inventory?.items ?? []).filter((i) => i.kind === 'operation').map((i) => {
    const cases = judged.filter((s) => s.covers?.includes(i.id));
    // `declared`: a case of a table the run read covers the operation, whether or not that case ran.
    const layers = Object.entries(cov.byLayer ?? {}).filter(([, t]) => t.operation && !t.operation.untested.includes(i.id)).map(([l]) => l);
    return { id: i.id, name: i.name, reached: !cov.operation.untested.includes(i.id), layers, declared: declared.includes(i.id), cases: { judged: cases.filter((s) => s.status === 'passed' || s.status === 'failed').length, total: cases.length } };
  });
  if (cov?.byDeclaration?.length) add('judgment', 'scope', 'counted as reached because a scenario declares it, with no call named for it in the inventory', cov.byDeclaration);

  // Every results file that read an inventory read the same one: a count against 46 items and a merge against 62 do not add up.
  const versions = new Map();
  for (const r of runs) {
    const pin = (r.results.receipt?.inputs ?? []).find((i) => i.role === 'inventory');
    const version = onlyLinksAdded(scopePin, pin) ? scopePin.sha256 : pin?.sha256;
    if (pin) versions.set(version, [...(versions.get(version) ?? []), `${r.rel}${r.results.run?.inventoryItems !== undefined ? ` (${r.results.run.inventoryItems} items)` : ''}`]);
  }
  if (versions.size > 1) add('gap', 'scope', 'the results files read different versions of the inventory; judge and count against the final one', [...versions.values()].map((v) => v.join(', ')));

  // The page layer: controls counted from the records of actions, verdicts from the capture, and an exploration on record.
  const control = { operated: new Set(), listedOnly: new Set(), rejected: new Map(), skipped: new Map() };
  for (const r of runs) {
    const c = r.results.run?.controls;
    if (!c) continue;
    for (const id of c.operated ?? []) control.operated.add(id);
    for (const id of c.listedOnly ?? []) control.listedOnly.add(id);
    for (const x of c.rejected ?? []) control.rejected.set(x.id, x.why);
    for (const x of c.skipped ?? []) control.skipped.set(x.id, x.reason);
  }
  if (run?.scope.layers.includes('page') && !(run.scope.exclusions ?? []).some((x) => x.what === 'layer:page')) {
    const controls = (inventory?.items ?? []).filter((i) => i.kind === 'control');
    if (inventory && !controls.length) add('gap', 'page', 'the inventory holds no control: the page layer has no denominator');
    const listed = [...control.listedOnly].filter((id) => !control.operated.has(id));
    if (listed.length) add('gap', 'page', 'named as operated in a list, with no record of an action; a control counts by an action record with evidence', listed);
    // An action that does not count leaves the control not operated; with a reason on record it is stated work, like any control left alone.
    const refused = [...control.rejected].filter(([id]) => !control.operated.has(id) && !control.skipped.has(id)).map(([id, why]) => `${id}: ${why}`);
    if (refused.length) add('gap', 'page', 'an action record that does not count, and no reason on record for leaving the control so', refused);
    const silent = controls.filter((i) => cov?.control?.untested.includes(i.id) && !control.skipped.has(i.id) && !control.listedOnly.has(i.id) && !control.rejected.has(i.id)).map((i) => i.id);
    if (silent.length) add('gap', 'page', 'not operated, with no reason on record', silent);
    if (controls.length && !listed.length && !refused.length && !silent.length) add('verified', 'page', `${controls.length} control(s): ${controls.length - cov.control.untested.length} operated by an action record with evidence, ${cov.control.untested.length} left alone with a reason`);
    const captured = runs.filter((r) => r.tool === 'capture-check' || r.results.run?.tool === 'capture-check');
    if (captured.length) {
      const q = captured.reduce((n, r) => ({ reached: n.reached + (r.results.run?.requests?.target.reached ?? 0), gated: n.gated + (r.results.run?.requests?.target.gated ?? 0), injected: n.injected + (r.results.run?.requests?.target.injected ?? 0), reference: n.reference + (r.results.run?.requests?.reference.total ?? 0) }), { reached: 0, gated: 0, injected: 0, reference: 0 });
      add(q.gated ? 'judgment' : 'verified', 'page', `requests of the target: ${q.reached} reached the backend, ${q.gated} stopped by the write gate (they show what the page sends, not what the backend does)${q.injected ? `, ${q.injected} failed on purpose by the session` : ''}; ${q.reference} of a reference`);
    } else if (judged.some((x) => x.layer === 'page')) add('judgment', 'page', 'the page layer has no capture-check results: the report says what its verdicts rest on');
    const e = run.exploration;
    if (!e) add('judgment', 'page', 'the run records no exploration: the report says why the page was not explored');
    else {
      const minutes = Math.round((Date.parse(e.endedAt) - Date.parse(e.startedAt)) / 60000);
      if (!fs.existsSync(path.resolve(dir, e.record))) add('gap', 'page', `the anomaly list ${e.record} of the exploration does not exist`);
      const left = cov?.control?.untested.length ?? 0;
      if (minutes < 0.75 * e.timeboxMinutes && left && !isText(e.endedEarly)) add('gap', 'page', `the exploration ended after ${minutes} of ${e.timeboxMinutes} minutes with ${left} control(s) not operated, and no reason for the early end is on record`);
      else add('verified', 'page', `exploration: ${minutes} of ${e.timeboxMinutes} minutes${isText(e.endedEarly) ? `; ended early: ${e.endedEarly}` : ''}; anomaly list ${e.record}`);
    }
  }

  // Repeatable checks belong to the project's scenarios, not to one run.
  if (workspace) {
    const cases = [...new Set(runs.flatMap((r) => (r.results.receipt?.inputs ?? []).filter((i) => i.role === 'cases').map((i) => path.resolve(path.dirname(r.file), i.path))))];
    const inRun = cases.filter((f) => inside(dir, f)).map((f) => posix(path.relative(dir, f)));
    if (inRun.length) add('gap', 'repeatable checks', 'a case table lies in the run directory; checks to run again belong under scenarios/', inRun);
    else if (cases.length) add('verified', 'repeatable checks', `the case table(s) are kept outside the run directory, as required: ${cases.map((f) => posix(path.relative(workspace, f))).join(', ')}`);
    // The scenarios go on changing after a delivery, so a sealed run is not judged by them.
    const used = runs.flatMap((r) => (r.results.receipt?.inputs ?? []).map((i) => path.resolve(path.dirname(r.file), i.path)));
    if (run?.scope.inventory !== undefined) used.push(path.resolve(dir, run.scope.inventory));
    const bound = sealedAt ? [] : boundToRun(workspace, run?.id, used);
    if (bound.length) add('gap', 'repeatable checks', 'scenario code holds the ID or the time of a run, so another run cannot use it; pass the target, the sample and the run marker as arguments', bound);
    const ig = ignoreState(workspace, place);
    add(ig.ok ? 'verified' : 'gap', 'workspace', ig.detail);
    // The run starts when its directory is made.
    const began = fs.statSync(dir).birthtimeMs;
    const stray = place?.top && began > 0 ? strays(place.top, workspace, began) : [];
    if (!stray) add('gap', 'workspace', 'Git failed, so what was created beside the workspace is not checked');
    else if (stray.length) add('judgment', 'workspace', 'created in the repository since the run directory was made, outside the workspace, and not ignored by Git; the report states which of them the run made', stray);
  } else add('n-a', 'workspace', 'the run directory is outside a .stepwitness workspace; its ignore rules are not checked here');

  // Each target the run file names has results behind it, and each results file ran on a target the run file names.
  const named = (run?.targets ?? []).map((t) => t.environment);
  const ranOn = [...new Set(runs.flatMap((r) => [r.results.run?.target, ...entriesOf(r.results).map(([t]) => t)]).filter(isText))];
  if (run && ranOn.length) {
    for (const t of run.targets.filter((t) => !ranOn.includes(t.environment))) add('judgment', 'targets', `run.json names ${t.environment} via ${t.entry}; no results file ran on it: the report states what was done there and on what evidence`);
    const unnamed = ranOn.filter((t) => !named.includes(t));
    if (unnamed.length) add('gap', 'targets', 'a results file ran on a target that run.json does not name; give the runner the environment of the target as --target', unnamed);
  }

  // A pass through a stand-in is no pass of the real path: the report tells them apart by entry.
  const standIns = standInsOf(runs, run), replaced = standIns.filter((e) => e.simulated?.length), silent = standIns.filter((e) => !e.stated);
  if (replaced.length) add('judgment', 'stand-ins', 'answered through a stand-in, so these passes do not show the real path; the report counts them apart', replaced.map((e) => `${e.entry}: ${e.simulated.join(', ')}${e.target ? ` on ${e.target}` : ''}`));
  if (silent.length) add('judgment', 'stand-ins', 'the entry does not state whether a stand-in takes part, such as a login that the caller makes up; state "simulated" in its configuration', silent.map((e) => e.entry));

  // Each entry that answered a call has a recipe in the project's harness that a record backs.
  const used = usedEntries(runs);
  if (workspace && used.length) {
    const file = path.join(workspace, HARNESS_FILE);
    const claims = fs.existsSync(file) ? harnessClaims(file, workspace) : null;
    const label = (e) => `${e.target ?? 'a target the results do not name'}${e.adapter ? ` via adapter ${e.adapter}` : ''}`;
    const support = (e) => `${label(e)}: ${e.files.join(', ')} can support it`;
    if (!claims) add('gap', 'harness', `${posix(HARNESS_FILE)} is missing; the run used ${used.length} entr${used.length === 1 ? 'y' : 'ies'} that the next session has no recipe for`, used.map(support));
    else {
      const backs = (e) => claims.proven.find((c) => c.target === e.target && (c.adapter === e.adapter || c.adapter === null || e.adapter === null));
      const lacking = used.filter((e) => !backs(e));
      for (const e of used.filter(backs)) add('verified', 'harness', `${label(e)}: ${posix(HARNESS_FILE)} line ${backs(e).line} cites a record in which it answered`);
      if (lacking.length) add('gap', 'harness', `an entry answered in this run, and no line of ${posix(HARNESS_FILE)} that holds verified YYYY-MM-DD cites a results or evidence file in which it answered${claims.dead.length ? `; line(s) ${claims.dead.join(', ')} cite no file of a run that exists` : ''} (the skill's HARNESS.md, "A new entry during a run", gives the line)`, lacking.map(support));
    }
  }
  const secrets = scanSecrets(dir, files);
  if (secrets.hits.length) add('gap', 'credentials', 'text that looks like a credential is in the run directory', secrets.hits.slice(0, 20));
  else add('verified', 'credentials', `${secrets.scanned} text file(s) scanned, no credential pattern found; this covers the files, not what a session printed`);

  // A run that executes a plan: the plan is the version that was pinned and checked, and every selected ID is
  // accounted for once, by a record or by a stated reason for not running it.
  let planFacts = null;
  if (run?.plan) {
    const p = planState(path.resolve(dir, run.plan.receipt));
    for (const i of p.items) items.push(i);
    const known = new Map(p.ids.map((i) => [i.id, i]));
    const selected = [...new Set(run.plan.selected)];
    const byRecord = new Map(judged.map((s) => [s.id, s]));
    const stated = new Map((run.plan.notRun ?? []).map((x) => [x.id, x.reason]));
    const unknown = selected.filter((id) => !known.has(id));
    if (unknown.length && p.receipt) add('gap', 'plan', 'selected, and not an ID of the plan', unknown);
    const lost = selected.filter((id) => !byRecord.has(id) && !stated.has(id));
    if (lost.length) add('gap', 'plan', 'selected, with no record and no stated reason for not running', lost);
    const twice = selected.filter((id) => byRecord.has(id) && stated.has(id));
    if (twice.length) add('gap', 'plan', 'counted twice: a record exists, and plan.notRun also gives a reason for not running', twice);
    const stray = [...stated.keys()].filter((id) => !selected.includes(id));
    if (stray.length) add('gap', 'plan', 'plan.notRun names an ID that is not selected', stray);
    const ranHeld = [...byRecord.values()].filter((s) => s.triggered && known.get(s.id)?.held.length).map((s) => `${s.id} (${known.get(s.id).held.join(', ')})`);
    if (ranHeld.length) add('gap', 'plan', 'ran although the plan holds it', ranHeld);
    const withRecord = selected.filter((id) => byRecord.has(id) && !stated.has(id)).length, withReason = selected.filter((id) => stated.has(id) && !byRecord.has(id)).length;
    if (!unknown.length && !lost.length && !twice.length) add('verified', 'plan', `${selected.length} selected ID(s): ${withRecord} with a record, ${withReason} with a stated reason for not running`);
    planFacts = { receipt: run.plan.receipt, kind: p.receipt?.kind ?? null, sha256: p.receipt?.plan.sha256 ?? null, ids: p.ids.length, selected: selected.length, withRecord, withReason, notRun: run.plan.notRun ?? [] };
  }

  // A run after a delivered report: the earlier run is delivered and unchanged, what it left open is carried, and an
  // earlier verdict changes only by a record of this run.
  const states = scenarioStates(inventory?.items ?? [], judged, scopePin, declaredCases(runs, { asRun: true }));
  const asDelivered = (list) => { if (standard < 5) for (const s of list) if (s.state === 'unlinked') s.state = 'open'; return list; };
  asDelivered([...states.values()]);
  const priorUnfinished = [];
  let priorFacts = null;
  if (run?.prior) {
    const p = run.prior, priorDir = path.resolve(dir, p.run), priorOut = path.join(priorDir, OUT_DIR);
    let then = null;
    try { then = JSON.parse(fs.readFileSync(path.join(priorOut, 'summary.json'), 'utf8')); } catch { /* no delivery there */ }
    if (fold(priorDir) === fold(dir)) add('gap', 'prior', 'prior.run is this run directory: the work after a delivered report goes into a new directory');
    else if (then?.mode !== 'final' && deliveredBy(priorDir) === 'earlier') {
      // Delivered by the earlier experimental close: its delivered event pins the report, and nothing else.
      let delivered = null;
      try { delivered = fs.readFileSync(path.join(priorDir, 'events.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).reverse().find((e) => e.type === 'delivered'); } catch { /* no event file */ }
      const report = delivered?.report && path.join(priorDir, delivered.report.path);
      if (!report || !fs.existsSync(report)) add('gap', 'prior', `prior.run ${p.run} was closed by an earlier version, and its delivered report is not on record`);
      else if (sha256File(report) !== delivered.report.sha256) add('gap', 'prior', `the report of the prior run ${p.run} differs from what was delivered`, [delivered.report.path]);
      else add('judgment', 'prior', `continues ${p.run} (${p.intent}), delivered by an earlier version: only its report is pinned (unchanged); its other files and its data obligations are not readable by this tool, so the report states what the prior run left and how this run carries it`);
      priorFacts = { run: p.run, intent: p.intent, judgedAgain: 0, standing: 0, earlier: true };
    }
    else if (then?.mode !== 'final') add('gap', 'prior', `prior.run ${p.run} is not a delivered run: it has no final close`);
    else {
      const { priorFiles, differs } = deliveredDiffers(priorDir, then);
      if (differs.length) add('gap', 'prior', `the prior run ${then.run?.id ?? p.run} differs from what was delivered: a delivered run stays as it is`, differs);
      else add('verified', 'prior', `continues ${then.run?.id ?? p.run} (${p.intent}), delivered ${then.generatedAt}: its report and every pinned file are unchanged`);
      // What the earlier run left on the system is this run's to know before it writes.
      const owed = openObligations(priorDir);
      const carried = new Set((p.obligations ?? []).map((o) => o.id)), dropped = owed.filter((id) => !carried.has(id));
      if (dropped.length) add('gap', 'prior', 'the prior run left this open (a record not removed, or an attempt with no known outcome), and prior.obligations does not carry it', dropped);
      else if (owed.length) add('verified', 'prior', `the ${owed.length} open data obligation(s) of the prior run are carried: ${owed.join(', ')}`);
      // Earlier verdicts: one that this run judged again is stated beside its earlier status; the others stand as they were.
      const priorRuns = withoutLinkProblems(loadResults(priorDir, priorFiles, then.run?.id), scopePin);
      const earlier = attemptsOf(priorRuns.flatMap((r) => assessed(r, then.run)), rule).records.filter((s) => !s.coverageOnly);
      const againBy = judgedAgain(earlier, judged), why = new Map((p.notJudged ?? []).map((x) => [x.id, x.reason]));
      const owedAgain = earlier.filter((s) => p.intent === 'repeat' || s.status !== 'passed');
      const edited = editedScenarios({ dir, id: run.id, records: judged }, { dir: priorDir, id: then.run?.id, records: earlier });
      const again = owedAgain.filter((s) => againBy.get(s)).map((s) => `${s.id}: ${comparableStatus(asFound(s))} -> ${comparableStatus(againBy.get(s))}${caseEdited(s, againBy.get(s)) || edited.has(s.id) ? ' (the case or its expectation changed, so the new status can come from the check)' : ''}`);
      if (again.length) add('judgment', 'prior', 'judged again in this run, by this run\'s own record; the report gives the new status beside the earlier one', again);
      priorUnfinished.push(...owedAgain.filter((s) => !againBy.get(s)).map((s) => `${s.id}: ${s.status} in the prior run, not judged in this run${why.has(s.id) ? ` -- ${why.get(s.id)}` : ''}`));
      priorFacts = { run: then.run?.id ?? p.run, intent: p.intent, judgedAgain: again.length, standing: priorUnfinished.length };
      if (states.size) priorFacts.scenarios = asDelivered(scenarioComparison(inventory.items, scopePin, earlier, judged, differs.length > 0, declaredCases(priorRuns, { asRun: true }), edited));
    }
    if (p.intent === 'fix') {
      const lacks = !p.fix ? ['loaded', 'reached'] : ['loaded', 'reached'].filter((k) => !fs.existsSync(path.resolve(dir, p.fix[k])));
      const what = { loaded: 'the fix is loaded where the run executes', reached: 'this run reached the fixed code' };
      for (const k of lacks) add('gap', 'prior', `the run verifies a fix, and nothing on record shows that ${what[k]} (prior.fix.${k}${p.fix ? ` ${p.fix[k]} does not exist` : ''})`);
      if (!lacks.length) add('verified', 'prior', `the fix is loaded (${p.fix.loaded}) and this run reached it (${p.fix.reached})`);
    }
  }

  // A local build: that the workspace holds the change, that the running artifact holds it and that a request reached
  // it are three facts. A store it shares with others makes the target shared.
  for (const t of run?.targets ?? []) {
    if (!t.build) continue;
    const b = t.build, has = (k) => isText(b[k]) && fs.existsSync(path.resolve(dir, b[k])), before = items.length;
    if (!has('loaded')) add('gap', 'build', `${t.environment}: nothing on record shows that the running artifact holds the change (build.loaded); a build that succeeded shows only that the workspace compiles`);
    if ((b.verifiesChange || run.prior?.intent === 'fix') && !has('reached')) add('gap', 'build', `${t.environment}: the run verifies a change, and nothing on record shows that a request of this run reached it (build.reached)`);
    const shared = b.stores.filter((s) => s.shared).map((s) => s.name);
    if (!b.stores.length) add('gap', 'build', `${t.environment}: the stores that the local process connects to are not listed (build.stores)`);
    else if (shared.length && !t.shared) add('gap', 'build', `${t.environment} is a local process that connects to a shared store (${shared.join(', ')}): the target is shared, and its operations are held as on a shared environment`);
    if (items.length === before) add('verified', 'build', `${t.environment}: local build; the artifact holds the change per ${b.loaded}${has('reached') ? `, a request reached it per ${b.reached}` : ''}; stores: ${b.stores.map((s) => `${s.name} (${s.shared ? 'shared' : 'not shared'})`).join(', ')}`);
  }

  if (run?.interruptions?.length) add('judgment', 'interruption', `the run was interrupted ${run.interruptions.length} time(s) and went on in this directory; the report gives each period in its run context`, run.interruptions.map((x) => `${x.stoppedAt} to ${x.resumedAt}: ${x.reason}`));

  // Expectations across runs: a check expects what it expected in the last delivered run, or the change has its reason
  // on record. A delivered run pins its evidence, so what it expected is on record as it was when the report went out.
  let expectationFacts = null;
  const nowExp = expectationsOfRun(dir, judged);
  const withExp = [...nowExp.values()].filter((x) => x.expectation);
  if (withExp.length || run?.expectationChanges?.length) {
    const skipped = [];
    const base = expectationBaseline(dir, run, new Set(judged.map((s) => s.id)), sealedAt, skipped);
    if (skipped.length) add('judgment', 'expectations', 'a delivered run beside this one is not used to compare expectations', skipped);
    if (!base || base.missing !== undefined) {
      if (base?.missing) add('judgment', 'expectations', `${base.missing}; the report states that the expectations of this run were not compared with an earlier delivery`);
      else add('n-a', 'expectations', 'no earlier delivered run judged these scenarios: there is no earlier expectation to compare');
      if (run?.expectationChanges?.length) add('judgment', 'expectations', 'expectationChanges lists changes, and no delivered run is there to compare them with', run.expectationChanges.map((x) => `${x.id} / ${x.check}`));
    } else {
      const thenFiles = base.files ?? walk(base.dir, (f) => f === path.join(base.dir, OUT_DIR));
      const thenExp = expectationsOfRun(base.dir, recordsOf(base.dir, thenFiles, rule));
      const cmp = compareExpectations(nowExp, thenExp, run?.expectationChanges ?? [], { now: madeBy(dir, run?.id), then: madeBy(base.dir, base.id) });
      const where = `delivered run ${base.id} (${base.generatedAt})`;
      if (cmp.unexplained.length) add('gap', 'expectations', `the expectation of ${cmp.unexplained.length} check(s) differs from ${where}, and run.json expectationChanges gives no reason: record each change with its reason, or restore the expectation${cmp.unexplained.some((x) => x.what.includes('value') && x.to?.kind === 'value' && !x.to.reads) ? '. A value that the script takes afresh from an earlier answer of its run needs no entry once it goes in with s.read (INTERFACE-CHECK.md)' : ''}`, cmp.unexplained.map(changeLine));
      if (cmp.copied.length) add('gap', 'expectations', `${cmp.copied.length} changed expectation(s) now equal what the target returned in ${where}, where the check failed: an expectation moved to the result it contradicted needs approvedBy, naming where the user approved it`, cmp.copied.map((x) => (cmp.read.includes(x) ? readLine(x) : changeLine(x))));
      if (cmp.explained.length) add('verified', 'expectations', `${cmp.explained.length} expectation change(s) since ${where}, each with its reason on record; the report states them`, cmp.explained.map(changeLine));
      if (cmp.read.length) add('verified', 'expectations', `${cmp.read.length} expectation(s) hold a value that each run read itself, asked of the same source with the same question as in ${where}: no change, although what stood there differs`, cmp.read.map(readLine));
      if (cmp.own.length) add('verified', 'expectations', `${cmp.own.length} expectation(s) name a record that this run created, or its time, where ${where} named its own: no change`, cmp.own.map(changeLine));
      if (cmp.stale.length) add('judgment', 'expectations', `expectationChanges names a check whose expectation did not change since ${where}`, cmp.stale.map((x) => `${x.id} / ${x.check}`));
      const compared = [...nowExp.keys()].filter((k) => thenExp.get(k)?.expectation && nowExp.get(k).expectation).length;
      if (!cmp.unexplained.length && !cmp.explained.length) add('verified', 'expectations', `${compared} check(s) expect what they expected in ${where}`);
      expectationFacts = { baseline: base.id, deliveredAt: base.generatedAt, compared, changed: cmp.explained.length + cmp.unexplained.length, explained: cmp.explained.length, unexplained: cmp.unexplained.length, read: cmp.read.length, own: cmp.own.length, copied: cmp.copied.length };
    }
  }

  // Writes: every state-changing call stood in the effect facts, went out under a fixed scope version, and what it
  // created is removed and read back. A read-only run has none of these files and gets no item.
  const writes = writeFacts(dir, runs, { earlier: standard < 2, registers: standard >= 4, repeats: !sealedAt });
  items.push(...writes.items);

  // A pass that judged little or nothing, as its evidence shows it now: the delivery states it apart from the others.
  // A scenario with a check that compared nothing, or that agreed with its reference on empty data, is not counted
  // as a pass of its expectation source: it is counted as vacuous.
  const counted = new Set(judged.map((s) => `${s.file}\u0000${s.id}`));
  const vacuous = runs.flatMap((r) => (r.vacuous ?? []).map((v) => ({ ...v, file: r.rel }))).filter((v) => counted.has(`${v.file}\u0000${v.id}`));
  if (vacuous.length) {
    add('judgment', 'surface', `${vacuous.length} passed check(s) judged little or nothing: the report lists them apart from the other passes, and a check that compared nothing is no evidence for its scenario`,
      vacuous.map((v) => `${v.id} / ${v.check}: ${v.flags.join(', ')}${[...(v.unmatchedRules ?? []), ...(v.unjudged ?? []).map((x) => `unjudged ${x}`)].map((x) => ` -- ${x}`).join('')}`));
  }
  // Where a stated value came from. A value read from the code under test shows that the code agrees with itself: a
  // pass that relies on such a value is counted apart from the independent sources. A stated value that
  // does not say where it came from is for the report to state.
  const passedChecks = [...nowExp.values()].filter((x) => x.status === 'passed' && x.scenarioStatus === 'passed' && x.expectation?.kind === 'value');
  const selfRead = passedChecks.filter((x) => x.expectation.from === 'target-code').map((x) => `${x.id} / ${x.check}`);
  if (selfRead.length) add('judgment', 'origins', `${selfRead.length} passed check(s) expect a value read from the code under test (from target-code): each shows that the code agrees with itself and catches a later change; whether the value is right is open, and a threshold, limit or state change needs its value from a document or the user`, selfRead);
  // A value read in another answer of the same entry: two answers of the system agree, whoever is right.
  const twice = passedChecks.filter((x) => x.ownAnswer).map((x) => `${x.id} / ${x.check}${x.ownAnswer === 'unknown' ? ' (the code built the value it checks and names no call)' : ''}`);
  if (twice.length) add('judgment', 'origins', `${twice.length} passed check(s) expect a value that this run read in another answer of the entry they check: each shows that two answers agree, not that either is right`, twice);
  const unsaid = passedChecks.filter((x) => x.expectation.from === undefined).map((x) => `${x.id} / ${x.check}`);
  if (unsaid.length) add('judgment', 'origins', `${unsaid.length} passed check(s) on a stated value do not say where the value came from (from): the report names the source of each`, unsaid);

  // Passed on what kind of expectation: a derived value is only as good as the source it was derived from.
  const bySource = {};
  for (const s of judged.filter((x) => x.status === 'passed')) {
    if (s.limits.length) {
      for (const limit of s.limits) bySource[limit] = (bySource[limit] ?? 0) + 1;
      continue;
    }
    for (const src of s.expectationSources ?? []) bySource[src] = (bySource[src] ?? 0) + 1;
  }
  const limited = judged.filter((s) => s.status === 'passed' && s.limits.length);
  if (limited.length) add('judgment', 'limits', 'these comparisons do not establish all business expectations', limited.map((s) => `${s.id}: ${s.limits.join(', ')}`));
  if (bySource.derived) add('judgment', 'verdicts', `${bySource.derived} scenario(s) passed on a derived expectation: the report names what each value was derived from, and that it does not come from the response under test`);

  // What a case asserts and what the plan expects stand in two files. Whether they mean the same is for a reader; a number
  // of the plan that no asserted value holds is a fact that the tool can point at.
  const unlike = scenariosOf(inventory).flatMap((scene) => {
    const verdict = states.get(scene.id), numbers = missingNumbers(scene, verdict);
    return numbers.length ? [`${scene.id}: ${numbers.join(', ')} of "${scene.expect}"; asserted ${assertionText(assertionsOf(scene, verdict.cases))}`] : [];
  });
  if (unlike.length) add('judgment', 'assertions', `${unlike.length} scenario(s) passed while a number of the planned result stands in no value that their checks assert. This compares digits and not meaning: read each row of the scenario table, correct a case that asserts the wrong value and run it again`, unlike);

  // Work the request called for that is not done, stated as such.
  const unfinished = [
    ...[...states.values()].filter((s) => s.missing.length).map((s) => `scenario ${s.id}: ${s.missing.join(', ')}`),
    ...STATUSES.filter((s) => s !== 'passed' && s !== 'failed').flatMap((st) => judged.filter((s) => s.status === st).map((s) => `${s.id}: ${st}${s.reason ? ` -- ${s.reason}` : ''}`)),
    ...KINDS.flatMap((k) => (cov?.[k]?.untested ?? []).map((id) => `${k} ${id}: not reached${k === 'control' && control.skipped.has(id) ? ` -- ${control.skipped.get(id)}` : ''}`)),
    ...basisCounts(inventory).filter((b) => b.missing && !b.numbers).map((b) => `${b.id}: ${b.missing} of ${b.total} not listed in the inventory -- the source is ${b.source}`),
    ...planGaps(inventory, { includeOutcomes: false }), // Already listed with the missing scenario evidence.
    ...(run?.scope.exclusions ?? []).map((x) => `${x.what}: left out -- ${x.reason}`),
    ...(run?.plan?.notRun ?? []).map((x) => `${x.id}: not run -- ${x.reason}`),
    ...writes.unfinished,
    ...priorUnfinished,
  ];
  const gaps = items.filter((i) => i.kind === 'gap');
  const completeness = gaps.length ? 'unverifiable' : unfinished.length ? 'verified-with-unfinished' : 'verified-complete';
  return { run, runs, states, scenarioCounts: scenarioCounts(states), scopeItems: inventory?.items, scopePin, records, judged, retried, cov, perOperation, items, gaps, unfinished, completeness, files, used, planFacts, bySource, writes: writes.summary, priorFacts, expectationFacts, counts: countStatuses(records), hidden: hiddenTotals(records) };
}

// ---------- plans ----------

/** What a plan receipt establishes, as items: the plan, its resolve output and its base are the pinned versions, and a check is on record for this version. */
function planState(receiptFile) {
  const items = [], add = (kind, detail, ids) => items.push({ kind, topic: 'plan', detail, ...(ids?.length && { ids }) });
  const p = checkPlanReceipt(receiptFile);
  for (const x of p.problems) add('gap', x.code.endsWith('plan-changed') ? `${x.detail}; the receipt and its check do not cover this version` : x.detail);
  const r = p.receipt;
  if (!r) return { ...p, items };
  if (!p.problems.length) add('verified', `${r.kind} plan ${r.plan.path} is the pinned version ${r.plan.sha256.slice(0, 12)}${r.resolved ? ', and so is its resolve output' : ''}${r.base ? `; its base is pinned too (${p.chain.slice(1).join(' <- ')})` : ''}`);
  if (r.kind === 'list') add('judgment', 'a list plan: its IDs were given by hand, and the tool checked only that each stands in the plan');
  if (!r.check) add('gap', 'no check of the plan is on record: pin it again with the check options after the check');
  else {
    add('verified', `the check read version ${r.check.checked.slice(0, 12)}${r.check.checked === r.plan.sha256 ? ', the pinned one' : `; the plan was revised after it to ${r.plan.sha256.slice(0, 12)}`}; its record is ${r.check.record.path}`);
    if (!r.check.independent) add('judgment', 'the plan was checked by its author: the delivery says that no independent check was done');
    else if (r.check.checked !== r.plan.sha256) add('judgment', 'the plan was revised after the check: the delivery says whether the checker confirmed the repairs');
  }
  const held = p.ids.filter((i) => i.held.length);
  if (held.length) add('judgment', 'held by the plan and not to run until decided or unblocked', held.map((i) => `${i.id} (${i.held.join(', ')})`));
  return { ...p, items };
}

/**
 * Close a plan that is delivered on its own: reconcile the receipt with the plan, its resolve output, its base and its
 * check record. It needs no run directory and writes nothing. options: { receipt, log }.
 * Returns { summary, exitCode }: 0 when nothing is a gap, 1 otherwise.
 */
export function closePlan({ receipt: file, log = console.log }) {
  if (!isText(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`plan receipt ${JSON.stringify(file)} does not exist`);
  const p = planState(path.resolve(file));
  const gaps = p.items.filter((i) => i.kind === 'gap');
  const show = (i) => `${i.detail}${i.ids ? ` -- ${i.ids.slice(0, 8).join('; ')}${i.ids.length > 8 ? `; and ${i.ids.length - 8} more` : ''}` : ''}`;
  const lines = [`Plan ${p.receipt ? `${p.receipt.plan.path} (${p.receipt.kind}, ${p.ids.length} ID(s))` : path.basename(file)}: ${gaps.length ? 'unverifiable -- at least one gap' : 'verified -- the plan, what it rests on and its check are the pinned versions'}`];
  const part = (title, kind) => { const list = p.items.filter((i) => i.kind === kind); if (list.length) { lines.push('', title); for (const i of list) lines.push(`- ${show(i)}`); } };
  part('Gaps:', 'gap');
  part('For the delivery to state:', 'judgment');
  part('Checked:', 'verified');
  for (const l of lines) log(l);
  const summary = { format: DELIVERY_FORMAT, mode: 'plan', generatedAt: new Date().toISOString(), tool: toolIdentity('results close', fileURLToPath(import.meta.url)),
    plan: p.receipt && { path: p.receipt.plan.path, sha256: p.receipt.plan.sha256, kind: p.receipt.kind, check: p.receipt.check, chain: p.chain }, ids: p.ids, items: p.items, completeness: gaps.length ? 'unverifiable' : 'verified-complete' };
  return { summary, exitCode: gaps.length ? 1 : 0 };
}

function factsText(r) {
  const MEANS = {
    'verified-complete': 'every verdict has evidence behind it, and nothing the request called for is left undone',
    'verified-with-unfinished': 'what ran has evidence behind it; some of what the request called for is not done or not verified (see Unfinished)',
    unverifiable: 'at least one gap: something the request or the run calls for has no evidence behind it',
  };
  const c = r.counts, lines = [...conclusionLines(conclusionOf(r, '下面各节')), '', '## 事实', '', `Run ${r.run?.id ?? '(no run file)'}: ${r.completeness} -- ${MEANS[r.completeness]}`, ''];
  if (r.run) {
    lines.push(`- Request (${r.run.request.mode}; layers ${r.run.scope.layers.join(', ')}): ${r.run.request.text}`);
    lines.push(`- Targets: ${r.run.targets.map((t) => `${t.environment} via ${t.entry} (${t.shared ? 'shared' : 'not shared'})`).join('; ')}`);
  }
  lines.push(`- Results files: ${r.runs.map((x) => `${x.rel} [${x.results.receipt ? `${x.results.receipt.tool.name} ${x.results.receipt.tool.version ?? 'unversioned'}` : 'no receipt'}]`).join('; ') || 'none'}`);
  if (r.states.size) lines.push('- 本轮' + scenarioSummary(r.scenarioCounts));
  lines.push(`- ${r.states.size ? 'Cases (raw)' : 'Scenarios'}: selected ${c.selected}: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}`);
  if (Object.keys(r.bySource).length) lines.push(`- Passed, by expectation source: ${Object.entries(r.bySource).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  if (r.priorFacts) lines.push(`- Continues ${r.priorFacts.run} (${r.priorFacts.intent}): ${r.priorFacts.judgedAgain} earlier verdict(s) judged again in this run, ${r.priorFacts.standing} standing as they were`);
  if (r.expectationFacts) { const e = r.expectationFacts; lines.push(`- Expectations against delivered run ${e.baseline}: ${e.compared} compared, ${e.changed} changed (${e.explained} with a reason, ${e.unexplained} without)${e.copied ? `, ${e.copied} moved to a result they had contradicted` : ''}`); }
  if (r.planFacts) lines.push(`- Plan (${r.planFacts.kind ?? 'receipt not usable'}${r.planFacts.sha256 ? ` ${r.planFacts.sha256.slice(0, 12)}` : ''}): ${r.planFacts.selected} of ${r.planFacts.ids} ID(s) selected; ${r.planFacts.withRecord} with a record, ${r.planFacts.withReason} with a stated reason for not running`);
  for (const kind of KINDS) if (r.cov?.[kind]) lines.push(`- Reached, ${kind}s: ${r.cov[kind].tested}/${r.cov[kind].total}${r.cov[kind].untested.length ? `; not reached: ${r.cov[kind].untested.join(', ')}` : ''}`);
  for (const o of r.perOperation) lines.push(`  - ${o.id}: ${o.reached ? `reached${o.layers.length ? ` (${o.layers.join(', ')})` : ''}` : 'not reached'}; cases judged ${o.cases.judged}/${o.cases.total}${o.cases.total ? '' : o.declared ? ' (a case covers it and did not run)' : ' (no case covers it)'}`);
  for (const o of r.writes?.operations ?? []) {
    lines.push(`- Writes, ${o.id} ${o.operation} via ${o.entry} on ${o.target}: ${o.attempts} of at most ${o.maxAttempts} attempt(s)${o.notSent ? `, ${o.notSent} more not sent` : ''}`
      + `${o.requiredCreates ? `; created ${o.actualCreates} of ${o.requiredCreates} needed` : ''}; business rejections ${o.actualRejections}${o.expectedRejections === null ? '' : ` (${o.expectedRejections} expected, ${o.rejectionsAreLimit ? 'a cap' : 'an estimate'})`}`);
  }
  for (const h of r.hidden) lines.push(`- Hidden by compare rules: ${h.rule} ${h.path || '$'} -- ${h.count} difference(s) in ${h.scenarios} scenario(s)`);
  const part = (title, list) => { if (list.length) { lines.push('', title); for (const l of list) lines.push(`- ${l}`); } };
  const show = (i) => `${i.topic}: ${i.detail}${i.ids ? ` -- ${i.ids.slice(0, 8).join('; ')}${i.ids.length > 8 ? `; and ${i.ids.length - 8} more` : ''}` : ''}`;
  part('Gaps (no evidence behind something the request or the run calls for):', r.gaps.map(show));
  part('Unfinished or not verified (run first each case that you meant to run and that has not run; state the rest in the report, each with its reason):', r.unfinished);
  part('For the report to state (evidence exists; the meaning is yours):', r.items.filter((i) => i.kind === 'judgment').map(show));
  part('Checked against the evidence:', r.items.filter((i) => i.kind === 'verified').map(show));
  part('Not applicable:', r.items.filter((i) => i.kind === 'n-a').map(show));
  lines.push(...scenarioTable(r.scopeItems, { scope: '本轮结果', states: r.states, records: r.judged, runs: r.runs, scopePin: r.scopePin }));
  return lines.join('\n') + '\n';
}

/** What each case asserted that no scenario of the table shows, one line per case. */
const looseAssertions = (r) => r.judged.filter((s) => s.layer === 'interface' && s.triggered && !s.covers?.some((id) => r.states.has(id)))
  .map((s) => `- ${s.status} · ${s.title} · ${assertionText(s.asserted.map((a) => ({ record: s, a }))) || `${s.id}：没有断言`}`);
const LOOSE = ['', '## 用例断言了什么 · 不属于场景表的用例', '', '“passed”表示系统的答复与断言一致。标题和断言是不是一个意思，工具不判断，请逐行对照。', ''];

const pin = (dir, files) => files.map((f) => ({ path: posix(path.relative(dir, f)), sha256: sha256File(f) })).sort((a, b) => a.path.localeCompare(b.path));

/**
 * Close a run. options: { run (the run directory), mode: 'preview' | 'final' | 'check', report?, request? (the caller's
 * copy: { id?, text?, layers? }), outside = false, log }.
 * preview writes delivery/summary.json and delivery/facts.md. final also needs the report, pins every file of the
 * directory and seals it. check writes nothing: it reconciles again and compares a sealed directory with what was pinned.
 * Returns { summary, exitCode }: 0 when nothing is a gap, 1 otherwise. Business failures do not change the exit code.
 */
export function closeRun(options) {
  if (options.mode === 'check' || !isText(options.run) || !fs.existsSync(options.run)) return closeDirectory(options);
  return withRunLock(options.run, () => closeDirectory(options));
}

function closeDirectory({ run: input, mode = 'preview', report, request, outside = false, log = console.log }) {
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
    const ui = path.join(dir, 'ui');
    const open = (fs.existsSync(ui) ? fs.readdirSync(ui) : []).map((c) => uiSession(dir, c)).filter(Boolean);
    if (open.length) throw new Error(`${open.some((s) => s.live) ? 'an active UI session must close before delivery' : 'a UI session was interrupted, and the run cannot be delivered yet'}: ${open.map((s) => s.detail).join('; ')}`);
    if (report === undefined) throw new Error('--final needs --report: the report that is delivered');
    reportFile = path.resolve(report);
    if (!fs.existsSync(reportFile) || !fs.statSync(reportFile).isFile()) throw new Error(`report ${report} is not a file`);
    const real = fs.realpathSync(reportFile);
    if (inside(outDir, real)) throw new Error('the report cannot be a file this tool writes');
    if (!inside(dir, real)) throw new Error('the report is outside the run directory');
    if (!/\.(?:md|markdown|txt)$/i.test(real)) throw new Error('the report is a Markdown file: the close writes its conclusion at the head; link any other form of it from there');
    if (!fs.readFileSync(real, 'utf8').trim()) throw new Error('the report is empty');
  }

  const r = reconcile({ dir, outDir, request, outside, sealedAt: sealed && mode === 'check' ? prior.generatedAt : null, ...(sealed && { standard: prior.standard ?? 1 }) });
  if (mode === 'check') {
    if (sealed && (prior.standard ?? 1) < 3) r.items.push({ kind: 'judgment', topic: 'delivery', detail: 'the run was delivered before the close wrote the conclusion of the report: nothing compared what its report says with the evidence' });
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
  const factsFile = path.join(outDir, 'facts.md'), concluded = conclusionOf(r, reportFile ? posix(path.relative(path.dirname(reportFile), factsFile)) : 'delivery/facts.md');
  const summary = {
    format: DELIVERY_FORMAT, standard: STANDARD, mode, generatedAt: new Date().toISOString(), tool: toolIdentity('results close', fileURLToPath(import.meta.url)),
    run: r.run && { id: r.run.id, request: r.run.request, scope: r.run.scope, targets: r.run.targets },
    completeness: r.completeness, conclusion: { state: concluded.state, sentence: concluded.sentence }, outside,
    results: r.runs.map((x) => ({ path: x.rel, layers: x.layers, tool: x.tool, runId: x.results.receipt?.runId ?? null, target: x.results.run?.target ?? null, judgedAgain: x.rechecked, problems: x.problems })),
    counts: r.counts, passedBySource: r.bySource, ...(r.planFacts && { plan: r.planFacts }), ...(r.writes && { writes: r.writes }), ...(r.priorFacts && { prior: r.priorFacts }), ...(r.expectationFacts && { expectations: r.expectationFacts }), coverage: r.cov, perOperation: r.perOperation, entries: r.used, retried: r.retried, hidden: r.hidden,
    ...(r.states.size && { scenarioCounts: r.scenarioCounts, scenarioVerdicts: [...r.states.values()].map(({ id, name, state, missing, lateLinks }) => ({ id, name, state, missing, ...(lateLinks && { lateLinks }) })) }),
    items: r.items, unfinished: r.unfinished,
  };
  // The report that goes out carries what the evidence gives, or it does not go out.
  const delivered = mode === 'final' && withConclusion(fs.readFileSync(reportFile, 'utf8'), concluded);
  const text = factsText(r), loose = looseAssertions(r);
  if (mode !== 'check') {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(factsFile, loose.length ? `${text}${[...LOOSE, ...loose].join('\n')}\n` : text);
    if (mode === 'final') {
      fs.writeFileSync(reportFile, delivered);
      summary.report = { path: posix(path.relative(dir, reportFile)), sha256: sha256File(reportFile) };
      summary.files = pin(dir, walk(dir, (f) => f === outDir));
    }
    fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1) + '\n');
  }
  for (const line of text.trimEnd().split('\n')) log(line);
  if (loose.length && mode !== 'check') log(`What the ${loose.length} case(s) outside the scenario table asserted, with the source of each value: ${posix(factsFile)}, last section`);
  if (mode === 'final') log(`delivered: ${summary.report.path}, with the conclusion above at its head; the run directory is sealed`);
  return { summary, exitCode: r.gaps.length ? 1 : 0 };
}
