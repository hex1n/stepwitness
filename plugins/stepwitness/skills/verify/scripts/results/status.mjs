// Where the acceptance of each feature stands, worked out from the inventories and the evidence that the runs left.
// It writes nothing. A version command of the harness is the only thing it calls.
import fs from 'node:fs';
import { assessed, declaredCases, scenarioCounts, scenarioStates, stateOf, verdictOf } from './assessment.mjs';
import { operatedControls, scenarioSummary, scenarioTable } from './scenario-view.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAdapters } from '../interface-check/core.mjs';
import { runSync } from './child.mjs';
import { attemptsOf, loadResults, loadRun, OUT_DIR, posix, walk, withoutLinkProblems } from './close.mjs';
import { deliveredBy, scopePinOf, sha256File } from './receipt.mjs';
import { basisCounts, loadInventory, planGaps } from './results.mjs';

export const VERSIONS_FILE = path.join('harness', 'versions.json');
const CLI = posix(path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.mjs'));
const NOT_SEARCHED = new Set(['node_modules', '.git', 'target', 'dist', 'build', 'out', '.idea']);
const dirsIn = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** The project's `.stepwitness`: `given`, or the one in `cwd` or the nearest directory above it. Null when there is none. */
export function findWorkspace(given, cwd = process.cwd()) {
  if (given !== undefined) {
    const at = path.basename(path.resolve(given)) === '.stepwitness' ? path.resolve(given) : path.resolve(given, '.stepwitness');
    if (!fs.existsSync(at)) throw new Error(`${at} does not exist`);
    return at;
  }
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const at = path.basename(d) === '.stepwitness' ? d : path.join(d, '.stepwitness');
    if (fs.existsSync(at)) return at;
    if (path.dirname(d) === d) return null;
  }
}

/** Other `.stepwitness` directories below `root`, at most `depth` directories down. */
function otherWorkspaces(root, own, depth = 5) {
  const found = [];
  const visit = (d, left) => {
    let names;
    try { names = dirsIn(d); } catch { return; }
    for (const n of names) {
      const at = path.join(d, n);
      if (n === '.stepwitness') { if (at !== own) found.push(at); } else if (left && !NOT_SEARCHED.has(n)) visit(at, left - 1);
    }
  };
  visit(root, depth);
  return found;
}

/** The runs of a feature, oldest first: { dir, name, run, results, delivered, completeness }. */
export function runsOf(workspace, feature) {
  const base = path.join(workspace, 'runs', feature);
  return dirsIn(base).map((name) => {
    const dir = path.join(base, name), out = path.join(dir, OUT_DIR), { run } = loadRun(dir);
    const summary = readJson(path.join(out, 'summary.json'));
    return { dir, name, run, results: loadResults(dir, walk(dir, (f) => f === out), run?.id), delivered: deliveredBy(dir), completeness: summary?.mode === 'final' ? summary.completeness : null };
  });
}

/** The version each environment runs now, from the harness's version commands: { env: { version } | { unknown: reason } }. A command prints the version as its first line. */
export function currentVersions(workspace, environments) {
  const file = path.join(workspace, VERSIONS_FILE);
  if (!fs.existsSync(file)) return {};
  const commands = loadAdapters(file), out = {};
  for (const env of environments.filter((e) => Object.hasOwn(commands, e))) {
    const { command: [exe, ...args], cwd, timeoutMs } = commands[env];
    const r = runSync(exe, args, { cwd, timeout: Math.min(timeoutMs, 20000), windowsHide: true });
    const version = (r.stdout ?? '').trim().split(/\r?\n/)[0];
    out[env] = r.status === 0 && version ? { version } : { unknown: r.error?.message ?? `the command ended with exit code ${r.status}${version ? '' : ' and printed no version'}` };
  }
  return out;
}


export const caseIds = (file) => { const t = readJson(file); return Array.isArray(t?.cases) ? new Set(t.cases.map((c) => c?.id)) : null; };
const inputOf = (r, role) => { const i = (r.results.receipt?.inputs ?? []).find((x) => x.role === role); return i && { file: path.resolve(path.dirname(r.file), i.path), sha256: i.sha256 }; };

/**
 * The newest record of each case on each environment, over all runs of a feature. A results file counts only when its
 * verdicts follow from its evidence; an input that changed after the run is no fault of the record. An attempt that did
 * not reach the system replaces no earlier verdict. A case that its table no longer holds is left out.
 * `sceneRecords` keeps every attempt, because a scenario needs its whole set of checks from one run: the newest record of
 * each case can come from different runs.
 */
function newestRecords(runs) {
  const newest = new Map(), reached = [], refused = [], pending = [];
  for (const r of runs) {
    const usable = [];
    for (const x of r.results) {
      const faults = x.problems.filter((p) => !/^input-(changed|missing)$/.test(p.code));
      if (faults.length) {
        refused.push({ run: r.name, file: x.rel, why: faults[0].code === 'no-receipt' ? 'no receipt' : faults[0].code });
        // Preserve the gap for the named scenarios, never the rejected verdict or its calls.
        for (const s of x.records) if (!s.coverageOnly && Array.isArray(s.covers)) {
          pending.push({ run: r.name, id: s.id, covers: s.covers, pinnedInventory: s.pinnedInventory, limits: ['unverified evidence'] });
        }
      } else usable.push(x);
    }
    const all = usable.flatMap((x) => {
      const table = inputOf(x, 'cases'), held = table && caseIds(table.file);
      const cases = assessed(x, r.run).filter((s) => !s.coverageOnly);
      // Removed cases leave a gap in the plan but cannot credit an operation.
      return cases.filter((s) => {
        const removed = held && !held.has(s.id);
        if (!s.triggered || removed) pending.push({ ...s, run: r.name });
        return !removed && s.status !== 'skipped';
      });
    });
    for (const s of attemptsOf(all).records) {
      const key = s.pathKey, record = { ...s, run: r.name };
      if (s.triggered) reached.push(record);
      if (!s.triggered && [...newest.values()].some((old) => old.environment === s.environment && old.id === s.id && old.triggered)) continue;
      const old = newest.get(key);
      if (old?.status === 'failed' && s.status !== 'failed' && (s.status !== 'passed' || s.limits.length)) continue;
      newest.set(key, record);
    }
  }
  const all = [...newest.values()];
  // An edited case is its table's case of that ID, also when the edit gave it another operation. On other dependencies it is an observation of its own.
  const caseOf = (s) => JSON.stringify([s.id, s.layer, s.table, s.environment, s.class, s.simulated]);
  const current = new Set(all.filter((s) => s.triggered && !s.limits.includes('case changed')).map(caseOf));
  const records = all.filter((s) => !s.limits.includes('case changed') || !current.has(caseOf(s)));
  const sceneRecords = reached.concat(pending).sort((a, b) => a.run.localeCompare(b.run));
  return { records, refused, sceneRecords };
}

/** The state of one feature. */
export function featureStatus(workspace, feature, runs = runsOf(workspace, feature)) {
  const file = path.join(workspace, 'scenarios', feature, 'inventory.json');
  let inventory = null, inventoryProblem = null;
  if (fs.existsSync(file)) { try { inventory = loadInventory(file); } catch (e) { inventoryProblem = e.message; } }
  const scopePin = inventory && scopePinOf(file);
  const { records, refused, sceneRecords } = newestRecords(runs.map((r) => ({ ...r, results: withoutLinkProblems(r.results, scopePin) })));
  const operated = operatedControls(runs.flatMap((r) => r.results), scopePin);
  const declared = declaredCases(runs.flatMap((r) => r.results));
  const states = scenarioStates(inventory?.items ?? [], sceneRecords, scopePin, declared);
  const items = (inventory?.items ?? []).map((i) => states.get(i.id) ?? stateOf(i, records, operated)), planned = new Set(states.keys());
  const bases = basisCounts(inventory), based = new Set(bases.flatMap((b) => b.listed));
  // The scenario plan counts as one group; operations and controls are counted by their own source.
  const groups = bases.map((b) => ({ ...b, items: items.filter((i) => b.listed.includes(i.id) && !planned.has(i.id)) })).filter((g) => g.items.length || (g.missing && !g.numbers));
  if (planned.size) groups.unshift({ id: 'Scenarios', source: 'the scenario plan', plan: true, total: null, missing: 0, items: items.filter((i) => planned.has(i.id)) });
  const rest = items.filter((i) => !based.has(i.id));
  if (rest.length) groups.push({ id: null, source: null, total: null, listed: rest.map((i) => i.id), missing: 0, items: rest });
  const tables = new Set(runs.flatMap((r) => r.results.flatMap((x) => inputOf(x, 'cases')?.file ?? []))), judged = new Set(records.map((s) => s.id));
  const neverRun = [...tables].flatMap((t) => [...(caseIds(t) ?? [])]).filter((id) => !judged.has(id));
  return { feature, neverRun, scopePin, states, get scenarioCounts() { return scenarioCounts(this.states); }, sceneRecords, declared, scopeItems: inventory?.items, inventory: inventory && file, inventoryProblem, planned: planned.size, planOpen: planGaps(inventory), groups, records, refused, runs, last: runs.at(-1) ?? null };
}

const some = (list, n = 12) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;

function featureLines(f, now, workspace) {
  const lines = [`## ${f.feature}`], open = [];
  if (f.inventoryProblem) open.push(`the inventory cannot be read: ${f.inventoryProblem}`);
  else if (!f.inventory) open.push(`no inventory (scenarios/${f.feature}/inventory.json): how much there is to verify is not on record, so nothing shows that the feature is covered`);
  for (const g of f.groups) {
    const of = (s) => g.items.filter((i) => i.state === s), n = (s) => of(s).length, all = g.total ?? g.items.length;
    lines.push(`${g.id ? `${g.id} (${g.source})` : 'Items with no basis'}: ${all} in total${g.id && !g.plan && g.total === null ? ' by the inventory; the source\'s own total is not on record' : ''}${g.id ? '' : ' by the inventory alone'}`);
    if (!g.id && !f.planned) open.push(`no source is on record for ${g.items.length === f.groups.flatMap((x) => x.items).length ? 'this scope' : some(g.items.map((i) => i.id))}: the list was chosen by whoever wrote it, so it does not show that the feature is covered; name its basis`);
    if (g.plan) lines.push('  跨轮' + scenarioSummary(f.scenarioCounts));
    else lines.push(`  passed ${n('passed')}, passed only with stand-ins ${n('stand-in')}, passed only on a target that does not say what is real ${n('unstated')}, failed ${n('failed')}, not verified ${n('open')}${n('operated') ? `, operated with no verdict of its own ${n('operated')}` : ''}, not tested ${n('untested') + g.missing}${g.missing ? ` (${g.missing} of them not even listed)` : ''}`);
    if (g.total !== null && !f.planned && g.items.length > g.total) open.push(`${g.id}: the inventory lists ${g.items.length} items, more than the ${g.total} its source counts`);
    if (g.missing && !g.numbers) open.push(`${g.id}: ${g.missing} of ${g.total} not listed; get the full list from the source or from the user`);
    if (n('untested')) open.push(`not tested: ${some(of('untested').map((i) => i.id))}`);
    if (n('failed')) open.push(`failed: ${some(of('failed').map((i) => `${i.id} (${some(i.cases.filter((c) => c.status === 'failed').map((c) => `${c.id} on ${c.environment}`), 4)})`))}`);
    if (n('unlinked')) open.push(`cases passed, and nothing says which check proves the scenario. Name it in requiredChecks; the evidence stays valid when nothing else in the inventory changes: ${some(of('unlinked').map((i) => i.id))}`);
    if (n('open')) open.push(`not verified: ${some(of('open').map((i) => i.id))}`);
    if (n('stand-in')) open.push(`passed only with stand-ins for ${some([...new Set(of('stand-in').flatMap((i) => i.cases.flatMap((c) => c.simulated)))])}: ${some(of('stand-in').map((i) => i.id))}`);
    if (n('unstated')) open.push(`passed only on ${some([...new Set(of('unstated').flatMap((i) => i.cases.map((c) => c.environment)))])}, where run.json does not say which dependencies were stand-ins: ${some(of('unstated').map((i) => i.id))}`);
  }
  if (f.inventory && !f.planned) open.push('no scenario plan: the inventory lists operations or controls, and does not say which conditions of the feature must hold');
  open.push(...f.planOpen);
  // An attempt that did not arrive leaves the earlier evidence standing. It still shows that the last try came to nothing.
  for (const i of f.groups.flatMap((g) => (g.plan ? g.items : [])).filter((x) => ['passed', 'stand-in', 'unstated'].includes(x.state))) {
    const after = (s, run) => s.run.localeCompare(run) > 0;
    const missed = f.sceneRecords.filter((s) => !s.triggered && ['blocked', 'unverified'].includes(s.status) && after(s, i.cases[0].run) && i.cases.some((c) => c.id === s.id) && !f.sceneRecords.some((x) => x.triggered && x.id === s.id && after(x, s.run)));
    if (missed.length) open.push(`${i.id}: its evidence is of ${i.cases[0].run}; a later attempt did not reach the system: ${some(missed.map((s) => `${s.id} (${s.status}) in ${s.run}`))}`);
  }
  // A failure that a verdict on another target outweighs, and a saved case that no run has judged, still show.
  const shown = new Set(f.groups.flatMap((g) => g.items.filter((i) => i.state === 'failed').flatMap((i) => i.cases)));
  const hidden = f.records.filter((s) => s.status === 'failed' && !s.limits.includes('case changed') && !shown.has(s));
  if (hidden.length) open.push(`also failed: ${some(hidden.map((s) => `${s.id} on ${s.environment}`))}`);
  for (const s of f.records) {
    if ((s.status === 'passed' && s.limits.length) || s.limits.includes('case changed') || s.mixed) open.push(`${s.id} on ${s.environment}: limited check (${s.limits.join(', ')}${s.limits.includes('case changed') ? `; ${s.status} in ${s.run}, before the edit` : ''}); business correctness remains open`);
    if (s.status === 'passed' && s.class === 'stand-in' && f.records.some((x) => x.id === s.id && x.class === 'real' && x.status === 'failed')) open.push(`${s.id}: a stand-in pass does not settle the real failure`);
  }
  if (f.neverRun.length) open.push(`saved cases that no run has judged: ${some(f.neverRun)}`);
  // A verdict holds for the version it was given on.
  for (const env of new Set(f.records.filter((s) => s.class === 'real').flatMap((s) => Object.keys(s.versions)))) {
    const seen = [...new Set(f.records.filter((s) => Object.hasOwn(s.versions, env)).map((s) => s.versions[env]))], cur = now[env];
    const known = seen.filter(Boolean);
    if (cur?.version && known.some((v) => v !== cur.version)) open.push(`${env} now runs ${cur.version}; verdicts rest on ${known.filter((v) => v !== cur.version).join(', ')}: run again`);
    else if (cur?.version && !seen.includes(null)) lines.push(`Version of ${env}: ${cur.version}, the one the verdicts rest on`);
    if (!cur?.version || seen.includes(null)) lines.push(`Version of ${env}: ${seen.includes(null) ? 'a run did not record it' : `verdicts rest on ${known.join(', ')}`}${cur?.version ? `; it now runs ${cur.version}` : cur ? `; now unknown: ${cur.unknown}` : ''}. A newer deployment cannot be ruled out here.`);
  }
  if (f.refused.length) open.push(`not counted, because the verdicts do not follow from kept evidence: ${some(f.refused.map((r) => `${r.run}/${r.file} (${r.why})`), 6)}`);
  if (f.last) {
    for (const x of f.last.run?.scope.exclusions ?? []) open.push(`left out of the last run: ${x.what} -- ${x.reason}`);
    lines.push(`Last run: ${f.last.name}, ${f.last.delivered ? `delivered${f.last.completeness ? `, ${f.last.completeness}` : ''}` : 'not delivered'}`);
    if (!f.last.delivered) open.push(`run ${f.last.name} stopped before its delivery: go on in its directory`);
  } else open.push('no run is on record');
  const inputs = new Map(f.runs.flatMap((r) => r.results.flatMap((x) => { const c = inputOf(x, 'cases'); return c ? [[c.file, c]] : []; })));
  for (const c of inputs.values()) if (fs.existsSync(c.file) && sha256File(c.file) !== c.sha256) open.push(`${posix(path.relative(workspace, c.file))} changed after the last run that used it`);
  lines.push(open.length ? 'Open:' : 'Open: nothing', ...open.map((o) => `- ${o}`));
  const undelivered = f.last && !f.last.delivered;
  if (undelivered) lines.push(`Go on: node "${CLI}" close --run "${posix(f.last.dir)}" --preview`);
  if ([...inputs.keys()].some((x) => fs.existsSync(x)) && f.runs.some((r) => r.delivered === 'final')) lines.push(`Run again: node "${CLI}" rerun --workspace "${posix(workspace)}" --feature ${f.feature} --text "<the request, as the user put it>"`);
  return lines;
}

export function applyVersions(f, now) {
  for (const s of new Set([...f.records, ...f.sceneRecords])) {
    if (Object.entries(s.versions ?? {}).some(([env, v]) => v && now[env]?.version && v !== now[env].version)) s.limits.push('version changed');
  }
  if (f.planned && f.sceneRecords.some((s) => s.limits.includes('version changed'))) {
    f.states = scenarioStates(f.scopeItems, f.sceneRecords, f.scopePin, f.declared);
    f.groups.find((g) => g.plan).items = [...f.states.values()];
  }
  for (const g of f.groups) for (const item of g.items) {
    if (!g.plan && item.cases.length && item.state !== 'failed' && verdictOf(item.cases) === 'open') item.state = 'open';
  }
}

/** Print the state of a workspace. options: { workspace?, feature?, cwd?, log }. Returns { exitCode, features }. */
export function printStatus({ workspace: given, feature, cwd = process.cwd(), log = console.log } = {}) {
  const workspace = findWorkspace(given, cwd), root = workspace ? path.dirname(workspace) : path.resolve(cwd);
  const others = otherWorkspaces(root, workspace);
  if (!workspace) log(`No .stepwitness in ${posix(root)} or above it: no verification is on record there. Start with the inventory and its basis.`);
  const names = !workspace ? [] : feature ? [feature] : [...new Set([...dirsIn(path.join(workspace, 'scenarios')), ...dirsIn(path.join(workspace, 'runs'))])].sort();
  if (workspace && feature && !['scenarios', 'runs'].some((d) => fs.existsSync(path.join(workspace, d, feature)))) throw new Error(`${posix(workspace)} holds no feature ${feature}`);
  const features = names.map((n) => featureStatus(workspace, n));
  const now = workspace ? currentVersions(workspace, [...new Set(features.flatMap((f) => f.records.flatMap((s) => Object.keys(s.versions))))]) : {};
  for (const f of features) applyVersions(f, now);
  if (workspace) log(`# ${posix(workspace)}${names.length ? '' : ': no feature is on record. Start with the inventory and its basis.'}`);
  for (const f of features) {
    for (const l of featureLines(f, now, workspace)) log(l);
    if (feature && f.planned) {
      for (const l of scenarioTable(f.scopeItems, { scope: '跨轮现状', states: f.states, records: f.records, runs: f.runs.flatMap((r) => r.results), scopePin: f.scopePin })) log(l);
    }
  }
  if (others.length) { log('## Other workspaces, not counted above'); for (const o of others) log(`- ${posix(path.relative(root, o))}`); }
  return { exitCode: 0, features };
}
