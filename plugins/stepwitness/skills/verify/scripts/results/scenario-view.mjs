// A planned relationship is never evidence of a click, a call or a business result.
import path from 'node:path';
import { assertedText, numbersNotAsserted } from './expectation.mjs';
import { matchesItem } from './receipt.mjs';
import { callsOf, outcomeLinks, reaches, readActions, scenariosOf } from './results.mjs';

export const cell = (t) => String(t ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const LATE = '检查关联在运行后补写';
const labels = { passed: '通过', failed: '失败', 'stand-in': '仅替身通过', unstated: '依赖未声明', unlinked: '用例通过待关联', open: '未验证', untested: '未执行' };
const title = (item) => item.id === item.name ? item.id : `${item.id} ${item.name}`;
const join = (names, declared) => names.join('、') || (declared?.length === 0 ? '不适用' : '未关联');

export function scenarioSummary(counts) {
  return `业务场景共 ${counts.total} 项，` + Object.entries(labels).map(([key, label]) => `${label} ${counts[key]}`).join('，');
}

export function comparisonTable(summary) {
  if (!summary.scenarioCounts) return [];
  const prior = new Map(summary.prior?.scenarios?.map((s) => [s.id, s]));
  const lines = ['## 业务场景', '', '本轮' + scenarioSummary(summary.scenarioCounts), '',
    '| 场景 | 上轮 | 本轮 | 判定依据与限制 |', '|---|---|---|---|'];
  for (const s of summary.scenarioVerdicts) {
    const old = prior.get(s.id);
    const limits = [];
    if (!old || old.reason) limits.push('不可比（' + (old?.reason ?? '缺少上轮证据') + '）');
    const before = old?.missing?.join('、'), now = s.missing.join('、');
    if (before && before === now) limits.push('两轮均有缺口（' + now + '）');
    else {
      if (before) limits.push('上轮（' + before + '）');
      if (now) limits.push('本轮（' + now + '）');
    }
    if (old?.lateLinks || s.lateLinks) limits.push(LATE);
    lines.push('| ' + [title(s), labels[old?.state] ?? '不可比', labels[s.state], limits.join('。') || '—'].map(cell).join(' | ') + ' |');
  }
  return [...lines, '', '## 用例比较', ''];
}

// Only a pinned action with existing evidence supports the control column.
function actionsOf(result) {
  if (result.tool !== 'results reached' || result.problems.some((p) =>
    p.code !== 'input-changed' || p.path !== result.pinnedInventory?.path)) return [];
  const input = result.results.receipt?.inputs?.find((i) => i.role === 'actions');
  if (!input || typeof input.path !== 'string') return [];
  try {
    const counted = new Set(result.results.run?.controls?.operated ?? []);
    return readActions(path.resolve(path.dirname(result.file), input.path)).operated.filter((id) => counted.has(id));
  } catch {
    return [];
  }
}

export function operatedControls(runs, scopePin) {
  return new Set(runs.flatMap((r) => actionsOf(r).filter((id) => matchesItem(scopePin, r.pinnedInventory, id))));
}

function expectationOf(scene) {
  const names = (checks) => checks.map((p) => p.case + '/' + p.check).join('、');
  if (!scene.outcomes) return scene.requiredChecks ? scene.expect + ' · ' + names(scene.requiredChecks) : scene.expect;
  return [scene.expect, ...outcomeLinks(scene).map(({ id, text, checks }) =>
    `${id} ${text} → ${names(checks) || '未关联检查'}`)].join(' · ');
}

/** Where the whole evidence of a record lies, from the run directory; with the run in front when several runs are shown. */
const evidenceOf = (r) => path.posix.join(r.run ?? '', path.posix.dirname(r.file ?? ''), r.evidence ?? '');

/**
 * What the checks behind a scenario really asserted: [{ record, a }]. The plan states the expected result and a case
 * states its value, in two files; nothing but a reader can tell whether they say the same.
 */
export function assertionsOf(scene, records) {
  const wanted = scene.requiredChecks && new Set(scene.requiredChecks.map((p) => JSON.stringify([p.case, p.check]))), seen = new Set();
  return records.flatMap((record) => (record.asserted ?? []).filter((a) => !wanted || wanted.has(JSON.stringify([record.id, a.check]))).map((a) => ({ record, a })))
    .filter(({ record, a }) => { const k = JSON.stringify([record.run, record.file, record.id, a.check]); return !seen.has(k) && seen.add(k); });
}

/** The records that a scenario's verdict rests on, or those that name it when it has none. */
const recordsBehind = (scene, verdict, records) => (verdict?.cases?.length ? verdict.cases : records ?? []);

/** The numbers of the planned result that no asserted value holds, for a scenario that counts as passed. */
export function missingNumbers(scene, verdict) {
  if (!['passed', 'stand-in', 'unstated'].includes(verdict?.state)) return [];
  return numbersNotAsserted([scene.expect, ...(scene.outcomes ?? []).map((o) => o.text)].join('\n'), assertionsOf(scene, verdict.cases).map((x) => x.a));
}

/** The checks of one record or of several, as one text: each names its case, and its check when the case has several. */
export function assertionText(list) {
  const several = new Set(list.filter((x) => list.some((y) => y !== x && y.record === x.record)).map((x) => x.record));
  return list.map(({ record, a }) => {
    const d = a.status === 'failed' && a.diff, value = (v) => (v === undefined ? '没有这一项' : JSON.stringify(v));
    return `${record.id}${several.has(record) ? `/${a.check}` : ''}：${assertedText(a, evidenceOf(record))}${d ? `，实际 ${d.path} 为 ${value(d.actual).slice(0, 80)}` : ''}`;
  }).join('；');
}

export const verdictLabel = (verdict) => {
  const notes = [...verdict.missing, ...(verdict.lateLinks ? [LATE] : [])];
  return labels[verdict.state] + (notes.length ? `（${notes.join('、')}）` : '');
};

function statusText(scene, verdict) {
  if (scene.expect.includes('NEEDS-DECISION')) return '预期待定';
  if (!verdict) return '计划';
  return verdictLabel(verdict);
}

function asserts(scene, verdict, records) {
  const text = assertionText(assertionsOf(scene, recordsBehind(scene, verdict, records))), numbers = missingNumbers(scene, verdict);
  return `${text || '—'}${numbers.length ? `（预期里的 ${numbers.join('、')} 不在断言的值里，请核对）` : ''}`;
}

/** Each row is one inventory scenario. With no execution records this is a plan only. */
export function scenarioTable(items = [], { scope, scenarios = scenariosOf({ items }), records, runs = [], scopePin, states } = {}) {
  if (!scenarios.length) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const operated = operatedControls(runs, scopePin);
  const lines = scope ? ['', `## 场景验收表 · ${scope}`, '',
    '控件操作按本表范围统计。接口到达需要只覆盖该场景且明确点名接口的调用记录。两者都不能单独证明业务通过。',
    '“通过”表示系统的答复与“用例断言”一致。断言与“预期结果”是不是一个意思，工具不判断，请逐行对照。', ''] : [];
  const head = ['场景', '页面控件', '关联接口', '预期结果', ...(records ? ['用例断言 ← 出处'] : []), '验证状态', '对应要求'];
  lines.push(`| ${head.join(' | ')} |`, `|${head.map(() => '---|').join('')}`);
  for (const scene of scenarios) {
    const historical = records?.filter((r) => r.covers?.includes(scene.id) && !r.limits.includes('unverified evidence'));
    const mine = historical?.filter((r) => matchesItem(scopePin, r.pinnedInventory, scene.id, r.covers));
    // A case covering several scenarios does not say which operation belongs to which scenario.
    const single = mine?.filter((r) => r.covers.every((id) => byId.has(id) && (id === scene.id || byId.get(id).kind !== 'scenario'))) ?? [];
    const linked = new Set(single.flatMap((r) => r.covers));
    const linksOf = (kind) => [...linked].filter((id) => byId.get(id)?.kind === kind);
    const controls = [...new Set(scene.controls ?? linksOf('control'))].map((id) => byId.get(id));
    const operations = new Set(scene.operations ?? [...controls.flatMap((c) => c.triggers ?? []), ...linksOf('operation')]);
    const controlNames = controls.map((c) => title(c) + (!records ? '' : operated.has(c.id) ? '（已操作）' : '（无动作证据）'));
    const operationNames = [];
    for (const id of operations) {
      const op = byId.get(id);
      if (op?.kind !== 'operation') continue;
      const names = callsOf(op);
      const calls = single.filter((r) => !r.limits.includes('case changed') &&
        reaches(r, scene) && reaches(r, op)).flatMap((r) => r.called ?? []);
      const observed = names.filter((name) => calls.some((c) => c.operation === name));
      const display = observed.length ? observed : names;
      const detail = display.length && display.join(' / ') !== op.name ? ` · ${display.join(' / ')}` : '';
      const proof = !records ? '' : observed.length ? '（已到达）' : '（未证实）';
      operationNames.push(title(op) + detail + proof);
    }
    const row = [title(scene), join(controlNames, scene.controls), join(operationNames, scene.operations), expectationOf(scene), ...(records ? [asserts(scene, states?.get(scene.id), mine)] : []), statusText(scene, states?.get(scene.id)), (scene.clauses ?? [scene.basis]).join(', ')];
    lines.push(`| ${row.map(cell).join(' | ')} |`);
  }
  return lines;
}
