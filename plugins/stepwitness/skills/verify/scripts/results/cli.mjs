#!/usr/bin/env node
// Entry point over results.mjs: `merge` combines scenario-results/1 files from any layer; `reached` turns
// the inventory items an exploration reached into one results record; `close` reconciles a run directory for delivery.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { mergeFiles, writeReached } from './results.mjs';
import { closePlan, closeRun } from './close.mjs';

const USAGE = `usage:
  node cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...
  node cli.mjs reached (--items FILE | --actions FILE | both) --out FILE [--inventory FILE] [--id ID] [--layer page|interface]
                       [--evidence PATH] [--run-id ID]
  node cli.mjs close --run DIR (--preview | --final --report FILE | --check [--request FILE]) [--outside]
  node cli.mjs close --plan RECEIPT.json`;

/** Parse `merge` arguments: --inventory and --out take a value; the rest are results files. */
export function parseMergeArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
    else opts._.push(a);
  }
  return opts;
}

/** Parse `close` arguments: --run, --report, --request and --plan take a value; the modes and --outside are switches. */
export function parseCloseArgs(argv) {
  const switches = ['--preview', '--final', '--check', '--outside'], values = ['--run', '--report', '--request', '--plan'];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (switches.includes(a)) opts[a.slice(2)] = true;
    else if (values.includes(a)) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
    else throw new Error(`close does not take ${a}`);
  }
  const modes = ['preview', 'final', 'check'].filter((m) => opts[m]);
  if (opts.plan) {
    if (opts.run || modes.length || opts.report || opts.request || opts.outside) throw new Error('--plan closes a plan on its own and takes no other option');
    return { plan: opts.plan };
  }
  if (modes.length !== 1) throw new Error('close takes exactly one of --preview, --final, --check');
  if (!opts.run) throw new Error('--run is required: the run directory');
  if (opts.request && modes[0] !== 'check') throw new Error('--request goes with --check');
  return { run: opts.run, mode: modes[0], report: opts.report, requestFile: opts.request, outside: !!opts.outside };
}

function close(argv) {
  const o = parseCloseArgs(argv);
  if (o.plan) return closePlan({ receipt: o.plan }).exitCode;
  const request = o.requestFile ? JSON.parse(fs.readFileSync(o.requestFile, 'utf8')) : undefined;
  // A caller checking a request that produced no run directory gets that as the answer, not a usage error.
  if (o.mode === 'check' && request && !fs.existsSync(o.run)) { console.log(`no delivery: ${o.run} does not exist`); return 1; }
  return closeRun({ run: o.run, mode: o.mode, report: o.report, request, outside: o.outside }).exitCode;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'reached') {
      const opts = parseMergeArgs(rest);
      if (opts._.length) throw new Error(`reached takes no positional arguments: ${opts._.join(' ')}`);
      if (opts.layer && !['page', 'interface'].includes(opts.layer)) throw new Error('--layer is page or interface');
      process.exitCode = writeReached({ items: opts.items, actions: opts.actions, inventory: opts.inventory, out: opts.out, id: opts.id, layer: opts.layer, evidence: opts.evidence, runId: opts['run-id'] });
      return;
    }
    if (cmd === 'close') { process.exitCode = close(rest); return; }
    if (cmd !== 'merge') { console.error(USAGE); process.exitCode = 2; return; }
    const opts = parseMergeArgs(rest);
    process.exitCode = mergeFiles({ paths: opts._, inventory: opts.inventory, out: opts.out });
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
