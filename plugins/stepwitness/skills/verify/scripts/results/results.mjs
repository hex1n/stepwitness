// The scenario-results/1 format every layer writes: status counts, inventory coverage, summary lines, merge.
import fs from 'node:fs';
import path from 'node:path';

export const FORMAT = 'scenario-results/1';
export const STATUSES = ['passed', 'failed', 'blocked', 'unverified', 'skipped'];

/** Status counts over the judged records; a `coverageOnly` record carries no verdict and is left out. */
export function countStatuses(scenarios) {
  const judged = scenarios.filter((x) => !x.coverageOnly);
  const c = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const x of judged) c[x.status]++;
  c.passedBothFailed = judged.filter((x) => x.status === 'passed' && x.flags?.includes('both-failed')).length;
  c.selected = judged.length;
  return c;
}

/**
 * Differences that comparison rules skipped, summed over the records' checks:
 * [{ rule, path, count, scenarios }], where `scenarios` counts the records with at least one.
 */
export function hiddenTotals(scenarios) {
  const t = new Map();
  for (const s of scenarios) {
    const mine = new Map();
    for (const h of (s.checks ?? []).flatMap((c) => c.hidden ?? [])) {
      const key = `${h.rule}\u0000${h.path}`;
      mine.set(key, { rule: h.rule, path: h.path, count: (mine.get(key)?.count ?? 0) + h.count });
    }
    for (const [key, h] of mine) {
      const old = t.get(key);
      t.set(key, { ...h, count: h.count + (old?.count ?? 0), scenarios: 1 + (old?.scenarios ?? 0) });
    }
  }
  return [...t.values()].sort((x, y) => x.rule.localeCompare(y.rule) || x.path.localeCompare(y.path));
}

/** Load and validate an inventory file: { items: [{ id, kind: operation|control, name, triggers? }] }. */
export function loadInventory(file) {
  const inv = JSON.parse(fs.readFileSync(file, 'utf8'));
  const seen = new Set();
  for (const it of inv.items ?? []) {
    if (!it.id || !it.name || !['operation', 'control'].includes(it.kind)) throw new Error(`inventory item ${JSON.stringify(it)}: needs id, name and kind operation|control`);
    if (seen.has(it.id)) throw new Error(`inventory: duplicate id ${it.id}`);
    if ('call' in it && ![].concat(it.call).every((c) => typeof c === 'string' && c)) throw new Error(`inventory item ${it.id}: call is an operation name or a list of them`);
    seen.add(it.id);
  }
  return inv;
}

/**
 * tested/total per item kind, overall and per layer. An item is tested once a scenario that covers it
 * reached the system (triggered). Without an inventory the total is only the IDs scenarios declare.
 * An item that names its `call` (the operation name an adapter is called with, or a list) is tested by a record
 * that lists the operations it called only when one of them is that call; other records count as before.
 */
export function coverage(scenarios, inventory, declared = []) {
  const items = inventory
    ? inventory.items
    : [...new Set([...declared, ...scenarios.flatMap((s) => s.covers)])].sort().map((id) => ({ id, kind: 'operation', name: id }));
  const known = new Set(items.map((i) => i.id));
  const names = (i) => [].concat(i.call ?? []);
  const reaches = (s, i) => s.triggered && s.covers.includes(i.id) && (!names(i).length || !s.called || s.called.some((c) => names(i).includes(c.operation)));
  // Operations counted as tested on a declaration alone: a record that lists its calls covers them, and the inventory names no call to match.
  const byDeclaration = items.filter((i) => i.kind === 'operation' && !names(i).length && scenarios.some((s) => s.called && reaches(s, i))).map((i) => i.id);
  const tally = (list) => {
    const out = {};
    for (const kind of ['operation', 'control']) {
      const ofKind = items.filter((i) => i.kind === kind);
      if (!ofKind.length) continue;
      const tested = ofKind.filter((i) => list.some((s) => reaches(s, i)));
      out[kind] = { tested: tested.length, total: ofKind.length, untested: ofKind.filter((i) => !tested.includes(i)).map((i) => i.id) };
    }
    return out;
  };
  const layers = [...new Set(scenarios.map((s) => s.layer))].sort();
  const controls = items.filter((i) => i.kind === 'control');
  return {
    basis: inventory ? 'inventory' : 'scenarios-only: total counts only the IDs the scenarios declare, not the full scope',
    ...tally(scenarios),
    byLayer: Object.fromEntries(layers.map((l) => [l, tally(scenarios.filter((s) => s.layer === l))])),
    uncovered: items.filter((i) => !scenarios.some((s) => s.covers.includes(i.id)) && !declared.includes(i.id)).map((i) => i.id),
    unknownCovers: [...new Set(scenarios.flatMap((s) => s.covers).filter((c) => !known.has(c)))],
    ...(inventory && byDeclaration.length && { byDeclaration }),
    ...(controls.some((c) => c.triggers) && {
      operationsWithoutControl: items.filter((i) => i.kind === 'operation' && !controls.some((c) => c.triggers?.includes(i.id))).map((i) => i.id),
    }),
  };
}

export function summaryLines(results) {
  const c = results.counts, cov = results.coverage;
  const lines = [`selected ${c.selected}: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}${c.passedBothFailed ? ` (passed includes ${c.passedBothFailed} where target and reference both failed the business operation)` : ''}`];
  const fmt = (t) => ['operation', 'control'].filter((k) => t[k]).map((k) => `${k}s ${t[k].tested}/${t[k].total}${t[k].untested.length ? ` untested: ${t[k].untested.join(', ')}` : ''}`).join('; ');
  lines.push(`coverage (${cov.basis}): ${fmt(cov) || 'no items'}`);
  for (const [layer, t] of Object.entries(cov.byLayer)) if (Object.keys(cov.byLayer).length > 1) lines.push(`  ${layer}: ${fmt(t)}`);
  if (cov.uncovered.length) lines.push(`no scenario covers: ${cov.uncovered.join(', ')}`);
  if (cov.unknownCovers.length) lines.push(`covers not in inventory: ${cov.unknownCovers.join(', ')}`);
  if (cov.operationsWithoutControl?.length) lines.push(`operations no control triggers: ${cov.operationsWithoutControl.join(', ')}`);
  const coverageOnly = (results.scenarios ?? []).filter((s) => s.coverageOnly).length;
  if (coverageOnly) lines.push(`coverage only, not in the status counts: ${coverageOnly} record(s)`);
  for (const h of results.run?.hidden ?? []) lines.push(`hidden by compare rules: ${h.rule} ${h.path || '$'} -- ${h.count} difference(s) in ${h.scenarios} scenario(s)`);
  return lines;
}

/**
 * Merge results files from any layer: write the merged file when `out` is given, log the summary and
 * per-layer counts, and return the exit code (0 only for a nonempty selection that all passed).
 * A record's `evidence` is relative to the file that holds it, so the merged file re-anchors each on itself.
 */
export function mergeFiles({ paths, inventory, out, log = console.log }) {
  if (!paths?.length) throw new Error('merge needs at least one results file');
  const files = paths.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  for (const [i, r] of files.entries()) if (r.format !== FORMAT) throw new Error(`${paths[i]}: format is ${r.format}, expected ${FORMAT}`);
  const outDir = out ? path.dirname(path.resolve(out)) : null;
  const moved = (s, from) => (outDir && typeof s.evidence === 'string' && s.evidence
    ? { ...s, evidence: path.relative(outDir, path.resolve(path.dirname(from), s.evidence)).split(path.sep).join('/') }
    : s);
  const scenarios = files.flatMap((r, i) => r.scenarios.map((s) => moved(s, paths[i])));
  const declared = files.flatMap((r) => r.run.declaredCovers ?? []);
  const inv = inventory ? loadInventory(inventory) : undefined;
  const hidden = hiddenTotals(scenarios);
  const merged = {
    format: FORMAT,
    run: { merged: paths, runs: files.map((r) => r.run), ...(hidden.length && { hidden }) },
    counts: countStatuses(scenarios),
    countsByLayer: Object.fromEntries([...new Set(scenarios.map((s) => s.layer))].map((l) => [l, countStatuses(scenarios.filter((s) => s.layer === l))])),
    coverage: coverage(scenarios, inv, declared),
    scenarios,
  };
  if (out) fs.writeFileSync(out, JSON.stringify(merged, null, 1) + '\n');
  for (const line of summaryLines(merged)) log(line);
  for (const [layer, c] of Object.entries(merged.countsByLayer)) log(`  ${layer}: selected ${c.selected}, passed ${c.passed}, failed ${c.failed}, blocked ${c.blocked}, unverified ${c.unverified}, skipped ${c.skipped}`);
  const judged = scenarios.filter((s) => !s.coverageOnly);
  return judged.length && judged.every((s) => s.status === 'passed') ? 0 : 1;
}

/**
 * One results record for the inventory items an exploration reached, so they enter the merge's
 * tested/total. The record carries no checks, so its status is `unverified` and it is marked
 * `coverageOnly`: status counts leave it out, and verdicts come from other results files. With an
 * inventory, every ID must be one of its items.
 */
export function reachedResults({ ids, inventory, id, layer = 'page', evidence, itemsFile = null, now = new Date().toISOString() }) {
  const covers = [...new Set(ids)];
  if (!covers.length) throw new Error('reached needs at least one inventory item ID');
  if (inventory) {
    const known = new Set(inventory.items.map((i) => i.id));
    const unknown = covers.filter((c) => !known.has(c));
    if (unknown.length) throw new Error(`reached: not in the inventory: ${unknown.join(', ')}`);
  }
  const scenario = {
    id: id ?? `REACHED/${layer}`, title: 'Inventory items the exploration reached', layer, kind: 'read',
    status: 'unverified', reason: 'coverage only: no expectation was checked; verdicts come from other results files',
    covers, triggered: true, coverageOnly: true, ...(evidence && { evidence }), flags: [], remarks: [], checks: [],
  };
  return {
    format: FORMAT,
    run: { startedAt: now, finishedAt: now, target: null, selection: 'inventory items the exploration reached', allowWrites: false, declaredCovers: covers, tool: 'results reached', items: itemsFile },
    counts: countStatuses([scenario]),
    coverage: coverage([scenario], inventory, covers),
    scenarios: [scenario],
  };
}

/** Read reached IDs from a text file (one per line; blank lines and `#` lines skipped), write the record, return 0. */
export function writeReached({ items, inventory, out, id, layer, evidence, log = console.log }) {
  if (!items) throw new Error('reached needs --items FILE');
  if (!out) throw new Error('reached needs --out FILE');
  const ids = fs.readFileSync(items, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const results = reachedResults({ ids, inventory: inventory ? loadInventory(inventory) : undefined, id, layer, evidence, itemsFile: items });
  fs.writeFileSync(out, JSON.stringify(results, null, 1) + '\n');
  for (const line of summaryLines(results)) log(line);
  return 0;
}
