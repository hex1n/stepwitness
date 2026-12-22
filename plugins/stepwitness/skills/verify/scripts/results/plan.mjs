// The scenario plan of a feature: what its inventory lists, what it leaves open, and a page of it for the user.
import fs from 'node:fs';
import path from 'node:path';
import { posix } from './close.mjs';
import { VIEWS, loadInventory, planGaps, scenariosOf } from './results.mjs';
import { findWorkspace } from './status.mjs';

export const PLAN_FILE = 'scenario-plan.md';
const cell = (t) => String(t ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');

/** The plan as Markdown lines: one table per view, then the statements with the scenarios that show each. */
function planPage(feature, inventory, open) {
  const all = scenariosOf(inventory), out = [`<!-- written by results plan from inventory.json; change that file, not this one -->`, `# ${feature}: ${all.length} scenarios`];
  if (open.length) out.push('', '## Open', '', ...open.map((o) => `- ${o}`));
  const first = all.filter((s) => s.first);
  if (first.length) out.push('', `## Run first (${first.length})`, '', ...first.map((s) => `- ${s.id}: ${s.name} -- ${s.expect}`));
  for (const v of VIEWS) {
    const mine = all.filter((s) => s.view === v);
    out.push('', `## ${v} (${mine.length})`, '');
    if (mine.length) out.push('| ID | Condition | Expected | Shows |', '|---|---|---|---|', ...mine.map((s) => `| ${s.id} | ${cell(s.name)} | ${cell(s.expect)} | ${(s.clauses ?? [s.basis]).join(', ')} |`));
    else out.push(inventory.notApplicable?.[v] ? `None: ${cell(inventory.notApplicable[v])}` : 'None, and no reason is on record.');
  }
  for (const b of (inventory.basis ?? []).filter((x) => x.clauses)) {
    out.push('', `## Statements of ${b.id}`, '', `Source: ${cell(b.source)}`, '', '| ID | Statement | Scenarios |', '|---|---|---|');
    for (const c of b.clauses) out.push(`| ${c.id} | ${cell(c.text)} | ${all.filter((s) => s.clauses?.includes(c.id)).map((s) => s.id).join(', ') || 'none'} |`);
  }
  return out;
}

/** Check the scenario plan of a feature and write its page beside the inventory. options: { workspace?, feature, cwd?, log }. Exit code 0 when nothing is open, 1 otherwise. */
export function writePlan({ workspace: given, feature, cwd = process.cwd(), log = console.log }) {
  if (!feature) throw new Error('--feature is required');
  const workspace = findWorkspace(given, cwd);
  if (!workspace) throw new Error(`no .stepwitness in ${posix(path.resolve(cwd))} or above it`);
  const dir = path.join(workspace, 'scenarios', feature), inventory = loadInventory(path.join(dir, 'inventory.json'));
  const all = scenariosOf(inventory), open = planGaps(inventory);
  if (!all.length) open.push('the inventory lists no scenario');
  const file = path.join(dir, PLAN_FILE);
  fs.writeFileSync(file, `${planPage(feature, inventory, open).join('\n')}\n`);
  log(`${feature}: ${all.length} scenarios (${VIEWS.map((v) => `${v} ${all.filter((s) => s.view === v).length}`).join(', ')})`);
  const first = all.filter((s) => s.first);
  log(first.length ? `Run first: ${first.map((s) => s.id).join(', ')}` : 'Run first: no scenario is marked');
  for (const o of open) log(`- ${o}`);
  log(`Plan for the user: ${posix(file)}`);
  return { exitCode: open.length ? 1 : 0, open, file };
}
