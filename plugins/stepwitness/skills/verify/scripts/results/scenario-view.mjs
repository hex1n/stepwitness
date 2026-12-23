// A planned relationship is never evidence of a click, a call or a business result.
import path from 'node:path';
import { matchesItem } from './receipt.mjs';
import { callsOf, outcomeLinks, reaches, readActions, scenariosOf } from './results.mjs';

export const cell = (t) => String(t ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const labels = { passed: '通过', failed: '失败', 'stand-in': '仅替身通过', unstated: '依赖未声明', open: '未验证', untested: '未执行' };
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

function statusText(scene, verdict) {
  if (scene.expect.includes('NEEDS-DECISION')) return '预期待定';
  if (!verdict) return '计划';
  return labels[verdict.state] + (verdict.missing.length ? `（${verdict.missing.join('、')}）` : '');
}

/** Each row is one inventory scenario. With no execution records this is a plan only. */
export function scenarioTable(items = [], { scope, scenarios = scenariosOf({ items }), records, runs = [], scopePin, states } = {}) {
  if (!scenarios.length) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const operated = operatedControls(runs, scopePin);
  const lines = scope ? ['', `## 场景验收表 · ${scope}`, '',
    '控件操作按本表范围统计。接口到达需要只覆盖该场景且明确点名接口的调用记录。两者都不能单独证明业务通过。', ''] : [];
  lines.push('| 场景 | 页面控件 | 关联接口 | 预期结果 | 验证状态 | 对应要求 |', '|---|---|---|---|---|---|');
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
    const row = [title(scene), join(controlNames, scene.controls), join(operationNames, scene.operations), expectationOf(scene), statusText(scene, states?.get(scene.id)), (scene.clauses ?? [scene.basis]).join(', ')];
    lines.push(`| ${row.map(cell).join(' | ')} |`);
  }
  return lines;
}
