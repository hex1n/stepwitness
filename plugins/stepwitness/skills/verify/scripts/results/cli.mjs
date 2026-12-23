#!/usr/bin/env node
// Entry point over results.mjs: `merge` combines scenario-results/1 files from any layer; `reached` turns
// the inventory items an exploration reached into one results record; `close` reconciles a run directory for delivery;
// `plan` checks a feature's scenario plan and writes its page; `status` says where each feature stands, and `rerun` runs a delivered run's saved checks again.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { isEntry } from './entry.mjs';
import { mergeFiles, writeReached } from './results.mjs';
import { closePlan, closeRun } from './close.mjs';
import { printStatus } from './status.mjs';
import { compareRepeat, rerun } from './rerun.mjs';
import { writePlan } from './plan.mjs';
import { RECORD_TYPES, createScope, effectsText, openBoundary } from './boundary.mjs';

const USAGE = `usage:
  node cli.mjs status [--workspace DIR] [--feature NAME]
  node cli.mjs plan --feature NAME [--workspace DIR]
  node cli.mjs rerun --feature NAME --text REQUEST [--workspace DIR] [--from RUN_DIR] [--affected] [--reads-only]
                 [--unrestricted ENV,ENV...] [--effects FILE]
  node cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...
  node cli.mjs reached (--items FILE | --actions FILE | both) --out FILE [--inventory FILE] [--id ID] [--layer page|interface]
                       [--evidence PATH] [--run-id ID]
  node cli.mjs close --run DIR (--preview | --final --report FILE | --check [--request FILE]) [--outside]
  node cli.mjs close --plan RECEIPT.json
  node cli.mjs effects --run DIR [--out FILE]
  node cli.mjs scope --run DIR --basis approval|rule|local --operations ID,ID... [--request FILE --reply FILE]
                     [--plan RECEIPT.json] [--guards FILE.mjs]
  node cli.mjs admit --run DIR --target ENV --entry NAME --operation NAME [--input FILE] [--ids ID,ID...]
                     [--scenario ID] [--guards FILE.mjs] [--rejection] [--dry]
  node cli.mjs ledger --run DIR TYPE key=value...     TYPE: ${RECORD_TYPES.join(', ')}`;

/** Parse `merge` arguments: --inventory and --out take a value; the rest are results files. */
export function parseMergeArgs(argv, switches = []) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (switches.includes(a)) opts[a.slice(2)] = true;
    else if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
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

/** The comparison of a repeat follows what ran in its directory since; a close goes on without it. */
function refreshed(run) {
  try { if (compareRepeat(fs.realpathSync(run))) console.log('comparison.md: written again from what the run directory holds now'); } catch (e) { console.log(`comparison.md is not refreshed: ${e.message}`); }
}

async function repeat(argv) {
  const { 'reads-only': readsOnly, unrestricted, ...opts } = parseNamed(argv, ['workspace', 'feature', 'text', 'from', 'affected', 'reads-only', 'unrestricted', 'effects'], ['--affected', '--reads-only']);
  return (await rerun({ ...opts, readsOnly, unrestricted: list(unrestricted) })).exitCode;
}

function close(argv) {
  const o = parseCloseArgs(argv);
  if (o.plan) return closePlan({ receipt: o.plan }).exitCode;
  const request = o.requestFile ? JSON.parse(fs.readFileSync(o.requestFile, 'utf8')) : undefined;
  // A caller checking a request that produced no run directory gets that as the answer, not a usage error.
  if (o.mode === 'check' && request && !fs.existsSync(o.run)) { console.log(`no delivery: ${o.run} does not exist`); return 1; }
  if (o.mode !== 'check') refreshed(o.run);
  return closeRun({ run: o.run, mode: o.mode, report: o.report, request, outside: o.outside }).exitCode;
}

const list = (text) => (text ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** The four-property table and the draft of the authorization request, generated from the run's effects.json. */
function effects(argv) {
  const opts = parseMergeArgs(argv);
  if (!opts.run) throw new Error('--run is required: the run directory');
  const text = effectsText(opts.run).join('\n') + '\n';
  if (opts.out) { fs.writeFileSync(opts.out, text); console.log(`effects table and request draft written to ${opts.out}`); } else process.stdout.write(text);
  return 0;
}

function scope(argv) {
  const opts = parseMergeArgs(argv);
  if (!opts.run) throw new Error('--run is required: the run directory');
  const made = createScope({ runDir: opts.run, operations: list(opts.operations), basis: opts.basis, request: opts.request, reply: opts.reply, plan: opts.plan, guards: opts.guards });
  console.log(`scope ${made.version} fixed (${made.scope.basis.kind}): ${made.scope.operations.map((o) => `${o.id} at most ${o.limits.maxAttempts} attempt(s)`).join('; ')} -> ${made.file}`);
  return 0;
}

async function boundaryOf(opts) {
  const guardsFile = opts.guards ? path.resolve(opts.guards) : undefined;
  const guards = guardsFile ? (await import(pathToFileURL(guardsFile).href)).default : {};
  const b = openBoundary(opts.run, { guards, guardsFile });
  if (!b) throw new Error(`${opts.run} holds no effects.json: trace the operations before the first call`);
  return b;
}

/** Decide one call for a driver that is not this runner: prints the decision as one JSON line; exit 0 to send, 3 not to. */
async function admit(argv) {
  // --dry decides without recording an attempt: a check of a scope version, not a send.
  const opts = parseMergeArgs(argv, ['--dry', '--rejection']), { dry = false, rejection = false } = opts;
  for (const k of ['run', 'target', 'entry', 'operation']) if (!opts[k]) throw new Error(`--${k} is required`);
  const input = opts.input ? JSON.parse(fs.readFileSync(opts.input, 'utf8')) : null;
  const d = (await boundaryOf(opts)).admit({ target: opts.target, entry: opts.entry, operation: opts.operation, input, ids: opts.ids ? list(opts.ids) : undefined, scenario: opts.scenario, rejection, dry });
  console.log(JSON.stringify(d));
  return d.ok ? 0 : 3;
}

/**
 * The fields of a ledger record from key=value pairs; a.b=value nests. A value that parses as JSON is taken as such,
 * except an identifier (`id`, `callId`) and an integer beyond what a JSON number holds exactly: those stay text, so a
 * 19-digit record ID is not rounded.
 */
export function parseLedgerFields(pairs) {
  const fields = {};
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i < 1) throw new Error(`${p}: write a field as key=value`);
    const keys = p.slice(0, i).split('.'), raw = p.slice(i + 1), last = keys[keys.length - 1];
    let value = raw;
    if (last !== 'id' && last !== 'callId') {
      try { value = JSON.parse(raw); } catch { /* a plain string */ }
      if (typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(raw.trim())) value = raw;
    }
    keys.slice(0, -1).reduce((o, k) => (o[k] ??= {}), fields)[last] = value;
  }
  return fields;
}

/** Append one ledger record. */
async function ledger(argv) {
  const opts = parseMergeArgs(argv), [type, ...pairs] = opts._;
  if (!opts.run) throw new Error('--run is required: the run directory');
  const fields = parseLedgerFields(pairs);
  const rec = (await boundaryOf(opts)).record(type, fields);
  console.log(`ledger record ${rec.seq}: ${type}`);
  return 0;
}

/** Options of a command that takes only named values; anything else is a usage error. */
export function parseNamed(argv, names, switches = []) {
  const opts = parseMergeArgs(argv, switches);
  const extra = [...opts._, ...Object.keys(opts).filter((k) => k !== '_' && !names.includes(k)).map((k) => `--${k}`)];
  if (extra.length) throw new Error(`unknown argument: ${extra.join(' ')}`);
  return opts;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'status') { process.exitCode = printStatus(parseNamed(rest, ['workspace', 'feature'])).exitCode; return; }
    if (cmd === 'plan') { process.exitCode = writePlan(parseNamed(rest, ['workspace', 'feature'])).exitCode; return; }
    if (cmd === 'rerun') { process.exitCode = await repeat(rest); return; }
    if (cmd === 'effects') { process.exitCode = effects(rest); return; }
    if (cmd === 'scope') { process.exitCode = scope(rest); return; }
    if (cmd === 'admit') { process.exitCode = await admit(rest); return; }
    if (cmd === 'ledger') { process.exitCode = await ledger(rest); return; }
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

if (isEntry(import.meta.url)) main();
