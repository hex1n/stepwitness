// Run a delivered run's saved checks again: a new run directory, the same case tables, a comparison ID by ID, and the close preview.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, runTable } from '../interface-check/cli.mjs';
import { loadAdapters } from '../interface-check/core.mjs';
import { EFFECTS_FILE, writeFacts } from './boundary.mjs';
import { attemptsOf, closeRun, loadResults, posix, RUN_FILE, RUN_FORMAT } from './close.mjs';
import { sha256File } from './receipt.mjs';
import { loadInventory } from './results.mjs';
import { currentVersions, findWorkspace, runsOf } from './status.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = posix(path.join(here, 'cli.mjs')), GUIDE = posix(path.resolve(here, '../../RERUN.md'));
const two = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;

/**
 * The table runs of an earlier run, one per table, adapters file and target with what each selected, and the results
 * files this command cannot repeat. `writes` marks one whose cases wrote with no effect facts on record: it cannot run
 * again as saved, because the close asks for the facts behind each write.
 */
function jobsOf(results, traced = true) {
  const jobs = new Map(), others = [];
  for (const r of results) {
    const inputs = Object.fromEntries((r.results.receipt?.inputs ?? []).map((i) => [i.role, { file: path.resolve(path.dirname(r.file), i.path), sha256: i.sha256 }]));
    const target = r.results.run?.target ?? null, other = (why) => others.push({ file: r.rel, target, why, writes: !traced && (r.results.scenarios ?? []).some((s) => s.kind === 'write' && s.triggered) });
    if (r.tool !== 'interface-check' || !inputs.cases) { other(inputs.script ? `scenario code with arguments of its own: ${path.basename(inputs.script.file)}` : `written by ${r.tool ?? 'no tool on record'}`); continue; }
    const gone = ['cases', 'adapters', 'inventory'].filter((k) => inputs[k] && !fs.existsSync(inputs[k].file));
    if (gone.length || !inputs.adapters) { other(gone.length ? `its ${gone.join(' and ')} file is gone` : 'its receipt names no adapters file'); continue; }
    const key = JSON.stringify([inputs.cases.file, inputs.adapters.file, target]);
    const job = jobs.get(key) ?? { inputs, target, out: posix(path.dirname(r.rel)), greps: [], all: false };
    const m = /^--grep ([\s\S]+)$/.exec(r.results.run?.selection ?? '');
    if (m) job.greps.push(m[1]); else job.all = true;
    jobs.set(key, job);
  }
  return { jobs: [...jobs.values()].map((j) => ({ ...j, grep: j.all ? undefined : [...new Set(j.greps)].map((g) => `(?:${g})`).join('|') })), others };
}

const recordsOf = (results) => attemptsOf(results.flatMap((r) => (r.results.scenarios ?? []).map((s) => ({ ...s, file: r.rel, startedAt: r.results.run?.startedAt ?? '' })))).records.filter((s) => !s.coverageOnly);
const short = (v) => { const t = JSON.stringify(v) ?? 'nothing'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };
/** The first things that differ in a record, or its reason. */
function why(s) {
  const d = (s.checks ?? []).flatMap((c) => c.diffs ?? []);
  if (d.length) return `${d.slice(0, 2).map((x) => `${x.path || '$'}: expected ${short(x.expected)}, got ${short(x.actual)}`).join('; ')}${d.length > 2 ? `; and ${d.length - 2} more` : ''}`;
  return s.reason ?? (s.checks ?? []).find((c) => c.status !== 'passed')?.reason ?? '';
}

/** The verdicts of two runs side by side, as Markdown lines. */
function comparison(before, after, others, changed) {
  const was = new Map(before.map((s) => [s.id, s])), now = new Map(after.map((s) => [s.id, s]));
  const rows = after.map((s) => ({ s, from: was.get(s.id)?.status ?? 'new' }));
  const groups = [
    ['Passed before, and not now', rows.filter((r) => r.from === 'passed' && r.s.status !== 'passed')],
    ['Passes now, and did not before', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status === 'passed')],
    ['Not passed in either run', rows.filter((r) => !['passed', 'new'].includes(r.from) && r.s.status !== 'passed')],
    ['New in this run', rows.filter((r) => r.from === 'new')],
  ];
  const same = rows.filter((r) => r.from === 'passed' && r.s.status === 'passed').map((r) => r.s.id), gone = before.filter((s) => !now.has(s.id));
  const lines = [`Both passed: ${same.length}. ${groups.map(([t, l]) => `${t}: ${l.length}`).join('. ')}. Judged before and not now: ${gone.length}.`];
  if (changed.length) lines.push('', `Changed since the earlier run, so a new verdict can come from the check and not from the system: ${changed.join(', ')}`);
  for (const [title, list] of groups) if (list.length) lines.push('', `${title}:`, ...list.map(({ s, from }) => `- ${s.id}: ${from} -> ${s.status}${s.status === 'passed' ? '' : ` -- ${why(s)} [${posix(path.join(path.dirname(s.file), s.evidence ?? ''))}]`}`));
  if (gone.length) lines.push('', 'Judged before and not now:', ...gone.map((s) => `- ${s.id}: ${s.status} in ${s.file}`));
  const list = (title, l) => { if (l.length) lines.push('', title, ...l.map((o) => `- ${o.file} on ${o.target ?? 'a target not named'}: ${o.why}`)); };
  list('Not run by this command. Run each in this run directory as the harness says, with its target in run.json, or give the reason under prior.notJudged:', others.filter((o) => !o.writes));
  list('Left out: it writes, and the earlier run has no effect facts for it. Its earlier verdict stands, and the report says so. Do not repair it in this run unless the user asks:', others.filter((o) => o.writes));
  return { lines, same };
}

/**
 * Run a feature's saved checks again. options: { workspace?, feature, text (the request), from? (an earlier run directory),
 * now?, log }. The earlier run is the newest delivered one that ran a case table. Write cases are skipped, as in any run
 * without --allow-writes; with effect facts on record, every call is also decided against them, under no scope version.
 * Returns { exitCode, run }: 0 when the close preview has no gap, 1 otherwise.
 */
export async function rerun({ workspace: given, feature, text, from, now = new Date(), cwd, log = console.log }) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('--text is required: the request, as the user put it');
  const workspace = findWorkspace(given, cwd);
  if (!workspace) throw new Error('no .stepwitness here or above; give --workspace');
  if (!feature) throw new Error('--feature is required: a directory name under scenarios/ or runs/');
  const runs = runsOf(workspace, feature).filter((r) => r.delivered === 'final' && r.run && jobsOf(r.results).jobs.length);
  const prior = from === undefined ? runs.at(-1) : runs.find((r) => r.dir.toLowerCase() === path.resolve(from).toLowerCase());
  if (!prior) throw new Error(`${from ?? `runs/${feature}`}: no delivered run with a case table that still exists; run the checks with interface-check, as INTERFACE-CHECK.md says`);
  const effects = path.join(prior.dir, EFFECTS_FILE), traced = fs.existsSync(effects);
  const { jobs, others } = jobsOf(prior.results, traced);

  // Everything is read and checked before the run directory is made.
  const environments = [...new Set(jobs.map((j) => j.target))];
  const unnamed = environments.filter((e) => !prior.run.targets.some((t) => t.environment === e));
  if (unnamed.length) throw new Error(`${prior.name}: run.json does not name the target ${unnamed.join(', ')} of its results`);
  const base = path.join(workspace, 'runs', feature), stamp = stampOf(now);
  let name = stamp;
  for (let n = 2; fs.existsSync(path.join(base, name)); n++) name = `${stamp}-${n}`;
  const dir = path.join(base, name), rel = (f) => posix(path.relative(dir, f));

  for (const j of jobs) loadCases(j.inputs.cases.file, { adapters: loadAdapters(j.inputs.adapters.file), inventory: j.inputs.inventory && loadInventory(j.inputs.inventory.file), outDir: path.join(dir, j.out) });

  const versions = currentVersions(workspace, environments);
  const targets = prior.run.targets.filter((t) => environments.includes(t.environment)).map(({ version, build, ...t }) => ({ ...t,
    ...(versions[t.environment]?.version && { version: versions[t.environment].version }),
    // The evidence of a build belongs to the run that collected it.
    ...(build && { build: { stores: build.stores, ...(build.verifiesChange !== undefined && { verifiesChange: build.verifiesChange }) } }) }));
  const w = writeFacts(prior.dir, []).summary, owed = [...new Set([...(w?.unknown ?? []), ...(w?.left ?? []), ...(w?.kept ?? [])])];
  const { inventory, ...scope } = prior.run.scope;
  const run = { format: RUN_FORMAT, id: `${feature}/${name}`, request: { text, mode: 'run' },
    scope: { ...scope, ...(inventory !== undefined && { inventory: rel(path.resolve(prior.dir, inventory)) }) }, targets,
    prior: { run: rel(prior.dir), intent: 'repeat', decisions: prior.run.prior?.decisions ?? [], obligations: owed.map((id) => ({ id, state: `open since ${prior.name}; not read back by the rerun` })), notJudged: [] } };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(run, null, 1) + '\n');
  if (traced) fs.copyFileSync(effects, path.join(dir, EFFECTS_FILE));

  log(`Run ${run.id} repeats ${prior.name}: ${jobs.length} case table run(s) on ${environments.join(', ')}`);
  for (const j of jobs) {
    const code = await runTable({ cases: j.inputs.cases.file, adapters: j.inputs.adapters.file, inventory: j.inputs.inventory?.file, grep: j.grep, target: j.target, out: path.join(dir, j.out), 'run-id': run.id, log: () => {}, ...(traced && { boundary: dir }) });
    log(`- ${posix(path.relative(workspace, j.inputs.cases.file))} on ${j.target}: exit ${code}, ${j.out}/results.json`);
  }
  const changed = [...new Set(jobs.flatMap((j) => Object.values(j.inputs)).filter((i) => sha256File(i.file) !== i.sha256).map((i) => posix(path.relative(workspace, i.file))))];
  const after = recordsOf(loadResults(dir, jobs.map((j) => path.join(dir, j.out, 'results.json')), run.id));
  const c = comparison(recordsOf(prior.results), after, others, changed);
  fs.writeFileSync(path.join(dir, 'comparison.md'), [`# ${run.id} beside ${prior.run.id}`, '', ...c.lines, '', 'Passed in both runs:', '', c.same.join(', ') || 'none', ''].join('\n'));
  log('');
  for (const l of c.lines) log(l);
  log('');
  // An entry that this run just used is proven by its results: the harness gets the line that says so, once.
  const harness = path.join(workspace, 'harness', 'HARNESS.md');
  if (closeRun({ run: dir, mode: 'preview', log: () => {} }).summary.items.some((i) => i.kind === 'gap' && i.topic === 'harness')) {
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
