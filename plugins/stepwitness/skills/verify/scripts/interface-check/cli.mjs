#!/usr/bin/env node
// Thin entry points over core.mjs: `run` executes a case table (one call, one expectation per case); `merge` forwards to the shared results merge.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkRemarks, checkRules, loadAdapters, loadInventory, openRun } from './core.mjs';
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

/** Validate a case table and resolve specified-value files relative to it. */
export function loadCases(file) {
  const dir = path.dirname(path.resolve(file));
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ids = new Set();
  for (const c of table.cases ?? []) {
    const where = `case ${c.id ?? '?'}`;
    if (!c.id || !c.title) throw new Error(`${where}: needs id and title`);
    if (ids.has(c.id)) throw new Error(`${where}: duplicate id`);
    ids.add(c.id);
    if (c.kind !== 'read' && c.kind !== 'write') throw new Error(`${where}: kind must be read or write`);
    if (!c.target?.adapter || !c.target?.operation) throw new Error(`${where}: target needs adapter and operation`);
    checkRules(c.compare ?? {});
    checkRemarks(c.remarks, where);
    const e = c.expect ?? {};
    if (e.type === 'reference') {
      if (!e.adapter) throw new Error(`${where}: reference expectation needs adapter`);
    } else if (e.type === 'specified') {
      if (!e.basis) throw new Error(`${where}: specified expectation needs basis`);
      if (('value' in e) === ('file' in e)) throw new Error(`${where}: specified expectation needs exactly one of value or file`);
      if (e.file) e.value = JSON.parse(fs.readFileSync(path.resolve(dir, e.file), 'utf8'));
    } else if (e.type !== 'observed') throw new Error(`${where}: expect.type must be reference, specified or observed`);
  }
  return { dir, cases: table.cases ?? [] };
}

async function runTable(opts) {
  for (const k of ['cases', 'adapters', 'out']) if (!opts[k]) throw new Error(`--${k} is required`);
  const { dir, cases } = loadCases(opts.cases);
  const inventory = opts.inventory ? loadInventory(opts.inventory) : undefined;
  if (inventory) {
    const known = new Set(inventory.items.map((i) => i.id));
    for (const c of cases) for (const id of c.covers ?? []) if (!known.has(id)) throw new Error(`case ${c.id}: covers ${id}, which the inventory lacks`);
  }
  const run = openRun({
    outDir: opts.out, adapters: loadAdapters(opts.adapters), target: opts.target,
    grep: opts.grep ? new RegExp(opts.grep) : undefined, selection: opts.grep ? `--grep ${opts.grep}` : 'all',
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
