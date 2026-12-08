#!/usr/bin/env node
// Thin entry points over core.mjs: `lint` reports format findings, `resolve` writes each executable ID's facts, `coverage` reconciles Covers with an inventory.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadInventory } from '../interface-check/core.mjs';
import { coverageLines, coverageMarkdown, lintPlan, parsePlan, planCoverage, resolvePlan } from './core.mjs';

const USAGE = `usage:
  node cli.mjs lint PLAN.md
  node cli.mjs resolve PLAN.md --out FILE
  node cli.mjs coverage PLAN.md --inventory FILE [--out FILE]`;

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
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

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const run = { lint, resolve, coverage }[cmd];
    if (!run) { console.error(USAGE); process.exitCode = 2; return; }
    process.exitCode = run(parseArgs(rest));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
