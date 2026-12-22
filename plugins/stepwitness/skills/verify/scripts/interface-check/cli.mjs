#!/usr/bin/env node
// Thin entry points over core.mjs: `run` executes a case table (one call, one expectation per case); `recheck` judges a results
// file again from its evidence; `surface` lists the passes that judged little or nothing in the results files under a
// directory; `merge` forwards to the shared results merge.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBoundary } from '../results/boundary.mjs';
import { ORIGINS, PATH_MAX, caseFiles, checkRemarks, checkRules, fileTakenBy, loadAdapters, loadInventory, openRun, resultProblem } from './core.mjs';
import { printRecheck, printSurface } from './recheck.mjs';
import { mergeFiles } from '../results/results.mjs';

const USAGE = `usage:
  node cli.mjs run --cases FILE --adapters FILE --out DIR [--inventory FILE] [--grep REGEX]
                   [--allow-writes] [--update-baseline] [--target LABEL] [--run-id ID]
                   [--boundary RUN_DIR [--guards FILE.mjs]]
  node cli.mjs recheck --results FILE [--run-id ID]
  node cli.mjs surface --dir DIR
  node cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...`;

function parseArgs(argv) {
  const flags = new Set(['--allow-writes', '--update-baseline']);
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags.has(a)) opts[a.slice(2)] = true;
    else if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
    else opts._.push(a);
  }
  return opts;
}

const isPlainObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isCode = (x) => typeof x === 'string' || typeof x === 'number';

/**
 * Turn one raw case into the complete internal case a run accepts, or report everything wrong with it.
 * ctx: { dir (the table's directory), adapters?, inventory?, outDir? }. Returns { case, errors }; `case` is null
 * when there is any error. Every field the run reads is checked here, including the result a `value` or `file`
 * gives and, with outDir, the length of every path the case writes, so a run never meets a configuration error.
 */
export function normalizeCase(raw, n, ctx) {
  const errors = [];
  const where = `case ${typeof raw?.id === 'string' && raw.id ? raw.id : `#${n + 1}`}`;
  const bad = (msg) => errors.push(`${where}: ${msg}`);
  const attempt = (fn) => { try { return fn(); } catch (e) { errors.push(e.message.startsWith(where) ? e.message : `${where}: ${e.message}`); return undefined; } };
  if (!isPlainObject(raw)) return { case: null, errors: [`${where}: is not an object`] };
  const { id, title, kind, target, expect: e = {}, compare = {}, covers = [], remarks } = raw;
  if (typeof id !== 'string' || !id) bad('id must be a nonempty string');
  if (typeof title !== 'string' || !title) bad('title must be a nonempty string');
  if (kind !== 'read' && kind !== 'write') bad('kind must be read or write');
  const adapterKnown = (name, what) => {
    if (typeof name !== 'string' || !name) return bad(`${what} needs an adapter name`);
    if (ctx.adapters && !Object.hasOwn(ctx.adapters, name)) bad(`${what} adapter ${name} is not in the adapters file`);
  };
  if (!isPlainObject(target)) bad('target must be { adapter, operation, input }');
  else {
    adapterKnown(target.adapter, 'target');
    if (typeof target.operation !== 'string' || !target.operation) bad('target needs an operation name');
  }
  attempt(() => checkRules(compare));
  attempt(() => checkRemarks(remarks, where));
  if (!(Array.isArray(covers) && covers.every((x) => typeof x === 'string'))) bad('covers must be an array of strings');
  else if (ctx.inventory) {
    const known = new Set(ctx.inventory.items.map((i) => i.id));
    for (const c of covers) if (!known.has(c)) bad(`covers ${c}, which the inventory lacks`);
  }
  let expect = null;
  if (!isPlainObject(e)) bad('expect must be an object');
  else if (e.type === 'reference') {
    adapterKnown(e.adapter, 'reference');
    if ('operation' in e && (typeof e.operation !== 'string' || !e.operation)) bad('reference operation must be a nonempty string');
    if ('expectedErrors' in e && !(Array.isArray(e.expectedErrors) && e.expectedErrors.every(isCode))) bad('reference expectedErrors must be an array of codes (strings or numbers)');
    expect = { type: 'reference', adapter: e.adapter, operation: e.operation ?? target?.operation, input: 'input' in e ? e.input : target?.input, expectedErrors: e.expectedErrors ?? [] };
  } else if (e.type === 'specified' || e.type === 'derived') {
    // A derived value is worked out from a named source, such as a query on the data store; it is checked like a specified one.
    if (typeof e.basis !== 'string' || !e.basis) bad(`${e.type} expectation needs a basis`);
    // Where the value came from; a value read from the code under test is counted apart from the independent ones.
    if ('from' in e && !ORIGINS.includes(e.from)) bad(`${e.type} expectation from must be one of ${ORIGINS.join(', ')}`);
    let value;
    if (('value' in e) === ('file' in e)) bad(`${e.type} expectation needs exactly one of value or file`);
    else if ('file' in e) {
      if (typeof e.file !== 'string' || !e.file) bad(`${e.type} file must be a nonempty path`);
      else value = attempt(() => JSON.parse(fs.readFileSync(path.resolve(ctx.dir, e.file), 'utf8')));
    } else value = e.value;
    const source = 'file' in e ? `file ${e.file}` : 'value';
    if (value !== undefined || 'value' in e) { const why = resultProblem(value); if (why) bad(`${e.type} ${source} ${why}`); }
    expect = { type: e.type, basis: e.basis, value, ...('from' in e && { from: e.from }) };
  } else if (e.type === 'observed') expect = { type: 'observed' };
  else bad('expect.type must be reference, specified, derived or observed');
  if (ctx.outDir && typeof id === 'string' && id && expect) {
    for (const f of caseFiles({ outDir: ctx.outDir, baselineDir: path.join(ctx.dir, 'baselines'), id, observed: expect.type === 'observed' })) {
      if (f.length > PATH_MAX) bad(`writes ${f}, ${f.length} characters, over the ${PATH_MAX} a Windows path allows; use a shorter output or table directory`);
    }
  }
  if (errors.length) return { case: null, errors };
  return { case: Object.freeze({ id, title, kind, target: { adapter: target.adapter, operation: target.operation, input: target.input }, expect, compare, covers: [...covers], remarks }), errors };
}

/**
 * Validate a whole case table before anything runs: every case through normalizeCase, then what spans cases
 * (repeated ids, ids sharing a file name). All errors are collected and thrown together, so a table either runs
 * whole or not at all. ctx as for normalizeCase, without dir.
 */
export function loadCases(file, ctx = {}) {
  const dir = path.dirname(path.resolve(file));
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isPlainObject(table)) throw new Error(`${file}: must be an object { "cases": [...] }`);
  const raw = table.cases ?? [];
  if (!Array.isArray(raw)) throw new Error(`${file}: "cases" must be an array`);
  const errors = [], cases = [];
  const ids = new Set(), files = new Map();
  raw.forEach((c, n) => {
    const r = normalizeCase(c, n, { ...ctx, dir });
    errors.push(...r.errors);
    if (typeof c?.id !== 'string' || !c.id) return;
    if (ids.has(c.id)) errors.push(`case ${c.id}: duplicate id`);
    else {
      ids.add(c.id);
      const other = fileTakenBy(files, c.id);
      if (other !== null) errors.push(`case ${c.id}: shares its evidence and baseline file name with case ${other}; rename one`);
    }
    if (r.case) cases.push(r.case);
  });
  if (errors.length) {
    const err = new Error(`${file}: ${errors.length} error(s); nothing was run\n  ${errors.join('\n  ')}`);
    err.errors = errors;
    throw err;
  }
  return { dir, cases };
}

/**
 * Run validated cases (from loadCases) and write the results. options: { dir, cases, adapters, inventory?, outDir,
 * grep?, allowWrites?, updateBaseline?, target?, log?, runId?, inputs?, boundary?, targets? }. A configuration error during the run means the validation
 * missed something, so it fails as an internal error instead of becoming a verdict.
 */
export async function runCases(o) {
  const run = openRun({
    outDir: o.outDir, adapters: o.adapters, target: o.target, ...(o.log && { log: o.log }),
    grep: o.grep, selection: o.grep ? `--grep ${o.grep.source}` : 'all',
    allowWrites: !!o.allowWrites, updateBaseline: !!o.updateBaseline, baselineDir: path.join(o.dir, 'baselines'),
    ...(o.runId !== undefined && { runId: o.runId, inputs: o.inputs }),
    ...(o.boundary && { boundary: o.boundary, targets: o.targets }),
  });
  for (const c of o.cases) {
    const e = c.expect;
    const entry = await run.scenario({ id: c.id, title: c.title, kind: c.kind, covers: c.covers, remarks: c.remarks }, async (s) => {
      if (e.type === 'reference') {
        await s.compare('result', c.target, { adapter: e.adapter, operation: e.operation, input: e.input }, { compare: c.compare, expectedErrors: e.expectedErrors });
      } else {
        const obs = await s.call(c.target.adapter, c.target.operation, c.target.input);
        s.check('result', obs, { ...e, compare: c.compare });
      }
    });
    if (entry && (entry.category === 'plan' || /^scenario code threw/.test(entry.reason ?? ''))) {
      throw new Error(`internal error: case ${c.id} passed validation but met a configuration error at run time (${entry.reason}); please report this`);
    }
  }
  return run.finish(o.inventory);
}

/** Run a case table from options named as on the command line (cases, adapters, out, inventory, grep, target, run-id, boundary, ...; log). Returns the exit code. */
export async function runTable(opts) {
  for (const k of ['cases', 'adapters', 'out']) if (!opts[k]) throw new Error(`--${k} is required`);
  // Everything static is read and checked before the first adapter call and before any file is written.
  const adapters = loadAdapters(opts.adapters);
  const inventory = opts.inventory ? loadInventory(opts.inventory) : undefined;
  const grep = opts.grep ? new RegExp(opts.grep) : undefined;
  const { dir, cases } = loadCases(opts.cases, { adapters, inventory, outDir: opts.out });
  // A named run gets a receipt that pins the files this command read.
  const inputs = [['cases', opts.cases], ['adapters', opts.adapters], ['inventory', opts.inventory]].filter(([, f]) => f).map(([role, f]) => ({ role, path: f }));
  // With the run directory as --boundary, every call is decided at the send point against effects.json and the scope versions.
  let boundary, targets;
  if (opts.boundary) {
    const guardsFile = opts.guards ? path.resolve(opts.guards) : undefined;
    const guards = guardsFile ? (await import(pathToFileURL(guardsFile).href)).default : {};
    if (guards === null || typeof guards !== 'object') throw new Error(`--guards ${opts.guards}: the module's default export must map "<adapter> <operation>" to a function`);
    boundary = openBoundary(opts.boundary, { guards, guardsFile });
    if (!boundary) throw new Error(`--boundary ${opts.boundary}: the run directory holds no effects.json`);
    targets = Object.fromEntries(Object.entries(adapters).filter(([, a]) => a.target).map(([name, a]) => [name, a.target]));
  } else if (opts.guards) throw new Error('--guards goes with --boundary');
  const { exitCode } = await runCases({ dir, cases, adapters, inventory, outDir: opts.out, grep, target: opts.target, log: opts.log,
    allowWrites: opts['allow-writes'], updateBaseline: opts['update-baseline'], boundary, targets,
    ...(opts['run-id'] !== undefined && { runId: opts['run-id'], inputs }) });
  return exitCode;
}

function recheck(opts) {
  if (!opts.results) throw new Error('--results is required');
  if (opts._.length) throw new Error(`recheck takes no positional arguments: ${opts._.join(' ')}`);
  return printRecheck(opts.results, { runId: opts['run-id'] });
}

function surface(opts) {
  if (!opts.dir) throw new Error('--dir is required');
  if (opts._.length) throw new Error(`surface takes no positional arguments: ${opts._.join(' ')}`);
  if (!fs.existsSync(opts.dir) || !fs.statSync(opts.dir).isDirectory()) throw new Error(`--dir ${opts.dir} is not a directory`);
  return printSurface(opts.dir);
}

// merge is the shared results merge; this subcommand forwards to it unchanged.
const merge = (opts) => mergeFiles({ paths: opts._, inventory: opts.inventory, out: opts.out });

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const opts = parseArgs(rest);
    if (cmd === 'run') process.exitCode = await runTable(opts);
    else if (cmd === 'recheck') process.exitCode = recheck(opts);
    else if (cmd === 'surface') process.exitCode = surface(opts);
    else if (cmd === 'merge') process.exitCode = merge(opts);
    else { console.error(USAGE); process.exitCode = 2; }
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
