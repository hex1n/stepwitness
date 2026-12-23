// Run a delivered run's saved checks again: a new run directory, the same case tables, a comparison ID by ID, and the close preview.
import fs from 'node:fs';
import { comparisonTable } from './scenario-view.mjs';
import { assessed, comparableStatus } from './assessment.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, runTable } from '../interface-check/cli.mjs';
import { loadAdapters } from '../interface-check/core.mjs';
import { EFFECTS_FILE, EFFECTS_FORMAT, LEDGER_FILE, changesState, effectsProblems, sharingOf, traceTemplate, writeFacts } from './boundary.mjs';
import { attemptsOf, closeRun, intactDelivery, loadResults, posix, RUN_FILE, RUN_FORMAT } from './close.mjs';
import { sha256File } from './receipt.mjs';
import { loadInventory } from './results.mjs';
import { applyVersions, caseIds, currentVersions, featureStatus, findWorkspace, runsOf } from './status.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = posix(path.join(here, 'cli.mjs')), GUIDE = posix(path.resolve(here, '../../RERUN.md'));
const two = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;

/**
 * The table runs of an earlier run, one per table, adapters file and target with what each selected, and the results
 * files this command cannot repeat. `writes` marks one whose cases wrote in a run that kept no ledger: it cannot run
 * again as saved, because the close asks for the facts behind each write.
 */
function jobsOf(results, ledgered = true) {
  const jobs = new Map(), others = [];
  for (const r of results) {
    const inputs = Object.fromEntries((r.results.receipt?.inputs ?? []).map((i) => [i.role, { file: path.resolve(path.dirname(r.file), i.path), sha256: i.sha256 }]));
    const target = r.results.run?.target ?? null, other = (why) => others.push({ file: r.rel, target, why, writes: !ledgered && (r.results.scenarios ?? []).some((s) => s.kind === 'write' && s.triggered) });
    if (r.tool !== 'interface-check' || !inputs.cases) { other(inputs.script ? `scenario code with arguments of its own: ${path.basename(inputs.script.file)}` : `written by ${r.tool ?? 'no tool on record'}`); continue; }
    const gone = ['cases', 'adapters', 'inventory'].filter((k) => inputs[k] && !fs.existsSync(inputs[k].file));
    if (gone.length || !inputs.adapters) { other(gone.length ? `its ${gone.join(' and ')} file is gone` : 'its receipt names no adapters file'); continue; }
    const key = JSON.stringify([inputs.cases.file, inputs.adapters.file, target]);
    const job = jobs.get(key) ?? { inputs, target, out: posix(path.dirname(r.rel)), greps: [], all: false, savedReads: new Set() };
    for (const s of r.results.scenarios ?? []) if (s.kind === 'read' && !s.coverageOnly) job.savedReads.add(s.id);
    const m = /^--grep ([\s\S]+)$/.exec(r.results.run?.selection ?? '');
    if (m) job.greps.push(m[1]); else job.all = true;
    jobs.set(key, job);
  }
  return { jobs: [...jobs.values()].map((j) => ({ ...j, grep: j.all ? undefined : [...new Set(j.greps)].map((g) => `(?:${g})`).join('|') })), others };
}

/** The read cases that a run judged and its table still holds. A table that cannot be read rules none out: the repeat then names what is wrong with it. */
function savedReads(r) {
  return new Map(jobsOf(r.results).jobs.flatMap((j) => {
    const held = caseIds(j.inputs.cases.file);
    return [...j.savedReads].filter((id) => !held || held.has(id)).map((id) => [JSON.stringify([j.inputs.cases.file, j.target, id]), `${id} on ${j.target ?? 'a target not named'}`]);
  }));
}

const callKey = (o) => JSON.stringify([o.target, o.entry, o.operation]);
/** The newest trace of each operation in the effect facts of `runs`, oldest first: whether it changes state, its row, and the run. */
function tracesOf(runs) {
  const by = new Map();
  for (const r of runs) {
    let facts;
    try { facts = JSON.parse(fs.readFileSync(path.join(r.dir, EFFECTS_FILE), 'utf8')); } catch { continue; }
    for (const o of facts.operations ?? []) if (o?.trace) by.set(callKey(o), { writes: changesState(o), row: o, run: r.name });
  }
  return by;
}

/** The rows of a file of traces given to the repeat, by call. */
function tracesGiven(file) {
  let facts;
  try { facts = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`--effects ${file} cannot be read: ${e.code ?? e.message}`); }
  const bad = effectsProblems(facts);
  if (bad.length) throw new Error(`--effects ${file}: ${bad.join('; ')}`);
  return new Map(facts.operations.map((o) => [callKey(o), o]));
}

const recordsOf = (results, run) => attemptsOf(results.flatMap((r) => assessed(r, run))).records
  .filter((s) => !s.coverageOnly).map((s) => ({ ...s, rawStatus: s.status, status: comparableStatus(s) }));
const short = (v) => { const t = JSON.stringify(v) ?? 'nothing'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };
/** The first things that differ in a record, or its reason. */
function why(s) {
  const d = (s.checks ?? []).flatMap((c) => c.diffs ?? []);
  if (d.length) return `${d.slice(0, 2).map((x) => `${x.path || '$'}: expected ${short(x.expected)}, got ${short(x.actual)}`).join('; ')}${d.length > 2 ? `; and ${d.length - 2} more` : ''}`;
  return s.reason ?? (s.checks ?? []).find((c) => c.status !== 'passed')?.reason ?? '';
}

/** The verdicts of two runs side by side, as Markdown lines. */
function comparison(before, after, others, changed, left) {
  const was = new Map(before.map((s) => [s.pathKey, s])), now = new Map(after.map((s) => [s.pathKey, s]));
  const rows = after.map((s) => ({ s, from: was.get(s.pathKey)?.status ?? 'new' }));
  const groups = [
    ['Passed before, and not now', rows.filter((r) => r.from === 'passed' && r.s.status !== 'passed')],
    ['Passes now, and did not before', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status === 'passed')],
    ['Not passed in either run', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status !== 'passed')],
    ['New in this run', rows.filter((r) => r.from === 'new')],
  ];
  const same = rows.filter((r) => r.from === 'passed' && r.s.status === 'passed').map((r) => r.s.id), gone = before.filter((s) => !now.has(s.pathKey));
  const lines = [`Both passed: ${same.length}. ${groups.map(([t, l]) => `${t}: ${l.length}`).join('. ')}. Judged before and not now: ${gone.length}.`];
  if (changed.length) lines.push('', `Changed since the earlier run, so a new verdict can come from the check and not from the system: ${changed.join(', ')}`);
  if (left.length) lines.push('', `Saved read cases outside the earlier run, so this repeat did not run them: ${left.join(', ')}`);
  for (const [title, list] of groups) if (list.length) lines.push('', `${title}:`, ...list.map(({ s, from }) => `- ${s.id}: ${from} -> ${s.status}${s.status === 'passed' ? '' : ` -- ${why(s)} [${posix(path.join(path.dirname(s.file), s.evidence ?? ''))}]`}`));
  if (gone.length) lines.push('', 'Judged before and not now:', ...gone.map((s) => `- ${s.id}: ${s.rawStatus} in ${s.file}`));
  const list = (title, l) => { if (l.length) lines.push('', title, ...l.map((o) => `- ${o.file} on ${o.target ?? 'a target not named'}: ${o.why}`)); };
  list('Not run by this command. Run each in this run directory as the harness says, with its target in run.json, or give the reason under prior.notJudged:', others.filter((o) => !o.writes));
  list('Left out: it writes, and the earlier run has no record of what it sent. Its earlier verdict stands, and the report says so. Do not repair it in this run unless the user asks:', others.filter((o) => o.writes));
  return { lines, same };
}

// Preserve the saved scope. A shared case joins scenarios that must be judged
// together, since a set of required checks cannot be assembled across runs.
// `all` are the runs that status reads: what it shows as not passed is selected too, whichever run says so.
function affectedSelection(workspace, feature, all, runs, prior, jobs, versions) {
  const history = runs.filter((r) => r === prior || r.run.scope.affected?.baseline === prior.run.id);
  for (const r of history) if (!intactDelivery(r.dir)) throw new Error(`${r.name} differs from its delivery; cannot choose --affected checks`);
  const f = featureStatus(workspace, feature, history);
  if (!f.planned || !prior.run.scope.inventory || path.resolve(prior.dir, prior.run.scope.inventory) !== f.inventory
      || jobs.some((j) => j.inputs.inventory?.file !== f.inventory)) {
    throw new Error('--affected needs a scenario plan in the feature inventory used by the saved tables');
  }
  const shown = featureStatus(workspace, feature, all);
  for (const x of [f, shown]) applyVersions(x, versions);
  const needed = new Set([f, shown].flatMap((x) => [...x.states.values()].filter((s) => s.state !== 'passed').map((s) => s.id)));
  const byScene = new Map();
  const required = new Map(f.scopeItems.filter((s) => s.requiredChecks).map((s) => [s.id, new Set(s.requiredChecks.map((p) => p.case))]));
  for (const j of jobs) {
    const adapterHash = sha256File(j.inputs.adapters.file);
    const proven = new Set();
    for (const r of history) {
      for (const x of r.results) {
        const inputs = x.results.receipt?.inputs ?? [];
        const same = (key) => inputs.some((i) => i.role === key && path.resolve(path.dirname(x.file), i.path) === j.inputs[key].file
          && (key !== 'adapters' || i.sha256 === adapterHash));
        if (x.results.run?.target !== j.target || !same('cases') || !same('adapters')) continue;
        for (const s of f.records) {
          if (s.run === r.name && s.file === x.rel && s.triggered && !s.limits.includes('case changed')) proven.add(s.id);
        }
      }
    }
    j.ids = new Set();
    for (const c of j.reads) {
      const scenes = c.covers.filter((id) => f.states.has(id) && (!required.has(id) || required.get(id).has(c.id)));
      for (const id of scenes) {
        if (!proven.has(c.id)) needed.add(id);
        if (!byScene.has(id)) byScene.set(id, []);
        byScene.get(id).push({ j, c, scenes });
      }
    }
  }
  for (const id of needed) {
    for (const { j, c, scenes } of byScene.get(id) ?? []) {
      j.ids.add(c.id);
      for (const other of scenes) needed.add(other);
    }
  }
  const cases = new Set();
  for (const j of jobs) if (j.ids.size) {
    const exact = [...j.ids].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    j.grep = '^(?:' + exact.join('|') + ')$';
    for (const id of j.ids) cases.add(id);
  }
  return { baseline: prior.run.id, scenarios: [...needed], cases: [...cases] };
}

/**
 * Run a feature's saved checks again. options: { workspace?, feature, text (the request), from? (an earlier run directory),
 * effects? (a file of traces, effects/1, for the calls that no earlier run traced), now?, log }. The earlier run is the
 * newest delivered one that ran a case table, passing over a run whose saved read cases are only a part of another's: what a run left out is no smaller scope for the next. Write cases are skipped, as in any run
 * without --allow-writes; with effect facts on record, every call is also decided against them, under no scope version. A
 * read of a shared target needs its trace first: from any delivered run of the feature, or from `effects`.
 * Returns { exitCode, run }: 0 when the close preview has no gap, 1 otherwise.
 */
export async function rerun({ workspace: given, feature, text, from, affected = false, effects: effectsFile, now = new Date(), cwd, log = console.log }) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('--text is required: the request, as the user put it');
  const workspace = findWorkspace(given, cwd);
  if (!workspace) throw new Error('no .stepwitness here or above; give --workspace');
  if (!feature) throw new Error('--feature is required: a directory name under scenarios/ or runs/');
  const all = runsOf(workspace, feature), runs = all.filter((r) => r.delivered === 'final' && r.run && jobsOf(r.results).jobs.length);
  const saved = new Map(runs.map((r) => [r, savedReads(r)])), whole = runs.filter((r) => !r.run.scope.affected);
  const partOf = (r, x) => saved.get(r).size < saved.get(x).size && [...saved.get(r).keys()].every((k) => saved.get(x).has(k));
  const prior = from === undefined ? whole.findLast((r) => !whole.some((x) => partOf(r, x))) : runs.find((r) => r.dir.toLowerCase() === path.resolve(from).toLowerCase());
  if (!prior) throw new Error(`${from ?? `runs/${feature}`}: no delivered run with a case table that still exists; run the checks with interface-check, as INTERFACE-CHECK.md says`);
  const left = [...new Map(whole.flatMap((r) => [...saved.get(r)])).entries()].filter(([k]) => !saved.get(prior).has(k)).map(([, name]) => name);
  // What the runs after it put on record still holds, although their narrower selection is not the one to repeat.
  const later = runs.slice(runs.indexOf(prior) + 1);
  const effects = path.join(prior.dir, EFFECTS_FILE), traced = fs.existsSync(effects);
  let { jobs, others } = jobsOf(prior.results, fs.existsSync(path.join(prior.dir, LEDGER_FILE)));

  // Everything is read and checked before the run directory is made.
  const selected = new Set(jobs.map((j) => j.target));
  const base = path.join(workspace, 'runs', feature), stamp = stampOf(now);
  let name = stamp;
  for (let n = 2; fs.existsSync(path.join(base, name)); n++) name = `${stamp}-${n}`;
  const dir = path.join(base, name), rel = (f) => posix(path.relative(dir, f));

  for (const j of jobs) {
    const adapters = loadAdapters(j.inputs.adapters.file);
    const { cases } = loadCases(j.inputs.cases.file, { adapters, inventory: j.inputs.inventory && loadInventory(j.inputs.inventory.file), outDir: path.join(dir, j.out) });
    j.adapters = adapters;
    const grep = j.grep && new RegExp(j.grep);
    j.reads = cases.filter((c) => c.kind === 'read' && (!grep || grep.test(c.id)));
    if (affected) {
      const outside = j.reads.filter((c) => !j.savedReads.has(c.id));
      if (outside.length) log(`Outside the baseline read selection on ${j.target}: ${outside.map((c) => c.id).join(', ')}`);
      j.reads = j.reads.filter((c) => j.savedReads.has(c.id));
    }
    for (const c of j.reads) {
      const names = c.expect.type === 'reference' ? [c.target.adapter, c.expect.adapter] : [c.target.adapter];
      for (const name of names) if (adapters[name].target) selected.add(adapters[name].target);
    }
  }
  const environments = [...selected];
  const unnamed = environments.filter((e) => !prior.run.targets.some((t) => t.environment === e));
  if (unnamed.length) throw new Error(`${prior.name}: run.json does not name the target ${unnamed.join(', ')} of its results`);

  const versions = currentVersions(workspace, environments);
  const selection = affected && affectedSelection(workspace, feature, all, runs, prior, jobs, versions);
  if (selection) {
    log(`Affected scenarios: ${selection.scenarios.join(', ') || 'none'}. Saved read cases: ${selection.cases.join(', ') || 'none'}.`);
    jobs = jobs.filter((j) => j.ids.size);
    if (!jobs.length) {
      if (left.length) log(`Saved read cases outside ${prior.name}, not considered here: ${left.join(', ')}`);
      log('No run created. Unselected checks and write obligations remain as recorded.');
      return { exitCode: selection.scenarios.length ? 1 : 0, run: null };
    }
  }
  const before = tracesOf([prior]), since = tracesOf(later), known = tracesOf(runs), stated = effectsFile === undefined ? new Map() : tracesGiven(path.resolve(cwd ?? '.', effectsFile));
  const facts = traced ? JSON.parse(fs.readFileSync(effects, 'utf8')) : { format: EFFECTS_FORMAT, operations: [] }, untraced = new Map();
  const put = (row) => {
    const at = facts.operations.findIndex((o) => callKey(o) === callKey(row)), taken = new Set(facts.operations.map((o) => o.id));
    let id = row.id;
    for (let n = 2; at < 0 && taken.has(id); n++) id = `${row.id}-${n}`;
    if (at < 0) facts.operations.push({ ...row, id }); else facts.operations[at] = { ...row, id: facts.operations[at].id };
  };
  for (const j of jobs) {
    for (const c of j.reads.filter((x) => !j.ids || j.ids.has(x.id))) {
      for (const t of [c.target, ...(c.expect.type === 'reference' ? [c.expect] : [])]) {
        const call = { target: j.adapters[t.adapter].target ?? j.target, entry: t.adapter, operation: t.operation }, key = callKey(call), given = stated.get(key), found = since.get(key);
        // The newest word on what the call does counts. What the earlier run itself traced as a write stops at the send point.
        const says = given ? changesState(given) && `${effectsFile} traces ${t.operation} via ${t.adapter} as state-changing`
          : found?.writes && before.get(key)?.writes !== true && `${found.run} traced ${t.operation} via ${t.adapter} as state-changing, after ${prior.name}`;
        if (says) throw new Error(`${says}: case ${c.id} is marked as a read and would send it. Correct the kind of the case, then run this again`);
        const row = given ?? (before.has(key) ? null : known.get(key)?.row);
        if (row) put(row);
        else if (!before.has(key) && sharingOf(prior.run, call.target).shared) untraced.set(key, call);
      }
    }
  }
  if (untraced.size) {
    throw new Error([`${prior.name} called ${untraced.size} operation(s) on a shared target with no trace on record, so nothing shows that they only read. No run was made.`,
      'Follow each from its entry to the data layer: does it write? Save this with what you found, then run the same command with --effects FILE:', ...traceTemplate([...untraced.values()], { whole: true })].join('\n'));
  }
  const targets = prior.run.targets.filter((t) => environments.includes(t.environment)).map(({ version, build, ...t }) => ({ ...t,
    ...(versions[t.environment]?.version && { version: versions[t.environment].version }),
    // The evidence of a build belongs to the run that collected it.
    ...(build && { build: { stores: build.stores, ...(build.verifiesChange !== undefined && { verifiesChange: build.verifiesChange }) } }) }));
  const obligations = [prior, ...later].flatMap((r) => { const w = writeFacts(r.dir, []).summary; return [...new Set([...(w?.unknown ?? []), ...(w?.left ?? []), ...(w?.kept ?? [])])].map((id) => ({ id, state: `open since ${r.name}; not read back by the rerun` })); });
  const decisions = [...new Set([prior, ...later].flatMap((r) => r.run.prior?.decisions ?? []))], expectationChanges = later.flatMap((r) => r.run.expectationChanges ?? []);
  const { inventory, ...scope } = prior.run.scope;
  const run = { format: RUN_FORMAT, id: `${feature}/${name}`, request: { text, mode: 'run' },
    scope: { ...scope, ...(selection && { affected: selection }), ...(inventory !== undefined && { inventory: rel(path.resolve(prior.dir, inventory)) }) }, targets,
    prior: { run: rel(prior.dir), intent: 'repeat', decisions, obligations, notJudged: selection ? recordsOf(prior.results, prior.run).filter((s) => !selection.cases.includes(s.id))
        .map((s) => ({ id: s.id, reason: 'outside the affected read selection' })) : [] },
    ...(expectationChanges.length && { expectationChanges }) };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(run, null, 1) + '\n');
  if (facts.operations.length) fs.writeFileSync(path.join(dir, EFFECTS_FILE), JSON.stringify(facts, null, 1) + '\n');

  log(`Run ${run.id} repeats ${prior.name}: ${jobs.length} case table run(s) on ${environments.join(', ')}`);
  for (const j of jobs) {
    const code = await runTable({ cases: j.inputs.cases.file, adapters: j.inputs.adapters.file, inventory: j.inputs.inventory?.file, grep: j.grep, target: j.target, out: path.join(dir, j.out), 'run-id': run.id, log: () => {}, ...(traced && { boundary: dir }) });
    log(`- ${posix(path.relative(workspace, j.inputs.cases.file))} on ${j.target}: exit ${code}, ${j.out}/results.json`);
  }
  const changed = [...new Set(jobs.flatMap((j) => Object.values(j.inputs)).filter((i) => sha256File(i.file) !== i.sha256).map((i) => posix(path.relative(workspace, i.file))))];
  const after = recordsOf(loadResults(dir, jobs.map((j) => path.join(dir, j.out, 'results.json')), run.id), run);
  const c = comparison(recordsOf(prior.results, prior.run), after, others, changed, left);
  const { summary } = closeRun({ run: dir, mode: 'preview', log: () => {} });
  c.lines.unshift(...comparisonTable(summary));
  fs.writeFileSync(path.join(dir, 'comparison.md'), [`# ${run.id} beside ${prior.run.id}`, '', ...c.lines, '', 'Passed in both runs:', '', c.same.join(', ') || 'none', ''].join('\n'));
  log('');
  for (const l of c.lines) log(l);
  log('');
  // An entry that this run just used is proven by its results: the harness gets the line that says so, once.
  const harness = path.join(workspace, 'harness', 'HARNESS.md');
  if (summary.items.some((i) => i.kind === 'gap' && i.topic === 'harness')) {
    fs.mkdirSync(path.dirname(harness), { recursive: true });
    const old = fs.existsSync(harness) ? fs.readFileSync(harness, 'utf8') : '', eol = old.includes('\r\n') ? '\r\n' : '\n', day = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
    const line = (j) => `- Saved checks on ${j.target}: \`results rerun --feature ${feature}\` runs ${posix(path.relative(workspace, j.inputs.cases.file))} through ${posix(path.relative(workspace, j.inputs.adapters.file))}. verified ${day} ([results](../runs/${run.id}/${j.out}/results.json))`;
    fs.appendFileSync(harness, `${old && !old.endsWith('\n') ? eol : ''}${jobs.map(line).join(eol)}${eol}`);
    log(`harness/HARNESS.md: added ${jobs.length} line(s) that cite the results of this run`);
  }
  const { exitCode } = closeRun({ run: dir, mode: 'preview', log });
  log('');
  log(`Next: read ${GUIDE}, write the report, then deliver it:`);
  log(`node "${CLI}" close --run "${posix(dir)}" --final --report "${posix(path.join(dir, `${stamp.slice(0, 8)}-${feature}-e2e-test-report.md`))}"`);
  return { exitCode, run: dir };
}
