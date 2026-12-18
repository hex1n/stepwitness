import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, analyzeOperation, checkRulesFile, isJudged, judgeOperation, acceptsAnything, loadCapture, sideCounts, sideLines, nameCheck, neverCalled, parseCapture, parsePath, renderSummary, recheckCapture, runCheck, select, toResults, CAPTURE_FORMAT, RULES_FORMAT } from './core.mjs';
import { mergeFiles, FORMAT } from '../results/results.mjs';
import { holds, seeded } from '../testing/random.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'capture-check-'));
const SPEC = { source: 'specified', basis: 'contract v2 §list' };
let line = 0;
const req = (op, params, extra = {}) => ({ op, params, ts: `2026-01-01T00:00:${String(line % 60).padStart(2, '0')}Z`, ref: { file: 'raw.jsonl', line: ++line }, outcome: 'ok', ...extra });
const rules = (operations, top = SPEC) => checkRulesFile({ format: RULES_FORMAT, ...top, operations });
const one = (op, requests, ruleSet) => { const a = analyzeOperation(op, requests, ruleSet.ops.get(op)); return { a, v: judgeOperation(a) }; };
const checkOf = (v, field) => v.checks.find((c) => c.name.startsWith(`params.${field}:`));
const jsonl = (records) => [JSON.stringify({ format: CAPTURE_FORMAT }), ...records.map((r) => JSON.stringify(r))].join('\n') + '\n';
const write = (dir, name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text)); return f; };

test('parsePath and select handle nested keys and array elements', () => {
  assert.deepEqual(parsePath('a.b[].c'), ['a', 'b', '[]', 'c']);
  assert.deepEqual(parsePath('m[][]'), ['m', '[]', '[]']);
  assert.throws(() => parsePath('a..b'), /bad field path/);
  const s = select({ a: { b: [{ c: 1 }, {}, 'x'] } }, parsePath('a.b[].c'));
  assert.deepEqual(s.values, [{ path: 'a.b[0].c', value: 1 }]);
  assert.deepEqual(s.absent, ['a.b[1].c', 'a.b[2].c']);
  assert.deepEqual(select({}, parsePath('a.b')), { values: [], absent: [] });
  assert.deepEqual(select({ a: 'x' }, parsePath('a.b')), { values: [], absent: [] });
  assert.deepEqual(select({ a: [[1]] }, parsePath('a[].b')).absent, ['a[0].b']);
});

test('type: a single type rejects others; several types accept any of them', () => {
  const r = rules({ op: { fields: { id: { type: ['integer', 'integer-string'] }, name: { type: 'string' } } } });
  const { a, v } = one('op', [req('op', { id: 12, name: 'x' }), req('op', { id: '12' }), req('op', { id: '1.5', name: 3 }), req('op', { id: 1.5 })], r);
  assert.equal(v.status, 'failed');
  const id = a.rules.find((x) => x.field === 'id');
  assert.equal(id.violations, 2);
  assert.deepEqual(id.mismatches.map((m) => [m.kind, m.actualType, m.actual]).sort(), [['type', 'number', 1.5], ['type', 'string', '1.5']]);
  assert.equal(checkOf(v, 'name').status, 'failed');
  assert.match(checkOf(v, 'name').reason, /contradicts the stated rule: name type: expected string, actual integer 3 x1/);
});

test('pattern, enum, minimum and maximum; null is exempt only when the type lists it', () => {
  const r = rules({ op: { fields: {
    day: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    dir: { type: 'string', enum: ['ASC', 'DESC'] },
    size: { type: 'integer', minimum: 1, maximum: 200 },
    mode: { enum: ['A'] },
  } } });
  const { a } = one('op', [
    req('op', { day: '2026-01-02', dir: 'ASC', size: 20 }),
    req('op', { day: null, dir: 'asc', size: 0, mode: null }),
    req('op', { day: '2026-01-02 00:00:00', size: 500 }),
  ], r);
  const kinds = Object.fromEntries(a.rules.map((x) => [x.field, x.mismatches.map((m) => `${m.kind}:${JSON.stringify(m.actual)}`)]));
  assert.deepEqual(kinds, { day: ['pattern:"2026-01-02 00:00:00"'], dir: ['enum:"asc"'], size: ['minimum:0', 'maximum:500'], mode: ['enum:null'] });
});

test('required applies within each existing parent, including array elements; nested paths reach deep values', () => {
  const r = rules({ op: { fields: {
    sorts: { type: 'array', required: true },
    'sorts[].field': { type: 'string', required: true },
    'sorts[].direction': { enum: ['ASC', 'DESC'] },
    'filter.range.start': { type: 'string', required: true },
  } } });
  const { a, v } = one('op', [
    req('op', { sorts: [{ field: 'id', direction: 'ASC' }, { direction: 'DESC' }], filter: { range: {} } }),
    req('op', { filter: {} }),
  ], r);
  const m = Object.fromEntries(a.rules.map((x) => [x.field, x.mismatches.map((g) => `${g.kind}@${g.example}x${g.count}`)]));
  assert.deepEqual(m, { sorts: ['required@sortsx1'], 'sorts[].field': ['required@sorts[1].fieldx1'], 'sorts[].direction': [], 'filter.range.start': ['required@filter.range.startx1'] });
  assert.equal(v.status, 'failed');
});

test('required: an array element that is not an object lacks the key, null included; a rule on the elements themselves still judges their type', () => {
  const r = rules({ op: { fields: { orderList: { type: 'array', required: true }, 'orderList[].orderType': { type: 'string', required: true }, 'orderList[].note.text': { type: 'string', required: true } } } });
  const verdict = (orderList) => {
    const { a, v } = one('op', [req('op', { orderList })], r);
    return [v.status, a.rules[1].mismatches.map((g) => `${g.kind}@${g.example}x${g.count}`)];
  };
  assert.deepEqual(verdict([17]), ['failed', ['required@orderList[0].orderTypex1']]);
  assert.deepEqual(verdict([null]), ['failed', ['required@orderList[0].orderTypex1']]);
  assert.deepEqual(verdict([{}, 'x', { orderType: 'A' }]), ['failed', ['required@orderList[0].orderTypex2']]);
  assert.deepEqual(verdict([{ orderType: 'A' }]), ['passed', []]);
  assert.deepEqual(verdict([]), ['passed', []]);
  // A nested path stays required only where its parent is present: a scalar element has no `note`.
  assert.equal(one('op', [req('op', { orderList: [17] })], r).a.rules[2].applied, 0);
});

test('a closed operation lists fields outside the rules and stays unverified; an open one only lists them', () => {
  const fields = { page: { type: 'integer' }, 'orders[].type': { type: 'string' }, ext: { type: 'object' } };
  const reqs = [req('op', { page: 0, orders: [{ type: 'ID', extra: 1 }], ext: { anything: 1 }, debug: { deep: true } })];
  const closed = one('op', reqs, rules({ op: { closed: true, fields } }));
  assert.deepEqual(closed.a.outside.map((o) => o.field), ['debug', 'orders[].extra']);
  assert.equal(closed.v.status, 'unverified');
  const c = closed.v.checks.find((x) => x.name === 'only the listed fields');
  assert.deepEqual(c.onlyInActual, ['debug', 'orders[].extra']);
  assert.match(c.reason, /2 field\(s\) outside the listed set/);
  const open = one('op', reqs, rules({ op: { fields } }));
  assert.equal(open.v.status, 'passed');
  assert.equal(open.a.outside.length, 2);
  const clean = one('op', [req('op', { page: 1 })], rules({ op: { closed: true, fields } }));
  assert.equal(clean.v.status, 'passed');
});

test('field coverage: present with a value, present only empty, never present', () => {
  const r = rules({ op: { fields: { name: { type: ['string', 'null'] }, keyword: { type: 'string' }, tags: { type: 'array' }, flag: { type: 'boolean' } } } });
  const { a } = one('op', [req('op', { name: '', tags: [], flag: false }), req('op', { name: null, tags: ['x'] })], r);
  const cov = Object.fromEntries(a.rules.map((x) => [x.field, [x.coverage.state, x.coverage.nonEmpty, x.coverage.emptyOnly, x.coverage.absent]]));
  assert.deepEqual(cov, { name: ['empty-only', 0, 2, 0], keyword: ['never', 0, 0, 2], tags: ['non-empty', 1, 1, 0], flag: ['non-empty', 1, 0, 1] });
});

test('a field seen with more than one type is listed even when the rule allows both', () => {
  const r = rules({ op: { fields: { channelId: { type: ['integer', 'integer-string'] } } } });
  const { a, v } = one('op', [req('op', { channelId: '42' }), req('op', { channelId: '43' }), req('op', { channelId: 42 })], r);
  assert.equal(v.status, 'passed');
  assert.deepEqual(a.multiType.map((m) => [m.field, m.types.map((t) => `${t.type}x${t.count}`)]), [['channelId', ['stringx2', 'integerx1']]]);
});

test('gated requests are shape-checked but never count as reaching the system', () => {
  const r = rules({ op: { kind: 'write', fields: { id: { type: 'integer', required: true }, name: { type: 'string' } } } });
  const reqs = [req('op', { id: 'x', name: 'n' }, { blocked: true, outcome: undefined })];
  const { a, v } = one('op', reqs, r);
  assert.equal(v.status, 'failed');
  assert.equal(a.reached, 0);
  assert.equal(a.gated, 1);
  assert.equal(a.rules.find((x) => x.field === 'name').coverage.state, 'never');
  assert.equal(a.rules.find((x) => x.field === 'name').coverage.unreachedNonEmpty, 1);
  const res = toResults([a], { startedAt: 't' });
  assert.equal(res.scenarios[0].triggered, false);
  assert.equal(res.scenarios[0].kind, 'write');
  assert.deepEqual(res.coverage.operation, { tested: 0, total: 1, untested: ['op:op'] });
});

test('a rule without a source, or a first observation, downgrades to unverified, mismatches included', () => {
  const r = checkRulesFile({ format: RULES_FORMAT, operations: {
    bare: { fields: { id: { type: 'integer' } } },
    first: { source: 'observed', fields: { id: { type: 'integer' } } },
    pinned: { source: 'observed', basis: 'run 2026-01-01 capture', fields: { id: { type: 'integer' } } },
    mixed: { source: 'specified', basis: 'doc §1', fields: { id: { type: 'integer' }, extra: { source: 'derived', type: 'string' } } },
  } });
  const bare = one('bare', [req('bare', { id: 'x' })], r);
  assert.equal(bare.v.status, 'unverified');
  assert.match(bare.v.reason, /rule has no expectation source; 1 mismatch\(es\) not judged as failures/);
  assert.equal(checkOf(bare.v, 'id').diffs.length, 1);
  assert.match(one('first', [req('first', { id: 1 })], r).v.reason, /first observation/);
  const pinned = one('pinned', [req('pinned', { id: 'x' })], r);
  assert.equal(pinned.v.status, 'failed');
  assert.match(pinned.v.reason, /behavior changed, correctness open/);
  const mixed = one('mixed', [req('mixed', { id: 1, extra: 's' })], r);
  assert.equal(mixed.v.status, 'unverified');
  assert.match(mixed.v.reason, /^params\.extra: derived rule has no basis/);
  assert.equal(checkOf(mixed.v, 'id').status, 'passed');
});

test('error responses are listed with their params and never fail the operation', () => {
  const r = rules({ op: { fields: { page: { type: 'integer' } } } });
  const err = { outcome: 'error', code: 'E500', message: 'system error' };
  const { a, v } = one('op', [req('op', { page: 0 }), req('op', { page: 1 }, err), req('op', { page: 1 }, err), req('op', { page: 2 }, err)], r);
  assert.equal(v.status, 'passed');
  assert.equal(a.errors.length, 1);
  assert.equal(a.errors[0].count, 3);
  assert.deepEqual(a.errors[0].params.map((p) => [p.params.page, p.count]), [[1, 2], [2, 1]]);
  const s = toResults([a], { startedAt: 't' }).scenarios[0];
  assert.equal(s.status, 'passed');
  assert.deepEqual(s.flags, ['error-responses']);
  assert.ok(s.remarks.some((x) => /error response E500 "system error" x3: whether the input was valid needs judgment/.test(x)));
});

test('an operation with rules but no request is unverified and untested; one without rules is unverified', () => {
  const r = rules({ listed: { fields: { a: { type: 'string' } } } });
  const as = analyze([req('other', { a: 1 })], r);
  const res = toResults(as, { startedAt: 't' });
  assert.deepEqual(res.scenarios.map((s) => [s.id, s.status, s.triggered, s.reason]), [
    ['CAP/listed', 'unverified', false, 'no request for this operation in the capture'],
    ['CAP/other', 'unverified', true, 'no rules for this operation'],
  ]);
  assert.deepEqual(res.coverage.operation.untested, ['op:listed']);
});

test('parseCapture requires the header and valid records, naming file and line', () => {
  const ok = parseCapture(jsonl([req('op', {})]), 'c.jsonl');
  assert.equal(ok[0].at, 'c.jsonl:2');
  assert.throws(() => parseCapture(JSON.stringify(req('op', {})), 'c.jsonl'), /c\.jsonl:1: first line must be the header/);
  assert.throws(() => parseCapture(jsonl([{ ...req('op', {}), outcome: 'maybe' }]), 'c.jsonl'), /c\.jsonl:2: "outcome" must be one of/);
  assert.throws(() => parseCapture(jsonl([{ ...req('op', {}), outcome: 'error' }]), 'c.jsonl'), /needs a string or number "code"/);
  assert.throws(() => parseCapture(jsonl([{ ...req('op', {}), blocked: true }]), 'c.jsonl'), /blocked request has no "outcome"/);
  assert.throws(() => parseCapture(jsonl([{ ...req('op', []) }]), 'c.jsonl'), /"params" must be an object/);
  assert.throws(() => parseCapture(jsonl([{ ...req('op', {}), ref: {} }]), 'c.jsonl'), /"ref" needs "file"/);
  assert.throws(() => parseCapture('', 'c.jsonl'), /empty/);
});

test('checkRulesFile rejects unknown keys, types, sources, bad paths and patterns', () => {
  const bad = (operations, msg) => assert.throws(() => checkRulesFile({ format: RULES_FORMAT, operations }), msg);
  assert.throws(() => checkRulesFile({ format: 'x', operations: {} }), /format must be request-rules\/1/);
  bad({ op: { fields: { a: { typ: 'string' } } } }, /unknown key typ/);
  bad({ op: { fields: { a: { type: 'long' } } } }, /type must be one or more of/);
  bad({ op: { fields: { a: { source: 'implicit' } } } }, /source must be one of/);
  bad({ op: { fields: { 'a[]x': {} } } }, /bad field path/);
  bad({ op: { fields: { a: { pattern: '(' } } } }, /pattern does not compile/);
  bad({ op: { kind: 'delete' } }, /kind must be read or write/);
});

test('runCheck writes results that the shared merge reads, a summary and evidence; the CLI exit codes follow the repo', () => {
  const dir = tmp();
  const capDir = path.join(dir, 'cap');
  fs.mkdirSync(capDir);
  write(capDir, 'a.jsonl', jsonl([req('list', { page: 0, size: 20 }, { label: 'step 1' }), req('list', { page: 1, size: 20 }, { outcome: 'error', code: 'E1', message: 'boom' })]));
  write(capDir, 'b.jsonl', jsonl([req('save', { name: 'n' }, { blocked: true, outcome: undefined })]));
  write(capDir, 'ignored.txt', 'not a capture');
  const rulesFile = write(dir, 'rules.json', { format: RULES_FORMAT, ...SPEC, operations: {
    list: { closed: true, fields: { page: { type: 'integer' }, size: { type: 'integer' }, keyword: { type: 'string' } } },
    save: { kind: 'write', fields: { name: { type: 'string', required: true } } },
  } });
  const inv = write(dir, 'inv.json', { items: [{ id: 'op:list', kind: 'operation', name: 'list' }, { id: 'op:save', kind: 'operation', name: 'save' }, { id: 'op:remove', kind: 'operation', name: 'remove' }] });
  const out = path.join(dir, 'out');
  const lines = [];
  assert.equal(runCheck({ capture: [capDir], rules: rulesFile, inventory: inv, out, target: 'test', log: (l) => lines.push(l) }), 0);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.equal(res.format, FORMAT);
  assert.equal(res.run.capture.length, 2);
  assert.deepEqual(res.scenarios.map((s) => [s.id, s.status, s.triggered]), [['CAP/list', 'passed', true], ['CAP/save', 'passed', false]]);
  assert.deepEqual(res.coverage.operation, { tested: 1, total: 3, untested: ['op:save', 'op:remove'] });
  assert.ok(fs.existsSync(path.join(out, 'evidence', 'CAP_list.json')));
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /## Inventory operations never called\n\n- `op:save` save\n- `op:remove` remove/);
  assert.match(md, /\| keyword \| type string \| never \|/);
  assert.match(md, /\| E1 \| boom \| 1 \| \{"page":1,"size":20\} \| 1 \| `raw\.jsonl:\d+` \|/);
  assert.equal(neverCalled(analyze(loadCapture([capDir]).requests, checkRulesFile(JSON.parse(fs.readFileSync(rulesFile, 'utf8')))), JSON.parse(fs.readFileSync(inv, 'utf8'))).length, 2);

  const other = write(dir, 'other.json', { format: FORMAT, run: { declaredCovers: ['op:remove'] }, scenarios: [{ id: 'X', title: 'x', layer: 'interface', kind: 'read', status: 'passed', covers: ['op:remove'], triggered: true, flags: [] }] });
  const merged = path.join(dir, 'merged.json'), mlines = [];
  assert.equal(mergeFiles({ paths: [path.join(out, 'results.json'), other], inventory: inv, out: merged, log: (l) => mlines.push(l) }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(merged, 'utf8')).coverage.operation, { tested: 2, total: 3, untested: ['op:save'] });

  const cli = (...a) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(cli('check', '--capture', capDir, '--rules', rulesFile, '--out', path.join(dir, 'o1')).status, 0);
  const failing = write(dir, 'strict.json', { format: RULES_FORMAT, ...SPEC, operations: { list: { fields: { page: { type: 'string' } } } } });
  assert.equal(cli('check', '--capture', path.join(capDir, 'a.jsonl'), '--rules', failing, '--out', path.join(dir, 'o2')).status, 1);
  const usage = cli('check', '--rules', rulesFile, '--out', path.join(dir, 'o3'));
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--capture is required/);
  assert.equal(cli('other').status, 2);
  assert.equal(cli('check', '--bogus', 'x').status, 2);
});

test('operation names on one side only are listed first in the summary, with likely pairs and a warning when nothing matches', () => {
  const r = rules({ 'com.acme.Items.list': { fields: { page: { type: 'integer' } } }, 'Items.save': { fields: {} } });
  const as = analyze([req('Items.list', { page: 0 }), req('items.save', {})], r);
  const names = nameCheck(as);
  assert.equal(names.noOverlap, true);
  assert.deepEqual(names.rulesOnly, ['Items.save', 'com.acme.Items.list']);
  assert.deepEqual(names.captureOnly, ['Items.list', 'items.save']);
  assert.deepEqual(names.pairs, [{ rule: 'Items.save', capture: 'items.save' }, { rule: 'com.acme.Items.list', capture: 'Items.list' }]);
  const res = toResults(as, { startedAt: 't' });
  assert.deepEqual(res.run.unmatched.rulesOnly, names.rulesOnly);
  const md = renderSummary(as, res);
  assert.ok(md.indexOf('## Operation names to check') < md.indexOf('## Operations'));
  assert.match(md, /\*\*WARNING: no operation in the rules appears in the capture/);
  assert.match(md, /possibly the same operation: rule "com\.acme\.Items\.list" and capture "Items\.list"/);
  const partial = nameCheck(analyze([req('a.list', {}), req('other', {})], rules({ 'a.list': { fields: {} }, 'x.list': { fields: {} } })));
  assert.equal(partial.noOverlap, false);
  assert.deepEqual(partial.pairs, []);
  const clean = analyze([req('op', {})], rules({ op: { fields: {} } }));
  assert.doesNotMatch(renderSummary(clean, toResults(clean, { startedAt: 't' })), /Operation names to check/);
});

test('reference operations are listed apart and stay out of the statuses, the coverage and the exit code', () => {
  const dir = tmp();
  const cap = write(dir, 'c.jsonl', jsonl([
    req('list', { page: 0 }),
    req('ref.list', { p: 1 }), req('ref.list', { p: 2 }, { outcome: 'error', code: 'E9', message: 'nope' }), req('ref.detail', { id: 1 }, { blocked: true, outcome: undefined }),
  ]));
  const raw = { format: RULES_FORMAT, ...SPEC, operations: { list: { fields: { page: { type: 'integer' } } }, 'ref.list': { reference: true }, 'ref.detail': { reference: true, note: 'reference page' } } };
  const as = analyze(loadCapture([cap]).requests, checkRulesFile(raw));
  const res = toResults(as, { startedAt: 't' });
  assert.deepEqual(res.scenarios.map((s) => [s.id, s.status]), [['CAP/list', 'passed']]);
  assert.deepEqual(res.run.reference, ['ref.detail', 'ref.list']);
  assert.deepEqual(res.run.declaredCovers, ['op:list']);
  assert.equal(res.counts.selected, 1);
  const md = renderSummary(as, res);
  assert.match(md, /## Reference operations \(not judged\)/);
  assert.match(md, /\| ref\.detail \| 1 \| 0 \| 1 \| 0 \| 0 \|/);
  assert.match(md, /\| ref\.list \| 2 \| 2 \| 0 \| 0 \| E9 "nope" x1 \|/);
  assert.doesNotMatch(md, /## ref\.list/);
  const out = path.join(dir, 'out'), lines = [];
  assert.equal(runCheck({ capture: [cap], rules: write(dir, 'rules.json', raw), out, log: (l) => lines.push(l) }), 0);
  assert.ok(lines.includes('reference operations, not judged: ref.detail, ref.list'));
  assert.deepEqual(fs.readdirSync(path.join(out, 'evidence')), ['CAP_list.json']);
  const unmarked = write(dir, 'unmarked.json', { ...raw, operations: { list: raw.operations.list } });
  assert.equal(runCheck({ capture: [cap], rules: unmarked, out: path.join(dir, 'out2'), log: () => {} }), 1);
  assert.throws(() => checkRulesFile({ ...raw, operations: { r: { reference: true, fields: { a: {} } } } }), /a reference operation is not judged/);
  assert.throws(() => checkRulesFile({ ...raw, operations: { r: { reference: 'yes' } } }), /reference must be a boolean/);
});

test('requests the capture marks reference never enter the target verdict or coverage of the same operation name', () => {
  const dir = tmp();
  const raw = { format: RULES_FORMAT, ...SPEC, operations: { 'orders.list': { fields: { page: { type: 'integer' } } }, 'orders.detail': { fields: { id: { type: 'integer-string' } } } } };
  const rulesFile = write(dir, 'rules.json', raw);
  const inv = write(dir, 'inv.json', { items: ['orders.list', 'orders.detail', 'orders.export'].map((n) => ({ id: `op:${n}`, kind: 'operation', name: n })) });
  // Only the reference page sent orders.list and orders.export; both pages sent orders.detail, the target with a wrong type.
  const cap = write(dir, 'c.jsonl', jsonl([
    req('orders.list', { page: 1 }, { reference: true }),
    req('orders.export', { all: true }, { reference: true }),
    req('orders.detail', { id: '7' }, { reference: true }), req('orders.detail', { id: 'x' }, { reference: true, outcome: 'error', code: 'E9', message: 'nope' }),
    req('orders.detail', { id: 7 }),
  ]));
  const out = path.join(dir, 'out'), lines = [];
  assert.equal(runCheck({ capture: [cap], rules: rulesFile, inventory: inv, out, log: (l) => lines.push(l) }), 1);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepEqual(res.scenarios.map((s) => [s.id, s.status, s.triggered, s.flags]), [['CAP/orders.detail', 'failed', true, []], ['CAP/orders.list', 'unverified', false, []]]);
  assert.equal(res.scenarios[1].reason, 'no request for this operation in the capture');
  assert.deepEqual(res.coverage.operation, { tested: 1, total: 3, untested: ['op:orders.list', 'op:orders.export'] });
  assert.deepEqual(res.run.reference, ['orders.detail', 'orders.export', 'orders.list']);
  assert.deepEqual(res.run.unmatched, { rulesOnly: ['orders.list'], captureOnly: [], pairs: [] });
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'evidence', 'CAP_orders.detail.json'), 'utf8')).requests, 1);
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /## Inventory operations never called\n\n- `op:orders\.list` orders\.list\n- `op:orders\.export` orders\.export/);
  assert.match(md, /\| orders\.detail \| 2 \| 2 \| 0 \| 0 \| E9 "nope" x1 \|/);
  assert.match(md, /\| orders\.detail \| failed \| 1 \| 1 \|/);
  assert.ok(lines.includes('reference operations, not judged: orders.detail, orders.export, orders.list'));
  // The same capture without the marks counts every request for the target.
  const plain = write(dir, 'plain.jsonl', fs.readFileSync(cap, 'utf8').replace(/"reference":true,?/g, '').replace(/,}/g, '}'));
  runCheck({ capture: [plain], rules: rulesFile, inventory: inv, out: path.join(dir, 'out2'), log: () => {} });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out2', 'results.json'), 'utf8')).coverage.operation.tested, 3);
  assert.throws(() => parseCapture(jsonl([req('a', {}, { reference: 'yes' })])), /"reference" must be a boolean/);
});

test('requests by side: totals, then one line per source; a reference page without marks shows as target requests', () => {
  const ruleSet = rules({ 'ref.list': { reference: true }, list: { fields: {} } });
  const records = [req('list', {}, { label: 'workbench' }), req('list', {}, { label: 'old', reference: true }), req('ref.list', {}, { label: 'old' }), req('detail', {}, { label: 'old' })];
  const sides = sideCounts(parseCapture(jsonl(records), 'cap.jsonl'), ruleSet);
  assert.deepEqual(sides, [{ source: 'old', target: 1, reference: 2 }, { source: 'workbench', target: 1, reference: 0 }]);
  assert.deepEqual(sideLines(sides), ['requests by side: target 2, reference 2', '  old: target 1, reference 2', '  workbench: target 1, reference 0']);
  // Without labels the source is the capture file, and one source needs no breakdown.
  const bare = sideCounts(parseCapture(jsonl([req('list', {}), req('list', {}, { reference: true })]), 'dir/cap.jsonl'), ruleSet);
  assert.deepEqual(bare, [{ source: 'dir/cap.jsonl', target: 1, reference: 1 }]);
  assert.deepEqual(sideLines(bare), ['requests by side: target 1, reference 1']);
  const dir = tmp(), out = path.join(dir, 'out'), lines = [];
  runCheck({ capture: [write(dir, 'c.jsonl', jsonl(records))], rules: write(dir, 'rules.json', { format: RULES_FORMAT, ...SPEC, operations: { 'ref.list': { reference: true }, list: { fields: {} } } }), out, log: (l) => lines.push(l) });
  assert.deepEqual(lines.filter((l) => /by side|^  (old|workbench):/.test(l)), sideLines(sides));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')).run.sides, sides);
  assert.match(fs.readFileSync(path.join(out, 'summary.md'), 'utf8'), /- requests by side: target 2, reference 2\n  - old: target 1, reference 2\n  - workbench: target 1, reference 0\n/);
});

test('operation names that fold to one file name keep one evidence file each', () => {
  const dir = tmp();
  const cap = write(dir, 'c.jsonl', jsonl([req('read.one/2', { a: 1 }), req('read.one_2', { b: 1 }), req('READ.one_2', { c: 1 }), req('plain', { d: 1 })]));
  const rulesFile = write(dir, 'rules.json', { format: RULES_FORMAT, ...SPEC, operations: {} });
  const out = path.join(dir, 'out');
  runCheck({ capture: [cap], rules: rulesFile, out, log: () => {} });
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepEqual(res.scenarios.map((s) => [s.id, s.evidence]), [
    ['CAP/READ.one_2', 'evidence/CAP_READ.one_2.json'], ['CAP/plain', 'evidence/CAP_plain.json'],
    ['CAP/read.one/2', 'evidence/CAP_read.one_2-2.json'], ['CAP/read.one_2', 'evidence/CAP_read.one_2-3.json'],
  ]);
  for (const s of res.scenarios) assert.equal(JSON.parse(fs.readFileSync(path.join(out, s.evidence), 'utf8')).id, s.id);
});

// ---------- invariants: what the tool promises for every capture, on seeded random inputs ----------

const J = JSON.stringify;
const checked = (dir, n, records, operations) => {
  const out = path.join(dir, `out${n}`);
  runCheck({ capture: [write(dir, `c${n}.jsonl`, jsonl(records))], rules: write(dir, `r${n}.json`, { format: RULES_FORMAT, ...SPEC, operations }), out, log: () => {} });
  return { out, res: JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')) };
};

test('invariant: every operation keeps its own evidence file, whatever characters its name has', async () => {
  const R = seeded(11);
  const name = () => Array.from({ length: 1 + R.int(4) }, () => R.pick(['a', 'A', 'b', '/', '_', '.', '-', ' ', ':'])).join('');
  await holds(25, (i) => {
    const ops = [...new Set(Array.from({ length: 6 }, name))];
    const { out, res } = checked(tmp(), i, ops.map((o) => req(o, { a: 1 })), {});
    const bad = res.scenarios.find((s) => JSON.parse(fs.readFileSync(path.join(out, s.evidence), 'utf8')).id !== s.id);
    return (bad && `ops ${J(ops)}: ${J(bad.id)} points at ${bad.evidence}, which holds another id`) || (res.scenarios.length !== ops.length && `ops ${J(ops)}: ${res.scenarios.length} records`);
  });
});

test('invariant: adding requests marked reference leaves every target record and the coverage unchanged', async () => {
  const R = seeded(12);
  const ops = ['list', 'detail', 'save'];
  const operations = { list: { fields: { page: { type: 'integer' } } }, detail: { fields: { page: { type: 'integer' } } } };
  const view = (x) => J([x.res.scenarios.map((s) => [s.id, s.status, s.triggered, s.checks.map((c) => c.status)]), x.res.coverage.operation]);
  await holds(25, (i) => {
    const dir = tmp();
    const target = Array.from({ length: R.int(5) }, () => req(R.pick(ops), { page: R.pick([1, 'x']) }));
    const reference = Array.from({ length: 1 + R.int(5) }, () => req(R.pick([...ops, 'legacy.only']), { page: 1 }, { reference: true }));
    const alone = view(checked(dir, `${i}a`, target, operations)), mixed = view(checked(dir, `${i}b`, R.shuffle([...target, ...reference]), operations));
    return alone !== mixed && `target ${J(target.map((t) => [t.op, t.params.page]))} + reference ${J(reference.map((t) => t.op))}: ${alone} became ${mixed}`;
  });
});

test('invariant: every request is counted once, on the target side or the reference side, and the side counts say the same', async () => {
  const R = seeded(13);
  const ruleSet = rules({ 'ref.only': { reference: true } });
  await holds(300, () => {
    const records = Array.from({ length: 1 + R.int(8) }, () => req(R.pick(['list', 'detail', 'ref.only']), { page: 1 },
      { ...(R.chance(0.3) && { reference: true }), ...(R.chance(0.2) && { blocked: true, outcome: undefined }), ...(R.chance(0.5) && { label: R.pick(['target page', 'reference page']) }) }));
    const requests = parseCapture(jsonl(records));
    const analyses = analyze(requests, ruleSet);
    const marked = records.filter((r) => r.reference || r.op === 'ref.only').length;
    const sum = (list, k) => list.reduce((n, x) => n + x[k], 0);
    const judged = sum(analyses.filter(isJudged), 'requests'), apart = sum(analyses.filter((a) => !isJudged(a)), 'requests');
    const sides = sideCounts(requests, ruleSet);
    return J([judged, apart, sum(sides, 'target'), sum(sides, 'reference')]) !== J([records.length - marked, marked, records.length - marked, marked])
      && `${records.length} requests, ${marked} reference: judged ${judged}, apart ${apart}, sides ${J(sides)}`;
  });
});

test('invariant: a required key under [] is reported once per element that lacks it', async () => {
  const R = seeded(14);
  const ruleSet = rules({ op: { fields: { 'list[].k': { required: true } } } });
  const has = (x) => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.hasOwn(x, 'k');
  await holds(2000, () => {
    const list = Array.from({ length: R.int(5) }, () => R.pick([{}, { k: 'v' }, { k: null }, 17, null, 'x', [1], { other: 1 }]));
    const reported = analyze([req('op', { list })], ruleSet)[0].rules[0].violations;
    return reported !== list.filter((x) => !has(x)).length && `list=${J(list)}: ${reported} reported`;
  });
});

// ---------- receipt and a second judgment from the capture ----------

/** A run directory with a capture of two operations (one request of `save` stopped by the gate), rules and an inventory; `check` already ran with a run ID. */
function pinnedCheck() {
  const dir = tmp(), out = path.join(dir, 'capcheck');
  const cap = write(dir, 'capture.jsonl', jsonl([
    req('list', { page: 0, channelId: '42' }), req('list', { page: 'x', channelId: '42' }),
    req('save', { name: 'a' }, { blocked: true, outcome: undefined }),
  ]));
  const rulesFile = write(dir, 'rules.json', { format: RULES_FORMAT, ...SPEC, operations: { list: { fields: { page: { type: 'integer' } } }, save: { kind: 'write', fields: { name: { type: 'string' } } } } });
  const inv = write(dir, 'inventory.json', { items: [{ id: 'op:list', kind: 'operation', name: 'list' }, { id: 'op:save', kind: 'operation', name: 'save' }] });
  runCheck({ capture: [cap], rules: rulesFile, inventory: inv, out, target: 'test', runId: 'feat/20261215-0100', log: () => {} });
  const file = path.join(out, 'results.json');
  return { dir, out, cap, rulesFile, inv, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')), save: (r) => fs.writeFileSync(file, JSON.stringify(r)) };
}
const codes = (file, o) => recheckCapture(file, o).problems.map((p) => `${p.code}${p.id ? ` ${p.id}` : ''}`);

test('runCheck with a run ID pins the capture, the rules, the inventory and each evidence file; requests stopped by the gate are counted apart from those that reached the backend', () => {
  const c = pinnedCheck(), r = c.read();
  assert.deepEqual([r.receipt.format, r.receipt.tool.name, r.receipt.runId, r.receipt.target], ['evidence-receipt/1', 'capture-check', 'feat/20261215-0100', 'test']);
  assert.deepEqual(r.receipt.inputs.map((i) => [i.role, i.path]), [['capture', '../capture.jsonl'], ['rules', '../rules.json'], ['inventory', '../inventory.json']]);
  assert.deepEqual(r.receipt.evidence.map((e) => e.id), ['CAP/list', 'CAP/save']);
  assert.deepEqual([r.run.requests.target, r.run.requests.reference.total, r.run.inventoryItems], [{ total: 3, reached: 2, gated: 1, unanswered: 0 }, 0, 2]);
  // A request that the gate stopped shows what the page sends; the operation did not reach the backend.
  assert.deepEqual(r.scenarios.map((s) => [s.id, s.status, s.triggered]), [['CAP/list', 'failed', true], ['CAP/save', 'passed', false]]);
  assert.deepEqual(codes(c.file, { runId: 'feat/20261215-0100' }), []);
  // Without a run ID there is no receipt, as before.
  const bare = path.join(c.dir, 'bare');
  runCheck({ capture: [c.cap], rules: c.rulesFile, out: bare, log: () => {} });
  assert.deepEqual([JSON.parse(fs.readFileSync(path.join(bare, 'results.json'), 'utf8')).receipt, codes(path.join(bare, 'results.json'))], [undefined, ['no-receipt']]);
});

test('recheckCapture judges the file again from its capture: an edited verdict, a record the capture does not give, a dropped record and a changed input are named', () => {
  const edited = pinnedCheck(), e = edited.read();
  e.scenarios[0].status = 'passed';
  edited.save(e);
  assert.deepEqual(codes(edited.file), ['verdict-mismatch CAP/list']);
  assert.match(recheckCapture(edited.file).problems[0].detail, /the file says passed; the capture and the rules give failed/);
  const reach = pinnedCheck(), g = reach.read();
  g.scenarios[1].triggered = true;
  reach.save(g);
  assert.match(recheckCapture(reach.file).problems[0].detail, /the file says passed; the capture and the rules give passed, not reached/);
  const added = pinnedCheck(), a = added.read();
  a.scenarios.push({ ...a.scenarios[0], id: 'CAP/export', status: 'passed' });
  added.save(a);
  assert.deepEqual(codes(added.file), ['evidence-unpinned CAP/export', 'record-unknown CAP/export']);
  const dropped = pinnedCheck(), d = dropped.read();
  d.scenarios.shift();
  dropped.save(d);
  assert.deepEqual(codes(dropped.file), ['record-missing CAP/list']);
  // A capture changed after the check is another input: the file is not judged again against it.
  const moved = pinnedCheck();
  fs.appendFileSync(moved.cap, JSON.stringify(req('list', { page: 1 })) + '\n');
  assert.deepEqual(codes(moved.file), ['input-changed']);
  assert.deepEqual(codes(moved.file, { runId: 'feat/other' }), ['run-id-mismatch', 'input-changed']);
});

test('cli: check takes --run-id, and recheck exits 0 for a file that agrees with its capture and 1 otherwise', () => {
  const c = pinnedCheck();
  const cli = (...a) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...a], { encoding: 'utf8' });
  const out2 = path.join(c.dir, 'again');
  assert.equal(cli('check', '--capture', c.cap, '--rules', c.rulesFile, '--out', out2, '--run-id', 'feat/20261215-0100').status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out2, 'results.json'), 'utf8')).receipt.runId, 'feat/20261215-0100');
  const ok = cli('recheck', c.file, '--run-id', 'feat/20261215-0100');
  assert.deepEqual([ok.status, ok.stdout.trim()], [0, '0 problem(s)']);
  const r = c.read();
  r.scenarios[0].status = 'passed';
  c.save(r);
  const bad = cli('recheck', c.file);
  assert.deepEqual([bad.status, bad.stdout.includes('verdict-mismatch CAP/list:'), bad.stdout.trim().endsWith('1 problem(s)')], [1, true, true]);
  assert.deepEqual([cli('recheck').status, cli('recheck', c.file, '--other', 'x').status], [2, 2]);
});

test('a rule that accepts anything passes with a mark, and a rule that constrains anything carries none', () => {
  const rs = rules({ 'Item.list': { fields: { page: {}, x: { type: ['string', 'number', 'boolean', 'null', 'array', 'object'] }, size: { type: 'integer' } } } });
  const { v } = one('Item.list', [req('Item.list', { page: 'abc', x: 1, size: 10 })], rs);
  assert.equal(v.status, 'passed');
  assert.deepEqual(checkOf(v, 'page').flags, ['no-constraint']);
  assert.deepEqual(checkOf(v, 'x').flags, ['no-constraint']);
  assert.equal('flags' in checkOf(v, 'size'), false);
  // required alone is a constraint: an absent key fails it.
  assert.equal(acceptsAnything({ required: true }), false);
});

test('invariant: a rule that accepts anything never reports a mismatch, and any other rule has a value it rejects', async () => {
  const R = seeded(31);
  const values = [0, 1.5, -2, 'a', '12', '1.5', '', true, false, null, [], [1], {}, { a: 1 }];
  const ALL = ['string', 'integer', 'number', 'boolean', 'null', 'array', 'object', 'integer-string', 'number-string'];
  await holds(800, () => {
    const r = {
      ...(R.chance(0.7) && { type: ALL.filter(() => R.chance(0.6)) }), ...(R.chance(0.15) && { enum: [R.pick(values)] }),
      ...(R.chance(0.15) && { pattern: /^a/u, patternText: '^a' }), ...(R.chance(0.15) && { minimum: 0 }), ...(R.chance(0.15) && { maximum: 1 }),
    };
    if (r.type && !r.type.length) delete r.type;
    const sel = rules({ Op: { fields: { f: { ...(r.type && { type: r.type }), ...(r.enum && { enum: r.enum }), ...(r.pattern && { pattern: r.patternText }), ...(r.minimum !== undefined && { minimum: r.minimum }), ...(r.maximum !== undefined && { maximum: r.maximum }) } } } });
    const checked = sel.ops.get('Op').fields[0];
    const rejected = values.filter((x) => one('Op', [req('Op', { f: x })], sel).v.status === 'failed');
    if (acceptsAnything(checked)) return rejected.length > 0 && `rule ${J(r)} is marked as accepting anything, yet rejects ${J(rejected)}`;
    return rejected.length === 0
      && `rule ${J(r)} is not marked, yet rejects nothing in ${J(values)}`;
  });
});
