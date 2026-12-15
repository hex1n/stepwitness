#!/usr/bin/env node
// Thin entry points over core.mjs: `lint` reports format findings, `resolve` writes each executable ID's facts, `coverage` reconciles Covers with an inventory,
// `pin` writes the receipt of a plan version.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadInventory } from '../results/results.mjs';
import { coverageLines, coverageMarkdown, lintPlan, parsePlan, planCoverage, resolvePlan } from './core.mjs';
import { pinPlan } from './pin.mjs';

const USAGE = `usage:
  node cli.mjs lint PLAN.md
  node cli.mjs resolve PLAN.md --out FILE
  node cli.mjs coverage PLAN.md --inventory FILE [--out FILE]
  node cli.mjs pin PLAN.md --out RECEIPT.json (--resolved FILE | --ids ID,ID... | --ids-file FILE) [--base RECEIPT.json]
                   [--checked SHA256 --check-record FILE (--independent | --self-check) [--checker TEXT]]`;

const SWITCHES = ['--independent', '--self-check'];

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (SWITCHES.includes(a)) opts[a.slice(2)] = true;
    else if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
    else opts._.push(a);
  }
  if (opts._.length !== 1) throw new Error('give exactly one plan file');
  return opts;
}

function load(file) {
  const text = fs.readFileSync(file, 'utf8');
  return { text, plan: parsePlan(text) };
}

const counts = (fs_) => ({ errors: fs_.filter((f) => f.level === 'error').length, warnings: fs_.filter((f) => f.level === 'warning').length });

function lint(opts) {
  const { plan } = load(opts._[0]);
  const findings = lintPlan(plan);
  for (const f of findings) console.log(`${f.level.toUpperCase().padEnd(8)} L${String(f.line).padEnd(5)} ${(f.id ?? '-').padEnd(16)} ${f.rule.padEnd(22)} ${f.message}`);
  const c = counts(findings);
  console.log(`${c.errors} errors, ${c.warnings} warnings`);
  return c.errors ? 1 : 0;
}

function notV1(plan, file) {
  if (plan.handoff) return false;
  console.error(`${file}: not an execution-anchors/v1 plan; skipped`);
  return true;
}

function resolve(opts) {
  if (!opts.out) throw new Error('--out is required');
  const file = opts._[0];
  const { text, plan } = load(file);
  if (notV1(plan, file)) return 2;
  const resolved = resolvePlan(plan, { planPath: file.replace(/\\/g, '/'), planText: text });
  const c = counts(lintPlan(plan));
  resolved.lint = c;
  fs.writeFileSync(opts.out, JSON.stringify(resolved, null, 1) + '\n');
  console.log(`${resolved.ids.length} executable IDs (${resolved.ids.filter((r) => r.kind === 'variant').length} variants), ${resolved.groups.length} grouping nodes -> ${opts.out}`);
  if (c.errors) console.log(`lint has ${c.errors} errors; facts for the IDs they name are incomplete`);
  return c.errors ? 1 : 0;
}

function coverage(opts) {
  if (!opts.inventory) {
    console.error('coverage needs --inventory; without one the plan keeps its hand-written coverage map');
    return 2;
  }
  const file = opts._[0];
  const { text, plan } = load(file);
  if (notV1(plan, file)) return 2;
  const resolved = resolvePlan(plan, { planPath: file.replace(/\\/g, '/'), planText: text });
  const inventory = loadInventory(opts.inventory);
  const cov = planCoverage(resolved, inventory);
  for (const line of coverageLines(cov)) console.log(line);
  if (opts.out) fs.writeFileSync(opts.out, coverageMarkdown(cov, inventory, resolved));
  return cov.unknownCovers.length ? 1 : 0;
}

/** Write the receipt of the plan as it is now; with the check options, the receipt also names the checked version and the check record. */
function pin(opts) {
  if (!opts.out) throw new Error('--out is required');
  if (opts.ids && opts['ids-file']) throw new Error('give --ids or --ids-file, not both');
  const listed = opts['ids-file'] ? fs.readFileSync(opts['ids-file'], 'utf8') : opts.ids;
  const ids = listed === undefined ? undefined : listed.split(/[\s,]+/).filter(Boolean);
  const anyCheck = opts.checked || opts['check-record'] || opts.independent || opts['self-check'] || opts.checker;
  if (opts.independent && opts['self-check']) throw new Error('say --independent or --self-check, not both');
  const check = anyCheck ? { checked: opts.checked, record: opts['check-record'], independent: opts.independent ? true : opts['self-check'] ? false : undefined, by: opts.checker } : undefined;
  const r = pinPlan({ plan: opts._[0], out: opts.out, resolved: opts.resolved, ids, base: opts.base, check });
  const held = r.ids.filter((i) => i.held.length).length;
  console.log(`${r.kind} plan ${r.plan.sha256.slice(0, 12)}: ${r.ids.length} ID(s), ${held} held${r.base ? `, on base ${r.base.plan.sha256.slice(0, 12)}` : ''} -> ${opts.out}`);
  console.log(r.check ? `check on record: version ${r.check.checked.slice(0, 12)} was checked${r.check.checked === r.plan.sha256 ? '' : ', and the plan was revised after it'}; ${r.check.independent ? 'independent' : 'by the author, not independent'}` : `no check on record yet; give the checker the plan and this hash: ${r.plan.sha256}`);
  return 0;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const run = { lint, resolve, coverage, pin }[cmd];
    if (!run) { console.error(USAGE); process.exitCode = 2; return; }
    process.exitCode = run(parseArgs(rest));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
