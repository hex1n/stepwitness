#!/usr/bin/env node
// Thin entry points over core.mjs: `run` executes a case table (one call, one expectation per case); `merge` forwards to the shared results merge.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkRemarks, checkRules, fileTakenBy, loadAdapters, loadInventory, openRun } from './core.mjs';
import { mergeFiles } from '../results/results.mjs';

const USAGE = `usage:
  node cli.mjs run --cases FILE --adapters FILE --out DIR [--inventory FILE] [--grep REGEX]
                   [--allow-writes] [--update-baseline] [--target LABEL]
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

/**
 * Validate a whole case table before anything runs and resolve specified-value files relative to it.
 * Every static error is collected and thrown together, so a table either runs whole or not at all:
 * ids (missing, duplicate, sharing a file name), kinds, targets, expectations, compare rules, remarks,
 * and, when given, adapter names against `adapters` and covers against `inventory`.
 */
export function loadCases(file, { adapters, inventory } = {}) {
  const dir = path.dirname(path.resolve(file));
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cases = table.cases ?? [];
  if (!Array.isArray(cases)) throw new Error(`${file}: "cases" must be an array`);
  const errors = [];
  const ids = new Set(), files = new Map();
  const known = inventory && new Set(inventory.items.map((i) => i.id));
  cases.forEach((c, n) => {
    const where = `case ${typeof c?.id === 'string' && c.id ? c.id : `#${n + 1}`}`;
    const bad = (msg) => errors.push(`${where}: ${msg}`);
    const attempt = (fn) => { try { fn(); } catch (e) { errors.push(e.message.startsWith(where) ? e.message : `${where}: ${e.message}`); } };
    if (!c || typeof c !== 'object' || Array.isArray(c)) return bad('is not an object');
    if (typeof c.id !== 'string' || !c.id || !c.title) bad('needs id and title');
    if (typeof c.id === 'string' && c.id) {
      if (ids.has(c.id)) bad('duplicate id');
      else {
        ids.add(c.id);
        const other = fileTakenBy(files, c.id);
        if (other !== null) bad(`shares its evidence and baseline file name with case ${other}; rename one`);
      }
    }
    if (c.kind !== 'read' && c.kind !== 'write') bad('kind must be read or write');
    if (!c.target?.adapter || !c.target?.operation) bad('target needs adapter and operation');
    else if (adapters && !Object.hasOwn(adapters, c.target.adapter)) bad(`target adapter ${c.target.adapter} is not in the adapters file`);
    attempt(() => checkRules(c.compare ?? {}));
    attempt(() => checkRemarks(c.remarks, where));
    if (c.covers !== undefined && !(Array.isArray(c.covers) && c.covers.every((x) => typeof x === 'string'))) bad('covers must be an array of strings');
    else if (known) for (const id of c.covers ?? []) if (!known.has(id)) bad(`covers ${id}, which the inventory lacks`);
    const e = c.expect ?? {};
    if (e.type === 'reference') {
      if (!e.adapter) bad('reference expectation needs adapter');
      else if (adapters && !Object.hasOwn(adapters, e.adapter)) bad(`reference adapter ${e.adapter} is not in the adapters file`);
    } else if (e.type === 'specified') {
      if (!e.basis) bad('specified expectation needs basis');
      if (('value' in e) === ('file' in e)) bad('specified expectation needs exactly one of value or file');
      else if (e.file) attempt(() => { e.value = JSON.parse(fs.readFileSync(path.resolve(dir, e.file), 'utf8')); });
    } else if (e.type !== 'observed') bad('expect.type must be reference, specified or observed');
  });
  if (errors.length) {
    const err = new Error(`${file}: ${errors.length} error(s); nothing was run\n  ${errors.join('\n  ')}`);
    err.errors = errors;
    throw err;
  }
  return { dir, cases };
}

async function runTable(opts) {
  for (const k of ['cases', 'adapters', 'out']) if (!opts[k]) throw new Error(`--${k} is required`);
  // Everything static is read and checked before the first adapter call and before any file is written.
  const adapters = loadAdapters(opts.adapters);
  const inventory = opts.inventory ? loadInventory(opts.inventory) : undefined;
  const grep = opts.grep ? new RegExp(opts.grep) : undefined;
  const { dir, cases } = loadCases(opts.cases, { adapters, inventory });
  const run = openRun({
    outDir: opts.out, adapters, target: opts.target,
    grep, selection: opts.grep ? `--grep ${opts.grep}` : 'all',
    allowWrites: !!opts['allow-writes'], updateBaseline: !!opts['update-baseline'], baselineDir: path.join(dir, 'baselines'),
  });
  for (const c of cases) {
    const e = c.expect;
    await run.scenario({ id: c.id, title: c.title, kind: c.kind, covers: c.covers ?? [], remarks: c.remarks }, async (s) => {
      if (e.type === 'reference') {
        const ref = { adapter: e.adapter, operation: e.operation ?? c.target.operation, input: e.input ?? c.target.input };
        await s.compare('result', c.target, ref, { compare: c.compare, expectedErrors: e.expectedErrors ?? [] });
      } else {
        const obs = await s.call(c.target.adapter, c.target.operation, c.target.input);
        s.check('result', obs, { ...e, compare: c.compare });
      }
    });
  }
  return run.finish(inventory).exitCode;
}

// merge is the shared results merge; this subcommand forwards to it unchanged.
const merge = (opts) => mergeFiles({ paths: opts._, inventory: opts.inventory, out: opts.out });

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const opts = parseArgs(rest);
    if (cmd === 'run') process.exitCode = await runTable(opts);
    else if (cmd === 'merge') process.exitCode = merge(opts);
    else { console.error(USAGE); process.exitCode = 2; }
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
