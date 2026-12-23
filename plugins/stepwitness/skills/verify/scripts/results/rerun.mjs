// Run a delivered run's saved checks again: a new run directory, the same case tables, a comparison ID by ID, and the close preview.
import fs from 'node:fs';
import { comparisonTable } from './scenario-view.mjs';
import { asFound, assessed, caseEdited, comparableStatus } from './assessment.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, runTable } from '../interface-check/cli.mjs';
import { loadAdapters } from '../interface-check/core.mjs';
import { EFFECTS_FILE, EFFECTS_FORMAT, LEDGER_FILE, changesState, createScope, effectsProblems, readLedger, sharingOf, traceTemplate, unstated, writeFacts } from './boundary.mjs';
import { OUT_DIR, attemptsOf, closeRun, intactDelivery, loadResults, loadRun, openObligations, posix, RUN_FILE, RUN_FORMAT, walk } from './close.mjs';
import { editedScenarios } from './expectation.mjs';
import { sha256File } from './receipt.mjs';
import { SCRIPTS_FILE, callKey, carryWrites, filesOf, repeatScripts, runScript, targetsOf } from './repeat.mjs';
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
    const target = r.results.run?.target ?? null, other = (why) => others.push({ file: r.rel, target, why, ids: (r.results.scenarios ?? []).filter((s) => !s.coverageOnly).map((s) => s.id), at: r.results.run?.startedAt ?? '', writes: !ledgered && (r.results.scenarios ?? []).some((s) => s.kind === 'write' && s.triggered) });
    if (r.tool !== 'interface-check' || !inputs.cases) { other(inputs.script ? `scenario code with arguments of its own: ${path.basename(inputs.script.file)}` : `written by ${r.tool ?? 'no tool on record'}`); continue; }
    const gone = ['cases', 'adapters', 'inventory'].filter((k) => inputs[k] && !fs.existsSync(inputs[k].file));
    if (gone.length || !inputs.adapters) { other(gone.length ? `its ${gone.join(' and ')} file is gone` : 'its receipt names no adapters file'); continue; }
    const key = JSON.stringify([inputs.cases.file, inputs.adapters.file, target]);
    const job = jobs.get(key) ?? { inputs, target, out: posix(path.dirname(r.rel)), greps: [], all: false, saved: new Set() };
    for (const s of r.results.scenarios ?? []) if (!s.coverageOnly) job.saved.add(s.id);
    const m = /^--grep ([\s\S]+)$/.exec(r.results.run?.selection ?? '');
    if (m) job.greps.push(m[1]); else job.all = true;
    jobs.set(key, job);
  }
  return { jobs: [...jobs.values()].map((j) => ({ ...j, grep: j.all ? undefined : [...new Set(j.greps)].map((g) => `(?:${g})`).join('|') })), others };
}

/** The cases of its tables that a run selected and its table still holds, reads and writes: what a repeat of it covers. A table that cannot be read rules none out: the repeat then names what is wrong with it. */
function savedCases(r) {
  return new Map(jobsOf(r.results).jobs.flatMap((j) => {
    const held = caseIds(j.inputs.cases.file);
    return [...j.saved].filter((id) => !held || held.has(id)).map((id) => [JSON.stringify([j.inputs.cases.file, j.target, id]), `${id} on ${j.target ?? 'a target not named'}`]);
  }));
}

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

/** The verdicts of two runs side by side, as Markdown lines. `edited`: the scenarios whose expectation is another one now. */
function comparison(before, after, others, changed, left, edited) {
  // A record that did not reach the system names no entry, so only its case and its target tell which one it belongs to. An
  // edited case belongs to its earlier text by the same two. The same text through another entry is another observation.
  const pairs = new Map(), rest = new Set(before);
  const pair = (s, was) => { if (was) { pairs.set(s, was); rest.delete(was); } };
  for (const s of after) pair(s, before.find((x) => rest.has(x) && x.pathKey === s.pathKey));
  for (const s of after) if (!pairs.has(s)) pair(s, before.find((x) => rest.has(x) && x.placeKey === s.placeKey && !(x.triggered && s.triggered)));
  for (const s of after) if (!pairs.has(s)) pair(s, before.find((x) => rest.has(x) && x.siteKey === s.siteKey && caseEdited(x, s)));
  const all = after.map((s) => ({ s, from: pairs.get(s)?.status ?? 'new', edited: pairs.has(s) && (caseEdited(pairs.get(s), s) || edited.has(s.id)) }));
  const rows = all.filter((r) => !r.edited), redone = all.filter((r) => r.edited);
  const groups = [
    ['Passed before, and not now', rows.filter((r) => r.from === 'passed' && r.s.status !== 'passed')],
    ['Passes now, and did not before', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status === 'passed')],
    ['Not passed in either run', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status !== 'passed')],
    ['New in this run', rows.filter((r) => r.from === 'new')],
    ...(redone.length ? [['Case or expectation changed', redone, ', so the new verdict can come from the check and not from the system']] : []),
  ];
  const same = rows.filter((r) => r.from === 'passed' && r.s.status === 'passed').map((r) => r.s.id), gone = [...rest];
  const lines = [`Both passed: ${same.length}. ${groups.map(([t, l]) => `${t}: ${l.length}`).join('. ')}. Judged before and not now: ${gone.length}.`];
  if (changed.length) lines.push('', `Changed since the earlier run, so a new verdict can come from the check and not from the system: ${changed.join(', ')}`);
  if (left.length) lines.push('', `Saved cases outside the earlier run, so this repeat did not run them: ${left.join(', ')}`);
  for (const [title, list, note = ''] of groups) if (list.length) lines.push('', `${title}${note}:`, ...list.map(({ s, from }) => `- ${s.id}: ${from} -> ${s.status}${s.status === 'passed' ? '' : ` -- ${why(s)} [${posix(path.join(path.dirname(s.file), s.evidence ?? ''))}]`}`));
  if (gone.length) lines.push('', 'Judged before and not now:', ...gone.map((s) => `- ${s.id}: ${s.rawStatus} in ${s.file}`));
  const list = (title, l) => { if (l.length) lines.push('', title, ...l.map((o) => `- ${o.file} on ${o.target ?? 'a target not named'}: ${o.why}`)); };
  list(`Not run in this run directory yet. Run each here as the harness says, with its target in run.json, or give the reason under prior.notJudged. The next repeat runs a script itself once the feature's ${SCRIPTS_FILE} lists it:`, others.filter((o) => !o.writes));
  list('Left out: it writes, and the earlier run has no record of what it sent. Its earlier verdict stands, and the report says so. Do not repair it in this run unless the user asks:', others.filter((o) => o.writes));
  return { lines, same };
}

/** The names of the saved cases, of the whole runs before `name`, that the repeated run leaves out. */
function leftOut(all, prior, name) {
  const whole = all.filter((r) => r.delivered === 'final' && r.run && !r.run.scope.affected && r.name < name && jobsOf(r.results).jobs.length), held = savedCases(prior);
  return [...new Map(whole.flatMap((r) => [...savedCases(r)])).entries()].filter(([k]) => !held.has(k)).map(([, text]) => text);
}

/**
 * Write comparison.md of a repeat from what its directory holds now, so that it also counts what ran there after the
 * command. Returns { lines, summary }, or null for a run that repeats nothing or that is delivered.
 */
export function compareRepeat(dir) {
  const { run } = loadRun(dir), workspace = findWorkspace(undefined, dir);
  if (run?.prior?.intent !== 'repeat' || !workspace) return null;
  const all = runsOf(workspace, path.basename(path.dirname(dir))), name = path.basename(dir), me = all.find((r) => r.name === name);
  const prior = all.find((r) => r.dir === path.resolve(dir, run.prior.run));
  if (!prior?.run || !me || me.delivered) return null;
  const { jobs, others } = jobsOf(prior.results, fs.existsSync(path.join(prior.dir, LEDGER_FILE)));
  // A check counts as run here by its scenario IDs: one script can hold several checks, told apart by its arguments.
  const here = new Set(me.results.flatMap((r) => r.records.filter((s) => !s.coverageOnly).map((s) => s.id)));
  const pending = others.filter((o) => (o.ids.length ? !o.ids.every((id) => here.has(id)) : !me.results.some((r) => r.rel === o.file))).sort((a, b) => a.at.localeCompare(b.at));
  const changed = [...new Set(jobs.flatMap((j) => Object.values(j.inputs)).filter((i) => fs.existsSync(i.file) && sha256File(i.file) !== i.sha256).map((i) => posix(path.relative(workspace, i.file))))];
  const before = recordsOf(prior.results, prior.run).map((s) => ({ ...s, status: comparableStatus(asFound({ ...s, status: s.rawStatus })) })), after = recordsOf(me.results, run), ran = new Set(after.filter((s) => s.triggered).map((s) => `${s.id} on ${s.environment ?? 'a target not named'}`));
  const raw = (list) => list.map((s) => ({ ...s, status: s.rawStatus }));
  const edited = editedScenarios({ dir, id: run.id, records: raw(after) }, { dir: prior.dir, id: prior.run.id, records: raw(before) });
  const c = comparison(before, after, pending, changed, leftOut(all, prior, name).filter((x) => !ran.has(x)), edited);
  const { summary } = closeRun({ run: dir, mode: 'preview', log: () => {} });
  const lines = [...comparisonTable(summary), ...c.lines];
  fs.writeFileSync(path.join(dir, 'comparison.md'), [`# ${run.id} beside ${prior.run.id}`, '', ...lines, '', 'Passed in both runs:', '', c.same.join(', ') || 'none', ''].join('\n'));
  return { lines, summary };
}

/** What a repeat leaves on the systems and what nobody knows yet, each with the cleanup that its operation states; [] when nothing is open. */
function openWrites(dir, title) {
  const w = writeFacts(dir, []).summary;
  if (!w || !(w.left.length || w.unknown.length || w.unregistered.length)) return [];
  const { records } = readLedger(dir), rows = JSON.parse(fs.readFileSync(path.join(dir, EFFECTS_FILE), 'utf8')).operations, by = (id) => records.find((r) => r.type === 'attempt' && r.callId === id);
  const line = (what, callId) => { const a = by(callId), row = rows.find((o) => o.id === a?.operation); return `- ${what} (${callId}, ${a?.name} on ${a?.target}). Cleanup: ${row?.cleanup?.join('; ') || 'none stated'}`; };
  return [title,
    ...w.left.map((id) => line(`${id} is not shown removed`, records.find((r) => r.type === 'created' && String(r.id) === id).callId)),
    ...w.unregistered.map((id) => line('an accepted creation has no registered record', id)),
    ...w.unknown.map((id) => line('it is not known whether the call took effect', id))];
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
    for (const c of j.cases) {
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
 * effects? (a file of traces, effects/1, for the calls that no earlier run traced), readsOnly?, unrestricted?
 * (the environments stated not to be restricted; the new run.json keeps it), now?, log }. The earlier run is the
 * newest delivered one that ran a case table, passing over a run whose saved cases are only a part of another's: what a run left out is no smaller scope for the next.
 * Write cases run too, through the write boundary of the new run. On a target and stores that nobody shares they go out on
 * the local basis. On something shared they go out on the scope that a delivered run fixed for the operation, as long as it
 * stands, the operation is what it covered and a run or `unrestricted` says that the target is not restricted. Any other write is held back with its reason, and the rest goes on. A read of a
 * shared target needs its trace first: from any delivered run of the feature, or from `effects`. The scripts of
 * scenarios/{feature}/repeat.json run after the tables, those that clean up last and whatever happened before.
 * Returns { exitCode, run }: 0 when the close preview has no gap, 1 otherwise.
 */
export async function rerun({ workspace: given, feature, text, from, affected = false, readsOnly = false, unrestricted = [], effects: effectsFile, now = new Date(), cwd, log = console.log }) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('--text is required: the request, as the user put it');
  const workspace = findWorkspace(given, cwd);
  if (!workspace) throw new Error('no .stepwitness here or above; give --workspace');
  if (!feature) throw new Error('--feature is required: a directory name under scenarios/ or runs/');
  const all = runsOf(workspace, feature), delivered = all.filter((r) => r.delivered === 'final' && r.run), runs = delivered.filter((r) => jobsOf(r.results).jobs.length);
  const saved = new Map(runs.map((r) => [r, savedCases(r)])), whole = runs.filter((r) => !r.run.scope.affected);
  const partOf = (r, x) => saved.get(r).size < saved.get(x).size && [...saved.get(r).keys()].every((k) => saved.get(x).has(k));
  const prior = from === undefined ? whole.findLast((r) => !whole.some((x) => partOf(r, x))) : runs.find((r) => r.dir.toLowerCase() === path.resolve(from).toLowerCase());
  if (!prior) throw new Error(`${from ?? `runs/${feature}`}: no delivered run with a case table that still exists; run the checks with interface-check, as INTERFACE-CHECK.md says`);
  // What the runs after it put on record still holds, although their narrower selection is not the one to repeat.
  const later = delivered.slice(delivered.indexOf(prior) + 1), targetOf = targetsOf(delivered, prior, all.filter((r) => r.run), unrestricted);
  const stopped = all.filter((r) => !r.delivered && r.run && r.name > prior.name);
  const effects = path.join(prior.dir, EFFECTS_FILE), traced = fs.existsSync(effects);
  let { jobs } = jobsOf(prior.results);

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
    j.cases = cases.filter((c) => !grep || grep.test(c.id));
    if (affected) {
      const outside = j.cases.filter((c) => !j.saved.has(c.id));
      if (outside.length) log(`Outside the baseline selection on ${j.target}: ${outside.map((c) => c.id).join(', ')}`);
      j.cases = j.cases.filter((c) => j.saved.has(c.id) && !(readsOnly && c.kind === 'write'));
    }
    for (const c of j.cases) {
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
    log(`Affected scenarios: ${selection.scenarios.join(', ') || 'none'}. Saved cases: ${selection.cases.join(', ') || 'none'}.`);
    jobs = jobs.filter((j) => j.ids.size);
    if (!jobs.length) {
      const left = leftOut(all, prior, name);
      if (left.length) log(`Saved cases outside ${prior.name}, not considered here: ${left.join(', ')}`);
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
  const callsOf = (j, c) => [c.target, ...(c.expect.type === 'reference' ? [c.expect] : [])].map((t) => ({ target: j.adapters[t.adapter].target ?? j.target, entry: t.adapter, operation: t.operation }));
  const picked = jobs.flatMap((j) => j.cases.filter((c) => !j.ids || j.ids.has(c.id)).map((c) => ({ j, c, calls: callsOf(j, c) })));
  for (const { c, calls } of picked.filter((x) => x.c.kind === 'read')) {
    for (const call of calls) {
      const key = callKey(call), via = `${call.operation} via ${call.entry}`, given = stated.get(key), found = since.get(key);
      // The newest word on what the call does counts. What the earlier run itself traced as a write stops at the send point.
      const says = given ? changesState(given) && `${effectsFile} traces ${via} as state-changing`
        : found?.writes && before.get(key)?.writes !== true && `${found.run} traced ${via} as state-changing, after ${prior.name}`;
      if (says) throw new Error(`${says}: case ${c.id} is marked as a read and would send it. Correct the kind of the case, then run this again`);
      const row = given ?? (before.has(key) ? null : known.get(key)?.row);
      if (row) put(row);
      else if (!before.has(key) && sharingOf(prior.run, call.target).shared) untraced.set(key, call);
    }
  }
  if (untraced.size) {
    throw new Error([`${prior.name} called ${untraced.size} operation(s) on a shared target with no trace on record, so nothing shows that they only read. No run was made.`,
      'Follow each from its entry to the data layer: does it write? Save this with what you found, then run the same command with --effects FILE:', ...traceTemplate([...untraced.values()], { whole: true })].join('\n'));
  }
  // Which writes go out again, and on what. Nothing is sent before this is on record in the new run directory.
  const scripts = repeatScripts(workspace, feature).map((x) => ({ ...x, target: x.target ?? (environments.length === 1 ? environments[0] : undefined) }));
  const writeCalls = picked.filter((x) => x.c.kind === 'write').flatMap((x) => x.calls);
  const carry = readsOnly ? null : carryWrites({ delivered, prior, unsettledIn: [prior, ...later, ...stopped], calls: writeCalls, stated, targetOf, companions: scripts.some((x) => x.kind === 'write') });
  for (const row of carry?.rows.values() ?? []) put(row);
  for (const j of jobs) {
    j.held = new Map(picked.filter((x) => x.j === j && x.c.kind === 'write').flatMap(({ c, calls }) => { const why = calls.map((o) => [o, carry?.held.get(callKey(o))]).find(([, w]) => w); return why ? [[c.id, `${why[0].operation} via ${why[0].entry} on ${why[0].target}: ${why[1]}`]] : []; }));
  }
  for (const e of [...(carry?.environments ?? []), ...scripts.flatMap((x) => x.target ?? [])]) if (!environments.includes(e) && targetOf(e)) environments.push(e);
  const sameBuild = (t) => t.version !== undefined && prior.run.targets.some((x) => x.environment === t.environment) && versions[t.environment]?.version === t.version;
  const targets = environments.map(targetOf).map(({ version, build, ...t }) => ({ ...t,
    ...(versions[t.environment]?.version && { version: versions[t.environment].version }),
    // What shows that a build is loaded holds while the version that runs is the one it was collected on.
    ...(build && { build: { stores: build.stores, ...(build.verifiesChange !== undefined && { verifiesChange: build.verifiesChange }),
      ...(sameBuild({ ...t, version }) && Object.fromEntries(['changed', 'loaded'].filter((k) => build[k]).map((k) => [k, rel(path.resolve(prior.dir, build[k]))]))) } }) }));
  const unproven = targets.filter((t) => t.build && !t.build.loaded).map((t) => t.environment);
  const obligations = [prior, ...later].flatMap((r) => openObligations(r.dir).map((id) => ({ id, state: `open since ${r.name}; not read back by the rerun` })));
  const decisions = [...new Set([prior, ...later].flatMap((r) => r.run.prior?.decisions ?? []))], expectationChanges = later.flatMap((r) => r.run.expectationChanges ?? []);
  const { inventory, ...scope } = prior.run.scope;
  const run = { format: RUN_FORMAT, id: `${feature}/${name}`, request: { text, mode: 'run' },
    scope: { ...scope, ...(selection && { affected: selection }), ...(inventory !== undefined && { inventory: rel(path.resolve(prior.dir, inventory)) }) }, targets,
    prior: { run: rel(prior.dir), intent: 'repeat', decisions, obligations, notJudged: selection ? recordsOf(prior.results, prior.run).filter((s) => !selection.cases.includes(s.id))
        .map((s) => ({ id: s.id, reason: 'outside the affected selection' })) : [] },
    ...(expectationChanges.length && { expectationChanges }) };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(run, null, 1) + '\n');
  if (facts.operations.length) fs.writeFileSync(path.join(dir, EFFECTS_FILE), JSON.stringify(facts, null, 1) + '\n');

  for (const r of stopped) for (const l of openWrites(r.dir, `Run ${r.name} stopped before its delivery and left this open. Settle it in ${posix(r.dir)}:`)) log(l);
  log(`Run ${run.id} repeats ${prior.name}: ${jobs.length} case table run(s) on ${environments.join(', ')}`);
  const guards = carry?.guards ?? undefined;
  try {
    const rowOf = (key) => facts.operations.find((o) => callKey(o) === key);
    if (carry?.groups.length) log('Writes that it can send, each with its limit:');
    for (const g of carry?.groups ?? []) {
      const { version } = createScope({ runDir: dir, operations: g.keys.map((k) => rowOf(k).id), basis: g.source ? 'repeat' : 'local', source: g.source ?? undefined, guards });
      for (const o of g.keys.map(rowOf)) {
        log(`- ${o.id} ${o.operation} via ${o.entry} on ${o.target}: at most ${o.limits.maxAttempts} attempt(s)${o.records === 'creates' ? `, up to ${o.limits.creates} record(s) before the cleanup` : ''}; ${version}, ${g.source ? `the scope ${g.source.version} of ${g.source.run} (${g.source.basis})` : 'nothing shared'}`);
      }
    }
    if (carry?.dropped.length) log(['Not carried over, and no case calls it, so a script or a cleanup that needs it stays blocked:', ...carry.dropped.map((x) => `- ${x}`)].join('\n'));
    const writes = !!carry && writeCalls.length > 0;
    for (const j of jobs) {
      const code = await runTable({ cases: j.inputs.cases.file, adapters: j.inputs.adapters.file, inventory: j.inputs.inventory?.file, grep: j.grep, target: j.target, out: path.join(dir, j.out), 'run-id': run.id, log: () => {},
        ...((traced || carry?.groups.length) && facts.operations.length && { boundary: dir, guards }), ...(writes && { 'allow-writes': true, held: j.held }), openReads: true });
      log(`- ${posix(path.relative(workspace, j.inputs.cases.file))} on ${j.target}: exit ${code}, ${j.out}/results.json`);
    }
    for (const x of scripts.filter((s) => !s.cleanup)) {
      const not = selection ? 'the repeat runs only the affected cases' : !x.target ? 'several targets, and it names none' : x.kind === 'write' && !carry?.groups.length ? 'no write may go out in this repeat' : null;
      for (const l of not ? [`- script ${x.name}: not run, ${not}`] : runScript(x, { dir, runId: run.id, target: x.target })) log(l);
    }
  } catch (e) {
    log(`The repeat stopped midway: ${e.message}`);
    log(`Its run directory stays, with what went out on the ledger: ${posix(dir)}. Go on there.`);
    throw e;
  } finally {
    // Whatever happened before, what this run created is cleaned up by the scripts that do so, and the rest is named.
    if (readLedger(dir).records.some((r) => r.type === 'attempt')) {
      for (const x of scripts.filter((s) => s.cleanup)) for (const l of runScript(x, { dir, runId: run.id, target: x.target ?? '' })) log(l);
      for (const l of openWrites(dir, 'Open on the systems after this repeat. Settle each here and record it with `results ledger`, before the report:')) log(l);
    }
  }
  const { lines, summary } = compareRepeat(dir);
  log('');
  for (const l of lines) log(l);
  // A write that only lacks the word on its target needs no first write: the command above sends it.
  for (const j of jobs) for (const [id, w] of j.held) if ((carry?.unstated ?? []).some((e) => w.endsWith(unstated(e)))) j.held.delete(id);
  const back = jobs.filter((j) => j.held.size);
  for (const e of carry?.unstated ?? []) {
    log('');
    log(`Writes to ${e} did not go out: ${unstated(e)}. Look up in the project's own description of its environments, or ask the user, whether it is production or restricted in another way. The name does not settle it.`);
    log(`- It is not: run the same command again with --unrestricted ${e}. The new run records it, and later repeats write there without this step.`);
    log(`- It is: set "restricted": true on ${e} in ${posix(path.join(dir, RUN_FILE))}, and get the user's direction for each write there.`);
  }
  if (back.length) {
    log(''); log('Held back, and not sent. Clear each reason as WRITE.md says for a first write: trace it into effects.json, get its basis and fix a scope version. Then run it in this directory:');
    for (const j of back) {
      for (const [id, w] of j.held) log(`- ${id}: ${w}`);
      const exact = `^(?:${[...j.held.keys()].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`, at = (f) => `"${posix(f)}"`;
      log(`  node "${posix(path.resolve(here, '../interface-check/cli.mjs'))}" run --cases ${at(j.inputs.cases.file)} --adapters ${at(j.inputs.adapters.file)}${j.inputs.inventory ? ` --inventory ${at(j.inputs.inventory.file)}` : ''} --grep '${exact}'${j.target ? ` --target ${j.target}` : ''} --out ${at(path.join(dir, `${j.out}-held`))} --run-id ${run.id} --boundary ${at(dir)}${guards ? ` --guards ${at(guards)}` : ''} --allow-writes`);
    }
  }
  if (unproven.length) log(`\nrun.json gives no build.loaded for ${unproven.join(', ')}: nothing shows that the earlier build still runs. Put the evidence for the build that runs now, or name its version with harness/versions.json, so that the next repeat can tell`);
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
