import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, normalizeCase, runCases } from './cli.mjs';
import { holds, seeded } from '../testing/random.mjs';
import { PATH_MAX, callAdapter, countStatuses, coverage, diff, fileName, judgeObserved, judgeReference, judgeValue, loadInventory, openRun } from './core.mjs';
import { recheckResults } from './recheck.mjs';
import { sha256File } from '../results/receipt.mjs';
import { createScope, openBoundary, readLedger } from '../results/boundary.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** A fresh directory. Its run file calls the targets of these tests unshared, so that a call needs no trace. */
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifcheck-'));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ format: 'verify-run/1', id: 'feat/r1', request: { text: 'x', mode: 'run' }, scope: { layers: ['interface'], noInventory: 'x' }, targets: ['t', 'local', 'test', 'local stub'].map((environment) => ({ environment, entry: 'app', shared: false })) }));
  return dir;
};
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
// The part of a diff that judges: what tests of the comparison rules compare, apart from the surface counts.
const core = ({ diffs, onlyInExpected, onlyInActual, hidden }) => ({ diffs, onlyInExpected, onlyInActual, ...(hidden && { hidden }) });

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
  assert.deepEqual(core(r), { diffs: [], onlyInExpected: ['l[].old'], onlyInActual: ['l[].neu'] });
});

test('unordered with commonKeysOnly: element order does not change the verdict, and only final pairs list one-sided keys', () => {
  const rules = { unordered: ['l'], commonKeysOnly: true };
  // {x:1} fits both {} and {x:1}; {x:2} fits only {}. Every order has the full pairing {x:1}-{x:1}, {x:2}-{}.
  const e = { l: [{ x: 1 }, { x: 2 }] };
  for (const l of [[{}, { x: 1 }], [{ x: 1 }, {}]]) {
    assert.deepEqual(core(diff(e, { l }, rules)), { diffs: [], onlyInExpected: ['l[].x'], onlyInActual: [] });
    assert.deepEqual(core(diff({ l }, e, rules)), { diffs: [], onlyInExpected: [], onlyInActual: ['l[].x'] });
  }
  // Equal objects in another order pair with themselves, so no key is one-sided.
  assert.deepEqual(core(diff({ l: [{ x: 1, y: 1 }, { x: 2 }] }, { l: [{ x: 2 }, { x: 1, y: 1 }] }, rules)), { diffs: [], onlyInExpected: [], onlyInActual: [] });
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
  assert.deepEqual(core(diff({ f: { a: 1 } }, { f: {} }, { keys: { f: ['a'] }, commonKeysOnly: true })), { diffs: [], onlyInExpected: ['f.a'], onlyInActual: [] });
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
    return J(core(d)) !== J({ diffs: [], onlyInExpected: [], onlyInActual: [] }) && `e=${J(e)} rules=${J(r)}: ${J(d)}`;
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

// ---------- receipt and recheck ----------

const RUN_A = 'feat/20261212-0100';
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1) + '\n');
const codes = (file, opts) => recheckResults(file, opts).problems.map((p) => p.code).sort();
const found = (file, opts) => recheckResults(file, opts).problems.map((p) => [p.code, p.id]);

/**
 * A run of three records in a fresh directory: R1 passes a specified check, R2 fails one, R3 compares the target
 * with a reference. The inventory is the run's one pinned input. Without a runId the run has no receipt.
 */
async function threeRecordRun(runId) {
  const dir = tmp();
  const inv = path.join(dir, 'inventory.json');
  writeJson(inv, { items: [{ id: 'OP1', kind: 'operation', name: 'one' }, { id: 'OP2', kind: 'operation', name: 'two' }] });
  const out = path.join(dir, 'out');
  const answer = { outcome: 'ok', data: { n: 1 }, raw: 'n=1' };
  const run = openRun({ outDir: out, log: quiet, target: 'local', adapters: { app: inProc(answer), ref: inProc(answer) },
    ...(runId && { runId, inputs: [{ role: 'inventory', path: inv }] }) });
  await run.scenario({ id: 'R1', title: 'value holds', kind: 'read', covers: ['OP1'] }, async (s) => {
    s.check('n', await s.call('app', 'get', {}), { type: 'specified', basis: 'contract 1', value: { outcome: 'ok', data: { n: 1 } } });
  });
  await run.scenario({ id: 'R2', title: 'value differs', kind: 'read', covers: ['OP1'] }, async (s) => {
    s.check('n', await s.call('app', 'get', {}), { type: 'specified', basis: 'contract 2', value: { outcome: 'ok', data: { n: 2 } } });
  });
  await run.scenario({ id: 'R3', title: 'same as reference', kind: 'read', covers: ['OP2'] }, async (s) => {
    await s.compare('eq', { adapter: 'app', operation: 'get', input: {} }, { adapter: 'ref', operation: 'get', input: {} });
  });
  run.finish(loadInventory(inv));
  return { dir, out, inv, file: path.join(out, 'results.json') };
}

test('receipt: a named run pins its inputs and every evidence file, and a recheck finds nothing wrong', async () => {
  const { out, inv, file } = await threeRecordRun(RUN_A);
  const r = readJson(file);
  assert.deepEqual([r.receipt.format, r.receipt.runId, r.receipt.target], ['evidence-receipt/1', RUN_A, 'local']);
  assert.deepEqual([r.receipt.tool.name, r.receipt.tool.sha256], ['interface-check', sha256File(path.join(here, 'core.mjs'))]);
  assert.deepEqual(r.receipt.inputs, [{ role: 'inventory', path: '../inventory.json', sha256: sha256File(inv) }]);
  assert.deepEqual(r.receipt.evidence, r.scenarios.map((s) => ({ id: s.id, path: s.evidence, sha256: sha256File(path.join(out, s.evidence)) })));
  assert.deepEqual(r.scenarios.map((s) => s.status), ['passed', 'failed', 'passed']);
  assert.deepEqual(recheckResults(file, { runId: RUN_A }), { problems: [], summary: { records: 3, checks: 3, rejudged: 3, derived: 0 }, vacuous: [] });
});

test('receipt: a run without a run id writes no receipt and a recheck says so; a bad run id or a missing input stops the run', async () => {
  const { file } = await threeRecordRun();
  assert.equal('receipt' in readJson(file), false);
  assert.deepEqual(codes(file), ['no-receipt']);
  // A receipted run that counts coverage against an inventory it did not pin: the recheck names the gap.
  const out = tmp();
  const run = openRun({ outDir: out, log: quiet, runId: RUN_A, adapters: {} });
  run.finish({ items: [{ id: 'OP1', kind: 'operation', name: 'one' }] });
  assert.deepEqual(codes(path.join(out, 'results.json')), ['inventory-unpinned']);
  assert.throws(() => openRun({ outDir: tmp(), runId: '../other/run' }), /run id/);
  assert.throws(() => openRun({ outDir: tmp(), runId: RUN_A, inputs: [{ role: 'cases', path: path.join(tmp(), 'gone.json') }] }), /input cases: .* does not exist/);
});

test('recheck: results claimed for another run are named, also when copied over that run\'s results', async () => {
  const a = await threeRecordRun(RUN_A);
  assert.deepEqual(codes(a.file, { runId: 'feat/20261212-0200' }), ['run-id-mismatch']);
  const b = await threeRecordRun('feat/20261212-0200');
  fs.copyFileSync(a.file, b.file);
  assert.ok(codes(b.file, { runId: 'feat/20261212-0200' }).includes('run-id-mismatch'));
});

test('recheck: a verdict changed by hand shows in the results file, in the evidence file, and with the receipt rewritten too', async () => {
  const { out, file } = await threeRecordRun(RUN_A);
  const r = readJson(file);
  const r2 = r.scenarios.find((s) => s.id === 'R2');
  // The record, its check and the counts all say passed now; the evidence still holds the failed check.
  r2.status = 'passed'; r2.checks[0].status = 'passed'; r.counts.passed++; r.counts.failed--;
  writeJson(file, r);
  assert.deepEqual(found(file), [['record-check-mismatch', 'R2'], ['record-status-mismatch', 'R2']]);
  // The evidence file is edited to agree: it no longer matches the receipt, and its own observation gives failed.
  const evFile = path.join(out, r2.evidence);
  const ev = readJson(evFile);
  ev.checks[0].status = 'passed';
  writeJson(evFile, ev);
  assert.deepEqual(found(file), [['evidence-changed', 'R2'], ['check-status-mismatch', 'R2']]);
  // The receipt's hash is rewritten as well: the second judgment still reads the kept observation.
  r.receipt.evidence.find((e) => e.id === 'R2').sha256 = sha256File(evFile);
  writeJson(file, r);
  assert.deepEqual(found(file), [['check-status-mismatch', 'R2']]);
});

test('recheck: a removed evidence file and an input changed after the run are each named', async () => {
  const gone = await threeRecordRun(RUN_A);
  fs.rmSync(path.join(gone.out, readJson(gone.file).scenarios[0].evidence));
  assert.deepEqual(found(gone.file), [['evidence-missing', 'R1'], ['evidence-unreadable', 'R1']]);
  const edited = await threeRecordRun(RUN_A);
  writeJson(edited.inv, { items: [{ id: 'OP1', kind: 'operation', name: 'one' }] });
  assert.deepEqual(recheckResults(edited.file).problems.map((p) => [p.code, p.path]), [['input-changed', '../inventory.json']]);
});

test('recheck: counts and coverage edited apart from the records are named', async () => {
  const { file } = await threeRecordRun(RUN_A);
  const r = readJson(file);
  r.counts.failed = 0; r.counts.passed = 3;
  r.coverage.operation.tested = 1;
  writeJson(file, r);
  assert.deepEqual(codes(file), ['counts-mismatch', 'coverage-mismatch']);
});

test('recheck: a hand-written results file has no receipt and nothing behind its verdicts', () => {
  const dir = tmp();
  const file = path.join(dir, 'results.json');
  const record = { id: 'H1', title: 'by hand', layer: 'interface', kind: 'read', status: 'passed', expectationSources: ['specified'], covers: ['OP1'],
    triggered: true, flags: [], remarks: [], checks: [{ name: 'n', status: 'passed', source: 'specified', diffs: [], onlyInExpected: [], onlyInActual: [] }] };
  const write = (scenarios) => writeJson(file, { format: 'scenario-results/1', run: { declaredCovers: ['OP1'] }, counts: countStatuses(scenarios), coverage: coverage(scenarios, undefined, ['OP1']), scenarios });
  write([record]);
  assert.deepEqual(codes(file), ['evidence-unreadable', 'no-receipt']);
  // With a hand-made evidence file: no call behind the verdict, and no observation to judge the check from.
  writeJson(path.join(dir, 'h1.json'), { id: 'H1', title: 'by hand', calls: [], checks: [{ name: 'n', status: 'passed', source: 'specified' }] });
  write([{ ...record, evidence: 'h1.json' }]);
  assert.deepEqual(codes(file), ['check-not-rejudged', 'no-observation', 'no-receipt', 'triggered-mismatch']);
});

test('recheck: a check on a value the scenario code derived is judged again from the kept value and counted', async () => {
  const out = tmp();
  const run = openRun({ outDir: out, log: quiet, runId: RUN_A, adapters: { app: inProc({ outcome: 'ok', data: { n: 1 }, raw: 'n=1' }) } });
  await run.scenario({ id: 'D1', title: 'derived', kind: 'read' }, async (s) => {
    const obs = await s.call('app', 'get', {});
    s.check('direct', obs, { type: 'specified', basis: 'contract 1', value: { outcome: 'ok', data: { n: 1 } } });
    s.check('doubled', { ...obs, data: { n: obs.data.n * 2 } }, { type: 'derived', basis: 'n doubles', value: { outcome: 'ok', data: { n: 2 } } });
  });
  const { results } = run.finish();
  const ev = readJson(path.join(out, results.scenarios[0].evidence));
  assert.deepEqual(ev.checks.map((c) => [c.name, c.kind, c.calls, c.actual]), [
    ['direct', 'value', [0], undefined],
    ['doubled', 'value', [], { usable: true, outcome: 'ok', data: { n: 2 } }],
  ]);
  assert.deepEqual(recheckResults(path.join(out, 'results.json')), { problems: [], summary: { records: 1, checks: 2, rejudged: 2, derived: 1 }, vacuous: [] });
});

test('recheck: an observed check is judged again against the baseline result its evidence kept', async () => {
  const baselineDir = tmp();
  const once = async (data, updateBaseline) => {
    const out = tmp();
    const run = openRun({ outDir: out, log: quiet, runId: RUN_A, baselineDir, updateBaseline, adapters: { app: inProc({ outcome: 'ok', data, raw: '' }) } });
    await run.scenario({ id: 'O1', title: 'observed', kind: 'read' }, async (s) => { s.check('result', await s.call('app', 'get', {}), { type: 'observed' }); });
    const { results } = run.finish();
    return { file: path.join(out, 'results.json'), record: results.scenarios[0], check: readJson(path.join(out, results.scenarios[0].evidence)).checks[0] };
  };
  const first = await once({ n: 1 }, true);
  assert.deepEqual([first.record.status, 'expected' in first.check, codes(first.file)], ['unverified', false, []]);
  const second = await once({ n: 1 }, false);
  assert.deepEqual([second.record.status, second.check.expected, second.check.calls, codes(second.file)], ['passed', { outcome: 'ok', data: { n: 1 } }, [0], []]);
  assert.equal('baseline' in second.record.checks[0], false);
  const third = await once({ n: 5 }, false);
  assert.deepEqual([third.record.status, codes(third.file)], ['failed', []]);
  // The failed record is rewritten as passed everywhere a hand can reach; the kept baseline result still gives failed.
  const r = readJson(third.file);
  const evFile = path.join(path.dirname(third.file), r.scenarios[0].evidence);
  const ev = readJson(evFile);
  r.scenarios[0].status = 'passed'; r.scenarios[0].checks[0].status = 'passed'; r.counts.passed = 1; r.counts.failed = 0;
  ev.checks[0].status = 'passed';
  writeJson(evFile, ev);
  r.receipt.evidence[0].sha256 = sha256File(evFile);
  writeJson(third.file, r);
  assert.deepEqual(found(third.file), [['check-status-mismatch', 'O1']]);
});

test('cli: run --run-id pins the table, the adapters and the inventory; recheck exits 0, 1 after an edit, 2 without --results', () => {
  const dir = tmp();
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('adapters.json', { good: echo({ outcome: 'ok', data: 1, raw: '' }) });
  write('inventory.json', { items: [{ id: 'OP1', kind: 'operation', name: 'one' }] });
  write('cases.json', { cases: [{ id: 'C1', title: 'c', kind: 'read', covers: ['OP1'], target: { adapter: 'good', operation: 'op', input: {} },
    expect: { type: 'specified', basis: 'doc r1', value: { outcome: 'ok', data: 2 } } }] });
  const cli = (...args) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...args], { cwd: dir, encoding: 'utf8' });
  const ran = cli('run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--inventory', 'inventory.json', '--out', 'out', '--run-id', RUN_A);
  assert.equal(ran.status, 1, ran.stderr); // the one case fails its expectation
  const file = path.join(dir, 'out', 'results.json');
  const r = readJson(file);
  assert.deepEqual(r.receipt.inputs.map((i) => [i.role, i.path]), [['cases', '../cases.json'], ['adapters', '../adapters.json'], ['inventory', '../inventory.json']]);
  const clean = cli('recheck', '--results', 'out/results.json', '--run-id', RUN_A);
  assert.equal(clean.status, 0, clean.stderr + clean.stdout);
  assert.match(clean.stdout, /^recheck: 1 record\(s\), 1\/1 check\(s\) judged again, 0 problem\(s\)$/m);
  r.scenarios[0].status = 'passed'; r.scenarios[0].checks[0].status = 'passed'; r.counts.passed = 1; r.counts.failed = 0;
  writeJson(file, r);
  const edited = cli('recheck', '--results', 'out/results.json', '--run-id', 'feat/20261212-0200');
  assert.equal(edited.status, 1, edited.stderr);
  assert.match(edited.stdout, /^run-id-mismatch: /m);
  assert.match(edited.stdout, /^record-status-mismatch C1: the record says passed; its checks give failed$/m);
  assert.equal(cli('recheck').status, 2);
});

test('case table: a derived expectation is checked like a specified one and carries its source into the record', () => {
  const dir = tmp();
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('adapters.json', { good: echo({ outcome: 'ok', data: { rows: [{ v: 2 }, { v: 1 }] }, raw: '' }) });
  const kase = { id: 'D1', title: 'd', kind: 'read', target: { adapter: 'good', operation: 'op', input: {} }, compare: { unordered: ['rows'] },
    expect: { type: 'derived', basis: 'select v from t where x = 1: two rows', value: { outcome: 'ok', data: { rows: [{ v: 1 }, { v: 2 }] } } } };
  write('cases.json', { cases: [kase, { ...kase, id: 'D2', expect: { ...kase.expect, value: { outcome: 'ok', data: { rows: [{ v: 1 }] } } } }] });
  write('bad.json', { cases: [{ ...kase, expect: { type: 'derived', value: kase.expect.value } }] });
  assert.throws(() => loadCases(path.join(dir, 'bad.json')), /derived expectation needs a basis/);
  const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', 'cases.json', '--adapters', 'adapters.json', '--out', 'out'], { cwd: dir, encoding: 'utf8' });
  assert.equal(cli.status, 1, cli.stderr);
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'results.json'), 'utf8'));
  assert.deepEqual(results.scenarios.map((s) => [s.id, s.status, s.expectationSources]), [['D1', 'passed', ['derived']], ['D2', 'failed', ['derived']]]);
});

test('run: each call is on disk when it returns, and a record names the operations it really called, not the ones it declares', async () => {
  const out = tmp();
  const byOperation = { fn: async ({ operation }) => (operation === 'down' ? { outcome: 'unavailable', reason: 'dial timeout' } : { outcome: 'ok', data: { op: operation }, raw: operation }) };
  const run = openRun({ outDir: out, log: quiet, adapters: { app: byOperation } });
  let onDiskAfterFirstCall = null;
  const entry = await run.scenario({ id: 'TWO', title: 'declares two operations, calls one', kind: 'read', covers: ['OP-A', 'OP-B'] }, async (s) => {
    const a = await s.call('app', 'a', {});
    // The scenario is still running: the evidence file already holds the call that went out.
    onDiskAfterFirstCall = readJson(path.join(out, 'evidence', fileName('TWO') + '.json')).calls.map((c) => c.operation);
    s.check('a', a, { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { op: 'a' } } });
    await s.call('app', 'a', {});
    throw new Error('dies before the second operation');
  });
  assert.deepEqual(onDiskAfterFirstCall, ['a']);
  assert.deepEqual(readJson(path.join(out, 'evidence', fileName('TWO') + '.json')).calls.map((c) => c.operation), ['a', 'a']);
  assert.deepEqual([entry.covers, entry.called], [['OP-A', 'OP-B'], [{ adapter: 'app', operation: 'a' }]]);
  // A call the system never answered is not an operation the scenario reached.
  const never = await run.scenario({ id: 'DOWN', title: 'target unavailable', kind: 'read', covers: ['OP-A'] }, async (s) => { await s.call('app', 'down', {}); });
  assert.deepEqual([never.status, never.triggered, never.called], ['blocked', false, []]);
});

test('recheck: a called list edited apart from the evidence is named; a record of an earlier version without one is left alone', async () => {
  const { file } = await threeRecordRun(RUN_A);
  const r = readJson(file);
  assert.deepEqual(r.scenarios[0].called, [{ adapter: 'app', operation: 'get' }]);
  assert.deepEqual(r.scenarios[2].called, [{ adapter: 'app', operation: 'get' }, { adapter: 'ref', operation: 'get' }]);
  r.scenarios[0].called.push({ adapter: 'app', operation: 'export' });
  delete r.scenarios[1].called;
  writeJson(file, r);
  assert.deepEqual(found(file, { runId: RUN_A }), [['called-mismatch', 'R1']]);
});

// ---------- the send point and the write boundary ----------

/** A run directory with effect facts for `read` (read-only), `save` (creates, at most 2 attempts) and `sync` via the adapters app and ref. */
function boundaryRun({ scoped = ['E-save'], shared = false } = {}) {
  const dir = path.join(tmp(), '.stepwitness', 'runs', 'feat', 'r1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ format: 'verify-run/1', id: 'feat/r1', targets: [{ environment: 'local', entry: 'adapter', shared }, { environment: 'reference', entry: 'adapter', shared: false }] }));
  const write = (id, entry, target) => ({ id, target, entry, operation: 'save', trace: { verdict: 'writes', basis: ['Service.save inserts a row'] }, effects: [{ landing: 'local table', shared: false }],
    need: 'one record to compare', records: 'none', limits: { maxAttempts: 2 }, cleanup: [] });
  fs.writeFileSync(path.join(dir, 'effects.json'), JSON.stringify({ format: 'effects/1', operations: [
    { id: 'E-read', target: 'local', entry: 'app', operation: 'read', trace: { verdict: 'read-only', basis: ['Service.read only selects'] } },
    write('E-save', 'app', 'local'), write('E-ref-save', 'ref', 'reference')] }));
  if (scoped.length) createScope({ runDir: dir, operations: scoped, basis: 'local' });
  return dir;
}
/** In-process adapters that count what reached them. */
function counting(reply = () => ({ outcome: 'ok', data: { n: 1 }, raw: 'n=1' })) {
  const seen = [];
  const fn = (name) => async (request) => { seen.push(`${name} ${request.operation}`); return reply(name, request); };
  return { seen, adapters: { app: { fn: fn('app') }, ref: { fn: fn('ref') } } };
}
const ledgerOf = (dir) => readLedger(dir).records.map((r) => [r.type, r.callId ?? r.version, r.outcome ?? r.operation ?? null]);

test('run: with a boundary a traced read goes out, and a call that is not traced or has no scope is not sent; the scenario is blocked and the evidence says that nothing went out', async () => {
  const dir = boundaryRun({ scoped: [] }), out = path.join(dir, 'interface'), c = counting();
  const run = openRun({ outDir: out, adapters: c.adapters, target: 'local', allowWrites: true, log: quiet, runId: 'feat/r1', boundary: openBoundary(dir) });
  const read = await run.scenario({ id: 'R-1', title: 'read', kind: 'read', covers: [] }, async (s) => { s.check('n', await s.call('app', 'read', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); });
  const untraced = await run.scenario({ id: 'R-2', title: 'list', kind: 'read', covers: [] }, async (s) => { await s.call('app', 'list', {}); });
  const write = await run.scenario({ id: 'W-1', title: 'save', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', { name: 'a' }); });
  run.finish();
  assert.deepEqual(c.seen, ['app read']);
  assert.deepEqual([read.status, untraced.status, untraced.category, write.status, write.category, write.triggered, write.called], ['passed', 'blocked', 'authorization', 'blocked', 'authorization', false, []]);
  assert.match(untraced.reason, /^app list: not sent: list via app on local is not in effects\.json: trace it before the call$/);
  assert.match(write.reason, /^app save: not sent: no version of the scope covers E-save/);
  const kept = JSON.parse(fs.readFileSync(path.join(out, 'evidence', `${fileName('W-1')}.json`), 'utf8')).calls[0];
  assert.deepEqual([kept.notSent, kept.exitCode, kept.stdout], [true, null, '']);
  assert.equal(fs.existsSync(path.join(dir, 'ledger.jsonl')), false);
  // Judged again from the evidence, the blocked verdicts stand.
  assert.deepEqual(recheckResults(path.join(out, 'results.json'), { runId: 'feat/r1' }).problems, []);
  // Without --allow-writes the write scenario was not meant to run: skipped, as before, and nothing is asked of the boundary.
  const dry = openRun({ outDir: path.join(dir, 'interface-2'), adapters: c.adapters, target: 'local', log: quiet, boundary: openBoundary(dir) });
  assert.equal((await dry.scenario({ id: 'W-1', title: 'save', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', {}); })).status, 'skipped');
});

test('run: on a shared target a call that nobody traced stays here, whatever the case says it is; the run names what to trace, and a traced read goes out', async () => {
  const dir = path.join(tmp(), 'run'), c = counting(), state = (targets) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ format: 'verify-run/1', id: 'feat/r1', targets })); };
  const shared = { environment: 'test', entry: 'rpc', shared: true }, own = { environment: 'local', entry: 'rpc', shared: false };
  const adapters = { ...c.adapters, near: { ...c.adapters.app, target: 'local' } };
  let n = 0;
  const go = async (body, { kind = 'read', target = 'test' } = {}) => {
    const lines = [], out = path.join(dir, `out-${++n}`), run = openRun({ outDir: out, adapters, target, allowWrites: true, log: (l) => lines.push(l) });
    const entry = await run.scenario({ id: 'S', title: 's', kind, covers: [] }, body);
    run.finish();
    return { status: entry.status, category: entry.category, reason: entry.reason, notes: lines.slice(lines.findIndex((l) => /^not sent/.test(l))).join('\n'), sent: c.seen.splice(0) };
  };
  const remove = (s) => s.call('app', 'remove', {}), look = async (s) => { s.check('n', await s.call('app', 'read', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); };
  state([shared, own]);
  for (const kind of ['read', 'write']) {
    const r = await go(remove, { kind });
    assert.deepEqual([r.status, r.category, r.sent], ['blocked', 'authorization', []]);
    assert.match(r.reason, /^app remove: not sent: remove via app on test is not in effects\.json: trace it before the call$/);
    // What it prints is a file to fill in, and it is no trace as it stands.
    const file = JSON.parse(r.notes.slice(r.notes.indexOf('{ "format"')));
    assert.deepEqual(file.operations.map((o) => [o.target, o.entry, o.operation]), [['test', 'app', 'remove']]);
    fs.writeFileSync(path.join(dir, 'effects.json'), JSON.stringify(file));
    assert.match((await go(remove, { kind })).reason, /trace\.verdict must be one of/);
    fs.rmSync(path.join(dir, 'effects.json'));
  }
  // A comparison with one side on a shared target sends neither side.
  const both = await go((s) => s.compare('same', { adapter: 'near', operation: 'read', input: {} }, { adapter: 'app', operation: 'read', input: {} }));
  assert.deepEqual([both.status, both.sent], ['blocked', []]);
  // A target of its own needs nothing, unless one of its stores is shared.
  assert.deepEqual((await go(look, { target: 'local' })).sent, ['app read']);
  state([shared, { ...own, build: { stores: [{ name: 'orders', shared: true }] } }]);
  assert.deepEqual((await go(look, { target: 'local' })).sent, []);
  // Nothing on record says whether the target is shared: it counts as shared.
  state([shared]);
  const unnamed = await go(look, { target: 'staging' });
  assert.deepEqual([unnamed.status, unnamed.sent], ['blocked', []]);
  assert.match(unnamed.notes, /^not sent: nothing on record says whether staging is shared\. Write .*run\.json: its targets name each environment/);
  fs.rmSync(path.join(dir, 'run.json'));
  fs.rmSync(path.join(dir, '..', 'run.json'));
  assert.match((await go(look)).reason, /not sent: no run\.json at or above the output directory: a target that nothing on record calls unshared counts as shared/);
  // Traced: the read goes out, and a write goes out under its scope with the attempt on the ledger, with no option given.
  state([shared]);
  const row = (operation, verdict, over) => ({ id: `E-${operation}`, target: 'test', entry: 'app', operation, trace: { verdict, basis: ['Service'] }, ...over });
  const write = { effects: [{ landing: 'own table', shared: false }], need: 'one', records: 'none', limits: { maxAttempts: 1 }, cleanup: [] };
  fs.writeFileSync(path.join(dir, 'effects.json'), JSON.stringify({ format: 'effects/1', operations: [row('read', 'read-only'), row('remove', 'writes', write)] }));
  const read = await go(look);
  assert.deepEqual([read.status, read.sent, fs.existsSync(path.join(dir, 'ledger.jsonl'))], ['passed', ['app read'], false]);
  assert.match((await go(remove)).reason, /no version of the scope covers E-remove/);
  const add = await go((s) => s.call('app', 'list', {}));
  assert.match(add.notes, /Then add to "operations" of .*effects\.json, .*:\n  \{ "id": "R-01", "target": "test", "entry": "app", "operation": "list"/);
});

test('cli: a case table against a shared target sends only what the run directory traces', () => {
  const dir = path.join(tmp(), 'run'), out = (n) => path.join(dir, n), file = (n, v) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, n), JSON.stringify(v)); return path.join(dir, n); };
  file('run.json', { format: 'verify-run/1', id: 'feat/r1', targets: [{ environment: 'test', entry: 'rpc', shared: true }] });
  const log = path.join(dir, 'sent.log'), code = `process.stdin.on('data', (d) => require('fs').appendFileSync(${JSON.stringify(log)}, JSON.parse(d).operation + '\\n')).on('end', () => console.log('{"outcome":"ok","data":1,"raw":1}'))`;
  const adapters = file('adapters.json', { app: { command: [process.execPath, '-e', code] } });
  const cases = file('cases.json', { cases: ['get', 'delete'].map((operation) => ({ id: operation, title: operation, kind: 'read', target: { adapter: 'app', operation, input: {} }, expect: { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: 1 } } })) });
  file('effects.json', { format: 'effects/1', operations: [{ id: 'E-1', target: 'test', entry: 'app', operation: 'get', trace: { verdict: 'read-only', basis: ['Dao.get'] } }] });
  const r = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', cases, '--adapters', adapters, '--out', out('interface'), '--target', 'test'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual([fs.readFileSync(log, 'utf8'), /^PASSED +get/m.test(r.stdout), /^BLOCKED +delete/m.test(r.stdout), /^not sent: 1 operation\(s\) with no trace/m.test(r.stdout)], ['get\n', true, true, true]);
});

test('run: a write under a scope version carries its attempt in the evidence and its result on the ledger; a rejection, a timeout and an adapter that never started are told apart', async () => {
  const replies = [{ outcome: 'ok', data: { n: 1 }, raw: 'n=1' }, { outcome: 'error', code: 'DUPLICATE', message: 'exists', raw: 'dup' }];
  const dir = boundaryRun(), out = path.join(dir, 'interface'), c = counting(() => replies.shift());
  const run = openRun({ outDir: out, adapters: c.adapters, target: 'local', allowWrites: true, log: quiet, runId: 'feat/r1', boundary: openBoundary(dir) });
  const entry = await run.scenario({ id: 'W-1', title: 'save twice', kind: 'write', covers: [] }, async (s) => {
    const first = await s.call('app', 'save', { name: 'a' });
    assert.equal(first.callId, 'C-1');
    assert.equal(s.boundary.dir, dir);
    s.check('duplicate', await s.call('app', 'save', { name: 'a' }), { type: 'specified', basis: 'contract', value: { outcome: 'error', code: 'DUPLICATE', message: 'exists' } });
    // The cap is two attempts: the third is not sent.
    await s.call('app', 'save', { name: 'b' });
  });
  run.finish();
  assert.deepEqual(c.seen, ['app save', 'app save']);
  assert.deepEqual([entry.status, entry.category, /2 of 2 send attempt\(s\) are used/.test(entry.reason), entry.triggered], ['blocked', 'authorization', true, true]);
  assert.deepEqual(ledgerOf(dir), [['scope', 'A1', null], ['attempt', 'C-1', 'E-save'], ['result', 'C-1', 'answered'], ['attempt', 'C-2', 'E-save'], ['result', 'C-2', 'answered']]);
  assert.equal(readLedger(dir).records[4].rejected, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'evidence', `${fileName('W-1')}.json`), 'utf8')).calls.map((k) => [k.callId ?? null, k.notSent ?? false]), [['C-1', false], ['C-2', false], [null, true]]);

  // A timeout does not show that nothing happened: the outcome stays unknown, and the next attempt is refused.
  const lost = boundaryRun(), slow = { command: [process.execPath, '-e', 'setTimeout(()=>{}, 60000)'], cwd: process.cwd(), timeoutMs: 300 };
  const run2 = openRun({ outDir: path.join(lost, 'interface'), adapters: { app: slow }, target: 'local', allowWrites: true, log: quiet, boundary: openBoundary(lost) });
  const timed = await run2.scenario({ id: 'W-1', title: 'save', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', {}); });
  const again = await run2.scenario({ id: 'W-2', title: 'save again', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', {}); });
  assert.deepEqual([timed.category, again.category, /C-1: it is not known whether the earlier attempt took effect/.test(again.reason)], ['tooling', 'authorization', true]);
  assert.deepEqual(ledgerOf(lost).slice(1), [['attempt', 'C-1', 'E-save'], ['result', 'C-1', 'unknown']]);
  // An adapter that never started sent nothing: the attempt does not count.
  const absent = boundaryRun();
  const run3 = openRun({ outDir: path.join(absent, 'interface'), adapters: { app: { command: [path.join(absent, 'no-such-program')], cwd: absent, timeoutMs: 5000 } }, target: 'local', allowWrites: true, log: quiet, boundary: openBoundary(absent) });
  await run3.scenario({ id: 'W-1', title: 'save', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', {}); });
  assert.deepEqual(ledgerOf(absent).slice(1), [['attempt', 'C-1', 'E-save'], ['result', 'C-1', 'not-sent']]);
  assert.equal(openBoundary(absent).admit({ target: 'local', entry: 'app', operation: 'save', dry: true }).ok, true);
});

test('openRun uses the adapter target for both admission and evidence, even without a targets map', async () => {
  const dir = boundaryRun({ scoped: ['E-save', 'E-ref-save'] }), c = counting();
  c.adapters.app.target = 'other';
  c.adapters.ref.target = 'reference';
  const run = openRun({ outDir: path.join(dir, 'interface'), adapters: c.adapters, target: 'local', allowWrites: true, log: quiet, boundary: openBoundary(dir) });
  const save = (adapter) => run.scenario({ id: adapter, title: adapter, kind: 'write' }, async (s) => {
    s.check('saved', await s.call(adapter, 'save', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } });
  });
  const refused = await save('app');
  assert.deepEqual([refused.category, c.seen, ledgerOf(dir)], ['authorization', [], [['scope', 'A1', null]]]);
  const admitted = await save('ref');
  assert.deepEqual([admitted.status, admitted.called, c.seen], ['passed', [{ adapter: 'ref', operation: 'save', target: 'reference' }], ['ref save']]);
  assert.equal(ledgerOf(dir)[1][2], 'E-ref-save');
});

test('compare: each side is decided on its own target; when one side may not be sent, neither goes out', async () => {
  const dir = boundaryRun({ scoped: ['E-save'] }), c = counting();
  const opts = { adapters: c.adapters, target: 'local', targets: { ref: 'reference' }, allowWrites: true, log: quiet };
  const run = openRun({ ...opts, outDir: path.join(dir, 'interface'), boundary: openBoundary(dir) });
  const half = await run.scenario({ id: 'W-1', title: 'save on both', kind: 'write', covers: [] }, async (s) => { await s.compare('same', { adapter: 'app', operation: 'save', input: {} }, { adapter: 'ref', operation: 'save', input: {} }); });
  assert.deepEqual([c.seen, half.status, half.category], [[], 'blocked', 'authorization']);
  assert.match(half.reason, /target: not sent: the other side of the comparison may not be sent; reference: not sent: no version of the scope covers E-ref-save/);
  assert.deepEqual(ledgerOf(dir), [['scope', 'A1', null]]);
  createScope({ runDir: dir, operations: ['E-ref-save'], basis: 'local' });
  const both = await run.scenario({ id: 'W-2', title: 'save on both', kind: 'write', covers: [] }, async (s) => { await s.compare('same', { adapter: 'app', operation: 'save', input: {} }, { adapter: 'ref', operation: 'save', input: {} }); });
  assert.deepEqual([c.seen.sort(), both.status, both.called], [['app save', 'ref save'], 'passed', [{ adapter: 'app', operation: 'save' }, { adapter: 'ref', operation: 'save', target: 'reference' }]]);
  assert.deepEqual(ledgerOf(dir).filter((r) => r[0] === 'attempt').map((r) => r[2]).sort(), ['E-ref-save', 'E-save']);
});

test('cli: --boundary sends a case table through the send point with the project guards, and --guards alone is refused', async () => {
  const dir = boundaryRun({ scoped: [] }), root = path.dirname(dir);
  const adapter = path.join(root, 'adapter.mjs'), guards = path.join(root, 'guards.mjs'), cases = path.join(root, 'cases.json'), adapters = path.join(root, 'adapters.json');
  fs.writeFileSync(adapter, `import fs from 'node:fs';\nconst req = JSON.parse(fs.readFileSync(0, 'utf8'));\nfs.appendFileSync(${JSON.stringify(path.join(root, 'seen.log'))}, req.operation + '\\n');\nprocess.stdout.write(JSON.stringify({ outcome: 'ok', data: { n: 1 }, raw: 'n=1' }));\n`);
  fs.writeFileSync(guards, `export default { 'app save': (input) => (input.name === 'run-1' ? true : 'the name is not this run\\'s') };\n`);
  fs.writeFileSync(adapters, JSON.stringify({ app: { command: [process.execPath, adapter], timeoutMs: 120000, target: 'local' } }));
  const one = (id, kind, operation, input) => ({ id, title: id, kind, covers: [], target: { adapter: 'app', operation, input }, expect: { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } } });
  fs.writeFileSync(cases, JSON.stringify({ cases: [one('R-1', 'read', 'read', {}), one('W-1', 'write', 'save', { name: 'run-1' }), one('W-2', 'write', 'save', { name: 'other' })] }));
  createScope({ runDir: dir, operations: ['E-save'], basis: 'local', guards });
  const cli = (...args) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'run', '--cases', cases, '--adapters', adapters, '--target', 'local', '--allow-writes', ...args], { encoding: 'utf8' });
  assert.match(cli('--out', path.join(dir, 'x'), '--guards', guards).stderr, /--guards goes with --boundary/);
  assert.match(cli('--out', path.join(dir, 'x'), '--boundary', root).stderr, /the run directory holds no effects\.json/);
  // The version was fixed with the guards: a run that loads none does not send the write.
  const bare = cli('--out', path.join(dir, 'interface-0'), '--boundary', dir, '--grep', 'W-1');
  assert.match(bare.stdout, /BLOCKED    W-1 .*it was fixed with the guards .*; this run loads none/);
  const r = cli('--out', path.join(dir, 'interface'), '--boundary', dir, '--guards', guards, '--run-id', 'feat/r1');
  assert.match(r.stdout, /PASSED     R-1/);
  assert.match(r.stdout, /PASSED     W-1/);
  assert.match(r.stdout, /BLOCKED    W-2 .*the project's guard refused the input: the name is not this run's/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'seen.log'), 'utf8').trim().split('\n'), ['read', 'save']);
});

test('run: an adapter that answers unavailable with sent false leaves its attempt not sent; without it the outcome stays unknown', async () => {
  for (const [out, outcome, next] of [
    [{ outcome: 'unavailable', reason: 'dial tcp: i/o timeout (requestState=not-sent)', sent: false }, 'not-sent', true],
    [{ outcome: 'unavailable', reason: 'read timeout after the request went out' }, 'unknown', false],
  ]) {
    const dir = boundaryRun();
    const run = openRun({ outDir: path.join(dir, 'interface'), adapters: { app: { fn: async () => out } }, target: 'local', allowWrites: true, log: quiet, boundary: openBoundary(dir) });
    const e = await run.scenario({ id: 'W-1', title: 'save', kind: 'write', covers: [] }, async (s) => { await s.call('app', 'save', {}); });
    assert.deepEqual([e.status, e.category, ledgerOf(dir).slice(-1)[0]], ['blocked', 'environment', ['result', 'C-1', outcome]]);
    assert.equal(openBoundary(dir).admit({ target: 'local', entry: 'app', operation: 'save', dry: true }).ok, next);
  }
});

// ---------- judged surface: a check that compares nothing cannot fail, and is marked ----------

test('surface: a misspelled path, a commonKeysOnly with no shared key and an ignored root compare nothing', () => {
  assert.equal(diff({ amount: 90 }, { amount: 90 }, { paths: ['amuont'] }).surface, 0);
  assert.deepEqual(diff({ amount: 90 }, { amount: 90 }, { paths: ['amuont'] }).unmatchedRules, ['paths:amuont']);
  assert.equal(diff({ old: 1 }, { neu: 1 }, { commonKeysOnly: true }).surface, 0);
  assert.equal(diff({ a: 1 }, { a: 2 }, { ignore: [''] }).surface, 0);
  // An empty list stated as the value is judged: its length is compared.
  assert.equal(diff({ items: [] }, { items: [] }).surface > 0, true);
  assert.equal('unmatchedRules' in diff({ a: { b: 1 } }, { a: { b: 1 } }, { paths: ['a.b'], ignore: ['a.b'], keys: { a: ['b'] } }), false);
  assert.deepEqual(diff({ f: { a: 1 }, l: [] }, { f: { a: 1 }, l: [] }, { keys: { f: ['a', 'x'], g: ['a'] }, unordered: ['m'] }).unmatchedRules, ['unordered:m', 'keys:f.x', 'keys:g']);
});

test('surface: a value check marks a pass that judged nothing, a misspelled rule and stated keys it never compared', () => {
  const amount = judgeValue(ok({ amount: 90 }), { basis: 'doc', value: { outcome: 'ok', data: { amount: 100 } }, compare: { paths: ['amuont'] } });
  assert.equal(amount.status, 'passed');
  assert.deepEqual(amount.flags, ['empty-surface', 'rule-matches-nothing', 'unjudged-expectation']);
  assert.deepEqual(amount.unjudged, ['amount']);
  const partial = judgeValue(ok({ id: 1, total: 9 }), { basis: 'doc', value: { outcome: 'ok', data: { id: 1, total: 10 } }, compare: { paths: ['id'] } });
  assert.deepEqual(partial.flags, ['unjudged-expectation']);
  // A failed check and a check that judged what it states carry no mark.
  assert.deepEqual(judgeValue(ok({ amount: 90 }), { basis: 'doc', value: { outcome: 'ok', data: { amount: 100 } } }).flags, []);
  assert.deepEqual(judgeValue(ok({ items: [] }), { basis: 'doc', value: { outcome: 'ok', data: { items: [] } } }).flags, []);
});

test('surface: a reference check marks two empty answers and an agreement on nothing', () => {
  const empty = judgeReference(ok({ items: [] }), ok({ items: [] }));
  assert.equal(empty.status, 'passed');
  assert.deepEqual(empty.flags, ['empty-both']);
  assert.deepEqual(judgeReference(ok({ old: 1 }), ok({ neu: 1 }), { compare: { commonKeysOnly: true } }).flags, ['empty-surface']);
  assert.deepEqual(judgeReference(ok({ items: [{ id: 1 }] }), ok({ items: [{ id: 1 }] })).flags, []);
  // Two equal business errors keep their own mark.
  assert.deepEqual(judgeReference(err('E1'), err('E1')).flags, ['both-failed']);
});

// Random JSON values, rules drawn from the patterns they have (and some they lack), and every single change to a value.
const randomValues = (R) => {
  const scalar = () => R.pick([0, 1, 2, 'p', 'q', true, null]);
  const value = (depth) => {
    if (depth >= 3 || R.chance(0.35)) return scalar();
    if (R.chance(0.4)) return Array.from({ length: R.int(3) }, () => value(depth + 1));
    return Object.fromEntries(['a', 'b', 'c'].filter(() => R.chance(0.6)).map((k) => [k, value(depth + 1)]));
  };
  const patterns = (v, pat = '', out = { objects: new Set(), arrays: new Set(), keys: new Set() }) => {
    if (Array.isArray(v)) { out.arrays.add(pat); v.forEach((x) => patterns(x, pat + '[]', out)); }
    else if (v && typeof v === 'object') { out.objects.add(pat); for (const [k, x] of Object.entries(v)) { const p = pat ? `${pat}.${k}` : k; out.keys.add(p); patterns(x, p, out); } }
    return out;
  };
  const rules = (v) => {
    const p = patterns(v), keys = [...p.keys, 'zz'], r = {};
    if (R.chance(0.4)) r.paths = Array.from({ length: R.int(2) + 1 }, () => R.pick(keys));
    if (R.chance(0.4)) r.ignore = Array.from({ length: R.int(2) + 1 }, () => R.pick(keys));
    if (p.arrays.size && R.chance(0.5)) r.unordered = [R.pick([...p.arrays])];
    if (p.objects.size && R.chance(0.3)) r.keys = { [R.pick([...p.objects])]: ['a', 'b', 'c'].filter(() => R.chance(0.5)) };
    if (R.chance(0.3)) r.commonKeysOnly = true;
    return r;
  };
  const changeScalar = (x) => (typeof x === 'number' ? x + 1 : typeof x === 'string' ? x + 'x' : typeof x === 'boolean' ? !x : 0);
  // Every value that differs from `v` by one change: a scalar changed, a key added or removed, an element added or removed.
  const changes = (v, extraKeys = []) => {
    if (Array.isArray(v)) {
      return [
        [...v, v.length ? structuredClone(v[0]) : 0],
        ...(v.length ? [v.slice(0, -1)] : []),
        ...v.flatMap((x, i) => changes(x, extraKeys).map((y) => v.map((z, j) => (j === i ? y : z)))),
      ];
    }
    if (v && typeof v === 'object') {
      return [
        ...['_n', ...extraKeys].filter((k) => !(k in v)).map((k) => ({ ...v, [k]: 1 })),
        ...Object.keys(v).map((k) => { const { [k]: _, ...rest } = v; return rest; }),
        ...Object.entries(v).flatMap(([k, x]) => changes(x, extraKeys).map((y) => ({ ...v, [k]: y }))),
      ];
    }
    return [changeScalar(v)];
  };
  return { value, rules, changes };
};

test('invariant: a comparison with no judged surface gives no difference for any single change to the actual value', async () => {
  const R = seeded(21), { value, rules, changes } = randomValues(R);
  await holds(1500, () => {
    const e = value(0), r = rules(e), d = diff(e, structuredClone(e), r);
    if (d.diffs.length) return `e=${J(e)} rules=${J(r)}: a value differs from its own copy: ${J(d.diffs)}`;
    if (d.surface !== 0) return null;
    const listed = Object.values(r.keys ?? {}).flat();
    const failing = changes(e, listed).find((a) => diff(e, a, r).diffs.length);
    return failing !== undefined && `e=${J(e)} rules=${J(r)}: surface 0, yet actual ${J(failing)} gives a difference`;
  });
});

test('invariant: a comparison with a judged surface has a single change that gives a difference (no unordered with commonKeysOnly)', async () => {
  const R = seeded(22), { value, rules, changes } = randomValues(R);
  await holds(1500, () => {
    const e = value(0), r = rules(e);
    if (r.unordered && r.commonKeysOnly) delete r.commonKeysOnly;
    const d = diff(e, structuredClone(e), r);
    if (d.surface === 0) return null;
    const listed = Object.values(r.keys ?? {}).flat();
    return !changes(e, listed).some((a) => diff(e, a, r).diffs.length) && `e=${J(e)} rules=${J(r)}: surface ${d.surface}, yet no single change gives a difference`;
  });
});

test('invariant: a changed scalar that the comparison does not judge adds at most one hidden difference', async () => {
  const R = seeded(23), { value, rules } = randomValues(R);
  const hiddenCount = (d) => (d.hidden ?? []).reduce((n, h) => n + h.count, 0);
  await holds(1500, () => {
    const e = { top: value(1) }, r = rules(e), { unordered, ...plain } = r;
    // Change one scalar under the top object without unordered matching, so the site and its pattern stay fixed.
    const sites = [];
    const visit = (v, conc) => {
      if (Array.isArray(v)) v.forEach((x, i) => visit(x, [...conc, i]));
      else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => visit(x, [...conc, k]));
      else sites.push(conc);
    };
    visit(e, []);
    if (!sites.length) return null;
    const site = R.pick(sites), a = structuredClone(e);
    let at = a;
    for (const k of site.slice(0, -1)) at = at[k];
    const last = site.at(-1);
    at[last] = typeof at[last] === 'number' ? at[last] + 1 : typeof at[last] === 'string' ? at[last] + 'x' : typeof at[last] === 'boolean' ? !at[last] : 0;
    const before = diff(e, structuredClone(e), plain), after = diff(e, a, plain);
    if (after.diffs.length) return null; // judged: a difference, as it should be
    const more = hiddenCount(after) - hiddenCount(before);
    return more > 1 && `e=${J(e)} rules=${J(plain)} site=${J(site)}: ${more} hidden differences from one change`;
  });
});

test('run: evidence keeps each input, expectation and difference as it was at the call and the check, whatever the scenario code does with its objects afterwards', async () => {
  const out = tmp(), runId = 'feat/20261222-0100';
  const run = openRun({ outDir: out, adapters: { app: { fn: async ({ input }) => { const page = input.page; input.page = 'changed by the adapter'; return { outcome: 'ok', data: { ids: [page] }, raw: String(page) }; } } }, log: quiet, runId });
  const e = await run.scenario({ id: 's-1', title: 'pages', kind: 'read', covers: [] }, async (s) => {
    const query = { page: 1 }, want = { outcome: 'ok', data: { ids: [1] } }, wrong = { outcome: 'ok', data: { ids: [{ id: 7 }] } };
    const first = await s.call('app', 'list', query);
    s.check('holds', first, { type: 'specified', basis: 'contract', value: want });
    s.check('differs', first, { type: 'specified', basis: 'contract', value: wrong });
    // The next step reuses the same objects, as a scenario that walks pages or adds rows does.
    query.page = 2;
    want.data.ids.push(2);
    wrong.data.ids[0].id = 1;
    await s.call('app', 'list', query);
  });
  run.finish();
  const evidence = JSON.parse(fs.readFileSync(path.join(out, e.evidence), 'utf8'));
  assert.deepEqual(evidence.calls.map((c) => c.input), [{ page: 1 }, { page: 2 }]);
  assert.deepEqual(evidence.checks.map((c) => [c.status, c.expected.data.ids]), [['passed', [1]], ['failed', [{ id: 7 }]]]);
  const results = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepEqual(results.scenarios[0].checks[1].diffs.map((d) => [d.path, d.expected, d.actual]), [['ids[0]', { id: 7 }, 1]]);
  assert.deepEqual(recheckResults(path.join(out, 'results.json'), { runId }).problems, []);
});

test('read: a value from an earlier answer goes into an expectation and an input as the record of the call holds it, and the evidence keeps where it was read', async () => {
  const out = tmp(), runId = 'feat/20261223-0100', asked = [];
  const adapters = { desk: { fn: async ({ operation, input }) => { asked.push([operation, input]); return { outcome: 'ok', data: operation === 'ticket.latest' ? { tickets: [{ no: 'T-9' }] } : { no: input.no, seat: '12A' }, raw: '' }; } },
    store: { fn: async ({ input }) => (input.no === 'none' ? { outcome: 'error', code: 'GONE', raw: '' } : { outcome: 'ok', data: { rows: [{ seat: '12A', price: 30 }] }, raw: '' }) } };
  const run = openRun({ outDir: out, adapters, log: quiet, runId });
  const at = (body, id = `S-${asked.length}-${Math.random()}`) => run.scenario({ id, title: id, kind: 'read', covers: [] }, body);
  const e = await at(async (s) => {
    const latest = await s.call('desk', 'ticket.latest', {}), row = await s.call('store', 'ticket.byNo', { no: s.read(latest, 'tickets[0].no') });
    // Changing the data that the script was given changes neither the record nor what is read from it.
    row.data.rows[0].seat = '99Z';
    const seen = await s.call('desk', 'ticket.get', { no: 'T-9' });
    s.check('seat', seen, { type: 'derived', from: 'store-query', basis: 'the row of the ticket', value: { outcome: 'ok', data: { no: 'T-9', seat: s.read(row, 'rows[0].seat') } } });
  }, 'TICKET');
  assert.equal(e.status, 'passed', e.reason);
  assert.deepEqual(asked.map(([o, i]) => [o, i]), [['ticket.latest', {}], ['ticket.get', { no: 'T-9' }]]);
  const evidence = JSON.parse(fs.readFileSync(path.join(out, e.evidence), 'utf8'));
  assert.deepEqual([evidence.calls[1].input, evidence.calls[1].reads, evidence.calls[1].stdout.data.rows[0].seat], [{ no: 'T-9' }, [{ at: ['no'], call: 0, path: ['tickets', 0, 'no'] }], '12A']);
  assert.deepEqual([evidence.checks[0].expected.data, evidence.checks[0].reads], [{ no: 'T-9', seat: '12A' }, [{ at: ['data', 'seat'], call: 1, path: ['rows', 0, 'seat'] }]]);
  // What cannot be a value read in the run is said, and judges nothing.
  const says = async (body) => { const x = await at(body); return [x.status, x.category, x.reason]; };
  const value = (v) => ({ type: 'derived', from: 'store-query', basis: 'b', value: { outcome: 'ok', data: v } });
  const get = (s) => s.call('store', 'ticket.byNo', { no: 'T-9' });
  assert.match((await says(async (s) => { const r = await get(s); s.check('c', r, value(s.read(r))); }))[2], /expects a value read from the answer that it checks/);
  assert.match((await says(async (s) => { const r = await get(s); s.check('c', { ...r, data: r.data.rows[0].seat }, value(s.read(r, 'rows[0].seat'))); }))[2], /expects a value read from the answer that it checks/);
  assert.match((await says(async (s) => { const r = await get(s); s.check('c', await get(s), { ...value(s.read(r)), type: 'specified' }); }))[2], /a value read in the run is derived, not specified/);
  assert.match((await says(async (s) => { const r = await get(s); s.check('c', await get(s), value({ price: s.read(r, 'rows[0].price') * 2 })); }))[2], /goes into an expectation or an input as it is/);
  assert.match((await says(async (s) => { s.read({ outcome: 'ok', data: 1, callIndex: 0 }); }))[2], /s\.read takes an observation that s\.call or s\.compare of this scenario returned/);
  assert.match((await says(async (s) => { s.read(await get(s), 'rows.[0]'); }))[2], /use keys joined by "\."/);
  assert.deepEqual(await says(async (s) => { s.read(await get(s), 'rows[1].seat'); }), ['blocked', 'tooling', 'store ticket.byNo: its answer holds no rows[1].seat, so there is nothing to read']);
  assert.match((await says(async (s) => { s.read(await s.call('store', 'ticket.byNo', { no: 'none' })); }))[2], /its answer is the business error GONE/);
  run.finish();
  const file = path.join(out, 'results.json'), codes = () => recheckResults(file, { runId }).problems.map((p) => p.code);
  assert.deepEqual(codes(), []);
  // The record of a read, the value or the place edited afterwards: the evidence differs from its pin, and the value from its record.
  const evFile = path.join(out, e.evidence), kept = fs.readFileSync(evFile, 'utf8');
  for (const edit of [(v) => { v.calls[1].stdout.data.rows[0].seat = '12B'; }, (v) => { v.checks[0].expected.data.seat = '12B'; }, (v) => { v.checks[0].reads[0].path = ['rows', 0, 'price']; }, (v) => { v.calls[1].input.no = 'T-8'; }, (v) => { v.calls[1].reads[0].call = 1; }]) {
    const v = JSON.parse(kept);
    edit(v);
    fs.writeFileSync(evFile, JSON.stringify(v));
    assert.ok(codes().includes('evidence-changed') && codes().includes('read-mismatch'), String(edit));
  }
});
