import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, normalizeCase, runCases } from './cli.mjs';
import { holds, seeded } from '../testing/random.mjs';
import { PATH_MAX, callAdapter, coverage, diff, fileName, judgeObserved, judgeReference, judgeValue, openRun } from './core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ifcheck-'));
// An adapter is any command; these run small inline Node programs.
// Calls that must finish get a bound a loaded machine's process start cannot reach; tests that need a timeout set their own.
const nodeAdapter = (code, timeoutMs = 120000) => ({ command: [process.execPath, '-e', code], cwd: process.cwd(), timeoutMs });
const echo = (out) => nodeAdapter(`process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(JSON.stringify(out))}))`);
const ok = (data) => ({ usable: true, outcome: 'ok', data });
const err = (code, message) => ({ usable: true, outcome: 'error', code, message });
const down = (category, reason) => ({ usable: false, category, reason });
const quiet = () => {};
// An in-process adapter: the same output contract without a process, so invariants can run hundreds of cases.
const inProc = (out) => ({ fn: async () => out });

test('diff reports value, missing, extra and length differences by path', () => {
  const r = diff({ a: 1, b: { c: [1, 2] }, gone: 1 }, { a: 2, b: { c: [1] }, added: 1 });
  assert.deepEqual(r.diffs, [
    { path: 'a', kind: 'value', expected: 1, actual: 2 },
    { path: 'added', kind: 'extra', actual: 1 },
    { path: 'b.c', kind: 'length', expected: 2, actual: 1 },
    { path: 'gone', kind: 'missing', expected: 1 },
  ]);
  assert.deepEqual(diff({ x: [{ y: 1 }] }, { x: [{ y: 1 }] }).diffs, []);
  assert.deepEqual(diff({ x: null }, { x: {} }).diffs, [{ path: 'x', kind: 'value', expected: null, actual: {} }]);
});

test('paths limits the comparison to the listed subtrees, including array element patterns', () => {
  const e = { items: [{ id: 1, t: 'a', n: 1 }], total: 5, other: 1 };
  const a = { items: [{ id: 1, t: 'b', n: 2 }], total: 5, other: 2 };
  assert.deepEqual(diff(e, a, { paths: ['items[].id', 'total'] }).diffs, []);
  assert.deepEqual(diff(e, a, { paths: ['items[].t'] }).diffs.map((d) => d.path), ['items[0].t']);
  assert.deepEqual(diff({ items: [1, 2] }, { items: [1] }, { paths: ['items[].id'] }).diffs.map((d) => d.kind), ['length']);
});

test('ignore drops the listed subtrees', () => {
  const r = diff({ items: [{ id: 1, at: 'x' }], at: 1 }, { items: [{ id: 1, at: 'y' }], at: 2 }, { ignore: ['items[].at', 'at'] });
  assert.deepEqual(r.diffs, []);
});

test('unordered matches array elements as a multiset under the other rules', () => {
  assert.deepEqual(diff({ l: [1, 2, 2] }, { l: [2, 1, 2] }, { unordered: ['l'] }).diffs, []);
  const r = diff({ l: [{ id: 1, at: 1 }, { id: 2 }] }, { l: [{ id: 3 }, { id: 1, at: 9 }] }, { unordered: ['l'], ignore: ['l[].at'] });
  assert.deepEqual(r.diffs, [
    { path: 'l[1]', kind: 'unmatched', expected: { id: 2 } },
    { path: 'l[0]', kind: 'unmatched', actual: { id: 3 } },
  ]);
  assert.equal(diff({ l: [1, 2] }, { l: [2, 1] }).diffs.length, 2);
});

test('commonKeysOnly compares shared keys and lists one-sided keys as patterns', () => {
  const r = diff({ l: [{ id: 1, old: 1 }, { id: 2, old: 2 }] }, { l: [{ id: 1, neu: 1 }, { id: 2, neu: 2 }] }, { commonKeysOnly: true });
  assert.deepEqual(r, { diffs: [], onlyInExpected: ['l[].old'], onlyInActual: ['l[].neu'] });
});

test('unordered with commonKeysOnly: element order does not change the verdict, and only final pairs list one-sided keys', () => {
  const rules = { unordered: ['l'], commonKeysOnly: true };
  // {x:1} fits both {} and {x:1}; {x:2} fits only {}. Every order has the full pairing {x:1}-{x:1}, {x:2}-{}.
  const e = { l: [{ x: 1 }, { x: 2 }] };
  for (const l of [[{}, { x: 1 }], [{ x: 1 }, {}]]) {
    assert.deepEqual(diff(e, { l }, rules), { diffs: [], onlyInExpected: ['l[].x'], onlyInActual: [] });
    assert.deepEqual(diff({ l }, e, rules), { diffs: [], onlyInExpected: [], onlyInActual: ['l[].x'] });
  }
  // Equal objects in another order pair with themselves, so no key is one-sided.
  assert.deepEqual(diff({ l: [{ x: 1, y: 1 }, { x: 2 }] }, { l: [{ x: 2 }, { x: 1, y: 1 }] }, rules), { diffs: [], onlyInExpected: [], onlyInActual: [] });
  // No full pairing exists: one element stays unmatched on each side, whatever the order.
  for (const l of [[{ x: 1 }, { x: 3 }], [{ x: 3 }, { x: 1 }]]) {
    assert.deepEqual(diff(e, { l }, rules).diffs.map((d) => [d.kind, d.expected ?? d.actual]), [['unmatched', { x: 2 }], ['unmatched', { x: 3 }]]);
  }
  // A longer chain: each expected element has to give up its first fit for the next one.
  const chain = diff({ l: [{ a: 1 }, { a: 1, b: 1 }, { a: 1, b: 1, c: 1 }] }, { l: [{ a: 1, b: 1, c: 1 }, { b: 1, c: 2 }, { c: 2 }] }, rules);
  assert.deepEqual(chain.diffs, []);
});

test('keys compares only the listed keys of the object at a path', () => {
  const e = { f: { a: 1, b: 2, x: 1, y: [1] }, l: [{ id: 1, n: 'p', at: 1 }], top: 1 };
  const a = { f: { a: 1, b: 3 }, l: [{ id: 1, n: 'p', by: 2 }], top: 2 };
  const r = diff(e, a, { keys: { f: ['a', 'b', 'c'], 'l[]': ['id', 'n'] } });
  assert.deepEqual(r.diffs, [{ path: 'f.b', kind: 'value', expected: 2, actual: 3 }, { path: 'top', kind: 'value', expected: 1, actual: 2 }]);
  assert.deepEqual(diff({ f: { a: 1 } }, { f: { z: 1 } }, { keys: { f: ['a'] } }).diffs, [{ path: 'f.a', kind: 'missing', expected: 1 }]);
  assert.deepEqual(diff({ f: { a: 1 } }, { f: {} }, { keys: { f: ['a'] }, commonKeysOnly: true }), { diffs: [], onlyInExpected: ['f.a'], onlyInActual: [] });
  assert.deepEqual(diff({ f: { a: 1, b: 1 } }, { f: { a: 1, b: 2 } }, { keys: { f: ['a', 'b'] }, ignore: ['f.b'] }).diffs, []);
  assert.deepEqual(diff({ a: 1, b: 1 }, { a: 1, b: 2 }, { keys: { '': ['a'] } }).diffs, []);
});

test('unknown compare rules are rejected', () => {
  assert.throws(() => diff(1, 1, { only: ['x'] }), /unknown compare rule/);
  assert.throws(() => diff(1, 1, { keys: { f: 'a' } }), /must be an array/);
});

test('reference: equal results pass; differing payloads or errors fail', () => {
  assert.equal(judgeReference(ok({ a: 1 }), ok({ a: 1 })).status, 'passed');
  assert.equal(judgeReference(ok({ a: 1 }), ok({ a: 2 })).status, 'failed');
  const v = judgeReference(err('X', 'm'), err('Y', 'm'));
  assert.equal(v.status, 'failed');
  assert.deepEqual(v.diffs, [{ path: 'code', kind: 'value', expected: 'Y', actual: 'X' }]);
  assert.equal(judgeReference(ok({}), err('X', 'm')).diffs[0].path, 'outcome');
  assert.equal(judgeReference(err('X', 'm1'), err('X', 'm2')).status, 'failed');
});

test('reference: the same business error passes with a flag unless the contract expects it', () => {
  const flagged = judgeReference(err('X', 'm'), err('X', 'm'));
  assert.equal(flagged.status, 'passed');
  assert.deepEqual(flagged.flags, ['both-failed']);
  const expected = judgeReference(err('X', 'm'), err('X', 'm'), { expectedErrors: ['X'] });
  assert.equal(expected.status, 'passed');
  assert.deepEqual(expected.flags, []);
});

test('reference: an unobserved side blocks, and two failed probes never agree', () => {
  const one = judgeReference(ok({}), down('environment', 'offline'));
  assert.deepEqual([one.status, one.category], ['blocked', 'environment']);
  const both = judgeReference(down('environment', 'a'), down('environment', 'b'));
  assert.equal(both.status, 'blocked');
  assert.match(both.reason, /agreement is not established/);
  assert.equal(judgeReference(down('tooling', 'crash'), down('environment', 'x')).category, 'tooling');
});

test('specified: needs a basis; compares outcome, code and optional message', () => {
  assert.throws(() => judgeValue(ok({}), { value: { outcome: 'ok', data: {} } }), /basis/);
  const basis = 'contract v1';
  assert.equal(judgeValue(ok({ a: 1 }), { basis, value: { outcome: 'ok', data: { a: 1 } } }).status, 'passed');
  assert.equal(judgeValue(err('X', 'any'), { basis, value: { outcome: 'error', code: 'X' } }).status, 'passed');
  assert.equal(judgeValue(err('X', 'any'), { basis, value: { outcome: 'error', code: 'X', message: 'other' } }).status, 'failed');
  assert.equal(judgeValue(ok({}), { basis, value: { outcome: 'error', code: 'X' } }).status, 'failed');
  assert.equal(judgeValue(down('environment', 'x'), { basis, value: { outcome: 'ok', data: 1 } }).status, 'blocked');
});

test('observed: no baseline is unverified and writes nothing unless asked; then it pins', () => {
  const dir = tmp();
  const file = path.join(dir, 'b', 'x.json');
  const owner = { baselineFile: file, scenario: 'S', check: 'c' };
  const obs = { ...ok({ a: 1 }), request: { adapter: 'a', operation: 'op', input: {} } };
  assert.throws(() => judgeObserved(obs, { baselineFile: file }), /needs the scenario id and check name/);
  assert.equal(judgeObserved(obs, owner).status, 'unverified');
  assert.equal(fs.existsSync(file), false);
  assert.equal(judgeObserved(obs, { ...owner, update: true }).status, 'unverified');
  assert.deepEqual([JSON.parse(fs.readFileSync(file, 'utf8')).scenario, JSON.parse(fs.readFileSync(file, 'utf8')).check], ['S', 'c']);
  assert.equal(judgeObserved(obs, owner).status, 'passed');
  const changed = judgeObserved({ ...obs, data: { a: 2 } }, owner);
  assert.equal(changed.status, 'failed');
  assert.match(changed.reason, /correctness is open/);
  assert.equal(judgeObserved({ ...obs, request: { ...obs.request, input: { k: 1 } } }, owner).status, 'unverified');
});

test('observed: a baseline another scenario or check owns is neither compared nor overwritten', () => {
  const dir = tmp(), file = path.join(dir, 'x.json');
  const obs = { ...ok({ a: 1 }), request: { adapter: 'a', operation: 'op', input: {} } };
  judgeObserved(obs, { baselineFile: file, scenario: 'S', check: 'c', update: true });
  const before = fs.readFileSync(file, 'utf8');
  for (const [scenario, check] of [['T', 'c'], ['S', 'd']]) {
    const v = judgeObserved(obs, { baselineFile: file, scenario, check, update: true });
    assert.deepEqual([v.status, v.category], ['blocked', 'tooling']);
    assert.match(v.reason, /belongs to scenario "S" check "c"/);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('adapter: valid output is usable; unavailable is an environment block', async () => {
  const r = await callAdapter(echo({ outcome: 'ok', data: { a: 1 }, raw: 'body' }), { caseId: 'c', operation: 'o', input: {} });
  assert.deepEqual([r.usable, r.outcome, r.data], [true, 'ok', { a: 1 }]);
  assert.equal(r.stdout.raw, 'body');
  const u = await callAdapter(echo({ outcome: 'unavailable', reason: 'refused' }), {});
  assert.deepEqual([u.usable, u.category, u.reason], [false, 'environment', 'refused']);
});

test('adapter: crash, timeout, non-JSON and malformed output are tooling blocks', async () => {
  const req = { caseId: 'c', operation: 'o', input: {} };
  // Calls that must finish get a bound a loaded machine's process start cannot reach; only `slow` must time out.
  const roomy = 120000;
  const crash = await callAdapter(nodeAdapter('process.exit(3)', roomy), req);
  assert.deepEqual([crash.usable, crash.category], [false, 'tooling']);
  assert.match(crash.reason, /exited with 3/);
  const slow = await callAdapter(nodeAdapter('setTimeout(()=>{}, 600000)', 300), req);
  assert.match(slow.reason, /timed out/);
  const text = await callAdapter(nodeAdapter('process.stdout.write("hello")', roomy), req);
  assert.match(text.reason, /not one JSON/);
  assert.equal(text.stdout, 'hello');
  const shape = await callAdapter({ ...echo({ outcome: 'ok', data: 1 }), timeoutMs: roomy }, req);
  assert.match(shape.reason, /missing "raw"/);
  const missing = await callAdapter({ command: ['no-such-command-xyz'], cwd: process.cwd(), timeoutMs: roomy }, req);
  assert.equal(missing.category, 'tooling');
});

test('run: statuses, write gate, grep, evidence and results file', async () => {
  const out = tmp();
  const adapters = {
    good: echo({ outcome: 'ok', data: { v: 1 }, raw: { body: 'v=1' } }),
    bad: nodeAdapter('process.exit(1)'),
  };
  const run = openRun({ outDir: out, adapters, grep: /^S/, log: quiet, target: 't' });
  const basis = 'spec r1';
  const passed = await run.scenario({ id: 'S1', title: 'pass', kind: 'read', covers: ['OP1'] }, async (s) => {
    s.check('v', await s.call('good', 'op', {}), { type: 'specified', basis, value: { outcome: 'ok', data: { v: 1 } } });
  });
  assert.equal(passed.status, 'passed');
  const failedThenBlocked = await run.scenario({ id: 'S2', title: 'fail wins', kind: 'read', covers: ['OP2'] }, async (s) => {
    s.check('v', await s.call('good', 'op', {}), { type: 'specified', basis, value: { outcome: 'ok', data: { v: 2 } } });
    await s.call('bad', 'op', {});
  });
  assert.equal(failedThenBlocked.status, 'failed');
  assert.match(failedThenBlocked.remarks[0], /later step blocked/);
  const blocked = await run.scenario({ id: 'S3', title: 'crash', kind: 'read' }, async (s) => { await s.call('bad', 'op', {}); });
  assert.deepEqual([blocked.status, blocked.category, blocked.triggered], ['blocked', 'tooling', false]);
  const skipped = await run.scenario({ id: 'S4', title: 'write', kind: 'write', covers: ['OP3'] }, async () => { throw new Error('must not run'); });
  assert.equal(skipped.status, 'skipped');
  const threw = await run.scenario({ id: 'S5', title: 'script bug', kind: 'read' }, async () => { throw new Error('boom'); });
  assert.deepEqual([threw.status, threw.category], ['blocked', 'tooling']);
  const empty = await run.scenario({ id: 'S6', title: 'no check', kind: 'read' }, async (s) => { await s.call('good', 'op', {}); });
  assert.equal(empty.status, 'unverified');
  assert.equal(await run.scenario({ id: 'X1', title: 'not selected', kind: 'read', covers: ['OP4'] }, async () => {}), null);
  const both = await run.scenario({ id: 'S7', title: 'compare', kind: 'read' }, async (s) => {
    await s.compare('eq', { adapter: 'good', operation: 'op', input: {} }, { adapter: 'good', operation: 'op', input: {} });
  });
  assert.equal(both.status, 'passed');
  assert.deepEqual(both.expectationSources, ['derived']);

  const { results, exitCode } = run.finish();
  assert.equal(exitCode, 1);
  assert.deepEqual([results.counts.passed, results.counts.failed, results.counts.blocked, results.counts.skipped, results.counts.unverified], [2, 1, 2, 1, 1]);
  assert.equal(results.format, 'scenario-results/1');
  assert.match(results.coverage.basis, /scenarios-only/);
  assert.deepEqual(results.coverage.operation, { tested: 2, total: 4, untested: ['OP3', 'OP4'] });
  const ev = JSON.parse(fs.readFileSync(path.join(out, passed.evidence), 'utf8'));
  assert.deepEqual(ev.calls[0].stdout.raw, { body: 'v=1' });
  assert.ok(fs.existsSync(path.join(out, 'results.json')));
});

test('run: ids and check names that fold to one safe name keep files of their own; a repeated id is refused', async () => {
  const dir = tmp(), baselineDir = path.join(dir, 'baseline');
  const adapters = { one: echo({ outcome: 'ok', data: { v: 1 }, raw: {} }), two: echo({ outcome: 'ok', data: { v: 2 }, raw: {} }) };
  const run = openRun({ outDir: path.join(dir, 'out'), adapters, baselineDir, updateBaseline: true, log: quiet });
  const recs = [];
  for (const id of ['read.one/2', 'read.one_2', 'READ.one/2']) {
    recs.push(await run.scenario({ id, title: id, kind: 'read' }, async (s) => { s.check('result', await s.call('one', 'op', {}), { type: 'observed' }); }));
  }
  assert.equal(new Set(recs.map((r) => r.evidence.toLowerCase())).size, 3);
  for (const r of recs) assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'out', r.evidence), 'utf8')).id, r.id);
  await assert.rejects(run.scenario({ id: 'read.one_2', title: 'again', kind: 'read' }, async () => {}), /duplicate scenario id read\.one_2/);

  const points = await run.scenario({ id: 'SC-1', title: 'two points', kind: 'read' }, async (s) => {
    s.check('point/a', await s.call('one', 'op', {}), { type: 'observed' });
    s.check('point_a', await s.call('two', 'op', {}), { type: 'observed' });
    s.check('Point/a', await s.call('two', 'op', {}), { type: 'observed' });
  });
  assert.deepEqual(points.checks.map((c) => c.status), ['unverified', 'unverified', 'unverified']);
  const held = (check) => JSON.parse(fs.readFileSync(path.join(baselineDir, fileName('SC-1'), fileName(check) + '.json'), 'utf8'));
  assert.deepEqual(['point/a', 'point_a', 'Point/a'].map((c) => [held(c).check, held(c).result.data.v]), [['point/a', 1], ['point_a', 2], ['Point/a', 2]]);
});

test('run: an all-passed nonempty selection exits 0; an empty selection does not', async () => {
  const run = openRun({ outDir: tmp(), adapters: {}, log: quiet });
  assert.equal(run.finish().exitCode, 1);
  const run2 = openRun({ outDir: tmp(), adapters: { good: echo({ outcome: 'ok', data: 1, raw: '' }) }, log: quiet });
  await run2.scenario({ id: 'A', title: 'a', kind: 'read' }, async (s) => {
    s.check('v', await s.call('good', 'op', {}), { type: 'derived', basis: 'invariant', value: { outcome: 'ok', data: 1 } });
  });
  assert.equal(run2.finish().exitCode, 0);
});

test('run: a comparison calls both sides concurrently and keeps the verdict rules', async () => {
  const out = tmp();
  const slow = (ms, outcome) => nodeAdapter(`setTimeout(()=>process.stdout.write(${JSON.stringify(JSON.stringify(outcome))}), ${ms})`);
  const adapters = {
    t: slow(1500, { outcome: 'ok', data: 1, raw: 't' }),
    r: slow(1500, { outcome: 'ok', data: 1, raw: 'r' }),
    hang: nodeAdapter('setTimeout(()=>{}, 8000)', 2500),
  };
  const run = openRun({ outDir: out, adapters, log: quiet });
  const both = await run.scenario({ id: 'P1', title: 'parallel', kind: 'read' }, async (s) => {
    await s.compare('eq', { adapter: 't', operation: 'op', input: {} }, { adapter: 'r', operation: 'op', input: {} });
  });
  assert.equal(both.status, 'passed');
  const ev = JSON.parse(fs.readFileSync(path.join(out, both.evidence), 'utf8'));
  assert.deepEqual(ev.calls.map((c) => c.adapter), ['t', 'r']);
  assert.ok(both.durationMs < ev.calls[0].durationMs + ev.calls[1].durationMs, `${both.durationMs} ms is not below the sum of both calls`);
  const timedOut = await run.scenario({ id: 'P2', title: 'reference times out', kind: 'read' }, async (s) => {
    await s.compare('eq', { adapter: 't', operation: 'op', input: {} }, { adapter: 'hang', operation: 'op', input: {} });
  });
  assert.deepEqual([timedOut.status, timedOut.category, timedOut.triggered], ['blocked', 'tooling', true]);
  assert.match(timedOut.reason, /^reference: adapter timed out/);
  const noAdapter = await run.scenario({ id: 'P3', title: 'unknown reference', kind: 'read' }, async (s) => {
    await s.compare('eq', { adapter: 't', operation: 'op', input: {} }, { adapter: 'none', operation: 'op', input: {} });
  });
  assert.deepEqual([noAdapter.status, noAdapter.category], ['blocked', 'plan']);
});

test('run: remarks given up front reach the record, from the library and from a case table', async () => {
  const run = openRun({ outDir: tmp(), adapters: { good: echo({ outcome: 'ok', data: 1, raw: '' }) }, log: quiet });
  const r = await run.scenario({ id: 'R1', title: 'r', kind: 'write', remarks: ['basis: doc r2'] }, async () => {});
  assert.deepEqual([r.status, r.remarks], ['skipped', ['basis: doc r2']]);
  await assert.rejects(run.scenario({ id: 'R2', title: 'r', kind: 'read', remarks: 'text' }, async () => {}), /remarks must be an array/);

  const dir = tmp();
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('adapters.json', { good: echo({ outcome: 'ok', data: 1, raw: '' }) });
  const kase = { id: 'C1', title: 'c', kind: 'read', target: { adapter: 'good', operation: 'op', input: {} },
    expect: { type: 'specified', basis: 'doc r1', value: { outcome: 'ok', data: 1 } }, remarks: ['pending: owner decides'] };
  write('cases.json', { cases: [kase] });
  write('bad.json', { cases: [{ ...kase, remarks: [1] }] });
  assert.throws(() => loadCases(path.join(dir, 'bad.json')), /remarks must be an array/);
  const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', 'out'], { cwd: dir, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'results.json'), 'utf8'));
  assert.deepEqual(results.scenarios[0].remarks, ['pending: owner decides']);
});

test('coverage: totals come from the inventory, per kind and per layer', () => {
  const inventory = { items: [
    { id: 'OP1', kind: 'operation', name: 'one' }, { id: 'OP2', kind: 'operation', name: 'two' },
    { id: 'OP3', kind: 'operation', name: 'three' }, { id: 'C1', kind: 'control', name: 'button', triggers: ['OP1'] },
  ] };
  const scenarios = [
    { layer: 'interface', covers: ['OP1'], triggered: true },
    { layer: 'interface', covers: ['OP2'], triggered: false },
    { layer: 'page', covers: ['C1', 'OP1', 'OPX'], triggered: true },
  ];
  const c = coverage(scenarios, inventory);
  assert.equal(c.basis, 'inventory');
  assert.deepEqual(c.operation, { tested: 1, total: 3, untested: ['OP2', 'OP3'] });
  assert.deepEqual(c.control, { tested: 1, total: 1, untested: [] });
  assert.deepEqual(c.byLayer.interface.control, { tested: 0, total: 1, untested: ['C1'] });
  assert.deepEqual(c.uncovered, ['OP3']);
  assert.deepEqual(c.unknownCovers, ['OPX']);
  assert.deepEqual(c.operationsWithoutControl, ['OP2', 'OP3']);
});

// Run tests below must finish: give their adapters a bound a loaded machine's process start cannot reach.
const roomy = (out) => ({ ...echo(out), timeoutMs: 120000 });

test('hidden: a key ignore skips counts when one side lacks it or the values differ, not when equal', () => {
  const e = { l: [{ id: 1, sync: null, at: 1, same: 'x' }, { id: 2, sync: null, at: 1, same: 'x' }] };
  const a = { l: [{ id: 1, at: 2, same: 'x' }, { id: 2, at: 1, same: 'x' }] };
  const r = diff(e, a, { ignore: ['l[].sync', 'l[].at', 'l[].same'] });
  assert.deepEqual(r.diffs, []);
  assert.deepEqual(r.hidden, [{ rule: 'ignore', path: 'l[].at', count: 1 }, { rule: 'ignore', path: 'l[].sync', count: 2 }]);
  assert.equal('hidden' in diff({ a: { b: [1] } }, { a: { b: [1] } }, { ignore: ['a'] }), false);
  // Counted once at the skipped key, however deep the difference below it.
  assert.deepEqual(diff({ a: { b: { c: 1, d: 1 } } }, { a: { b: { c: 2, d: 2 } } }, { ignore: ['a'] }).hidden, [{ rule: 'ignore', path: 'a', count: 1 }]);
});

test('hidden: a key outside paths that differs counts under paths with its own pattern', () => {
  const r = diff({ items: [{ id: 1, t: 'a' }], total: 5, meta: { v: 1 } }, { items: [{ id: 1, t: 'b' }], total: 5, meta: { v: 1 } }, { paths: ['items[].id', 'total'] });
  assert.deepEqual(r.diffs, []);
  assert.deepEqual(r.hidden, [{ rule: 'paths', path: 'items[].t', count: 1 }]);
  assert.deepEqual(diff({ x: 1, y: 1 }, { x: 1, y: 2 }, { paths: ['x'], ignore: ['y'] }).hidden, [{ rule: 'ignore', path: 'y', count: 1 }]);
});

test('hidden: keys, commonKeysOnly and unordered add nothing; ignore inside matched unordered elements counts once', () => {
  assert.equal('hidden' in diff({ f: { a: 1, x: 1 } }, { f: { a: 1, x: 2 } }, { keys: { f: ['a'] } }), false);
  assert.equal('hidden' in diff({ l: [{ id: 1, old: 1 }] }, { l: [{ id: 1, neu: 1 }] }, { commonKeysOnly: true }), false);
  assert.equal('hidden' in diff({ l: [1, 2] }, { l: [2, 1] }, { unordered: ['l'] }), false);
  const r = diff({ l: [{ id: 1, at: 1 }, { id: 2, at: 1 }] }, { l: [{ id: 2, at: 1 }, { id: 1, at: 9 }] }, { unordered: ['l'], ignore: ['l[].at'] });
  assert.deepEqual([r.diffs, r.hidden], [[], [{ rule: 'ignore', path: 'l[].at', count: 1 }]]);
});

test('hidden: a reference comparison keeps its verdict and carries hidden on the check', () => {
  const v = judgeReference(ok({ a: 1, s: null }), ok({ a: 1 }), { compare: { ignore: ['s'] } });
  assert.equal(v.status, 'passed');
  assert.deepEqual(v.hidden, [{ rule: 'ignore', path: 's', count: 1 }]);
  assert.equal(judgeReference(ok({ a: 2, s: null }), ok({ a: 1 }), { compare: { ignore: ['s'] } }).status, 'failed');
});

test('run: hidden differences reach the check, the scenario flags, run.hidden and the summary lines', async () => {
  const out = tmp(), lines = [];
  const adapters = {
    t: roomy({ outcome: 'ok', data: { l: [{ id: 1, s: null }, { id: 2, s: null }] }, raw: '' }),
    r: roomy({ outcome: 'ok', data: { l: [{ id: 1 }, { id: 2 }] }, raw: '' }),
  };
  const run = openRun({ outDir: out, adapters, log: (l) => lines.push(l) });
  const side = (adapter) => ({ adapter, operation: 'op', input: {} });
  for (const id of ['H1', 'H2']) {
    await run.scenario({ id, title: id, kind: 'read' }, async (s) => { await s.compare('eq', side('t'), side('r'), { compare: { ignore: ['l[].s'] } }); });
  }
  const plain = await run.scenario({ id: 'H3', title: 'H3', kind: 'read' }, async (s) => { await s.compare('eq', side('r'), side('r')); });
  const { results, exitCode } = run.finish();
  assert.equal(exitCode, 0);
  const [h1] = results.scenarios;
  assert.deepEqual([h1.status, h1.flags, h1.checks[0].hidden], ['passed', ['hidden-differences'], [{ rule: 'ignore', path: 'l[].s', count: 2 }]]);
  assert.deepEqual([plain.flags, 'hidden' in plain.checks[0]], [[], false]);
  assert.deepEqual(results.run.hidden, [{ rule: 'ignore', path: 'l[].s', count: 4, scenarios: 2 }]);
  assert.equal(lines.at(-1), 'hidden by compare rules: ignore l[].s -- 4 difference(s) in 2 scenario(s)');
  assert.match(lines[0], /^PASSED +H1 +H1 \[hidden-differences\]$/);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepEqual(saved.run.hidden, results.run.hidden);
  assert.deepEqual(saved.scenarios[0].checks[0].hidden, [{ rule: 'ignore', path: 'l[].s', count: 2 }]);
});

test('run: without hidden differences the output, the run header and the records stay as before', async () => {
  const lines = [];
  const run = openRun({ outDir: tmp(), adapters: { r: roomy({ outcome: 'ok', data: { a: 1 }, raw: '' }) }, log: (l) => lines.push(l) });
  await run.scenario({ id: 'N1', title: 'n', kind: 'read' }, async (s) => {
    await s.compare('eq', { adapter: 'r', operation: 'op', input: {} }, { adapter: 'r', operation: 'op', input: {} }, { compare: { ignore: ['a'] } });
  });
  const { results } = run.finish();
  assert.equal('hidden' in results.run, false);
  assert.deepEqual(results.scenarios[0].flags, []);
  assert.deepEqual(Object.keys(results.scenarios[0].checks[0]), ['name', 'status', 'source', 'basis', 'diffs', 'onlyInExpected', 'onlyInActual']);
  assert.deepEqual(lines, ['PASSED     N1  n', 'selected 1: passed 1, failed 0, blocked 0, unverified 0, skipped 0', 'coverage (scenarios-only: total counts only the IDs the scenarios declare, not the full scope): no items']);
});

test('cli: a case table run prints the hidden line', () => {
  const dir = tmp();
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('adapters.json', { t: roomy({ outcome: 'ok', data: { a: 1, s: null }, raw: '' }), r: roomy({ outcome: 'ok', data: { a: 1 }, raw: '' }) });
  write('cases.json', { cases: [{ id: 'C1', title: 'c', kind: 'read', target: { adapter: 't', operation: 'op', input: {} },
    expect: { type: 'reference', adapter: 'r' }, compare: { ignore: ['s'] } }] });
  const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', 'out'], { cwd: dir, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^hidden by compare rules: ignore s -- 1 difference\(s\) in 1 scenario\(s\)$/m);
});

// ---------- invariants: what the comparison rules and a run promise for every input, on seeded random inputs ----------

const J = JSON.stringify;
const randomLists = (R) => {
  const element = () => Object.fromEntries(['x', 'y', 'z'].filter(() => R.chance(0.6)).map((k) => [k, R.int(2) + 1]));
  const list = () => Array.from({ length: R.int(4) }, element);
  const rules = () => ({ ...(R.chance(0.85) && { unordered: ['l'] }), ...(R.chance(0.5) && { commonKeysOnly: true }), ...(R.chance(0.3) && { ignore: ['l[].z'] }), ...(R.chance(0.2) && { keys: { 'l[]': ['x', 'y'] } }) });
  return { list, rules };
};
const kinds = (r) => J(r.diffs.map((d) => `${d.kind}/${'expected' in d ? 'expected' : 'actual'}`).sort());

test('invariant: reordering an unordered array keeps the number and kind of differences', async () => {
  const R = seeded(1), { list, rules } = randomLists(R);
  await holds(3000, () => {
    const e = list(), a = list(), r = { ...rules(), unordered: ['l'] };
    const one = kinds(diff({ l: e }, { l: a }, r)), two = kinds(diff({ l: R.shuffle(e) }, { l: R.shuffle(a) }, r));
    return one !== two && `e=${J(e)} a=${J(a)} rules=${J(r)}: ${one}, reordered ${two}`;
  });
});

test('invariant: a list compared with itself in another order has no difference, one-sided key or hidden difference', async () => {
  const R = seeded(2), { list, rules } = randomLists(R);
  await holds(3000, () => {
    const e = list(), r = { ...rules(), unordered: ['l'] };
    const d = diff({ l: e }, { l: R.shuffle(e) }, r);
    return J(d) !== J({ diffs: [], onlyInExpected: [], onlyInActual: [] }) && `e=${J(e)} rules=${J(r)}: ${J(d)}`;
  });
});

test('invariant: swapping expected and actual keeps the number of differences', async () => {
  const R = seeded(3), { list, rules } = randomLists(R);
  await holds(3000, () => {
    const e = list(), a = list(), r = rules();
    const one = diff({ l: e }, { l: a }, r).diffs.length, two = diff({ l: a }, { l: e }, r).diffs.length;
    return one !== two && `e=${J(e)} a=${J(a)} rules=${J(r)}: ${one} differences, swapped ${two}`;
  });
});

test('invariant: adding an ignore rule never adds a difference', async () => {
  const R = seeded(4), { list, rules } = randomLists(R);
  await holds(3000, () => {
    const e = list(), a = list(), { ignore, ...r } = rules();
    const base = diff({ l: e }, { l: a }, r).diffs.length, more = diff({ l: e }, { l: a }, { ...r, ignore: ['l[].z'] }).diffs.length;
    return more > base && `e=${J(e)} a=${J(a)} rules=${J(r)}: ${base} differences, ${more} with ignore l[].z`;
  });
});

test('invariant: every scenario id a run accepts keeps its own evidence file', async () => {
  const R = seeded(5);
  const name = () => Array.from({ length: 1 + R.int(4) }, () => R.pick(['a', 'A', 'b', '/', '_', '.', '-', ' ', ':'])).join('');
  await holds(25, async () => {
    const dir = tmp(), run = openRun({ outDir: dir, adapters: {}, log: quiet });
    const ids = [...new Set(Array.from({ length: 6 }, () => `S-${name()}`))], kept = [];
    for (const id of ids) { try { kept.push(await run.scenario({ id, title: id, kind: 'read' }, async () => {})); } catch { /* refused: it would share a file */ } }
    const held = (s) => JSON.parse(fs.readFileSync(path.join(dir, s.evidence), 'utf8')).id;
    const bad = kept.find((s) => held(s) !== s.id);
    return bad && `ids ${J(ids)}: ${J(bad.id)} points at ${bad.evidence}, which holds ${J(held(bad))}`;
  });
});

const hiddenSum = (r) => (r.hidden ?? []).reduce((n, h) => n + h.count, 0);

test('unordered: the pairing keeps identical elements together, so a near element cannot take an exact partner', () => {
  const A = { id: 1, stamp: 1 }, B = { id: 1, stamp: 2 }, C = { id: 1, stamp: 3 };
  const rules = { unordered: ['l'], ignore: ['l[].stamp'] };
  for (const ref of [[A, B], [B, A]]) {
    const r = diff({ l: ref }, { l: [A, C] }, rules);
    assert.deepEqual([r.diffs, hiddenSum(r)], [[], 1], `reference ${J(ref)}`);
  }
  // Pairs come first: two pairs with hidden differences beat one exact pair that leaves an element alone.
  const X = { id: 1, t: 1 }, Y = { id: 1, q: 1 }, X2 = { id: 1, t: 2, q: 2 };
  const twoNear = diff({ l: [X, Y] }, { l: [X2, X] }, { unordered: ['l'], commonKeysOnly: true, ignore: ['l[].t'] });
  assert.deepEqual(twoNear.diffs, []);
  // Among pairings with as many pairs and as many exact pairs, the one with fewer hidden differences wins.
  const fewer = diff({ l: [{ id: 1, x: 1, y: 1 }, { id: 1, x: 2, y: 1 }] }, { l: [{ id: 1, x: 2, y: 2 }, { id: 1, x: 1, y: 9 }] },
    { unordered: ['l'], ignore: ['l[].x', 'l[].y'] });
  assert.equal(hiddenSum(fewer), 2);
});

test('invariant: reordering an unordered array keeps the verdict and the number of hidden differences', async () => {
  const R = seeded(6), { list, rules } = randomLists(R);
  await holds(3000, () => {
    const e = list(), a = list(), r = { ...rules(), unordered: ['l'], ignore: R.pick([['l[].z'], ['l[].z', 'l[].y'], ['l[].x']]) };
    const one = diff({ l: e }, { l: a }, r), two = diff({ l: R.shuffle(e) }, { l: R.shuffle(a) }, r);
    const show = (d) => `${kinds(d)} hidden ${hiddenSum(d)}`;
    return show(one) !== show(two) && `e=${J(e)} a=${J(a)} rules=${J(r)}: ${show(one)}, reordered ${show(two)}`;
  });
});

// ---------- invariants: names and the case table ----------

// Names that `safeName` folds together: the same letters with characters it replaces, and other letter case.
const foldedPair = (R) => {
  const stem = Array.from({ length: 1 + R.int(4) }, () => R.pick(['a', 'b', '1', '.', '-'])).join('');
  const sep = () => R.pick(['_', '/', ' ', ':', '#', '中']);
  const one = `S${sep()}${stem}`;
  let two = `S${sep()}${stem}`;
  if (two === one) two = one.toUpperCase() === one ? `s${one.slice(1)}` : one.toUpperCase();
  return [one, two];
};

test('invariant: two ids or check names that fold to one safe name, run apart, never read each other\'s baseline', async () => {
  const R = seeded(7);
  const adapters = { one: inProc({ outcome: 'ok', data: { v: 1 }, raw: {} }), two: inProc({ outcome: 'ok', data: { v: 2 }, raw: {} }) };
  await holds(300, async () => {
    const [x, y] = foldedPair(R), dir = tmp(), baselineDir = path.join(dir, 'baselines');
    const byId = R.chance(0.5);
    const runOnce = async (n, name, adapter, update) => {
      const run = openRun({ outDir: path.join(dir, `out${n}`), adapters, baselineDir, updateBaseline: update, log: quiet });
      const id = byId ? name : 'SC-1', check = byId ? 'result' : name;
      return run.scenario({ id, title: id, kind: 'read' }, async (s) => { s.check(check, await s.call(adapter, 'op', {}), { type: 'observed' }); });
    };
    await runOnce(1, x, 'one', true);
    const second = await runOnce(2, y, R.pick(['one', 'two']), false);
    if (second.status !== 'unverified' || !/no baseline/.test(second.reason)) return `${J(x)} then ${J(y)} (${byId ? 'ids' : 'checks'}): second run ${second.status} -- ${second.reason}`;
    const again = await runOnce(3, x, 'one', false);
    return again.status !== 'passed' && `${J(x)} rerun after ${J(y)}: ${again.status} -- ${again.reason}`;
  });
});

test('invariant: a case table with any static error calls no adapter and writes nothing', async () => {
  const R = seeded(8);
  await holds(40, () => {
    const dir = tmp(), calls = path.join(dir, 'calls.log');
    const counting = nodeAdapter(`require('fs').appendFileSync(${J(calls)}, 'x');process.stdout.write(${J(J({ outcome: 'ok', data: 1, raw: '' }))})`);
    fs.writeFileSync(path.join(dir, 'adapters.json'), J({ a: counting }));
    fs.writeFileSync(path.join(dir, 'inv.json'), J({ format: 'scope-inventory/1', items: [{ id: 'OP1', name: 'op', kind: 'operation' }] }));
    const good = (id, kind = 'read') => ({ id, title: id, kind, target: { adapter: 'a', operation: 'op', input: {} }, expect: { type: 'specified', basis: 'doc', value: { outcome: 'ok', data: 1 } } });
    const breakers = [
      (c) => ({ ...c, id: 'C-0' }), (c) => ({ ...c, kind: 'delete' }), (c) => ({ ...c, target: { adapter: 'nope', operation: 'op' } }),
      (c) => ({ ...c, expect: { type: 'reference', adapter: 'missing' } }), (c) => ({ ...c, compare: { sorted: true } }),
      (c) => ({ ...c, remarks: 'x' }), (c) => ({ ...c, covers: ['OP9'] }), (c) => ({ ...c, expect: { type: 'specified', basis: 'doc', file: 'none.json' } }),
      (c) => ({ ...c, title: '' }), (c) => ({ ...c, expect: { type: 'guess' } }),
      (c) => ({ ...c, expect: { ...c.expect, value: null } }), (c) => ({ ...c, expect: { ...c.expect, value: { outcome: 'ok' } } }),
      (c) => ({ ...c, expect: { type: 'specified', basis: 'doc', file: '' } }), (c) => ({ ...c, expect: { type: 'specified', basis: 'doc', file: 'bad.json' } }),
      (c) => ({ ...c, compare: { ignore: 'x' } }), (c) => ({ ...c, target: { ...c.target, operation: 5 } }),
    ];
    const cases = Array.from({ length: 2 + R.int(4) }, (_, i) => good(`C-${i}`, R.pick(['read', 'write'])));
    const broken = new Set(Array.from({ length: 1 + R.int(2) }, () => 1 + R.int(cases.length - 1)));
    for (const i of broken) cases[i] = R.pick(breakers)(cases[i]);
    fs.writeFileSync(path.join(dir, 'cases.json'), J({ cases }));
    fs.writeFileSync(path.join(dir, 'bad.json'), J({ outcome: 'maybe' }));
    const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--inventory', 'inv.json', '--out', 'out', '--allow-writes'], { cwd: dir, encoding: 'utf8' });
    if (cli.status !== 2) return `cases ${J(cases)}: exit ${cli.status}, stderr ${cli.stderr}`;
    if (fs.existsSync(calls)) return `cases ${J(cases)}: ${fs.readFileSync(calls, 'utf8').length} adapter call(s) before the error`;
    if (fs.existsSync(path.join(dir, 'out'))) return `cases ${J(cases)}: the output directory was written`;
    const listed = cli.stderr.split('\n').filter((l) => /^ {2}case /.test(l)).length;
    return listed < broken.size && `cases ${J(cases)}: ${broken.size} broken case(s), ${listed} reported\n${cli.stderr}`;
  });
});

test('cli: the review\'s write run with read.one/2 and read.one_2 runs both, each with its own evidence', () => {
  const dir = tmp();
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), J(value));
  write('adapters.json', { a: echo({ outcome: 'ok', data: { v: 1 }, raw: '' }) });
  const kase = (id) => ({ id, title: id, kind: 'write', target: { adapter: 'a', operation: 'op', input: {} }, expect: { type: 'specified', basis: 'doc', value: { outcome: 'ok', data: { v: 1 } } } });
  write('cases.json', { cases: [kase('read.one/2'), kase('read.one_2')] });
  const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', 'out', '--allow-writes'], { cwd: dir, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'results.json'), 'utf8'));
  assert.deepEqual(results.scenarios.map((x) => JSON.parse(fs.readFileSync(path.join(dir, 'out', x.evidence), 'utf8')).id), ['read.one/2', 'read.one_2']);
});

test('cli: the review\'s non-result expectations are refused before any call', () => {
  for (const expect of [{ type: 'specified', basis: 'doc', value: null }, { type: 'specified', basis: 'doc', file: '' }]) {
    const dir = tmp(), calls = path.join(dir, 'calls.log');
    const counting = nodeAdapter(`require('fs').appendFileSync(${J(calls)}, 'x');process.stdout.write(${J(J({ outcome: 'ok', data: 1, raw: '' }))})`);
    fs.writeFileSync(path.join(dir, 'adapters.json'), J({ a: counting }));
    const kase = (id, e) => ({ id, title: id, kind: 'write', target: { adapter: 'a', operation: 'op', input: {} }, expect: e });
    fs.writeFileSync(path.join(dir, 'cases.json'), J({ cases: [kase('W-1', { type: 'specified', basis: 'doc', value: { outcome: 'ok', data: 1 } }), kase('W-2', expect)] }));
    const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', 'out', '--allow-writes'], { cwd: dir, encoding: 'utf8' });
    assert.equal(cli.status, 2, cli.stdout);
    assert.match(cli.stderr, /case W-2: specified/);
    assert.equal(fs.existsSync(calls), false);
  }
});

// A valid case table, then random damage: any field replaced by another JSON value, or removed.
const POOL = [null, 0, 7, '', 'x', 'a', true, [], ['x'], [1], {}, { outcome: 'ok' }, { outcome: 'ok', data: 1 }, { outcome: 'error', code: 'E' }, { outcome: 'error', code: 'E', message: 3 }, 'nope.json', 'value.json', { x: [] }];
function damage(R, value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 3 || R.chance(0.25)) return R.pick(POOL);
  const copy = Array.isArray(value) ? [...value] : { ...value };
  const keys = Object.keys(copy);
  const k = R.chance(0.15) ? R.pick(['value', 'file', 'basis', 'adapter', 'operation', 'expectedErrors', 'ignore', 'keys', 'commonKeysOnly', 'covers']) : R.pick(keys.length ? keys : ['x']);
  if (!Array.isArray(copy) && R.chance(0.2)) delete copy[k];
  else copy[k] = damage(R, copy[k], depth + 1);
  return copy;
}
const validCase = (R, i) => ({
  id: `C-${i}`, title: `case ${i}`, kind: R.pick(['read', 'write']), covers: R.chance(0.5) ? ['OP1'] : [],
  target: { adapter: 'a', operation: 'op', input: { n: i } },
  ...(R.chance(0.5) && { compare: R.pick([{ ignore: ['s'] }, { unordered: ['l'], commonKeysOnly: true }, { keys: { '': ['v'] } }, { paths: ['v'] }]) }),
  expect: R.pick([
    { type: 'specified', basis: 'doc', value: { outcome: 'ok', data: { v: 1 } } },
    { type: 'specified', basis: 'doc', file: 'value.json' },
    { type: 'reference', adapter: 'b', expectedErrors: ['E'] },
    { type: 'observed' },
  ]),
});

test('invariant: a case table that passes validation meets no configuration error at run time', async () => {
  const R = seeded(9);
  const inventory = { items: [{ id: 'OP1', name: 'op', kind: 'operation' }] };
  const adapters = { a: inProc({ outcome: 'ok', data: { v: 1, s: 2, l: [1] }, raw: '' }), b: inProc({ outcome: 'error', code: 'E', raw: '' }) };
  let accepted = 0, refused = 0;
  await holds(400, async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'value.json'), J({ outcome: 'ok', data: { v: 1 } }));
    const cases = Array.from({ length: 1 + R.int(3) }, (_, i) => validCase(R, i));
    const k = R.int(cases.length);
    if (R.chance(0.85)) cases[k] = damage(R, cases[k]);
    fs.writeFileSync(path.join(dir, 'cases.json'), J({ cases }));
    let table;
    try { table = loadCases(path.join(dir, 'cases.json'), { adapters, inventory, outDir: path.join(dir, 'out') }); } catch (e) {
      refused++;
      return !e.errors && `cases ${J(cases)}: refused without a list of errors: ${e.message}`;
    }
    accepted++;
    try {
      const { results } = await runCases({ ...table, adapters, inventory, outDir: path.join(dir, 'out'), allowWrites: true, updateBaseline: R.chance(0.5), log: quiet });
      const odd = results.scenarios.find((x) => x.category === 'plan' || x.category === 'tooling');
      return odd && `cases ${J(cases)}: ${odd.id} ${odd.status} ${odd.category} -- ${odd.reason}`;
    } catch (e) {
      return `cases ${J(cases)}: ${e.message}`;
    }
  });
  assert.ok(accepted > 50 && refused > 50, `accepted ${accepted}, refused ${refused}: the damage should split the tables`);
});

test('invariant: file names stay within 57 characters and different names never share one', async () => {
  const R = seeded(10);
  const chars = ['a', 'A', 'b', '1', '.', '-', '_', '/', ' ', ':', '中', 'é'];
  const name = () => Array.from({ length: R.pick([1, 5, 39, 40, 41, 80, 240, 300]) }, () => R.pick(chars)).join('');
  const seen = new Map();
  await holds(3000, () => {
    const n = R.chance(0.3) && seen.size ? `${[...seen.values()][R.int(seen.size)].slice(0, 40)}${R.pick(chars)}` : name();
    const f = fileName(n);
    if (f.length > 57) return `${J(n)} gives ${f.length} characters`;
    if (!/^[A-Za-z0-9._-]+$/.test(f)) return `${J(n)} gives unsafe ${J(f)}`;
    const other = seen.get(f.toLowerCase());
    if (other !== undefined && other !== n) return `${J(other)} and ${J(n)} share ${f}`;
    seen.set(f.toLowerCase(), n);
    return false;
  });
});

test('cli: a 240-character id runs and writes its evidence; a path over the limit is refused before any call', () => {
  const run = (outName) => {
    const dir = tmp(), calls = path.join(dir, 'calls.log');
    const counting = nodeAdapter(`require('fs').appendFileSync(${J(calls)}, 'x');process.stdout.write(${J(J({ outcome: 'ok', data: 1, raw: '' }))})`);
    fs.writeFileSync(path.join(dir, 'adapters.json'), J({ a: counting }));
    const id = `S-${'x'.repeat(238)}`;
    fs.writeFileSync(path.join(dir, 'cases.json'), J({ cases: [{ id, title: 't', kind: 'read', target: { adapter: 'a', operation: 'op' }, expect: { type: 'observed' } }] }));
    const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', outName], { cwd: dir, encoding: 'utf8' });
    return { dir, cli, called: fs.existsSync(calls) };
  };
  const short = run('out');
  assert.equal(short.cli.status, 1, short.cli.stderr); // unverified: no baseline yet
  const results = JSON.parse(fs.readFileSync(path.join(short.dir, 'out', 'results.json'), 'utf8'));
  assert.ok(results.scenarios[0].evidence.length <= 'evidence/'.length + 57 + 5);
  const deep = run(path.join(...Array(30).fill('deeper-directory')));
  assert.equal(deep.cli.status, 2);
  assert.match(deep.cli.stderr, new RegExp(`over the ${PATH_MAX}`));
  assert.equal(deep.called, false);
});

test('in-process adapters keep the output contract', async () => {
  assert.equal((await callAdapter(inProc({ outcome: 'ok', data: 1, raw: '' }), {})).usable, true);
  assert.match((await callAdapter(inProc({ outcome: 'ok', data: 1 }), {})).reason, /missing "raw"/);
  assert.match((await callAdapter({ fn: async () => { throw new Error('boom'); } }, {})).reason, /adapter threw: boom/);
  assert.equal((await callAdapter(inProc({ outcome: 'unavailable', reason: 'down' }), {})).category, 'environment');
});

test('in-process output that cannot be serialized is recorded as blocked and the run finishes', async () => {
  const cycle = {};
  cycle.self = cycle;
  const dir = tmp();
  const adapters = {
    bigint: inProc({ outcome: 'ok', data: 1, raw: { id: 1n } }),
    cycle: inProc({ outcome: 'ok', data: 1, raw: cycle }),
    valid: inProc({ outcome: 'ok', data: 1, raw: {} }),
  };
  const run = openRun({ outDir: dir, adapters, log: quiet });
  for (const id of Object.keys(adapters)) {
    await run.scenario({ id, title: id, kind: 'read' }, async (s) => {
      const obs = await s.call(id, 'op', {});
      s.check('result', obs, { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: 1 } });
    });
  }

  assert.equal(run.finish().exitCode, 1);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  assert.deepEqual(report.scenarios.map((s) => [s.id, s.status, s.category]), [
    ['bigint', 'blocked', 'tooling'], ['cycle', 'blocked', 'tooling'], ['valid', 'passed', undefined],
  ]);
  for (const s of report.scenarios.slice(0, 2)) {
    const evidence = JSON.parse(fs.readFileSync(path.join(dir, s.evidence), 'utf8'));
    assert.deepEqual(evidence.calls.map((c) => [c.adapter, c.operation]), [[s.id, 'op']]);
    assert.match(evidence.calls[0].reason, /JSON/);
  }
});

test('observed updates write the current baseline without an index', async () => {
  const dir = tmp(), id = 'index.json', outDir = path.join(dir, 'out');
  const cases = path.join(dir, 'cases.json');
  const adapters = { a: inProc({ outcome: 'ok', data: 1, raw: {} }) };
  fs.writeFileSync(cases, J({ cases: [
    { id, title: 'observe', kind: 'read', target: { adapter: 'a', operation: 'op', input: {} }, expect: { type: 'observed' } },
  ] }));
  const table = loadCases(cases, { adapters, outDir });
  const { exitCode } = await runCases({ ...table, adapters, outDir, updateBaseline: true, log: quiet });
  assert.equal(exitCode, 1);
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'results.json'), 'utf8'));
  assert.deepEqual(report.scenarios.map((s) => [s.id, s.status]), [[id, 'unverified']]);
  const baselines = path.join(dir, 'baselines');
  assert.deepEqual(fs.readdirSync(baselines), [fileName(id)]);
  const baseline = JSON.parse(fs.readFileSync(path.join(baselines, fileName(id), fileName('result') + '.json'), 'utf8'));
  assert.deepEqual([baseline.scenario, baseline.check, baseline.result], [id, 'result', { outcome: 'ok', data: 1 }]);

  const rerun = await runCases({ ...table, adapters, outDir: path.join(dir, 'rerun'), log: quiet });
  assert.equal(rerun.exitCode, 0);
  assert.deepEqual(rerun.results.scenarios.map((s) => [s.id, s.status]), [[id, 'passed']]);
});
