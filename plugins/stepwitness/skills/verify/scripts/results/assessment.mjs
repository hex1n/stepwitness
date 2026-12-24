import { outcomeGaps, reaches } from './results.mjs';
import { itemMatch, matchesItem } from './receipt.mjs';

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
  // Without the entry, which a record that did not reach the system cannot name.
  const target = result.results.run?.target ?? null, placeKey = JSON.stringify([record.id, record.layer, target, contract]);
  // Without the text of the case either: the same case on the same target, also after an edit.
  const siteKey = JSON.stringify([record.id, record.layer, target]);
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
  // What each check held the answer to, for the tables that a reader judges by.
  const asserted = checks.map((c) => {
    const ev = result.expectations.get(`${record.id}\u0000${c.name}`)?.expectation;
    return { check: c.name, status: c.status, basis: ev?.basis ?? c.basis ?? null, from: ev?.from ?? c.from ?? null, expectation: ev ?? null, diff: c.diffs?.[0] ?? null };
  });
  return { ...record, environment, mixed, class: kind, simulated, caseKey, pathKey, placeKey, siteKey, contract, table: result.table, limits: [...limits], limitedChecks, asserted, versions, version: versions[environment] ?? null };
}

export function assessed(result, run) {
  return result.records.map((s) => assess(s, result, run));
}

/** An earlier record as its own run found it: an edit of the case afterwards does not change what was found then. */
export const asFound = (s) => ({ ...s, limits: s.limits.filter((l) => l !== 'case changed') });

/** Whether the text of a case, in its table, changed between two records of it. */
export const caseEdited = (was, now) => was.contract !== now.contract;

/**
 * For each earlier record, the record of a run that judged its case again: a Map without those that were not. It took the
 * same path; or it reached the system where the earlier attempt did not; or the case was edited in between and still runs
 * on the same dependencies. A stand-in where the real system answered, or another entry for the same text, is an
 * observation of its own.
 */
export function judgedAgain(earlier, now) {
  const by = new Map(earlier.flatMap((was) => { const s = now.find((x) => x.pathKey === was.pathKey); return s ? [[was, s]] : []; })), taken = new Set(by.values());
  for (const was of earlier) {
    const s = !by.has(was) && now.find((x) => x.triggered && !taken.has(x) && x.siteKey === was.siteKey
      && (!was.triggered || (caseEdited(was, x) && x.class === was.class && x.environment === was.environment)));
    if (s) { by.set(was, s); taken.add(s); }
  }
  return by;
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
    // Only the link is missing when the whole case passed without a limit. Any other end of the case is named beside it.
    if (s.status === 'passed' && !s.limits.length && !s.mixed) return { unlinked: true, reason: '缺少检查关联' + ({ real: '', 'stand-in': '，仅替身', unstated: '，依赖未声明' })[s.class] };
    const fell = s.status === 'failed' && !s.mixed && !s.limits.includes('case changed');
    return { ...(fell && { fell }), reason: '缺少检查关联' + (s.status === 'failed' ? '，用例失败' : '') };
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

/** The cases that the tables of these results files hold for each scenario. `asRun` leaves out a case that joined its table after the run. */
export function declaredCases(results, { asRun = false } = {}) {
  const by = new Map();
  for (const r of results) for (const c of r.declared ?? []) {
    if (asRun && !Object.hasOwn(r.pinnedCases ?? {}, c.id)) continue;
    for (const id of c.covers) by.set(id, (by.get(id) ?? new Set()).add(c.id));
  }
  return by;
}

const isLater = (a, b) => a.run !== undefined && b.run !== undefined && a.run.localeCompare(b.run) > 0;

/**
 * Why a check that a run proved no longer stands, or null. `attempts` are all that reached the system for the scenario.
 * A later pass, or an attempt that did not arrive, takes nothing away. A later failure on the same path does, even when a
 * pass of that case alone follows it: the system changed in between. So does a newest answer that gave no verdict, and a
 * later run on another version.
 */
function overturned({ record }, attempts) {
  const later = attempts.filter((x) => isLater(x.record, record)), same = later.filter((x) => x.record.pathKey === record.pathKey);
  const failed = same.findLast((x) => x.failed);
  if (failed) return `在 ${failed.record.run} 失败过`;
  if (same.at(-1)?.reason && !same.at(-1).unlinked) return `在 ${same.at(-1).record.run} 未得出结论（${same.at(-1).reason}）`;
  for (const [env, version] of Object.entries(record.versions ?? {})) {
    const newest = later.findLast((x) => x.record.versions?.[env])?.record;
    if (version && newest && newest.versions[env] !== version) return `${env} 在 ${newest.run} 已是另一版本`;
  }
  return null;
}

// Use one attempt per case and one run for the whole set of required checks. `records` are the attempts that match the
// scenario as it stands, of every run, oldest first; `claimed` also holds those made for another revision of it.
function judgeScene(scene, records, kinds, claimed, declared = []) {
  const required = new Map();
  if (scene.requiredChecks) {
    for (const point of scene.requiredChecks) {
      if (!required.has(point.case)) required.set(point.case, []);
      required.get(point.case).push(point.check);
    }
  } else {
    for (const id of [...records.map((s) => s.id), ...declared]) required.set(id, null);
  }
  const attempts = claimed.filter((s) => s.triggered && required.has(s.id)).map((s) => ({ record: s,
    // What the attempt showed when it ran: a deployment after it does not turn its pass into an answer without a verdict.
    ...proofFor({ ...s, limits: s.limits.filter((l) => l !== 'version changed') }, scene, required.get(s.id), kinds) }));
  const settled = (x) => attempts.some((l) => !l.failed && !l.reason && l.record.pathKey === x.record.pathKey && isLater(l.record, x.record));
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
    const cases = [], missing = [], failures = [], unlinked = [];
    for (const [id, names] of required) {
      const options = group.get(id) ?? [];
      const label = names ? names.map((name) => id + '/' + name).join(', ') : id;
      const best = classes.map((c) => options.filter((x) => x.record.class === c)).find((l) => l.length) ?? options;
      const failed = best.filter((x) => x.failed && !settled(x));
      const proofs = best.filter((x) => !x.reason && !x.failed), passed = proofs.find((x) => !overturned(x, attempts));
      if (failed.length) failures.push(...failed.map((x) => x.record));
      else if (passed) cases.push(passed.record);
      else {
        // Every attempt of this case in the run that arrived has to have passed, and so has each later one, on whatever path. An
        // earlier failure against the scenario as it stands holds until the same path passes. A link would settle none of these.
        const settledBy = (x) => x.unlinked || (!x.record.triggered && !x.record.limits.includes('unverified evidence'));
        const waiting = options.every(settledBy) && best.find((x) => x.unlinked && !overturned(x, attempts) && !attempts.some((l) => l.record.id === id && ((isLater(l.record, x.record) && (l.failed || (l.reason && !l.unlinked)))
          || (l.fell && records.includes(l.record) && !attempts.some((n) => n.unlinked && n.record.pathKey === l.record.pathKey && isLater(n.record, l.record))))));
        if (waiting) unlinked.push(waiting.record);
        missing.push(label + ' ' + (waiting ? waiting.reason : [...new Set(best.map((x) => (x.unlinked ? '另有尝试没有通过' : x.reason ?? (x.failed ? '失败后只单独复验过' : overturned(x, attempts)))))].join(', ') || '缺少证据'));
      }
    }
    if (failures.length) results.push({ state: 'failed', cases: failures, missing });
    else if (unlinked.length && unlinked.length === missing.length) results.push({ state: 'unlinked', cases: [...cases, ...unlinked], missing });
    else if (missing.length || !cases.length) results.push({ state: records.length ? 'open' : 'untested', cases, missing });
    else {
      const state = cases.some((s) => s.class === 'stand-in') ? 'stand-in' : cases.some((s) => s.class === 'unstated') ? 'unstated' : 'passed';
      results.push({ state, cases, missing });
    }
  }
  return results.find((r) => r.state === 'failed' && r.cases.some((c) => c.class === 'real'))
    ?? results.findLast((r) => r.state === 'passed') ?? results.find((r) => r.state === 'failed')
    ?? results.findLast((r) => r.state === 'stand-in') ?? results.findLast((r) => r.state === 'unstated')
    ?? results.findLast((r) => r.state === 'unlinked') ?? results.at(-1);
}

/** `declared`: the case IDs that a table holds for a scenario, by scenario ID. They count when the scenario names no required checks. */
export function scenarioStates(items, records, pin, declared = new Map()) {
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
    const result = judgeScene(scene, current, kinds, claimed, declared.get(scene.id));
    // Evidence from before the scenario named its checks still counts. A choice of checks made afterwards cannot leave out a
    // failure or a break of a case that is this scenario's alone. An ID that the inventory does not hold shares nothing.
    const linked = new Set(current.filter((r) => itemMatch(pin, r.pinnedInventory, scene.id, r.covers) === 'linked'));
    if (['passed', 'stand-in', 'unstated'].includes(result.state) && result.cases.some((r) => linked.has(r))) {
      const { requiredChecks, ...bare } = scene, known = new Map(claimed.map((r) => [r, { ...r, covers: r.covers.filter((id) => kinds.has(id)) }]));
      const then = judgeScene(bare, [...linked].map((r) => known.get(r)), kinds, [...known.values()], declared.get(scene.id));
      // A complete pass beside the break already carried the scenario, and still does. A later pass of
      // the broken case alone does not: the whole set has to pass in one run.
      const broke = then.state !== 'open' ? [] : [...linked].filter((r) => r.status === 'blocked' && r.triggered && !r.covers.some((id) => id !== scene.id && kinds.get(id) === 'scenario'));
      const [bad, what] = then.state === 'failed' ? [then.cases, '失败过'] : [broke, '中途断掉'];
      if (bad.length) Object.assign(result, { state: 'open', missing: [`${[...new Set(bad.map((r) => r.id))].join('、')} 在写明检查关联之前${what}，需重新运行`] });
      else result.lateLinks = true;
    }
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
  const counts = { total: states.size, passed: 0, failed: 0, 'stand-in': 0, unstated: 0, unlinked: 0, open: 0, untested: 0 };
  for (const { state } of states.values()) counts[state]++;
  return counts;
}

// Use rechecked records, never a saved count or the earlier report's prose.
// `edited`: the cases whose expectation is another one now, also in scenario code, which no case table shows.
export function scenarioComparison(items, pin, earlier, current, changed, declared, edited = new Set()) {
  const before = scenarioStates(items, earlier.map(asFound), pin, declared);
  // A case that did not reach the system took no path: its verdict says so, and it makes no other path.
  const otherPath = (a, b) => {
    const was = a.filter((s) => s.triggered), now = b.filter((s) => s.triggered);
    return a.some((s) => !b.some((x) => x.id === s.id)) || b.some((s) => !a.some((x) => x.id === s.id))
      || now.some((s) => was.some((x) => x.id === s.id) && !was.some((x) => x.pathKey === s.pathKey))
      || was.some((s) => now.some((x) => x.id === s.id) && !now.some((x) => x.pathKey === s.pathKey));
  };
  return [...before.values()].map(({ id, state, missing, lateLinks }) => {
    const covers = (s) => s.covers?.includes(id);
    const a = earlier.filter(covers), b = current.filter(covers);
    let reason;
    if (changed) reason = '上轮证据已变更';
    else if ([...a, ...b].some((s) => s.limits.includes('unverified evidence'))) reason = '证据复核失败';
    else if (!earlier.some((s) => matchesItem(pin, s.pinnedInventory, id))
      || [...a, ...b].some((s) => !matchesItem(pin, s.pinnedInventory, id, s.covers))) reason = '清单已变更或未固定';
    if (reason) return { id, reason };
    const other = [...new Set(a.filter((s) => s.limits.includes('case changed') || edited.has(s.id) || b.some((x) => x.siteKey === s.siteKey && caseEdited(s, x))).map((s) => s.id))];
    if (other.length) reason = `用例或预期已变更：${other.join('、')}，新判定可能来自检查本身`;
    else if (otherPath(a, b)) reason = '用例、入口或依赖不同';
    return { id, state, missing, ...(lateLinks && { lateLinks }), ...(reason && { reason }) };
  });
}
