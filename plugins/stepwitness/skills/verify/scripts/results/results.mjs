// The scenario-results/1 format every layer writes: status counts, inventory coverage, summary lines, merge.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotSealed, buildReceipt, pinFile, toolIdentity } from './receipt.mjs';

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

/** The kinds of inventory items, and the views a scenario plan goes through. */
export const KINDS = ['operation', 'control', 'scenario'];
export const VIEWS = ['flow', 'input', 'rule', 'state', 'failure', 'impact'];

/**
 * Load and validate an inventory file: { items: [{ id, kind: operation|control|scenario, name, triggers?, basis?, view?, expect?, clauses? }],
 * basis?: [{ id, source, total?, numbered?, clauses?: [{ id, text, no? }] }], notApplicable?: { view: reason } }.
 * `basis` names what the scope was taken from and how many items that source counts; an item names its basis by ID, a scenario also the clauses it shows.
 */
export function loadInventory(file) {
  const inv = JSON.parse(fs.readFileSync(file, 'utf8'));
  const seen = new Set(), bases = new Set(), clauseBasis = new Map(), text = (x) => typeof x === 'string' && x.trim() !== '';
  if (inv.basis !== undefined && !Array.isArray(inv.basis)) throw new Error('inventory: basis is a list of { id, source, total? }');
  for (const b of inv.basis ?? []) {
    if (typeof b?.id !== 'string' || !b.id || typeof b.source !== 'string' || !b.source.trim()) throw new Error(`inventory basis ${JSON.stringify(b)}: needs id and source`);
    if (b.total !== undefined && !(Number.isInteger(b.total) && b.total > 0)) throw new Error(`inventory basis ${b.id}: total is the number of items the source counts`);
    if (bases.has(b.id)) throw new Error(`inventory: duplicate basis ${b.id}`);
    bases.add(b.id);
    if (b.clauses !== undefined && !Array.isArray(b.clauses)) throw new Error(`inventory basis ${b.id}: clauses is a list of { id, text }`);
    if (b.clauses && b.total === undefined && b.numbered !== false) throw new Error(`inventory basis ${b.id}: give total, the highest number of the source's own list, or "numbered": false when the source numbers nothing`);
    for (const c of b.clauses ?? []) {
      if (!text(c?.id) || !text(c.text)) throw new Error(`inventory basis ${b.id}: clause ${JSON.stringify(c)} needs id and text`);
      if (b.total !== undefined && !(Number.isInteger(c.no) && c.no >= 1 && c.no <= b.total)) throw new Error(`inventory basis ${b.id}: clause ${c.id} needs no, its number in the source, from 1 to ${b.total}`);
      if (clauseBasis.has(c.id)) throw new Error(`inventory: duplicate clause ${c.id}`);
      clauseBasis.set(c.id, b.id);
    }
  }
  for (const it of inv.items ?? []) {
    if (!it.id || !it.name || !KINDS.includes(it.kind)) throw new Error(`inventory item ${JSON.stringify(it)}: needs id, name and kind ${KINDS.join('|')}`);
    if (seen.has(it.id)) throw new Error(`inventory: duplicate id ${it.id}`);
    if ('call' in it && ![].concat(it.call).every((c) => typeof c === 'string' && c)) throw new Error(`inventory item ${it.id}: call is an operation name or a list of them`);
    if (it.basis !== undefined && !bases.has(it.basis)) throw new Error(`inventory item ${it.id}: basis ${JSON.stringify(it.basis)} is not in the inventory's basis list`);
    if (it.kind === 'scenario') {
      if (!VIEWS.includes(it.view)) throw new Error(`inventory scenario ${it.id}: view is one of ${VIEWS.join(', ')}`);
      if (it.outcomes !== undefined) {
        const list = it.outcomes;
        if (!Array.isArray(list) || !list.length || list.some((o) => !text(o?.id) || !text(o?.text))
          || new Set(list.map((o) => o.id)).size !== list.length) {
          throw new Error(`inventory scenario ${it.id}: outcomes need distinct IDs and text`);
        }
        // An explicit list with no bindings must never fall back to inferred checks.
        if (it.requiredChecks === undefined) it.requiredChecks = [];
      }
      if (it.requiredChecks !== undefined) {
        const points = it.requiredChecks;
        if (!Array.isArray(points) || (!points.length && !it.outcomes) || points.some((p) => !text(p?.case) || !text(p?.check))
          || new Set(points.map((p) => JSON.stringify([p.case, p.check]))).size !== points.length) {
          throw new Error(`inventory scenario ${it.id}: requiredChecks needs distinct { case, check } pairs`);
        }
        for (const p of points) {
          if ((it.outcomes || p.outcome !== undefined) && !it.outcomes?.some((o) => o.id === p.outcome)) {
            throw new Error(`inventory scenario ${it.id}: ${p.case}/${p.check} needs an outcome ID from this scenario`);
          }
        }
      }
      if (!text(it.expect)) throw new Error(`inventory scenario ${it.id}: needs expect, the result that is read and its value, or NEEDS-DECISION`);
      if (it.first !== undefined && typeof it.first !== 'boolean') throw new Error(`inventory scenario ${it.id}: first is true or false`);
      if (it.clauses !== undefined && !(Array.isArray(it.clauses) && it.clauses.length)) throw new Error(`inventory scenario ${it.id}: clauses is a list of clause IDs`);
      for (const c of it.clauses ?? []) if (!clauseBasis.has(c)) throw new Error(`inventory scenario ${it.id}: no basis holds the clause ${JSON.stringify(c)}`);
      if (it.basis === undefined && !it.clauses) throw new Error(`inventory scenario ${it.id}: name the clauses that it shows, or its basis`);
      it.basis ??= clauseBasis.get(it.clauses[0]);
    }
    seen.add(it.id);
  }
  // Resolve after reading the whole list so a scenario may precede its controls and operations.
  const kinds = new Map((inv.items ?? []).map((item) => [item.id, item.kind]));
  for (const s of scenariosOf(inv)) {
    for (const [field, kind] of [['controls', 'control'], ['operations', 'operation']]) {
      const ids = s[field];
      if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => kinds.get(id) !== kind))) {
        throw new Error(`inventory scenario ${s.id}: ${field} must be a list of ${kind} IDs from the inventory`);
      }
    }
  }
  for (const [v, reason] of Object.entries(inv.notApplicable ?? {})) if (!VIEWS.includes(v) || !text(reason)) throw new Error(`inventory: notApplicable gives a reason for one of ${VIEWS.join(', ')}`);
  return inv;
}

export const scenariosOf = (inventory) => (inventory?.items ?? []).filter((i) => i.kind === 'scenario');

export function outcomeLinks(scene) {
  return (scene.outcomes ?? []).map(({ id, text }) => ({
    id, text, checks: (scene.requiredChecks ?? []).filter((p) => p.outcome === id),
  }));
}

export function outcomeGaps(scene) {
  return outcomeLinks(scene).flatMap(({ id, text, checks }) => {
    const gaps = [];
    if (!checks.length) gaps.push('未关联检查');
    if (text.includes('NEEDS-DECISION')) gaps.push('预期待定');
    return gaps.length ? [`${id} ${text}（${gaps.join('、')}）`] : [];
  });
}

/** What the scenario plan of an inventory leaves open: clauses and views with no scenario, and expectations with no source. Empty when the inventory holds no plan. */
export function planGaps(inventory, { includeOutcomes = true } = {}) {
  const all = scenariosOf(inventory), clauses = (inventory?.basis ?? []).flatMap((b) => b.clauses ?? []);
  if (!all.length && !clauses.length) return [];
  const shown = new Set(all.flatMap((s) => s.clauses ?? []));
  return [
    ...basisCounts(inventory).filter((b) => b.numbers).map((b) => `${b.id}: the plan does not hold number ${b.numbers.join(', ')} of its source, ${b.source}`),
    ...clauses.filter((c) => !shown.has(c.id)).map((c) => `no scenario shows ${c.id}: ${c.text}`),
    ...VIEWS.filter((v) => !all.some((s) => s.view === v) && !inventory.notApplicable?.[v]).map((v) => `no scenario of the view "${v}", and no reason`),
    ...(includeOutcomes ? all.flatMap((s) => outcomeGaps(s).map((gap) => `${s.id} · ${gap}`)) : []),
    ...all.filter((s) => /NEEDS-DECISION/.test(s.expect)).map((s) => `${s.id} waits for a decision on its expected result: ${s.name}`),
  ];
}

/** Each basis of an inventory with what it counts: [{ id, source, total | null, listed: [item IDs], missing }]; `missing` is how many the source counts and the inventory does not list, by the source's own numbers where the basis has clauses. */
export function basisCounts(inventory) {
  return (inventory?.basis ?? []).map((b) => {
    const listed = inventory.items.filter((i) => i.basis === b.id).map((i) => i.id);
    const numbers = b.clauses && b.total !== undefined ? Array.from({ length: b.total }, (_, i) => i + 1).filter((n) => !b.clauses.some((c) => c.no === n)) : null;
    return { id: b.id, source: b.source, total: b.total ?? null, listed, missing: numbers ? numbers.length : b.clauses ? 0 : Math.max(0, (b.total ?? 0) - listed.length), ...(numbers?.length && { numbers }) };
  });
}

export const callsOf = (item) => [].concat(item.call ?? []);
/** Whether a record tests an inventory item: it reached the system, covers the item and, where the item names its call, made that call. */
export const reaches = (s, item) => s.triggered && s.covers.includes(item.id) && (!callsOf(item).length || !s.called || s.called.some((c) => callsOf(item).includes(c.operation)));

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
  // Operations counted as tested on a declaration alone: a record that lists its calls covers them, and the inventory names no call to match.
  const byDeclaration = items.filter((i) => i.kind === 'operation' && !callsOf(i).length && scenarios.some((s) => s.called && reaches(s, i))).map((i) => i.id);
  const tally = (list) => {
    const out = {};
    for (const kind of KINDS) {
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
  const fmt = (t) => KINDS.filter((k) => t[k]).map((k) => `${k}s ${t[k].tested}/${t[k].total}${t[k].untested.length ? ` untested: ${t[k].untested.join(', ')}` : ''}`).join('; ');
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
export const ACTIONS_FORMAT = 'control-actions/1';
const emptyValue = (v) => v === null || v === '' || (Array.isArray(v) && !v.length) || (v !== null && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

/**
 * Read a control-actions/1 file: a header line, then one JSON record per line. A record is an action of the driver on
 * a control, `{ control, action, value?, evidence }`, or a control that was left alone, `{ control, skipped: reason }`.
 * An action counts when it names what was done, carries no empty value, and its evidence (a page snapshot, a
 * screenshot, or a capture file with `:line`) exists; paths are relative to the actions file.
 * Returns { operated: [ids], rejected: [{ id, why }], skipped: [{ id, reason }] }; a control with one counted action is
 * operated, whatever its other records say.
 */
export function readActions(file) {
  const dir = path.dirname(path.resolve(file));
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l, i) => [l.trim(), i + 1]).filter(([l]) => l);
  const parse = ([l, n]) => { try { return JSON.parse(l); } catch { throw new Error(`${file}:${n}: not one JSON value`); } };
  if (!lines.length || parse(lines[0])?.format !== ACTIONS_FORMAT) throw new Error(`${file}: the first line must be the header {"format":"${ACTIONS_FORMAT}"}`);
  const operated = new Set(), why = new Map(), skipped = new Map();
  for (const entry of lines.slice(1)) {
    const r = parse(entry), where = `${file}:${entry[1]}`;
    if (typeof r?.control !== 'string' || !r.control) throw new Error(`${where}: a record names its control`);
    if ('skipped' in r) {
      if (typeof r.skipped !== 'string' || !r.skipped.trim()) throw new Error(`${where}: skipped gives the reason`);
      skipped.set(r.control, r.skipped);
      continue;
    }
    const target = typeof r.evidence === 'string' ? r.evidence.replace(/[:#]\d+(-\d+)?$/, '') : '';
    const bad = typeof r.action !== 'string' || !r.action.trim() ? 'the record names no action'
      : 'value' in r && emptyValue(r.value) ? 'the action set an empty value'
      : !target ? 'the record cites no evidence'
      : !fs.existsSync(path.resolve(dir, target)) ? `the evidence ${r.evidence} does not exist` : null;
    if (bad) { if (!why.has(r.control)) why.set(r.control, bad); } else operated.add(r.control);
  }
  return {
    operated: [...operated],
    rejected: [...why].filter(([id]) => !operated.has(id)).map(([id, w]) => ({ id, why: w })),
    skipped: [...skipped].filter(([id]) => !operated.has(id)).map(([id, reason]) => ({ id, reason })),
  };
}

/**
 * One coverage-only record for the items an exploration reached. `ids` come from a plain list; `actions` is the outcome
 * of readActions. With an inventory, a control counts only by an action record: a control that the list alone names is
 * left out of `covers` and kept in `run.controls.listedOnly`.
 */
export function reachedResults({ ids = [], actions = null, inventory, id, layer = 'page', evidence, itemsFile = null, actionsFile = null, now = new Date().toISOString() }) {
  const listed = [...new Set(ids)], done = actions?.operated ?? [];
  const kindOf = new Map((inventory?.items ?? []).map((i) => [i.id, i.kind]));
  if (inventory) {
    const named = [...listed, ...done, ...(actions?.rejected ?? []).map((x) => x.id), ...(actions?.skipped ?? []).map((x) => x.id)];
    const unknown = [...new Set(named.filter((c) => !kindOf.has(c)))];
    if (unknown.length) throw new Error(`reached: not in the inventory: ${unknown.join(', ')}`);
    const judged = [...new Set(named.filter((c) => kindOf.get(c) === 'scenario'))];
    if (judged.length) throw new Error(`reached: a scenario needs a verdict, and reaching it gives none: ${judged.join(', ')}`);
  }
  const listedOnly = listed.filter((c) => kindOf.get(c) === 'control' && !done.includes(c));
  const covers = [...new Set([...listed.filter((c) => !listedOnly.includes(c)), ...done])];
  if (!covers.length && !listedOnly.length && !actions) throw new Error('reached needs at least one inventory item ID');
  const scenario = {
    id: id ?? `REACHED/${layer}`, title: 'Inventory items the exploration reached', layer, kind: 'read',
    status: 'unverified', reason: 'coverage only: no expectation was checked; verdicts come from other results files',
    covers, triggered: true, coverageOnly: true, ...(evidence && { evidence }), flags: [], remarks: [], checks: [],
  };
  return {
    format: FORMAT,
    run: {
      startedAt: now, finishedAt: now, target: null, selection: 'inventory items the exploration reached', allowWrites: false, declaredCovers: covers, tool: 'results reached', items: itemsFile,
      ...(actionsFile && { actions: actionsFile }),
      ...((actions || listedOnly.length) && { controls: { operated: done, listedOnly, rejected: actions?.rejected ?? [], skipped: actions?.skipped ?? [] } }),
      ...(inventory && { inventoryItems: inventory.items.length }),
    },
    counts: countStatuses([scenario]),
    coverage: coverage([scenario], inventory, covers),
    scenarios: [scenario],
  };
}

/** Read reached IDs from a text file (one per line; blank lines and `#` lines skipped), write the record, return 0. */
export function writeReached({ items, actions, inventory, out, id, layer, evidence, runId, log = console.log }) {
  if (!items && !actions) throw new Error('reached needs --items FILE or --actions FILE');
  if (!out) throw new Error('reached needs --out FILE');
  assertNotSealed(out);
  const ids = items ? fs.readFileSync(items, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  const results = reachedResults({ ids, actions: actions ? readActions(actions) : null, inventory: inventory ? loadInventory(inventory) : undefined, id, layer, evidence, itemsFile: items ?? null, actionsFile: actions ?? null });
  // With a run ID the file carries a receipt: the list, the action records and the inventory that were read, by hash.
  if (runId !== undefined) {
    const dir = path.dirname(path.resolve(out));
    results.receipt = buildReceipt({ tool: toolIdentity('results reached', fileURLToPath(import.meta.url)), runId,
      inputs: [...(items ? [pinFile(items, dir, { role: 'items' })] : []), ...(actions ? [pinFile(actions, dir, { role: 'actions' })] : []), ...(inventory ? [pinFile(inventory, dir, { role: 'inventory' })] : [])] });
  }
  fs.writeFileSync(out, JSON.stringify(results, null, 1) + '\n');
  for (const line of summaryLines(results)) log(line);
  const c = results.run.controls;
  if (c) log(`controls: ${c.operated.length} operated by an action record, ${c.listedOnly.length} only listed and not counted, ${c.rejected.length} with an action that does not count, ${c.skipped.length} left alone with a reason`);
  return 0;
}
