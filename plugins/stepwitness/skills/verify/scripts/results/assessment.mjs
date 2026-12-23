import { outcomeGaps, reaches } from './results.mjs';
import { matchesItem } from './receipt.mjs';

// An explicit entry declaration (even []) overrides only that entry's target.
export function dependenciesOf(record, header, run) {
  const used = record.called?.length ? record.called : record.entries ?? header.entries ?? [];
  return (used.length ? used : [{}]).map((e) => {
    const target = e.target ?? header.target ?? null;
    const matches = (run?.targets ?? []).filter((t) => t.environment === target);
    const stated = Array.isArray(e.simulated);
    const simulated = stated ? e.simulated : matches.flatMap((t) => t.simulated ?? []);
    const known = stated || (matches.length > 0 && matches.every((t) => t.shared || Array.isArray(t.simulated)));
    return { target, entry: e.adapter ?? e.entry, operation: e.operation, stated,
      simulated: known || simulated.length ? [...new Set(simulated)].sort() : null,
      version: matches.find((t) => t.version)?.version ?? null };
  });
}

// Interpret one observation the same way for delivery, current status and a repeat.
// Raw comparison status stays intact, including a pass against the code itself.
export function assess(record, result, run) {
  const routes = dependenciesOf(record, result.results.run ?? {}, run);
  const capture = result.tool === 'capture-check';
  const environments = [...new Set(routes.map((r) => r.target))].sort();
  const environment = environments.length === 1 ? environments[0] : capture ? null : environments.join(' + ');
  const versions = Object.fromEntries(routes.filter((r) => r.target).map((r) => [r.target, r.version]));
  const simulated = [...new Set(routes.flatMap((r) => r.simulated ?? []))].sort();
  const kind = simulated.length ? 'stand-in' : routes.every((r) => r.simulated !== null) ? 'real' : 'unstated';
  const entries = [...new Set(routes.map((r) => JSON.stringify([r.target, r.entry, r.operation, r.simulated])))].sort();
  const contract = result.pinnedCases?.[record.id];
  const caseKey = JSON.stringify([record.id, record.layer, environment, entries, kind, simulated]);
  const pathKey = JSON.stringify([caseKey, contract]);
  const checks = record.checks ?? [];
  const limits = new Set();
  const mixed = capture && entries.length > 1;
  if (mixed) limits.add('mixed entries: check each client separately');
  if (capture && !record.triggered) limits.add('request shape only');
  if (result.currentCases && (!contract || result.currentCases[record.id] !== contract)) limits.add('case changed');
  if (result.problems.some((p) => !['input-changed', 'input-missing'].includes(p.code))) limits.add('unverified evidence');
  if (result.tool === 'capture-check' && result.problems.some((p) => p.code.startsWith('input-'))) limits.add('capture inputs changed');
  const limitedChecks = new Map();
  for (const c of checks) {
    const limit = (reason) => {
      limits.add(reason);
      if (!limitedChecks.has(reason)) limitedChecks.set(reason, new Set());
      limitedChecks.get(reason).add(c.name);
    };
    const ev = result.expectations.get(`${record.id}\u0000${c.name}`)?.expectation;
    if ((ev?.from ?? c.from) === 'target-code') limit('target-code');
    if ((ev?.source ?? c.source) === 'observed') limit('observed');
    const flags = result.vacuous.find((v) => v.id === record.id && v.check === c.name)?.flags ?? c.flags ?? [];
    if (flags.some((f) => ['empty-surface', 'empty-both', 'no-constraint'].includes(f))) limit('vacuous');
    else if (flags.some((f) => ['unjudged-expectation', 'rule-matches-nothing'].includes(f))) limit('partial');
  }
  if (!record.expectationSources?.length && record.status === 'passed') limits.add('no source');
  return { ...record, environment, mixed, class: kind, simulated, caseKey, pathKey, limits: [...limits], limitedChecks, versions, version: versions[environment] ?? null };
}

export function assessed(result, run) {
  return result.records.map((s) => assess(s, result, run));
}

export function comparableStatus(s) {
  if (s.status !== 'passed') return s.status;
  const limits = [...s.limits, ...(s.class === 'real' ? [] : [s.class])];
  return limits.length ? `limited (${limits.join(', ')})` : 'passed';
}

export const verdictOf = (list) => (list.some((s) => s.status === 'failed' && !s.limits.includes('case changed') && !s.mixed) ? 'failed' : list.some((s) => s.status === 'passed' && !s.limits.length) ? 'passed' : 'open');
/** An item's state: by its records with real dependencies when there are any, else by the others. A control that an action record shows, and that no verdict judges, is `operated`. */
export function stateOf(item, records, operated) {
  const mine = records.filter((s) => reaches(s, item));
  for (const c of classes) {
    const list = mine.filter((s) => s.class === c), v = list.length ? verdictOf(list) : null;
    if (v) return { id: item.id, name: item.name, state: v === 'passed' && c !== 'real' ? c : v, cases: list };
  }
  return { id: item.id, name: item.name, state: item.kind === 'control' && operated.has(item.id) ? 'operated' : 'untested', cases: [] };
}

// A named check can judge one scenario even when another check in the same case failed.
// A case without explicit bindings can only speak for a single scenario.
function proofFor(s, scene, names, kinds) {
  if (s.limits.includes('unverified evidence')) return { reason: '证据复核失败' };
  if (s.limits.includes('inventory changed')) return { reason: '清单已变更，待复核' };
  if (!reaches(s, scene)) return { reason: s.status === 'passed' ? '未触达' : s.status };
  if (!names && s.covers.some((id) => !kinds.has(id) || (id !== scene.id && kinds.get(id) === 'scenario'))) {
    return { reason: '缺少检查关联' };
  }
  const checks = names?.map((name) => s.checks?.filter((c) => c.name === name) ?? []);
  if (checks?.some((list) => list.length > 1)) return { reason: '检查重名' };
  const failed = names ? checks.some(([c]) => c?.status === 'failed') : s.status === 'failed';
  if (failed && !s.mixed && !s.limits.includes('case changed')) return { failed: true };
  const reasons = s.limits.filter((reason) => !names || !s.limitedChecks.has(reason) || names.some((name) => s.limitedChecks.get(reason).has(name)));
  if (reasons.length) return { reason: reasons.join(', ') };
  if (!names) return s.status === 'passed' ? {} : { reason: s.status };
  const missing = names.filter((_, i) => checks[i][0]?.status !== 'passed' || !checks[i][0].source);
  return missing.length ? { reason: missing.join(', ') + ' 缺少有效证据' } : {};
}

const classes = ['real', 'stand-in', 'unstated'];

// Use one attempt per case and one run for the whole set of required checks.
function judgeScene(scene, records, kinds) {
  const required = new Map();
  if (scene.requiredChecks) {
    for (const point of scene.requiredChecks) {
      if (!required.has(point.case)) required.set(point.case, []);
      required.get(point.case).push(point.check);
    }
  } else {
    for (const s of records) required.set(s.id, null);
  }
  const byRun = new Map();
  for (const s of records) {
    if (!required.has(s.id)) continue;
    if (!byRun.has(s.run)) byRun.set(s.run, new Map());
    const group = byRun.get(s.run);
    if (!group.has(s.id)) group.set(s.id, []);
    group.get(s.id).push({ record: s, ...proofFor(s, scene, required.get(s.id), kinds) });
  }
  if (!byRun.size) byRun.set(null, new Map());
  const results = [];
  for (const group of byRun.values()) {
    const cases = [], missing = [], failures = [];
    for (const [id, names] of required) {
      const options = group.get(id) ?? [];
      const label = names ? names.map((name) => id + '/' + name).join(', ') : id;
      const best = classes.map((c) => options.filter((x) => x.record.class === c)).find((l) => l.length) ?? options;
      const failed = best.filter((x) => x.failed);
      const passed = best.find((x) => !x.reason && !x.failed);
      if (failed.length) failures.push(...failed.map((x) => x.record));
      else if (passed) cases.push(passed.record);
      else missing.push(label + ' ' + (best.map((x) => x.reason).join(', ') || '缺少证据'));
    }
    if (failures.length) results.push({ state: 'failed', cases: failures, missing });
    else if (missing.length || !cases.length) results.push({ state: records.length ? 'open' : 'untested', cases, missing });
    else {
      const state = cases.some((s) => s.class === 'stand-in') ? 'stand-in' : cases.some((s) => s.class === 'unstated') ? 'unstated' : 'passed';
      results.push({ state, cases, missing });
    }
  }
  return results.find((r) => r.state === 'failed' && r.cases.some((c) => c.class === 'real'))
    ?? results.find((r) => r.state === 'passed') ?? results.find((r) => r.state === 'failed')
    ?? results.find((r) => r.state === 'stand-in') ?? results.find((r) => r.state === 'unstated') ?? results.at(-1);
}

export function scenarioStates(items, records, pin) {
  const kinds = new Map(items.map((i) => [i.id, i.kind]));
  const states = new Map();
  for (const scene of items.filter((i) => i.kind === 'scenario')) {
    const claimed = records.filter((r) => r.covers?.includes(scene.id));
    const current = claimed.filter((r) => matchesItem(pin, r.pinnedInventory, scene.id, r.covers));
    // Losing a receipt cannot remove a required step from the same run.
    const active = new Set(current.map((r) => r.run));
    for (const r of claimed) {
      if (active.has(r.run) && !current.includes(r)) current.push({ ...r, limits: [...r.limits, 'inventory changed'] });
    }
    const result = judgeScene(scene, current, kinds);
    if (!current.length && claimed.length) {
      result.state = 'open';
      const valid = claimed.filter((r) => !r.limits.includes('unverified evidence'));
      result.missing = [!valid.length ? '证据复核失败' : valid.some((r) => r.pinnedInventory) ? '清单已变更，待复核' : '未固定清单，待复核'];
    }
    const gaps = outcomeGaps(scene);
    result.missing.push(...gaps);
    if (gaps.length && !['failed', 'untested'].includes(result.state)) result.state = 'open';
    if (scene.expect.includes('NEEDS-DECISION')) result.state = 'open';
    states.set(scene.id, { id: scene.id, name: scene.name, ...result });
  }
  return states;
}

// Raw case counts are separate: a case can cover several scenarios, or only one step.
export function scenarioCounts(states) {
  const counts = { total: states.size, passed: 0, failed: 0, 'stand-in': 0, unstated: 0, open: 0, untested: 0 };
  for (const { state } of states.values()) counts[state]++;
  return counts;
}

// Use rechecked records, never a saved count or the earlier report's prose.
export function scenarioComparison(items, pin, earlier, current, changed) {
  const before = scenarioStates(items, earlier, pin);
  const paths = (rows) => JSON.stringify([...new Set(rows.map((s) => s.pathKey))].sort());
  return [...before.values()].map(({ id, state, missing }) => {
    const covers = (s) => s.covers?.includes(id);
    const a = earlier.filter(covers), b = current.filter(covers);
    let reason;
    if (changed) reason = '上轮证据已变更';
    else if ([...a, ...b].some((s) => s.limits.includes('unverified evidence'))) reason = '证据复核失败';
    else if (!earlier.some((s) => matchesItem(pin, s.pinnedInventory, id))
      || [...a, ...b].some((s) => !matchesItem(pin, s.pinnedInventory, id, s.covers))) reason = '清单已变更或未固定';
    else if (a.some((s) => s.limits.includes('case changed'))) reason = '用例已变更';
    if (reason) return { id, reason };
    if (paths(a) !== paths(b)) reason = '用例、入口或依赖不同';
    return { id, state, missing, ...(reason && { reason }) };
  });
}
