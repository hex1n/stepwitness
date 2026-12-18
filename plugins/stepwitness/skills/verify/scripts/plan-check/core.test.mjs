import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holds, seeded } from '../testing/random.mjs';
import { coverageMarkdown, lintPlan, parsePlan, planCoverage, resolvePlan, stepRefs } from './core.mjs';
import { PLAN_RECEIPT, checkPlanReceipt, pinPlan } from './pin.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const V1 = 'Execution handoff: execution-anchors/v1\n\n';
const lint = (body) => lintPlan(parsePlan(V1 + body));
const rules = (body) => lint(body).map((f) => f.rule);
const resolve = (body) => resolvePlan(parsePlan(V1 + body));
const rec = (r, id) => r.ids.find((x) => x.id === id);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plancheck-'));

// A complete executable scenario; parts can be swapped per test.
const full = (id, o = {}) => `### ${id} ${o.title ?? 'place an order'}

- **Preconditions**: ${o.pre ?? 'one empty cart'}
- **Actions**:
  1. add item A
  2. submit the cart
- **Observes**: ${o.obs ?? 'order row exists; business threshold: none specified'}
- **State Footprint**: ${o.fp ?? 'reads cart; writes: order row (`delete`)'}
- **Capabilities**: ${o.cap ?? 'entry only'}
- **Expected Results**: ${o.er ?? 'one order with item A'}
${o.extra ?? ''}`;

const table = (rows, covers = false) => `
| Variant | Changed condition | Expected Results |${covers ? ' Covers |' : ''}
|---|---|---|${covers ? '---|' : ''}
${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}
`;

// ---------- parsing ----------

test('fields are read from list items with bold or plain labels and either colon', () => {
  const r = resolve(`### SC-1 t

- Preconditions： a cart
- **Actions:**
  1. add
  2. submit
- **Observes**：done; business threshold: none specified
- State Footprint: none
- **Capabilities**: entry only
- **Expected Results**: ok
`);
  const s = rec(r, 'SC-1');
  assert.equal(s.facts.Preconditions.text, 'a cart');
  assert.deepEqual(s.facts.Actions.steps.map((x) => [x.n, x.text]), [[1, 'add'], [2, 'submit']]);
  assert.equal(s.facts['State Footprint'].text, 'none');
  assert.deepEqual(lint(full('SC-1')), []);
});

test('stepRefs reads single steps, ranges and the localized form', () => {
  assert.deepEqual(stepRefs('At step 2 use x'), [2]);
  assert.deepEqual(stepRefs('steps 2–4 then step 6'), [2, 3, 4, 6]);
  assert.deepEqual(stepRefs('第 3 步改为 y'), [3]);
  assert.deepEqual(stepRefs('no step here'), []);
});

// ---------- lint rules, one positive and one negative case each ----------

test('not-v1: a plan without the declaration gets only that finding', () => {
  const f = lintPlan(parsePlan('# Plan\n\n### SC-1 t\n\n- **Actions**: do it\n'));
  assert.deepEqual(f.map((x) => x.rule), ['not-v1']);
  assert.ok(!rules(full('SC-1')).includes('not-v1'));
});

test('missing-anchor: an anchor neither defined nor inherited is an error; an inherited one is not', () => {
  const missing = lint(full('SC-1', { obs: '' }).replace('- **Observes**: \n', ''));
  assert.deepEqual(missing.map((f) => [f.rule, f.id]), [['missing-anchor', 'SC-1']]);
  assert.match(missing[0].message, /Observes/);
  const inherited = `### SC-G group

- **Observes**: shown; business threshold: none specified

${full('SC-G-1').replace('###', '####').replace(/- \*\*Observes\*\*.*\n/, '')}`;
  assert.deepEqual(rules(inherited), []);
});

test('missing-anchor: a leaf without Actions is an error; a node with children and no Actions is a grouping node', () => {
  assert.deepEqual(rules('### SC-1 leaf\n\n- **Preconditions**: x\n'), ['missing-anchor']);
  const r = resolve(`### SC-G group\n\n- **Capabilities**: entry only\n\n${full('SC-G-1').replace('###', '####')}`);
  assert.deepEqual(r.groups.map((g) => g.id), ['SC-G']);
  assert.deepEqual(r.ids.map((x) => x.id), ['SC-G-1']);
});

test('field-not-list-item: a paragraph label is an error, and its value still counts', () => {
  const body = `### SC-G group

Shared **Observes**: shown; business threshold: none specified

${full('SC-G-1').replace('###', '####').replace(/- \*\*Observes\*\*.*\n/, '')}`;
  assert.deepEqual(lint(body).map((f) => [f.rule, f.id]), [['field-not-list-item', 'SC-G']]);
  assert.deepEqual(rules(full('SC-1')), []);
});

test('actions-not-numbered: free text is an error; a named route or another scenario\'s steps are a reference', () => {
  assert.deepEqual(rules(full('SC-1').replace(/- \*\*Actions\*\*:\n  1\. add item A\n  2\. submit the cart\n/, '- **Actions**: add an item and submit\n')), ['actions-not-numbered']);
  const route = `Route **R-BUY(item)**, shared by the scenarios below:

1. open the shop
2. add the item
3. pay

${full('SC-1').replace(/- \*\*Actions\*\*:\n  1\. add item A\n  2\. submit the cart\n/, '- **Actions**: R-BUY(item=A)\n')}`;
  assert.deepEqual(rules(route), []);
  const a = rec(resolve(route), 'SC-1').facts.Actions;
  assert.deepEqual([a.steps.length, a.stepsFrom], [3, 'R-BUY']);
  const other = `${full('SC-1')}\n${full('SC-2').replace(/- \*\*Actions\*\*:\n  1\. add item A\n  2\. submit the cart\n/, '- **Actions**: same as SC-1 step 2\n')}`;
  assert.deepEqual(rules(other), []);
  const b = rec(resolve(other), 'SC-2').facts.Actions;
  assert.deepEqual([b.origin, b.via, b.steps.map((s) => s.n)], ['reference', 'SC-1', [2]]);
});

test('actions-not-numbered: a step written as a range is not a list item', () => {
  const body = full('SC-1').replace('  2. submit the cart\n', '  2. submit the cart\n  3–4. repeat steps 1–2\n');
  assert.deepEqual(rules(body), ['actions-not-numbered']);
  assert.equal(rec(resolve(body), 'SC-1').facts.Actions.steps.length, 4);
});

test('duplicate-id: a heading or row ID defined twice is an error', () => {
  assert.deepEqual(rules(full('SC-1') + full('SC-1')), ['duplicate-id']);
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', 'B'], ['SC-1.B1', 'at step 1 add C', 'C']]) })), ['duplicate-id']);
  assert.deepEqual(rules(full('SC-1') + full('SC-2')), []);
});

test('variant-id-prefix: a row or child block ID must start with its scenario ID', () => {
  assert.deepEqual(rules(full('SC-1', { extra: table([['B1', 'at step 1 add B', 'B ordered']]) })), ['variant-id-prefix']);
  assert.deepEqual(rules(full('SC-1', { extra: `\n${full('SC-2.B1').replace('###', '####')}` })), ['variant-id-prefix']);
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', 'B ordered']]) })), []);
});

test('reference-step-range: an Actions reference naming a step its source lacks is an error; the resolved text holds only the steps taken', () => {
  const two = (actions) => `${full('SC-1')}\n${full('SC-2').replace(/- \*\*Actions\*\*:\n  1\. add item A\n  2\. submit the cart\n/, `- **Actions**: ${actions}\n`)}`;
  const actions = (body) => { const a = rec(resolve(body), 'SC-2').facts.Actions; return a && [a.steps.map((s) => s.n), a.text]; };
  // A pointer: step 99 does not exist, so nothing is taken and the missing Actions is reported too.
  const gone = lint(two('same as SC-1 step 99'));
  assert.deepEqual(gone.map((f) => [f.rule, f.level, f.id]), [['missing-anchor', 'error', 'SC-2'], ['reference-step-range', 'error', 'SC-2']]);
  assert.equal(gone[1].message, 'Actions of SC-2 names step 99 of SC-1, which has 2 steps');
  assert.deepEqual(actions(two('same as SC-1 step 99')), [[], '']);
  // A range that runs past the end: the existing step is taken, the rest named.
  assert.deepEqual(lint(two('same as SC-1 steps 2–4')).map((f) => f.message), ['Actions of SC-2 names step 3, 4 of SC-1, which has 2 steps']);
  assert.deepEqual(actions(two('same as SC-1 steps 2–4')), [[2], '2. submit the cart']);
  assert.deepEqual(rules(two('同 SC-1 第 3 步')), ['missing-anchor', 'reference-step-range']);
  // An inline value that names another scenario's steps keeps its own text.
  assert.deepEqual(rules(two('repeat SC-1 steps 1–3, then reload')), ['reference-step-range']);
  assert.deepEqual(actions(two('repeat SC-1 steps 1–3, then reload')), [[1, 2], 'repeat SC-1 steps 1–3, then reload']);
  // Steps that exist, or a whole-scenario pointer, are no finding; a step pointer's text is that step alone.
  assert.deepEqual(rules(two('same as SC-1 step 2')), []);
  assert.deepEqual(actions(two('same as SC-1 step 2')), [[2], '2. submit the cart']);
  assert.deepEqual(rules(two('repeat SC-1 steps 1–2, then reload')), []);
  assert.deepEqual(rules(two('same as SC-1')), []);
  assert.deepEqual(actions(two('same as SC-1')), [[1, 2], '1. add item A\n2. submit the cart']);
});

test('variant-step-range: a row naming a step the base lacks is an error', () => {
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 5 add B', 'B ordered']]) })), ['variant-step-range']);
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 2 pay later', 'pending order']]) })), []);
});

test('start-variant-missing: a row starting from an unknown variant is an error; a known one resolves first', () => {
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B2', 'from SC-1.B9, at step 2 pay later', 'x']]) })), ['start-variant-missing']);
  const body = full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', 'B ordered'], ['SC-1.B2', 'from SC-1.B1, at step 2 pay later', 'B pending']]) });
  assert.deepEqual(rules(body), []);
  const v = rec(resolve(body), 'SC-1.B2');
  assert.equal(v.variant.startsFrom, 'SC-1.B1');
  assert.deepEqual(v.facts.Actions.steps.map((s) => (s.changes ?? []).map((c) => c.variant)), [['SC-1.B1'], ['SC-1.B2']]);
  assert.equal(v.facts['Expected Results'].text, 'B pending');
  const suffix = full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', 'B'], ['SC-1.U1', 'on the archive tab, as B1', 'B archived']]) });
  assert.equal(rec(resolve(suffix), 'SC-1.U1').variant.startsFrom, 'SC-1.B1');
});

test('variant-no-expected: an empty or dash Expected Results cell is an error', () => {
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', '—']]) })), ['variant-no-expected']);
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', '']]) })), ['variant-no-expected']);
});

test('unknown-id: references, wildcards and ranges must resolve', () => {
  const plan = full('SC-1', { extra: table([['SC-1.B1', 'at step 1 add B', 'B'], ['SC-1.B2', 'at step 1 add C', 'C']]) });
  assert.deepEqual(rules(`${plan}\n## Coverage\n\nSC-1, SC-1.*, SC-1.B1–B2\n`), []);
  assert.deepEqual(lint(`${plan}\n## Coverage\n\nSC-9; SC-7.*; SC-1.B1–B3\n`).map((f) => f.message), [
    'SC-9 is referenced but not defined', 'wildcard SC-7.* matches no scenario or variant', 'SC-1.B3 is referenced but not defined',
  ]);
});

test('footprint-lifecycle: a write needs retain, restore or delete, here or in the named fixture it uses', () => {
  assert.deepEqual(rules(full('SC-1', { fp: 'writes: order row' })), ['footprint-lifecycle']);
  assert.deepEqual(rules(full('SC-1', { fp: 'reads cart; writes: none' })), []);
  const fixture = `- **F1(item)**: an order this run creates; lifecycle \`delete\`\n\n${full('SC-1', { fp: 'writes: F1(item=A)' })}`;
  assert.deepEqual(rules(fixture), []);
  assert.deepEqual(rules(`- **NOTE**: retain everything\n\n${full('SC-1', { fp: 'writes: NOTE' })}`), ['footprint-lifecycle']);
});

test('observes-threshold: Observes needs a time threshold or the none-specified token', () => {
  assert.deepEqual(rules(full('SC-1', { obs: 'order row exists' })), ['observes-threshold']);
  assert.deepEqual(rules(full('SC-1', { obs: 'order row exists within 5 minutes' })), []);
});

test('field-rewrite: a child that rewrites an inherited fact lists the parent items it drops', () => {
  const parent = '### SC-G group\n\n- **Capabilities**: page driver; read-only SQL (select only); gateway client\n\n';
  const child = (cap) => full('SC-G-1', { cap }).replace('###', '####');
  const f = lint(parent + child('page driver; gateway client for writes'));
  assert.deepEqual(f.map((x) => x.rule), ['field-rewrite']);
  assert.match(f[0].message, /dropped: "read-only SQL \(select only\)"$/);
  assert.deepEqual(rules(parent + child('page driver; read-only SQL; gateway client; restart')), []);
  assert.deepEqual(rules(parent + child('same as SC-G')), []);
});

test('marker-not-beside-id: a status token in a field is a warning; beside an ID it is the status', () => {
  assert.deepEqual(rules(full('SC-1', { er: 'NEEDS-DECISION until the owner answers' })), ['marker-not-beside-id']);
  const body = full('SC-1', { title: 'refund `BLOCKED`', extra: table([['SC-1.B1 `NEEDS-DECISION`', 'at step 1 add B', 'B']]) });
  assert.deepEqual(rules(body), []);
  const r = resolve(body);
  assert.deepEqual(rec(r, 'SC-1').status, [{ token: 'BLOCKED', from: 'SC-1' }]);
  assert.deepEqual(rec(r, 'SC-1.B1').status.map((s) => s.token), ['BLOCKED', 'NEEDS-DECISION']);
});

test('variant-step-unclear: a first row without a step warns; a later one takes the previous row\'s step', () => {
  assert.deepEqual(rules(full('SC-1', { extra: table([['SC-1.B1', 'use item B', 'B']]) })), ['variant-step-unclear']);
  const body = full('SC-1', { extra: table([['SC-1.B1', 'at step 2 pay by card', 'card'], ['SC-1.B2', 'likewise pay by voucher', 'voucher']]) });
  assert.deepEqual(rules(body), []);
  const v = rec(resolve(body), 'SC-1.B2').variant;
  assert.deepEqual([v.step, v.stepSource, v.stepFrom], [[2], 'previous-row', 'SC-1.B1']);
});

// ---------- resolve ----------

test('resolve records each fact\'s origin: own, inherited from the nearest ancestor, or a reference', () => {
  const body = `### SC-G group

- **Capabilities**: page driver
- **Oracle / Expected Authority**: spec v2

${full('SC-G-1').replace('###', '####').replace(/- \*\*Capabilities\*\*.*\n/, '')}
##### SC-G-1.C1 stop early

- **Actions**:
  1. add item A
- **Observes**: cart shows A; business threshold: none specified
- **Expected Results**: no order

${full('SC-G-2', { pre: 'same as SC-G-1', cap: 'page driver' }).replace('###', '####')}`;
  assert.deepEqual(rules(body), ['field-rewrite']); // SC-G-1.C1 replaces the Observes it would inherit
  const r = resolve(body);
  const c1 = rec(r, 'SC-G-1.C1');
  assert.deepEqual([c1.facts.Capabilities.origin, c1.facts.Capabilities.from], ['inherited', 'SC-G']);
  assert.deepEqual([c1.facts.Preconditions.origin, c1.facts.Preconditions.from], ['inherited', 'SC-G-1']);
  assert.deepEqual([c1.facts.Observes.origin, c1.facts.Observes.from], ['own', 'SC-G-1.C1']);
  assert.equal(c1.parent, 'SC-G-1');
  const p2 = rec(r, 'SC-G-2').facts.Preconditions;
  assert.deepEqual([p2.origin, p2.via, p2.text], ['reference', 'SC-G-1', 'one empty cart']);
});

test('resolve: a variant is the base path with its change on the named step and its own Expected Results', () => {
  const v = rec(resolve(full('SC-1', { extra: table([['SC-1.B1', 'at step 2 pay later', 'pending order']]) })), 'SC-1.B1');
  assert.equal(v.kind, 'variant');
  assert.deepEqual(v.facts.Actions.steps.map((s) => s.changes?.[0]?.text ?? null), [null, 'at step 2 pay later']);
  assert.deepEqual([v.facts['Expected Results'].text, v.facts['Expected Results'].origin], ['pending order', 'variant-row']);
  assert.deepEqual([v.facts.Preconditions.from, v.variant.base, v.variant.stepSource], ['SC-1', 'SC-1', 'row']);
});

test('resolve: Covers is a field for blocks and adds to the base for variant rows', () => {
  const body = `### SC-G group

- **Covers**: OP-1, OP-2

${full('SC-G-1').replace('###', '####')}
${full('SC-G-2', { extra: '- **Covers**: OP-3\n' + table([['SC-G-2.B1', 'at step 1 add B', 'B', 'OP-4'], ['SC-G-2.B2', 'at step 1 add C', 'C', '']], true) }).replace('###', '####')}`;
  const r = resolve(body);
  assert.deepEqual(rec(r, 'SC-G-1').covers, { ids: ['OP-1', 'OP-2'], from: ['SC-G'] });
  assert.deepEqual(rec(r, 'SC-G-2').covers, { ids: ['OP-3'], from: ['SC-G-2'] });
  assert.deepEqual(rec(r, 'SC-G-2.B1').covers, { ids: ['OP-3', 'OP-4'], from: ['SC-G-2', 'SC-G-2.B1'] });
  assert.deepEqual(rec(r, 'SC-G-2.B2').covers, { ids: ['OP-3'], from: ['SC-G-2'] });
});

// ---------- coverage ----------

test('coverage counts planned/total per kind and lists gaps, unknown IDs, missing Covers and held-only items', () => {
  const body = `${full('SC-1', { extra: '- **Covers**: OP-1, CT-1\n' + table([['SC-1.B1', 'at step 1 add B', 'B', 'OP-1, OP-9']], true) })}
${full('SC-2', { title: 'refund `BLOCKED`', extra: '- **Covers**: OP-2\n' })}
${full('SC-3')}`;
  const resolved = resolvePlan(parsePlan(V1 + body), { planPath: 'p.md', planText: V1 + body });
  const inventory = { items: [
    { id: 'OP-1', kind: 'operation', name: 'create' }, { id: 'OP-2', kind: 'operation', name: 'refund' },
    { id: 'OP-3', kind: 'operation', name: 'archive' }, { id: 'CT-1', kind: 'control', name: 'submit button' },
  ] };
  const cov = planCoverage(resolved, inventory);
  assert.deepEqual(cov.operation, { planned: 2, total: 3, uncovered: ['OP-3'] });
  assert.deepEqual(cov.control, { planned: 1, total: 1, uncovered: [] });
  assert.deepEqual(cov.unknownCovers, [{ id: 'OP-9', declaredBy: ['SC-1.B1'] }]);
  assert.deepEqual(cov.withoutCovers, ['SC-3']);
  assert.deepEqual(cov.heldOnly, ['OP-2']);
  assert.deepEqual(cov.coveredBy['OP-1'], ['SC-1']);
  const md = coverageMarkdown(cov, inventory, resolved);
  assert.match(md, /operations: 2\/3 planned/);
  assert.match(md, /\| `OP-3` \| archive \| \*\*no scenario\*\* \|/);
  assert.match(md, /`OP-9` \(SC-1\.B1\)/);
});

// ---------- command line ----------

test('cli: exit codes, not-v1, resolve output and coverage without an inventory', () => {
  const dir = tmp();
  const cli = (...a) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...a], { encoding: 'utf8' });
  const good = path.join(dir, 'good.md'), bad = path.join(dir, 'bad.md'), old = path.join(dir, 'old.md'), inv = path.join(dir, 'inv.json');
  fs.writeFileSync(good, V1 + full('SC-1', { extra: '- **Covers**: OP-1\n' }));
  fs.writeFileSync(bad, V1 + full('SC-1', { obs: 'order row exists' }));
  fs.writeFileSync(old, '# Old plan\n\n### SC-1 t\n');
  fs.writeFileSync(inv, JSON.stringify({ items: [{ id: 'OP-1', kind: 'operation', name: 'create' }] }));
  assert.equal(cli('lint', good).status, 0);
  const b = cli('lint', bad);
  assert.equal(b.status, 1);
  assert.match(b.stdout, /observes-threshold/);
  const o = cli('lint', old);
  assert.equal(o.status, 1);
  assert.match(o.stdout, /not-v1/);
  assert.equal(cli('resolve', old, '--out', path.join(dir, 'r.json')).status, 2);
  assert.equal(cli('resolve', good, '--out', path.join(dir, 'r.json')).status, 0);
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'r.json'), 'utf8'));
  assert.equal(r.format, 'plan-resolved/1');
  assert.match(r.plan.sha256, /^[0-9a-f]{64}$/);
  assert.equal(cli('coverage', good).status, 2);
  const c = cli('coverage', good, '--inventory', inv, '--out', path.join(dir, 'cov.md'));
  assert.equal(c.status, 0);
  assert.match(c.stdout, /operations 1\/1 planned/);
  assert.ok(fs.existsSync(path.join(dir, 'cov.md')));
});

// ---------- invariants: step references, on seeded random references ----------

const J = JSON.stringify;
const ROUTE = 'Route **R-BUY(item)**, shared by the scenarios below:\n\n1. open the shop\n2. add the item\n3. pay\n\n';
const three = (id, actions) => full(id).replace(/- \*\*Actions\*\*:\n  1\. add item A\n  2\. submit the cart\n/, `- **Actions**:${actions}\n`);
const referring = (ref) => parsePlan(`${V1}${ROUTE}${three('SC-1', '\n  1. add item A\n  2. submit the cart\n  3. pay')}\n${three('SC-2', ` ${ref}`)}`);

test('invariant: the steps a reference names are the steps taken, and lint reports each one its source lacks', async () => {
  const R = seeded(31);
  await holds(300, () => {
    const a = 1 + R.int(5), b = a + R.int(3);
    const range = a === b ? `step ${a}` : `steps ${a}–${b}`, source = R.pick(['SC-1', 'R-BUY(item=A)']);
    const ref = R.pick([`same as ${source} ${range}`, `${source} ${range}`, `repeat ${source} ${range}, then reload`, `同 ${source} 第 ${a}${a === b ? '' : `–${b}`} 步`]);
    const plan = referring(ref);
    const findings = lintPlan(plan).filter((f) => f.rule === 'reference-step-range');
    const taken = (rec(resolvePlan(plan), 'SC-2').facts.Actions?.steps ?? []).map((s) => s.n);
    const named = Array.from({ length: b - a + 1 }, (_, k) => a + k);
    const want = named.filter((n) => n <= 3), gone = named.filter((n) => n > 3);
    if (J(taken) !== J(want)) return `"${ref}": names ${J(named)} of 3 steps, resolve took ${J(taken)}`;
    const said = findings.map((f) => f.message.match(/names step ([\d, ]+) of/)?.[1]).join();
    return said !== gone.join(', ') && `"${ref}": steps ${J(gone)} do not exist, lint said ${J(said)}`;
  });
});

test('invariant: a pointer that names steps resolves to text holding exactly those steps', async () => {
  const R = seeded(32);
  await holds(300, () => {
    const a = 1 + R.int(3), b = Math.min(3, a + R.int(3));
    const ref = `same as SC-1 ${a === b ? `step ${a}` : `steps ${a}–${b}`}`;
    const f = rec(resolvePlan(referring(ref)), 'SC-2').facts.Actions;
    const inText = ['add item A', 'submit the cart', 'pay'].map((t, i) => (f.text.includes(t) ? i + 1 : 0)).filter(Boolean);
    return J(inText) !== J(f.steps.map((s) => s.n)) && `"${ref}": steps ${J(f.steps.map((s) => s.n))}, text holds steps ${J(inText)}`;
  });
});

test('a route call reads its step selection after the parameter list, never inside it', () => {
  const taken = (ref) => (rec(resolvePlan(referring(ref)), 'SC-2').facts.Actions?.steps ?? []).map((s) => s.n);
  const found = (ref) => lintPlan(referring(ref)).map((f) => f.rule);
  assert.deepEqual(taken('R-BUY(note="retry step 2")'), [1, 2, 3]);
  assert.deepEqual(found('R-BUY(note="retry step 2")'), []);
  assert.deepEqual(taken('R-BUY(note="retry step 5") step 2'), [2]);
  assert.deepEqual(found('R-BUY(note="retry step 5") step 2'), []);
  assert.deepEqual(taken('R-BUY(note="a (b) step 3", n=(1)) steps 1–2'), [1, 2]);
  assert.deepEqual(taken('R-BUY（备注="第 3 步"）第 1 步'), [1]);
  assert.deepEqual(found('R-BUY(note="retry step 2) step 1'), ['reference-unparsed']);
  assert.deepEqual(found('R-BUY(item=A steps 1–2'), ['reference-unparsed']);
});

test('invariant: numbers inside a route call\'s parameters never change the steps it takes', async () => {
  const R = seeded(33);
  const word = () => R.pick(['step 2', 'steps 1–3', '第 4 步', 'step 9', 'x', '(y)', '"q)"', "'s (7)'", '“step 5”', '']);
  await holds(300, () => {
    const a = 1 + R.int(3), b = Math.min(3, a + R.int(3));
    const tail = R.pick(['', ` step ${a}`, ` steps ${a}–${b}`, `, then reload`]);
    const args = Array.from({ length: 1 + R.int(3) }, (_, k) => `p${k}=${word()}`).join(', ');
    const bare = `R-BUY${tail}`, called = `R-BUY(${args})${tail}`;
    const steps = (ref) => J((rec(resolvePlan(referring(ref)), 'SC-2').facts.Actions?.steps ?? []).map((s) => s.n));
    const errs = (ref) => J(lintPlan(referring(ref)).map((f) => f.rule));
    if (steps(bare) !== steps(called)) return `"${called}" took ${steps(called)}, "${bare}" took ${steps(bare)}`;
    return errs(bare) !== errs(called) && `"${called}" lint ${errs(called)}, "${bare}" lint ${errs(bare)}`;
  });
});

// ---------- the inline reference grammar ----------

const TWO_ROUTES = (first) => `${first ? 'Route **R-OTHER**:\n\n1. other one\n2. other two\n3. other three\n\n' : ''}${ROUTE}${first ? '' : 'Route **R-OTHER**:\n\n1. other one\n2. other two\n3. other three\n\n'}`;
const routed = (ref, first = true) => parsePlan(`${V1}${TWO_ROUTES(first)}${three('SC-1', '\n  1. add item A\n  2. submit the cart\n  3. pay')}\n${three('SC-2', ` ${ref}`)}`);
const takes = (plan) => { const a = rec(resolvePlan(plan), 'SC-2').facts.Actions; return [a?.stepsFrom ?? a?.via ?? null, (a?.steps ?? []).map((s) => s.n)]; };
const REF_RULES = new Set(['reference-unparsed', 'actions-not-numbered', 'reference-step-range', 'missing-anchor']);
const ruled = (plan) => lintPlan(plan).map((f) => f.rule).filter((r) => REF_RULES.has(r));

test('the review\'s route examples: escaped quotes and another route\'s name inside the arguments', () => {
  assert.deepEqual(takes(routed('R-BUY(note="retry \\"close ) step 2\\"")')), ['R-BUY', [1, 2, 3]]);
  assert.deepEqual(ruled(routed('R-BUY(note="retry \\"close ) step 2\\"")')), []);
  assert.deepEqual(takes(routed('R-BUY(note="retry \\"close ) step 2\\"") step 1')), ['R-BUY', [1]]);
  for (const first of [true, false]) {
    assert.deepEqual(takes(routed('R-BUY(note="compare to R-OTHER") step 2', first)), ['R-BUY', [2]]);
    assert.deepEqual(ruled(routed('R-BUY(note="compare to R-OTHER") step 2', first)), []);
  }
});

test('reference grammar: what reads, and what is reported instead of guessed', () => {
  const ok = [
    ['R-BUY', 'R-BUY', [1, 2, 3]], ['`R-BUY` step 2', 'R-BUY', [2]], ['`R-BUY`(item=A) steps 2–3', 'R-BUY', [2, 3]],
    ['repeat R-OTHER steps 1–2, then reload', 'R-OTHER', [1, 2]], ['重复 R-BUY 第 3 步。', 'R-BUY', [3]],
    ['see SC-1 step 2 (with item B)', 'SC-1', [2]], ['R-BUY(item=A) then check the total', 'R-BUY', [1, 2, 3]],
    ['R-BUY(note=\'it\\\'s "fine"\', n=(1, (2))) step 3.', 'R-BUY', [3]],
  ];
  for (const [ref, via, steps] of ok) {
    assert.deepEqual(takes(routed(ref)), [via, steps], ref);
    assert.deepEqual(ruled(routed(ref)), [], ref);
  }
  const bad = [
    ['open the shop, then R-BUY step 2', /names R-BUY but does not start with it/],
    ['R-BUY step 1, then R-OTHER step 2', /names steps again/],
    ['R-BUY, as in R-OTHER', /names R-OTHER after R-BUY/],
    ['R-BUY(item=A step 1', /does not close/],
    ['R-BUY step 1 (and step 3)', /names steps again/],
    ['R-BUY step 1 (unclosed', /leaves a bracket or quote open/],
    ['same as SC-1 step 2 (then R-OTHER step 1)', /names steps again/],
    ['same as SC-1 step 2 (note="unfinished)', /leaves a bracket or quote open/],
    ['R-BUYstep 2', null], // one unknown name, not a reference
  ];
  for (const [ref, why] of bad) {
    const f = lintPlan(routed(ref)).filter((x) => x.rule === 'reference-unparsed' || x.rule === 'actions-not-numbered');
    assert.equal(f.length, 1, `${ref}: ${J(f)}`);
    if (why) { assert.equal(f[0].rule, 'reference-unparsed', ref); assert.match(f[0].message, why, ref); } else assert.equal(f[0].rule, 'actions-not-numbered', ref);
    assert.deepEqual(takes(routed(ref))[1], [], ref);
  }
});

test('invariant: arguments with quotes, escapes, brackets, numbers and route names never change the route or steps taken', async () => {
  const R = seeded(34);
  const atom = () => R.pick(['step 2', 'steps 1–3', '第 4 步', '9', 'R-OTHER', 'SC-1', 'R-OTHER step 1', ')', '(', '）', '（', ',', ';', '。', 'x', ' ']);
  const str = () => {
    const [o, c] = R.pick([['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['`', '`']]);
    const inner = Array.from({ length: R.int(5) }, () => R.chance(0.3) && o === c && o !== '`' ? `\\${o}` : R.chance(0.15) ? '\\\\' : atom()).join(R.pick(['', ' ']));
    return `${o}${inner}${c}`;
  };
  const value = (depth) => R.chance(0.3) && depth < 2 ? `(${args(depth + 1)})` : R.chance(0.5) ? str() : R.pick(['1', 'A', 'R-OTHER', 'step', '2']);
  const args = (depth = 0) => Array.from({ length: R.int(4) }, (_, k) => `${R.pick(['note', 'n', 'p'])}${k}=${value(depth)}`).join(R.pick([', ', ',', '，']));
  await holds(400, () => {
    const first = R.chance(0.5);
    const a = 1 + R.int(3), b = Math.min(3, a + R.int(3));
    const sel = R.pick(['', ` step ${a}`, ` steps ${a}–${b}`, ` 第 ${a} 步`]);
    const tail = R.pick(['', ', then reload', '。', ' (no reload)']);
    const lead = R.pick(['', 'same as ', 'repeat ', '同 ']);
    const bare = `${lead}R-BUY${sel}${tail}`, called = `${lead}R-BUY(${args()})${sel}${tail}`;
    const [via, steps] = takes(routed(called, first)), want = takes(routed(bare, first));
    if (J([via, steps]) !== J(want)) return `"${called}" took ${via} ${J(steps)}, "${bare}" took ${J(want)}`;
    const errs = J(ruled(routed(called, first))), plain = J(ruled(routed(bare, first)));
    return errs !== plain && `"${called}" lint ${errs}, "${bare}" lint ${plain}`;
  });
});

test('invariant: text that names a route but does not start with it is reported and takes nothing', async () => {
  const R = seeded(35);
  await holds(300, () => {
    const before = R.pick(['open the shop and', 'first', '先', 'do', 'x,']);
    const ref = `${before} ${R.pick(['R-BUY', 'R-OTHER', 'SC-1'])}${R.pick(['', ' step 2', '(item=A) steps 1–2'])}${R.pick(['', ', then pay'])}`;
    const plan = routed(ref, R.chance(0.5));
    const rules = ruled(plan), [, steps] = takes(plan);
    if (steps.length) return `"${ref}" took steps ${J(steps)}`;
    return J(rules) !== J(['reference-unparsed']) && `"${ref}" lint ${J(rules)}`;
  });
});

// ---------- pin: the receipt of a plan version ----------

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const LIST = `# Approved writes

| ID | Write | Expected result |
|---|---|---|
| W-01 | create one order | SUCCESS, one row |
| W-02 | create a duplicate | DUPLICATE, no row |
| W-03 | cancel the order | NEEDS-DECISION: the contract does not say |
`;
/** A directory with a plan file in it. */
function planDir(text, name = 'plan.md') {
  const dir = tmp(), plan = path.join(dir, name);
  fs.writeFileSync(plan, text);
  return { dir, plan, receipt: path.join(dir, 'plan.receipt.json'), resolved: path.join(dir, 'plan.resolved.json') };
}

test('pin: a tree plan gets its resolve output and a receipt that pins both; a held node holds what lies under it, and lint errors stop the pin', () => {
  const p = planDir(V1 + `### SC-G group BLOCKED\n\n- **Capabilities**: entry only\n\n${full('SC-G-1').replace('###', '####')}\n${full('SC-2')}`);
  const r = pinPlan({ plan: p.plan, out: p.receipt, resolved: p.resolved });
  assert.deepEqual([r.format, r.kind, r.plan.path, r.plan.sha256, r.resolved.path, r.check], [PLAN_RECEIPT, 'tree', 'plan.md', sha(p.plan), 'plan.resolved.json', null]);
  assert.deepEqual(r.ids, [{ id: 'SC-G-1', held: ['BLOCKED'] }, { id: 'SC-2', held: [] }]);
  assert.equal(JSON.parse(fs.readFileSync(p.resolved, 'utf8')).plan.sha256, r.plan.sha256);
  assert.deepEqual(checkPlanReceipt(p.receipt).problems, []);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, resolved: p.resolved, ids: ['SC-2'] }), /--ids is for a list plan/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt }), /needs --resolved FILE/);
  const broken = planDir(V1 + full('SC-1').replace('- **Expected Results**: one order with item A\n', ''));
  assert.throws(() => pinPlan({ plan: broken.plan, out: broken.receipt, resolved: broken.resolved }), /lint has \d+ error\(s\); repair them before the pin/);
});

test('pin: a list plan names its IDs, each of which stands in the plan; a tree with its declaration removed is not a list', () => {
  const p = planDir(LIST);
  const r = pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01', 'W-02', 'W-03'] });
  assert.deepEqual([r.kind, r.resolved, r.ids], ['list', undefined, [{ id: 'W-01', held: [] }, { id: 'W-02', held: [] }, { id: 'W-03', held: ['NEEDS-DECISION'] }]]);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01', 'W-0'] }), /ID W-0 does not stand in the plan/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt }), /a list plan needs --ids/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01'], resolved: p.resolved }), /--resolved is for a plan with a scenario tree/);
  const stripped = planDir(full('SC-1'));
  assert.throws(() => pinPlan({ plan: stripped.plan, out: stripped.receipt, ids: ['SC-1'] }), /has scenario blocks \(SC-1\) and no execution-anchors\/v1 declaration/);
});

test('pin: the check names the version it read; that version is the one pinned before or the current one, and a later change of the plan shows', () => {
  const p = planDir(LIST), record = path.join(p.dir, 'check.md');
  fs.writeFileSync(record, 'Checked by a fresh context. One finding: W-02 expects the wrong code.\n');
  const first = pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01', 'W-02', 'W-03'] });
  const other = 'f'.repeat(64);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01'], check: { checked: other, record, independent: true } }), /is neither the plan as it is now .* nor the version pinned before/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01'], check: { checked: 'abc', record, independent: true } }), /--checked is the SHA-256/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01'], check: { checked: first.plan.sha256, record: path.join(p.dir, 'none.md'), independent: true } }), /--check-record is the file/);
  assert.throws(() => pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01'], check: { checked: first.plan.sha256, record } }), /say --independent or --self-check/);
  // The plan is repaired after the check, and pinned again with the version the checker read.
  fs.writeFileSync(p.plan, LIST.replace('DUPLICATE, no row', 'ALREADY_EXISTS, no row'));
  const final = pinPlan({ plan: p.plan, out: p.receipt, ids: ['W-01', 'W-02', 'W-03'], check: { checked: first.plan.sha256, record, independent: true, by: 'fresh-context subagent' } });
  assert.deepEqual([final.check.checked, final.check.independent, final.check.by, final.check.record.path, final.plan.sha256 === first.plan.sha256], [first.plan.sha256, true, 'fresh-context subagent', 'check.md', false]);
  assert.deepEqual(checkPlanReceipt(p.receipt).problems, []);
  // With no earlier pin, only the current version can be the checked one.
  const fresh = planDir(LIST), rec2 = path.join(fresh.dir, 'check.md');
  fs.writeFileSync(rec2, 'self check\n');
  assert.throws(() => pinPlan({ plan: fresh.plan, out: fresh.receipt, ids: ['W-01'], check: { checked: other, record: rec2, independent: false } }), /pin the plan before the check/);
  assert.equal(pinPlan({ plan: fresh.plan, out: fresh.receipt, ids: ['W-01'], check: { checked: sha(fresh.plan), record: rec2, independent: false } }).check.independent, false);
  // The plan, the check record or an older file under the same name: each is another version than the pinned one.
  fs.appendFileSync(p.plan, '| W-04 | added after the check | SUCCESS |\n');
  assert.deepEqual(checkPlanReceipt(p.receipt).problems.map((x) => x.code), ['plan-changed']);
  fs.writeFileSync(p.plan, LIST);
  assert.match(checkPlanReceipt(p.receipt).problems[0].detail, /the plan plan\.md changed since the pin: pinned [0-9a-f]{12}, now [0-9a-f]{12}/);
  fs.appendFileSync(record, 'edited later\n');
  assert.deepEqual(checkPlanReceipt(p.receipt).problems.map((x) => x.code), ['plan-changed', 'record-changed']);
  fs.rmSync(p.plan);
  assert.deepEqual(checkPlanReceipt(p.receipt).problems.map((x) => x.code), ['plan-missing', 'record-changed']);
  assert.deepEqual(checkPlanReceipt(path.join(p.dir, 'check.md')).problems.map((x) => x.code), ['receipt-unreadable']);
});

test('pin: a plan that changes another pins the version of its base; the IDs in force are its own and the rest of the base, and a changed base shows', () => {
  const base = planDir(LIST);
  pinPlan({ plan: base.plan, out: base.receipt, ids: ['W-01', 'W-02', 'W-03'] });
  const delta = path.join(base.dir, 'plan-t4.md'), deltaReceipt = path.join(base.dir, 'plan-t4.receipt.json');
  fs.writeFileSync(delta, '# On the test environment\n\nEverything of plan.md stays in force. Differences:\n\n| ID | Change |\n|---|---|\n| W-03 | cancel: decided, expect CANCELLED |\n| W-05 | new: export |\n');
  const r = pinPlan({ plan: delta, out: deltaReceipt, ids: ['W-03', 'W-05'], base: base.receipt });
  assert.deepEqual([r.base.path, r.base.plan.sha256], ['plan.receipt.json', sha(base.plan)]);
  const c = checkPlanReceipt(deltaReceipt);
  assert.deepEqual([c.problems, c.chain, c.ids.map((i) => `${i.id}@${i.from}${i.held.length ? '!' : ''}`)], [[], ['plan-t4.md', 'plan.md'], ['W-03@plan-t4.md', 'W-05@plan-t4.md', 'W-01@plan.md', 'W-02@plan.md']]);
  // A plan that restates nothing needs no IDs of its own.
  const same = path.join(base.dir, 'plan-same.md');
  fs.writeFileSync(same, '# Same checks, another target\n');
  assert.deepEqual(pinPlan({ plan: same, out: path.join(base.dir, 'same.receipt.json'), base: base.receipt }).ids, []);
  assert.equal(checkPlanReceipt(path.join(base.dir, 'same.receipt.json')).ids.length, 3);
  // The base plan changes after the pin.
  fs.appendFileSync(base.plan, '\nOne more line.\n');
  assert.deepEqual(checkPlanReceipt(deltaReceipt).problems.map((x) => x.code), ['base:plan-changed']);
  assert.throws(() => pinPlan({ plan: delta, out: deltaReceipt, ids: ['W-05'], base: base.receipt }), /the base receipt cannot be used: the plan plan\.md changed since the pin/);
  // The base receipt is written again: it is no longer the one that was pinned.
  pinPlan({ plan: base.plan, out: base.receipt, ids: ['W-01'] });
  assert.deepEqual(checkPlanReceipt(deltaReceipt).problems.map((x) => x.code), ['base-changed']);
  fs.rmSync(base.receipt);
  assert.deepEqual(checkPlanReceipt(deltaReceipt).problems.map((x) => x.code), ['base-missing']);
});

test('cli: pin writes the receipt and says what the checker needs; the check options go together', () => {
  const p = planDir(LIST), record = path.join(p.dir, 'check.md');
  fs.writeFileSync(record, 'nothing found\n');
  const cli = (...args) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'pin', p.plan, '--out', p.receipt, ...args], { encoding: 'utf8' });
  const first = cli('--ids', 'W-01,W-02, W-03');
  assert.deepEqual([first.status, /^list plan [0-9a-f]{12}: 3 ID\(s\), 1 held -> /.test(first.stdout), first.stdout.includes(`give the checker the plan and this hash: ${sha(p.plan)}`)], [0, true, true]);
  const ids = path.join(p.dir, 'ids.txt');
  fs.writeFileSync(ids, 'W-01\nW-02\n');
  const done = cli('--ids-file', ids, '--checked', sha(p.plan), '--check-record', record, '--self-check');
  assert.deepEqual([done.status, /check on record: version [0-9a-f]{12} was checked; by the author, not independent/.test(done.stdout)], [0, true]);
  assert.deepEqual([cli('--ids', 'W-01', '--independent').status, cli('--ids', 'W-01', '--ids-file', ids).status, cli().status], [2, 2, 2]);
  assert.match(cli('--ids', 'W-01', '--independent', '--self-check', '--checked', sha(p.plan), '--check-record', record).stderr, /--independent or --self-check, not both/);
});

test('oracle-target-code: an Oracle that reads the expected value from the code under test is a warning', () => {
  const oracle = (text) => full('SC-1', { extra: `- **Oracle / Expected Authority**: ${text}\n` });
  const f = lint(oracle('derived, from target-code: OrderService rejects amounts above 50000'));
  assert.deepEqual(f.map((x) => [x.rule, x.level]), [['oracle-target-code', 'warning']]);
  assert.match(f[0].message, /^Oracle of SC-1 names target-code/);
  assert.deepEqual(rules(oracle('specified, from document: fee schedule 2026-03, section 4')), []);
});
