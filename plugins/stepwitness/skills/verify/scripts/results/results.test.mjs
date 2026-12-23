import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { holds, seeded } from '../testing/random.mjs';
import { countStatuses, coverage, hiddenTotals, loadInventory, mergeFiles, reachedResults, readActions, summaryLines, writeReached, FORMAT } from './results.mjs';
import { openRun } from '../interface-check/core.mjs';
import { runCheck } from '../capture-check/core.mjs';
import { blanketClaims, withConclusion } from './conclusion.mjs';
import { closePlan, closeRun } from './close.mjs';
import { pinPlan } from '../plan-check/pin.mjs';
import { parseCloseArgs } from './cli.mjs';
import { parseLedgerFields } from './cli.mjs';
import { PROPERTIES, createScope, effectsProblems, effectsText, idsAt, openBoundary, readLedger, writeFacts } from './boundary.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'results-'));
const write = (dir, name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
const results = (scenarios, declaredCovers = []) => ({ format: FORMAT, run: { declaredCovers }, scenarios });
const sc = (id, layer, status, covers, triggered = true, flags = []) => ({ id, title: id, layer, kind: 'read', status, covers, triggered, flags });
const INVENTORY = { items: [
  { id: 'OP1', kind: 'operation', name: 'one' }, { id: 'OP2', kind: 'operation', name: 'two' },
  { id: 'OP3', kind: 'operation', name: 'three' }, { id: 'C1', kind: 'control', name: 'button', triggers: ['OP1'] },
] };

test('countStatuses counts every status, the selection, and passes where both sides failed', () => {
  const c = countStatuses([sc('A', 'interface', 'passed', [], true, ['both-failed']), sc('B', 'page', 'failed', []), sc('C', 'page', 'skipped', [])]);
  assert.deepEqual(c, { passed: 1, failed: 1, blocked: 0, unverified: 0, skipped: 1, passedBothFailed: 1, selected: 3 });
});

test('coverage without an inventory totals only the declared IDs and says so', () => {
  const c = coverage([sc('A', 'interface', 'passed', ['OP1']), sc('B', 'interface', 'skipped', ['OP2'], false)], undefined, ['OP1', 'OP2']);
  assert.match(c.basis, /^scenarios-only/);
  assert.deepEqual(c.operation, { tested: 1, total: 2, untested: ['OP2'] });
  assert.deepEqual(c.uncovered, []);
});

test('coverage counts an item tested only when a covering scenario reached the system', () => {
  const c = coverage([sc('A', 'page', 'failed', ['C1', 'OP1']), sc('B', 'interface', 'blocked', ['OP2'], false)], INVENTORY);
  assert.deepEqual(c.operation, { tested: 1, total: 3, untested: ['OP2', 'OP3'] });
  assert.deepEqual(c.control, { tested: 1, total: 1, untested: [] });
  assert.deepEqual(c.byLayer.interface.operation.tested, 0);
  assert.deepEqual(c.uncovered, ['OP3']);
});

test('loadInventory rejects items without id, name or a known kind, and duplicate IDs', () => {
  const dir = tmp();
  assert.equal(loadInventory(write(dir, 'ok.json', INVENTORY)).items.length, 4);
  assert.throws(() => loadInventory(write(dir, 'kind.json', { items: [{ id: 'X', name: 'x', kind: 'page' }] })), /kind operation\|control/);
  assert.throws(() => loadInventory(write(dir, 'dup.json', { items: [{ id: 'X', name: 'x', kind: 'operation' }, { id: 'X', name: 'y', kind: 'operation' }] })), /duplicate id X/);
});

test('summaryLines names the both-failed subset of passed and the per-layer split', () => {
  const s = [sc('A', 'interface', 'passed', ['OP1'], true, ['both-failed']), sc('B', 'page', 'passed', ['C1'])];
  const lines = summaryLines({ counts: countStatuses(s), coverage: coverage(s, INVENTORY) });
  assert.match(lines[0], /^selected 2: passed 2, .*\(passed includes 1 where target and reference both failed the business operation\)$/);
  assert.ok(lines.some((l) => l.startsWith('  interface: ')) && lines.some((l) => l.startsWith('  page: ')));
});

test('mergeFiles combines layers into one tested/total and exits 0 only when every scenario passed', () => {
  const dir = tmp();
  const a = write(dir, 'a.json', results([sc('A1', 'interface', 'passed', ['OP1']), sc('A2', 'interface', 'passed', ['OP2'])], ['OP1', 'OP2']));
  const b = write(dir, 'b.json', results([sc('P1', 'page', 'passed', ['C1', 'OP1'])], ['C1']));
  const inv = write(dir, 'inv.json', INVENTORY);
  const out = path.join(dir, 'merged.json'), lines = [];
  assert.equal(mergeFiles({ paths: [a, b], inventory: inv, out, log: (l) => lines.push(l) }), 0);
  const m = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(m.format, FORMAT);
  assert.deepEqual(m.run.merged, [a, b]);
  assert.deepEqual(Object.keys(m.countsByLayer).sort(), ['interface', 'page']);
  assert.deepEqual(m.coverage.operation, { tested: 2, total: 3, untested: ['OP3'] });
  assert.ok(lines.includes('  page: selected 1, passed 1, failed 0, blocked 0, unverified 0, skipped 0'));
  const f = write(dir, 'f.json', results([sc('F1', 'page', 'failed', ['C1'])]));
  assert.equal(mergeFiles({ paths: [a, f], log: () => {} }), 1);
});

test('mergeFiles re-anchors each evidence path on the merged file, whatever directory each input sits in', () => {
  const dir = tmp();
  const put = (sub, id, layer) => {
    fs.mkdirSync(path.join(dir, sub, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, 'evidence', 'observation.json'), JSON.stringify({ id }));
    return write(path.join(dir, sub), 'results.json', results([{ ...sc(id, layer, 'passed', ['OP1']), evidence: 'evidence/observation.json' }, sc(`${id}-bare`, layer, 'passed', ['OP1'])]));
  };
  const page = put('page', 'P1', 'page'), iface = put(path.join('runs', 'interface'), 'A1', 'interface');
  const out = path.join(dir, 'merged.json');
  assert.equal(mergeFiles({ paths: [page, iface], out, log: () => {} }), 0);
  const m = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(m.scenarios.map((s) => [s.id, s.evidence]), [
    ['P1', 'page/evidence/observation.json'], ['P1-bare', undefined],
    ['A1', 'runs/interface/evidence/observation.json'], ['A1-bare', undefined],
  ]);
  for (const s of m.scenarios.filter((x) => x.evidence)) assert.equal(JSON.parse(fs.readFileSync(path.resolve(dir, s.evidence), 'utf8')).id, s.id);
  // Merging the merged file again from another directory keeps the paths resolvable.
  fs.mkdirSync(path.join(dir, 'final'));
  const again = path.join(dir, 'final', 'all.json');
  mergeFiles({ paths: [out], out: again, log: () => {} });
  assert.deepEqual(JSON.parse(fs.readFileSync(again, 'utf8')).scenarios.filter((x) => x.evidence).map((s) => s.evidence), ['../page/evidence/observation.json', '../runs/interface/evidence/observation.json']);
});

test('mergeFiles rejects an empty list and a file in another format', () => {
  const dir = tmp();
  assert.throws(() => mergeFiles({ paths: [], log: () => {} }), /at least one results file/);
  const bad = write(dir, 'bad.json', { format: 'other' });
  assert.throws(() => mergeFiles({ paths: [bad], log: () => {} }), /format is other, expected scenario-results\/1/);
});

test('cli: merge exit codes and usage', () => {
  const dir = tmp();
  const cli = (...a) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...a], { encoding: 'utf8' });
  const a = write(dir, 'a.json', results([sc('A1', 'interface', 'passed', ['OP1'])]));
  const f = write(dir, 'f.json', results([sc('F1', 'page', 'failed', ['OP1'])]));
  assert.equal(cli('merge', a).status, 0);
  assert.equal(cli('merge', a, f).status, 1);
  const none = cli('merge');
  assert.equal(none.status, 2);
  assert.match(none.stderr, /merge needs at least one results file/);
  assert.equal(cli('other').status, 2);
  assert.equal(cli('merge', '--out').status, 2);
});

test('reachedResults makes one triggered unverified record that covers each reached ID once; a control counts by an action record, not by the list', () => {
  const acted = { operated: ['C1'], rejected: [], skipped: [] };
  const r = reachedResults({ ids: ['C1', 'OP1', 'C1'], actions: acted, inventory: INVENTORY, now: 'T' });
  assert.equal(r.format, FORMAT);
  assert.equal(r.scenarios.length, 1);
  const [s] = r.scenarios;
  assert.deepEqual([s.id, s.layer, s.kind, s.status, s.triggered], ['REACHED/page', 'page', 'read', 'unverified', true]);
  assert.deepEqual(s.covers, ['C1', 'OP1']);
  assert.deepEqual(r.run.declaredCovers, ['C1', 'OP1']);
  assert.deepEqual(r.coverage.control, { tested: 1, total: 1, untested: [] });
  assert.deepEqual([r.run.controls.operated, r.run.controls.listedOnly, r.run.inventoryItems], [['C1'], [], INVENTORY.items.length]);
  assert.equal(s.coverageOnly, true);
  assert.deepEqual([r.counts.unverified, r.counts.selected], [0, 0]);
  // The list alone names the control: it is kept apart and not counted.
  const listed = reachedResults({ ids: ['C1', 'OP1'], inventory: INVENTORY, now: 'T' });
  assert.deepEqual([listed.scenarios[0].covers, listed.run.controls.listedOnly, listed.coverage.control], [['OP1'], ['C1'], { tested: 0, total: 1, untested: ['C1'] }]);
  // Without an inventory the kind of an ID is not known, and the list is taken as it is.
  assert.deepEqual(reachedResults({ ids: ['C1', 'OP1'], now: 'T' }).scenarios[0].covers, ['C1', 'OP1']);
  assert.equal(reachedResults({ ids: ['X'], id: 'EXP-1', layer: 'interface', evidence: 'explore/findings.md' }).scenarios[0].evidence, 'explore/findings.md');
});

test('readActions counts a control by an action with a value and evidence that exists; an empty value, missing evidence and a skip with its reason are kept apart', () => {
  const dir = tmp(), file = path.join(dir, 'actions.jsonl');
  fs.writeFileSync(path.join(dir, 'snap1.yml'), 'snapshot');
  fs.writeFileSync(path.join(dir, 'capture.jsonl'), '{}\n{}\n');
  const lines = (...records) => fs.writeFileSync(file, [{ format: 'control-actions/1' }, ...records].map((r) => JSON.stringify(r)).join('\n') + '\n');
  lines(
    { control: 'C1', action: 'fill', value: 'fund A', evidence: 'capture.jsonl:2' },
    { control: 'C2', action: 'fill', value: '', evidence: 'snap1.yml' },
    { control: 'C3', action: 'click', evidence: 'gone.png' },
    { control: 'C4', action: 'click' },
    { control: 'C5', action: ' ', evidence: 'snap1.yml' },
    { control: 'C6', skipped: 'would delete a record this run does not own' },
    { control: 'C7', action: 'click', evidence: 'snap1.yml' },
    { control: 'C7', action: 'fill', value: [], evidence: 'snap1.yml' },
    { control: 'C8', skipped: 'not shown' },
    { control: 'C8', action: 'select', value: 2, evidence: 'snap1.yml#3' },
  );
  const a = readActions(file);
  assert.deepEqual(a.operated, ['C1', 'C7', 'C8']);
  assert.deepEqual(a.rejected, [{ id: 'C2', why: 'the action set an empty value' }, { id: 'C3', why: 'the evidence gone.png does not exist' }, { id: 'C4', why: 'the record cites no evidence' }, { id: 'C5', why: 'the record names no action' }]);
  assert.deepEqual(a.skipped, [{ id: 'C6', reason: 'would delete a record this run does not own' }]);
  fs.writeFileSync(file, '{"control":"C1","action":"click","evidence":"snap1.yml"}\n');
  assert.throws(() => readActions(file), /first line must be the header/);
  lines({ action: 'click' });
  assert.throws(() => readActions(file), /actions\.jsonl:2: a record names its control/);
  lines({ control: 'C1', skipped: '' });
  assert.throws(() => readActions(file), /skipped gives the reason/);
});

test('reachedResults rejects an empty list and, with an inventory, an unknown ID', () => {
  assert.throws(() => reachedResults({ ids: [] }), /at least one inventory item ID/);
  assert.throws(() => reachedResults({ ids: ['C1', 'C9'], inventory: INVENTORY }), /not in the inventory: C9/);
});

test('writeReached reads an items file and the action records, and the merge counts the operated controls as tested', () => {
  const dir = tmp();
  const items = path.join(dir, 'reached.txt');
  fs.writeFileSync(items, '# explorer reached\r\nC1\r\n\r\nOP2\n');
  const out = path.join(dir, 'reached.json');
  const said = [];
  assert.equal(writeReached({ items, inventory: write(dir, 'inv.json', INVENTORY), out, log: (l) => said.push(l) }), 0);
  assert.deepEqual([JSON.parse(fs.readFileSync(out, 'utf8')).scenarios[0].covers, said.at(-1)], [['OP2'], 'controls: 0 operated by an action record, 1 only listed and not counted, 0 with an action that does not count, 0 left alone with a reason']);
  const actions = path.join(dir, 'actions.jsonl');
  fs.writeFileSync(path.join(dir, 'snap.yml'), 'snapshot');
  fs.writeFileSync(actions, '{"format":"control-actions/1"}\n{"control":"C1","action":"fill","value":"x","evidence":"snap.yml"}\n');
  assert.equal(writeReached({ items, actions, inventory: path.join(dir, 'inv.json'), out, runId: 'feat/20261215-0100', log: () => {} }), 0);
  const written = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([written.scenarios[0].covers, written.receipt.runId, written.receipt.inputs.map((i) => i.role)], [['C1', 'OP2'], 'feat/20261215-0100', ['items', 'actions', 'inventory']]);
  assert.throws(() => writeReached({ out, log: () => {} }), /reached needs --items FILE or --actions FILE/);
  const cap = write(dir, 'cap.json', results([sc('CAP/one', 'page', 'passed', ['OP1'])], ['OP1']));
  const merged = path.join(dir, 'merged.json');
  const lines = [];
  assert.equal(mergeFiles({ paths: [cap, out], inventory: path.join(dir, 'inv.json'), out: merged, log: (l) => lines.push(l) }), 0);
  const m = JSON.parse(fs.readFileSync(merged, 'utf8'));
  assert.deepEqual([m.counts.selected, m.counts.passed, m.counts.unverified], [1, 1, 0]);
  assert.ok(lines.includes('coverage only, not in the status counts: 1 record(s)'));
  assert.equal(mergeFiles({ paths: [out], log: () => {} }), 1);
  assert.deepEqual(m.coverage.control, { tested: 1, total: 1, untested: [] });
  assert.deepEqual(m.coverage.operation, { tested: 2, total: 3, untested: ['OP3'] });
});

test('cli: reached writes its file and exits 0; missing or bad arguments exit 2', () => {
  const dir = tmp();
  const cli = (...a) => spawnSync(process.execPath, [path.join(here, 'cli.mjs'), ...a], { encoding: 'utf8' });
  const items = path.join(dir, 'reached.txt');
  fs.writeFileSync(items, 'C1\n');
  const inv = write(dir, 'inv.json', INVENTORY);
  const out = path.join(dir, 'reached.json');
  const ok = cli('reached', '--items', items, '--inventory', inv, '--out', out);
  assert.equal(ok.status, 0);
  assert.ok(fs.existsSync(out));
  assert.equal(cli('reached', '--items', items).status, 2);
  assert.equal(cli('reached', '--out', out).status, 2);
  assert.equal(cli('reached', '--items', items, '--out', out, '--layer', 'other').status, 2);
  assert.equal(cli('reached', '--items', items, '--out', out, 'extra').status, 2);
  fs.writeFileSync(items, 'C9\n');
  assert.match(cli('reached', '--items', items, '--inventory', inv, '--out', out).stderr, /not in the inventory: C9/);
});

const hid = (rule, p, count) => ({ name: 'result', status: 'passed', hidden: [{ rule, path: p, count }] });
const withChecks = (id, checks) => ({ ...sc(id, 'interface', 'passed', []), checks });

test('countStatuses leaves coverage-only records out of every status, the subsets and the selection', () => {
  const c = countStatuses([sc('A', 'page', 'passed', []), { ...sc('R', 'page', 'unverified', ['C1']), coverageOnly: true }]);
  assert.deepEqual(c, { passed: 1, failed: 0, blocked: 0, unverified: 0, skipped: 0, passedBothFailed: 0, selected: 1 });
});

test('summaryLines names coverage-only records only when there are some', () => {
  const plain = [sc('A', 'page', 'passed', ['C1'])];
  const base = summaryLines({ counts: countStatuses(plain), coverage: coverage(plain, INVENTORY), scenarios: plain });
  assert.ok(!base.some((l) => l.startsWith('coverage only')));
  const s = [...plain, { ...sc('R', 'page', 'unverified', ['OP1']), coverageOnly: true }];
  const lines = summaryLines({ counts: countStatuses(s), coverage: coverage(s, INVENTORY), scenarios: s });
  assert.match(lines[0], /^selected 1: passed 1,/);
  assert.ok(lines.includes('coverage only, not in the status counts: 1 record(s)'));
});

test('hiddenTotals sums hidden differences per rule and path and counts the scenarios that have them', () => {
  const t = hiddenTotals([
    withChecks('A', [hid('ignore', 'l[].x', 3), hid('ignore', 'l[].x', 2)]),
    withChecks('B', [hid('ignore', 'l[].x', 1), hid('paths', 'meta', 1)]),
    withChecks('C', [{ name: 'result', status: 'passed' }]),
    sc('D', 'page', 'passed', []),
  ]);
  assert.deepEqual(t, [{ rule: 'ignore', path: 'l[].x', count: 6, scenarios: 2 }, { rule: 'paths', path: 'meta', count: 1, scenarios: 1 }]);
  assert.deepEqual(hiddenTotals([sc('E', 'page', 'passed', [])]), []);
});

test('summaryLines prints one line per hidden rule and path from run.hidden, and none without it', () => {
  const s = [sc('A', 'interface', 'passed', [])];
  const r = { counts: countStatuses(s), coverage: coverage(s, undefined), scenarios: s };
  const without = summaryLines(r);
  const lines = summaryLines({ ...r, run: { hidden: [{ rule: 'ignore', path: 'items[].code', count: 668, scenarios: 35 }] } });
  assert.deepEqual(lines.slice(0, without.length), without);
  assert.deepEqual(lines.slice(without.length), ['hidden by compare rules: ignore items[].code -- 668 difference(s) in 35 scenario(s)']);
});

test('mergeFiles sums hidden differences across files into run.hidden and prints them; without any it adds neither', () => {
  const dir = tmp();
  const a = write(dir, 'a.json', results([withChecks('A1', [hid('ignore', 'l[].x', 2)])]));
  const b = write(dir, 'b.json', results([withChecks('B1', [hid('ignore', 'l[].x', 5)])]));
  const out = path.join(dir, 'merged.json'), lines = [];
  assert.equal(mergeFiles({ paths: [a, b], out, log: (l) => lines.push(l) }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).run.hidden, [{ rule: 'ignore', path: 'l[].x', count: 7, scenarios: 2 }]);
  assert.ok(lines.includes('hidden by compare rules: ignore l[].x -- 7 difference(s) in 2 scenario(s)'));
  const plain = write(dir, 'p.json', results([sc('P1', 'page', 'passed', [])]));
  const out2 = path.join(dir, 'merged2.json'), lines2 = [];
  mergeFiles({ paths: [plain], out: out2, log: (l) => lines2.push(l) });
  assert.equal('hidden' in JSON.parse(fs.readFileSync(out2, 'utf8')).run, false);
  assert.ok(!lines2.some((l) => l.startsWith('hidden')));
});

// ---------- invariant, on seeded random directory layouts ----------

test('invariant: every evidence path in a merged file resolves from that file, wherever the inputs and the output sit', async () => {
  const R = seeded(21);
  await holds(25, () => {
    const dir = tmp();
    const where = () => path.join(dir, ...Array.from({ length: R.int(3) }, () => R.pick(['page', 'interface', 'runs', 'x'])), `d${R.int(1e6)}`);
    const inputs = Array.from({ length: 1 + R.int(3) }, (_, i) => {
      const d = where();
      fs.mkdirSync(path.join(d, 'evidence'), { recursive: true });
      fs.writeFileSync(path.join(d, 'evidence', 'e.json'), JSON.stringify({ id: `S${i}` }));
      return write(d, 'results.json', results([{ ...sc(`S${i}`, 'page', 'passed', []), evidence: 'evidence/e.json' }]));
    });
    const outDir = where();
    fs.mkdirSync(outDir, { recursive: true });
    mergeFiles({ paths: inputs, out: path.join(outDir, 'merged.json'), log: () => {} });
    const wrong = JSON.parse(fs.readFileSync(path.join(outDir, 'merged.json'), 'utf8')).scenarios
      .filter((s) => { const f = path.resolve(outDir, s.evidence); return !fs.existsSync(f) || JSON.parse(fs.readFileSync(f, 'utf8')).id !== s.id; });
    return wrong.length && `${wrong.length} of ${inputs.length} evidence path(s) do not resolve to their own file, e.g. ${wrong[0].evidence}`;
  });
});

// ---------- close ----------

const RUN = 'feat/20261214-0100';
const OK = { outcome: 'ok', data: { n: 1 }, raw: 'n=1' };
const slashes = (p) => p.split(path.sep).join('/');

/** A workspace in a fresh directory: .stepwitness with its ignore file, a scenarios directory with an inventory and a case table, and an empty run directory. */
function workspace(items = [{ id: 'OP1', kind: 'operation', name: 'one', call: 'one' }, { id: 'OP2', kind: 'operation', name: 'two', call: 'two' }]) {
  const ws = path.join(tmp(), '.stepwitness');
  const run = path.join(ws, 'runs', ...RUN.split('/')), scen = path.join(ws, 'scenarios', 'feat');
  fs.mkdirSync(run, { recursive: true });
  fs.mkdirSync(scen, { recursive: true });
  fs.writeFileSync(path.join(ws, '.gitignore'), '*\n');
  return { ws, run, scen, inv: write(scen, 'inventory.json', { items }), cases: write(scen, 'cases.json', { cases: [] }) };
}
const runFile = (w, over = {}) => write(w.run, 'run.json', { format: 'verify-run/1', id: RUN, request: { text: 'verify the two queries', mode: 'run' },
  scope: { layers: ['interface'], inventory: slashes(path.relative(w.run, w.inv)) }, targets: [{ environment: 'local stub', entry: 'rpc', shared: false }], ...over });
/** One runner pass into `out`: a scenario per operation in `outputs`, each expecting n = 1. */
async function attempt(w, out, outputs, covers = (op) => [op === 'one' ? 'OP1' : 'OP2']) {
  const run = openRun({ outDir: path.join(w.run, out), log: () => {}, runId: RUN, target: 'local stub',
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { app: { fn: async ({ operation }) => outputs[operation] } } });
  for (const op of Object.keys(outputs)) {
    await run.scenario({ id: op.toUpperCase(), title: op, kind: 'read', covers: covers(op) }, async (s) => {
      s.check('n', await s.call('app', op, {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } });
    });
  }
  run.finish(loadInventory(w.inv));
  if (!w.bareHarness) cite(w, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/${out}/results.json))`);
}
/** Append a line to the workspace's harness file. */
function cite(w, line) {
  fs.mkdirSync(path.join(w.ws, 'harness'), { recursive: true });
  fs.appendFileSync(path.join(w.ws, 'harness', 'HARNESS.md'), `${line}\n`);
}
const close = (w, o = {}) => closeRun({ run: w.run, log: () => {}, ...o });
const gaps = (r) => r.summary.items.filter((i) => i.kind === 'gap');
const topics = (r) => [...new Set(gaps(r).map((i) => i.topic))].sort();
const report = (w, text = '# Report\n\nBoth queries hold.\n') => { const f = path.join(w.run, 'report.md'); fs.writeFileSync(f, text); return f; };

test('close: a report alone is no delivery; the layer the request names has nothing behind it, and a directory with no run file says so', () => {
  const w = workspace();
  runFile(w);
  report(w);
  const r = close(w);
  assert.deepEqual([r.exitCode, r.summary.completeness, topics(r)], [1, 'unverifiable', ['layers', 'verdicts']]);
  assert.match(gaps(r).find((i) => i.topic === 'layers').detail, /names the interface layer; the run directory holds no results of it/);
  const checked = close(w, { mode: 'check' });
  assert.equal(checked.exitCode, 1);
  assert.match(gaps(checked).find((i) => i.topic === 'delivery').detail, /no formal delivery/);
  // A layer the run says it left out, with the reason, is stated work and not a missing piece.
  const stated = workspace();
  runFile(stated, { scope: { layers: ['page', 'interface'], noInventory: 'the user named two operations', exclusions: [{ what: 'layer:page', reason: 'the page is not deployed yet' }, { what: 'layer:interface', reason: 'the service is down' }] } });
  const s = close(stated);
  assert.deepEqual([topics(s), s.summary.unfinished.length], [['verdicts'], 2]);
  const bare = workspace();
  assert.deepEqual(topics(close(bare)), ['request', 'verdicts']);
  fs.writeFileSync(path.join(bare.run, 'run.json'), JSON.stringify({ format: 'verify-run/1', id: RUN, request: { text: 'x', mode: 'run' }, scope: { layers: [] }, targets: [] }));
  assert.deepEqual(gaps(close(bare)).map((i) => i.topic), ['request', 'request', 'verdicts']);
});

test('close: a run with receipted results closes clean; final seals it, and a check then finds a changed report or an added file', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: OK });
  const r = close(w);
  assert.deepEqual([r.exitCode, r.summary.completeness, r.summary.counts.selected, r.summary.counts.passed], [0, 'verified-complete', 2, 2]);
  assert.deepEqual([r.summary.coverage.operation.tested, r.summary.coverage.operation.total], [2, 2]);
  assert.ok(r.summary.items.some((i) => i.kind === 'verified' && i.topic === 'repeatable checks'));
  assert.match(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8'), /^- Scenarios: selected 2: passed 2, failed 0, blocked 0, unverified 0, skipped 0$/m);
  assert.throws(() => close(w, { mode: 'final' }), /--final needs --report/);
  assert.throws(() => close(w, { mode: 'final', report: path.join(w.ws, 'elsewhere.md') }), /not a file/);
  const rep = report(w);
  const done = close(w, { mode: 'final', report: rep });
  assert.deepEqual([done.exitCode, done.summary.mode, done.summary.report.path], [0, 'final', 'report.md']);
  assert.throws(() => close(w), /delivered and sealed/);
  const same = close(w, { mode: 'check' });
  assert.deepEqual([same.exitCode, same.summary.items.at(-1).topic, same.summary.items.at(-1).kind], [0, 'delivery', 'verified']);
  fs.appendFileSync(rep, 'One more claim.\n');
  fs.writeFileSync(path.join(w.run, 'late.txt'), 'added after delivery');
  const later = close(w, { mode: 'check' });
  assert.deepEqual([later.exitCode, later.summary.completeness, gaps(later).find((i) => i.topic === 'delivery').ids], [1, 'unverifiable', ['report.md: changed', 'late.txt: added']]);
});

test('close: a retry of a scenario is listed and counted once; a first failure stays the verdict, an attempt that never reached the system gives way', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'first', { one: { outcome: 'ok', data: { n: 2 }, raw: 'n=2' }, two: { outcome: 'unavailable', reason: 'dial timeout' } });
  await attempt(w, 'retry', { one: OK, two: OK });
  const { summary, exitCode } = close(w);
  assert.deepEqual([summary.counts.selected, summary.counts.failed, summary.counts.passed, summary.counts.blocked], [2, 1, 1, 0]);
  assert.deepEqual(summary.retried.map((r) => [r.id, r.counted, r.attempts.map((a) => a.status)]),
    [['ONE', 'first/results.json', ['failed', 'passed']], ['TWO', 'retry/results.json', ['blocked', 'passed']]]);
  // A failure with its evidence is a finding, not a gap in the delivery.
  assert.deepEqual([exitCode, summary.completeness], [0, 'verified-complete']);
});

test('close: an operation is reached by a call and not by a declaration; reach and finished cases are counted apart', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK }, () => ['OP1', 'OP2']);
  const { summary, exitCode } = close(w);
  assert.deepEqual([summary.coverage.operation.tested, summary.coverage.operation.untested], [1, ['OP2']]);
  assert.deepEqual(summary.perOperation.map((o) => [o.id, o.reached, o.cases.judged, o.cases.total]), [['OP1', true, 1, 1], ['OP2', false, 1, 1]]);
  assert.deepEqual([exitCode, summary.completeness, summary.unfinished], [0, 'verified-with-unfinished', ['operation OP2: not reached']]);
  // An inventory that names no call cannot tell the two apart: the count stands on the declaration, and the summary says so.
  const plain = workspace([{ id: 'OP1', kind: 'operation', name: 'one' }, { id: 'OP2', kind: 'operation', name: 'two' }]);
  runFile(plain);
  await attempt(plain, 'interface', { one: OK }, () => ['OP1', 'OP2']);
  const p = close(plain).summary;
  assert.deepEqual([p.coverage.operation.tested, p.coverage.byDeclaration], [2, ['OP1', 'OP2']]);
  assert.ok(p.items.some((i) => i.kind === 'judgment' && i.topic === 'scope' && /declares it/.test(i.detail)));
  assert.throws(() => loadInventory(write(tmp(), 'inv.json', { items: [{ id: 'A', kind: 'operation', name: 'a', call: 7 }] })), /call is an operation name/);
});

test('close: blocked scenarios are unfinished work beside full reach, and a run of skips alone verified nothing', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: OK });
  await attempt(w, 'more', { two: { outcome: 'unavailable', reason: 'dial timeout' } }, () => ['OP2']);
  // The second pass uses another ID for its blocked scenario, so it is a scenario of its own and not a retry.
  const file = path.join(w.run, 'more', 'results.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).scenarios[0].status, 'blocked');
  const { summary } = close(w);
  assert.deepEqual([summary.coverage.operation.tested, summary.coverage.operation.total, summary.completeness], [2, 2, 'verified-complete']);
  const lone = workspace();
  runFile(lone);
  await attempt(lone, 'interface', { two: { outcome: 'unavailable', reason: 'dial timeout' } });
  const l = close(lone).summary;
  assert.deepEqual([l.counts.blocked, l.completeness, l.unfinished], [1, 'verified-with-unfinished', ['TWO: blocked -- app two: dial timeout', 'operation OP1: not reached', 'operation OP2: not reached']]);
  // OP2 has a case that was selected and blocked; OP1 has none in this pass. A case that a --grep left out still counts as declared.
  const facts = fs.readFileSync(path.join(lone.run, 'delivery', 'facts.md'), 'utf8');
  assert.match(facts, /^## 结论\n\n\*\*没有发现失败，但没有验全：3 项没有完成或没有验到。\*\*/);
  assert.match(facts, /^Run feat\/20261214-0100: verified-with-unfinished -- what ran has evidence behind it; some of what the request called for is not done/m);
  assert.match(facts, /^  - OP1: not reached; cases judged 0\/0 \(no case covers it\)$/m);
  const skipped = workspace();
  runFile(skipped);
  const run = openRun({ outDir: path.join(skipped.run, 'interface'), log: () => {}, runId: RUN, grep: /^ONE$/, inputs: [{ role: 'inventory', path: skipped.inv }], adapters: { app: { fn: async () => OK } } });
  for (const [id, item, op] of [['ONE', 'OP1', 'one'], ['TWO', 'OP2', 'two']]) await run.scenario({ id, title: id, kind: 'read', covers: [item] }, async (s) => { s.check('n', await s.call('app', op, {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); });
  run.finish(loadInventory(skipped.inv));
  close(skipped);
  assert.match(fs.readFileSync(path.join(skipped.run, 'delivery', 'facts.md'), 'utf8'), /^  - OP2: not reached; cases judged 0\/0 \(a case covers it and did not run\)$/m);
});

const BAD = { outcome: 'ok', data: { n: 2 }, raw: 'n=2' };
const sealedAt = (w) => JSON.parse(fs.readFileSync(path.join(w.run, 'delivery', 'summary.json'), 'utf8'));

test('close: a report that claims a whole pass over a failure is not sealed; the conclusion at the head comes from the evidence', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: BAD, two: OK });
  const seal = (text) => close(w, { mode: 'final', report: report(w, text) }), said = () => fs.readFileSync(path.join(w.run, 'report.md'), 'utf8');
  for (const text of ['全部通过，可以上线。\n', '# 验收\n\n两条查询都通过。\n', '# Report\n\nAll 2 cases passed.\n']) {
    assert.throws(() => seal(text), /was not sealed, because it contradicts the evidence: line \d says ".*The evidence says: 有失败：1 条用例与预期不符。/s, text);
    assert.equal(said(), text);
  }
  assert.throws(() => seal('# 验收\n\n## 1. 结论\n\nONE 失败。\n'), /line 3 opens a conclusion of its own \("## 1\. 结论"\)/);
  assert.equal(fs.existsSync(path.join(w.run, 'delivery', 'summary.json')), false);
  assert.throws(() => close(w, { mode: 'final', report: write(w.run, 'report.html', {}) }), /the report is a Markdown file/);
  fs.rmSync(path.join(w.run, 'report.html'));
  // A block that somebody wrote or changed gives way to the one from the evidence.
  const forged = '# 验收\n\n<!-- stepwitness:conclusion 由 results close 写入，改动会被覆盖 -->\n## 结论\n\n**都通过。**\n<!-- /stepwitness:conclusion -->\n\n## 说明\n\nTWO 通过；ONE 多收了 1。\n';
  const done = seal(forged), text = said();
  assert.equal(done.exitCode, 0);
  assert.match(text, /^# 验收\n\n<!-- stepwitness:conclusion .*-->\n## 结论\n\n\*\*有失败：1 条用例与预期不符。\*\*\n\n- 用例共 2 条，通过 1，失败 1，受阻 0，未验证 0，跳过 0；接口到达 2\/2\n- 失败（1）：\n  - 用例 one：ONE：\{"n":1\} ← contract，实际 n 为 2\n/);
  assert.match(text, /<!-- \/stepwitness:conclusion -->\n\n## 说明\n\nTWO 通过；ONE 多收了 1。\n$/);
  assert.ok(!text.includes('都通过。'));
  assert.deepEqual([sealedAt(w).conclusion, close(w, { mode: 'check' }).exitCode], [{ state: 'failed', sentence: '有失败：1 条用例与预期不符。' }, 0]);
  // The page of facts opens with the same conclusion.
  assert.ok(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8').startsWith('## 结论\n\n**有失败：1 条用例与预期不符。**\n'));
  // A delivery of an earlier version: its report was compared with nothing, and the check says so.
  const file = path.join(w.run, 'delivery', 'summary.json');
  write(path.dirname(file), 'summary.json', { ...sealedAt(w), standard: undefined });
  const older = close(w, { mode: 'check' });
  assert.equal(older.exitCode, 0);
  assert.ok(older.summary.items.some((i) => i.kind === 'judgment' && /delivered before the close wrote the conclusion of the report/.test(i.detail)));
});

test('close: the conclusion follows the facts: a gap, work left over, a pass with a limit and a whole pass each read differently', async () => {
  const real = { targets: [{ environment: 'local stub', entry: 'rpc', shared: false, simulated: [] }] };
  const at = async (outputs, over = real, touch = () => {}) => { const w = workspace(); runFile(w, over); await attempt(w, 'interface', outputs); touch(w); return w; };
  const claim = '# 报告\n\n全部通过，可以上线。\n', states = {};
  for (const [name, w] of Object.entries({
    passed: await at({ one: OK, two: OK }),
    left: await at({ one: OK }),
    limited: await at({ one: OK, two: OK }, { targets: [{ ...real.targets[0], simulated: ['login'] }] }),
    gap: await at({ one: OK, two: OK }, real, (w) => fs.rmSync(path.join(w.ws, 'harness'), { recursive: true })),
  })) {
    const { state, sentence } = close(w).summary.conclusion;
    states[name] = [state, sentence];
    if (name === 'passed') assert.equal(close(w, { mode: 'final', report: report(w, claim) }).exitCode, 0);
    else assert.throws(() => close(w, { mode: 'final', report: report(w, claim) }), /contradicts the evidence/, name);
  }
  assert.deepEqual(states, {
    passed: ['passed', '要求验的 2 条用例都通过：系统的答复与用例断言一致。'],
    left: ['incomplete', '没有发现失败，但没有验全：1 项没有完成或没有验到。'],
    limited: ['incomplete', '没有发现失败，但没有验全：2 条通过的用例证据受限。'],
    gap: ['unverifiable', '无法核实：有 1 处核对缺口，没有证据支撑的部分不能当作通过。'],
  });
});

test('conclusion: it goes after the title and keeps the rest of the file as it was; a claim is a whole one, not one about a part', () => {
  const c = { state: 'failed', sentence: 's', lines: ['- l'] }, crlf = withConclusion('\uFEFF# T\r\n\r\ntext\r\n', c);
  assert.match(crlf, /^# T\r\n\r\n<!--[^\n]*-->\r\n## 结论\r\n\r\n\*\*s\*\*\r\n\r\n- l\r\n<!--[^\n]*-->\r\n\r\ntext\r\n$/);
  assert.equal(withConclusion(crlf, c), crlf);
  assert.match(withConclusion('---\ntitle: x\n---\n\n# T\ntext\n', c), /^---\ntitle: x\n---\n\n# T\n\n<!--/);
  assert.match(withConclusion('text\n', c), /^<!--[^]*-->\n\ntext\n$/);
  assert.throws(() => withConclusion(crlf.replace(/<!-- \/stepwitness:conclusion -->/, ''), c), /only one of the two marks/);
  for (const t of ['全部通过', '- **所有 34 条用例均通过**', '均已通过', '| 结果 | 全部验证通过 |', '> 本轮验收通过', '修好了。可以上线', '建议直接上线', 'Everything passed.', 'All checks passed', 'It is ready to ship', 'S1 失败，全部通过', '所有 34 条用例都已通过验证', '结果均符合预期']) assert.equal(blanketClaims(t).length, 1, t);
  for (const t of ['S1、S2 通过，S3 失败', '除 S3 外全部通过', 'S3 失败，其余全部通过', '并非所有用例都通过', '不可以上线', '修好 S3 后，可以上线', '全部通过后再发布', '通过率 80%', '所有通过的用例见附表', '是否可以上线由你定', 'Not all cases passed', 'All other cases passed', 'It is ready to ship once S3 is fixed', '```\n全部通过\n```', '均未通过', 'S1 到 S5 全部通过', '所有请求都通过网关发出', '接口均通过 RPC 调用', 'All requests pass through the gateway']) assert.deepEqual(blanketClaims(t), [], t);
});

test('conclusion: what the product lets its users publish is no go-ahead to ship, and a pass that names its part is no whole one', () => {
  const said = (list, n) => assert.deepEqual(list.filter((t) => blanketClaims(t).length !== n), []);
  said(['用户可以发布评论', '管理员能发布公告', '系统允许发布草稿', '用户可以发布', '作者可以直接发布文章', '可以发布 **公告**', '可以发布“公告”', '草稿可以发布到首页', '允许发布、撤回公告', '商家可以上线商品', '- 可以发布的内容见附表', 'Users are ok to release a draft'], 0);
  said(['可以发布', '**可以发布**', '本次改动可以发布', '该版本可以正式发布', '可以发布到生产环境', '可以发布 v1.2.0', '可以发布这个版本', '验收完成可以发布', '可以上线（见附录）', '退款流程可以上线', '可以上线了', '| 结论 | 可以发布 |', '功能正常，建议发布', '没有问题，可以放心上线', 'It is ready to release now', 'Safe to deploy to production'], 1);
  said(['读接口都通过，写接口失败', '查询类用例全部通过', '所有查询类用例均通过', '登录和支付均通过', '核心流程全部通过', '| 查询 | 全部通过 |', '所有字段与预期一致', 'All read endpoints passed, the write failed'], 0);
  said(['用例全部通过', '接口和页面全部通过', '本次验收合格', '经过测试，34 条用例已全部通过', '测试结果显示全部通过', '| 结论 | 全部通过 |', 'All 34 test cases have passed successfully'], 1);
  // A part with a number is false when fewer passed.
  const counted = (t, passed) => blanketClaims(t, passed).length;
  assert.deepEqual([counted('两条查询都通过', 1), counted('两条查询都通过', 2), counted('二条查询都通过', 1), counted('All 3 read cases passed', 2), counted('3 条写接口用例全部通过', 3)], [1, 0, 1, 1, 0]);
  // The name of the whole report is no part of it.
  said(['# 手续费验收\n\n手续费用例全部通过', '# 手续费：全部通过'], 1);
  said(['# 手续费验收\n\n手续费查询用例全部通过'], 0);
});

test('close: results written by hand and a verdict edited after the run are gaps, each named', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: { outcome: 'ok', data: { n: 2 }, raw: 'n=2' } });
  const file = path.join(w.run, 'interface', 'results.json');
  const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
  edited.scenarios[1].status = 'passed';
  fs.writeFileSync(file, JSON.stringify(edited));
  const r = close(w);
  assert.equal(r.exitCode, 1);
  assert.ok(gaps(r).find((i) => i.topic === 'evidence').ids.some((x) => x.startsWith('record-status-mismatch TWO')));
  const hand = workspace();
  runFile(hand);
  fs.mkdirSync(path.join(hand.run, 'interface'));
  write(path.join(hand.run, 'interface'), 'results.json', results([{ ...sc('ONE', 'interface', 'passed', ['OP1']), expectationSources: ['specified'] }]));
  const h = close(hand);
  assert.match(gaps(h).find((i) => i.topic === 'evidence').detail, /has no receipt: a hand-written file or one of an earlier version/);
  assert.equal(h.summary.completeness, 'unverifiable');
});

test('close --check with the caller\'s request: another run, another text or a dropped layer is named; a missing directory is no delivery', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: OK });
  close(w, { mode: 'final', report: report(w) });
  const ask = (request) => close(w, { mode: 'check', request });
  const good = ask({ id: RUN, text: ' verify the two queries ', layers: ['interface'] });
  assert.deepEqual([good.exitCode, good.summary.items.find((i) => i.topic === 'request').kind], [0, 'verified']);
  assert.match(gaps(ask({ id: 'feat/another' }))[0].detail, /is run "feat\/another"; this directory is run/);
  assert.match(gaps(ask({ text: 'verify the page too' }))[0].detail, /request text on record differs/);
  assert.match(gaps(ask({ layers: ['page', 'interface'] }))[0].detail, /names the page layer; the run's scope does not/);
  const req = write(tmp(), 'request.json', { id: RUN });
  const gone = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'close', '--run', path.join(w.ws, 'runs', 'feat', 'never'), '--check', '--request', req], { encoding: 'utf8' });
  assert.deepEqual([gone.status, gone.stdout.trim().startsWith('no delivery:')], [1, true]);
  assert.throws(() => parseCloseArgs(['--run', w.run]), /exactly one of/);
  assert.throws(() => parseCloseArgs(['--run', w.run, '--preview', '--request', req]), /--request goes with --check/);
});

// ---------- close: harness recipes, targets and the place of the workspace ----------

/** One runner pass of one read through the named adapter, into `out` of the run `id` of workspace `w`. Returns the results file. */
async function pass(w, { id = RUN, out = 'interface', adapter = 'app', target = 'local stub', reply = OK } = {}) {
  const dir = path.join(w.ws, 'runs', ...id.split('/')), outDir = path.join(dir, out);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'run.json'))) runFile({ ...w, run: dir }, { id, targets: [{ environment: target, entry: 'rpc', shared: false }] });
  const run = openRun({ outDir, log: () => {}, runId: id, target, inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { [adapter]: { fn: async () => reply } } });
  await run.scenario({ id: 'ONE', title: 'one', kind: 'read', covers: ['OP1', 'OP2'] }, async (s) => {
    s.check('n', await s.call(adapter, 'one', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } });
  });
  run.finish(loadInventory(w.inv));
  return path.join(outDir, 'results.json');
}
const items = (r, topic, kind) => r.summary.items.filter((i) => i.topic === topic && (!kind || i.kind === kind));
const oneOp = () => workspace([{ id: 'OP1', kind: 'operation', name: 'one', call: 'one' }]);

test('close: an entry that answered needs a harness line that cites a record of it; a status with no record, a missing record and a missing file are named', async () => {
  const w = oneOp();
  runFile(w);
  await pass(w);
  // No harness file at all.
  const none = close(w);
  assert.deepEqual([none.exitCode, topics(none)], [1, ['harness']]);
  assert.match(items(none, 'harness')[0].detail, /harness\/HARNESS\.md is missing; the run used 1 entry/);
  assert.deepEqual(items(none, 'harness')[0].ids, ['local stub via adapter app: interface/results.json can support it']);
  assert.deepEqual(none.summary.entries, [{ target: 'local stub', adapter: 'app', files: ['interface/results.json'] }]);
  // The harness still says the entry never ran, and another line says verified with nothing behind it.
  cite(w, '| local stub | rpc | not run |');
  cite(w, 'Doctor: the health call answers. verified 2026-12-01');
  const stale = close(w);
  assert.match(items(stale, 'harness', 'gap')[0].detail, /an entry answered in this run, and no line of harness\/HARNESS\.md that holds verified YYYY-MM-DD cites/);
  assert.doesNotMatch(items(stale, 'harness', 'gap')[0].detail, /cite no file/);
  // A line that cites the record and does not say verified is no claim.
  cite(w, `Drive: see [results](../runs/${RUN}/interface/results.json); the recipe below was not run again`);
  assert.equal(items(close(w), 'harness', 'gap').length, 1);
  // A verified claim whose record is gone proves nothing, and its line is named.
  cite(w, `Drive: verified 2026-12-02 ([results](../runs/${RUN}/gone/results.json))`);
  const dead = close(w);
  assert.match(items(dead, 'harness', 'gap')[0].detail, /line\(s\) 4 cite no file of a run that exists/);
  // A directory is no record.
  cite(w, `Drive: verified 2026-12-03 ([evidence](../runs/${RUN}/interface/evidence))`);
  assert.equal(items(close(w), 'harness', 'gap').length, 1);
  // The results file of the call, or an evidence file kept beside it, is one.
  const evidence = fs.readdirSync(path.join(w.run, 'interface', 'evidence'))[0];
  cite(w, `Drive: one call through the app adapter. verified 2026-12-14 (\`runs/${RUN}/interface/evidence/${evidence}\`)`);
  const proven = close(w);
  assert.deepEqual([proven.exitCode, items(proven, 'harness').map((i) => i.kind)], [0, ['verified']]);
  assert.match(items(proven, 'harness')[0].detail, /local stub via adapter app: harness\/HARNESS\.md line 6 cites a record in which it answered/);
});

test('close: a recipe proven for one entry does not cover another entry of the same environment, and an earlier run can prove the entry used now', async () => {
  const w = oneOp();
  const earlier = 'feat/20261210-0900';
  await pass(w, { id: earlier, adapter: 'http' });
  cite(w, `Drive over HTTP. verified 2026-12-10 ([results](../runs/${earlier}/interface/results.json))`);
  runFile(w);
  await pass(w, { adapter: 'rpc' });
  const other = close(w);
  assert.deepEqual([topics(other), items(other, 'harness')[0].ids], [['harness'], ['local stub via adapter rpc: interface/results.json can support it']]);
  // The same adapter on the same target, proven by the earlier run, needs no new line.
  await pass(w, { out: 'again', adapter: 'http' });
  const both = close(w);
  assert.deepEqual(items(both, 'harness').map((i) => [i.kind, /adapter (\w+)/.exec(i.kind === 'gap' ? i.ids[0] : i.detail)[1]]), [['verified', 'http'], ['gap', 'rpc']]);
  // The same adapter on another target is another entry.
  const far = oneOp();
  await pass(far, { id: earlier, adapter: 'http', target: 'test' });
  cite(far, `Drive over HTTP on test. verified 2026-12-10 ([results](../runs/${earlier}/interface/results.json))`);
  runFile(far);
  await pass(far, { adapter: 'http' });
  assert.deepEqual(topics(close(far)), ['harness']);
  // An entry whose every call was refused before it reached the system was not used.
  const idle = oneOp();
  runFile(idle);
  await pass(idle, { reply: { outcome: 'unavailable', reason: 'connection refused' } });
  assert.equal(items(close(idle), 'harness').length, 0);
});

test('close: each target of the run file has results behind it or is for the report to state, and a results file names a target of the run file', async () => {
  const w = oneOp();
  runFile(w, { targets: [{ environment: 'local stub', entry: 'rpc', shared: false }, { environment: 'local copy', entry: 'http, own script', shared: false }] });
  await attempt(w, 'interface', { one: OK });
  const r = close(w);
  assert.deepEqual([r.exitCode, items(r, 'targets').map((i) => i.kind)], [0, ['judgment']]);
  assert.match(items(r, 'targets')[0].detail, /run\.json names local copy via http, own script; no results file ran on it/);
  await pass(w, { out: 'elsewhere', target: 'test' });
  cite(w, `Drive on test. verified 2026-12-14 ([results](../runs/${RUN}/elsewhere/results.json))`);
  const unnamed = close(w);
  assert.deepEqual([topics(unnamed), items(unnamed, 'targets', 'gap')[0].ids], [['targets'], ['test']]);
});

test('close: the workspace is .stepwitness at the root of the repository; a nested one is a gap, --outside is on record, and what appeared beside it is listed', async () => {
  const repo = fs.realpathSync(tmp());
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return;
  fs.writeFileSync(path.join(repo, 'before.txt'), 'here before the run');
  const build = (base) => {
    const ws = path.join(base, '.stepwitness'), run = path.join(ws, 'runs', ...RUN.split('/')), scen = path.join(ws, 'scenarios', 'feat');
    fs.mkdirSync(run, { recursive: true });
    fs.mkdirSync(scen, { recursive: true });
    fs.writeFileSync(path.join(ws, '.gitignore'), '*\n');
    return { ws, run, scen, inv: write(scen, 'inventory.json', { items: [{ id: 'OP1', kind: 'operation', name: 'one', call: 'one' }] }), cases: write(scen, 'cases.json', { cases: [] }) };
  };
  // Nested under a task folder: the next session does not find it.
  const nested = build(path.join(repo, '.scratch'));
  runFile(nested);
  await attempt(nested, 'interface', { one: OK });
  const n = close(nested);
  assert.deepEqual([n.exitCode, topics(n), n.summary.outside], [1, ['workspace'], false]);
  assert.match(items(n, 'workspace', 'gap')[0].detail, /the workspace is \.scratch\/\.stepwitness; it belongs at the root of the repository as \.stepwitness/);
  const o = close(nested, { outside: true });
  assert.deepEqual([o.exitCode, o.summary.outside, items(o, 'workspace', 'gap').length], [0, true, 0]);
  assert.match(items(o, 'workspace', 'judgment')[0].detail, /closed with --outside; the run lies in \.scratch\/\.stepwitness, which is not \.stepwitness at the root of the repository: the report quotes where the user named this path/);
  assert.match(fs.readFileSync(path.join(nested.run, 'delivery', 'facts.md'), 'utf8'), /^- workspace: closed with --outside/m);
  fs.rmSync(path.join(repo, '.scratch'), { recursive: true });
  // At the root: no gap. A directory that appeared since the run started is for the report to state; a file from before is not.
  await new Promise((resolve) => setTimeout(resolve, 30));
  const root = build(repo);
  runFile(root);
  await attempt(root, 'interface', { one: OK });
  assert.deepEqual([topics(close(root)), items(close(root), 'workspace', 'judgment').length], [[], 0]);
  fs.mkdirSync(path.join(repo, 'notes'));
  fs.writeFileSync(path.join(repo, 'notes', 'draft.md'), 'written during the run');
  const s = close(root);
  assert.deepEqual([s.exitCode, items(s, 'workspace', 'judgment').map((i) => i.ids)], [0, [['notes/']]]);
});

test('close: only Git saying that there is no repository skips the Git checks; a Git that fails is a gap that quotes it', async () => {
  const init = (dir) => spawnSync('git', ['-C', dir, 'init', '-q'], { encoding: 'utf8' }).status === 0;
  const of = async (prepare) => {
    const w = workspace();
    runFile(w);
    await attempt(w, 'interface', { one: OK });
    prepare(path.dirname(w.ws), w);
    return w;
  };
  const outside = await of(() => {});
  assert.deepEqual([topics(close(outside)), items(close(outside), 'workspace', 'verified').length], [[], 1]);
  assert.match(items(close(outside), 'workspace', 'verified')[0].detail, /not in a Git work tree/);
  // The work tree's link to its repository is dead: Git fails, and the files may still enter a repository later.
  const broken = await of((root) => fs.writeFileSync(path.join(root, '.git'), 'gitdir: ./no-such-repository'));
  const b = close(broken);
  assert.deepEqual([b.exitCode, b.summary.completeness, topics(b), items(b, 'workspace', 'gap').length], [1, 'unverifiable', ['workspace'], 1]);
  assert.match(items(b, 'workspace', 'gap')[0].detail, /Git failed.*: fatal: \S/); // Git's own words, which differ between its versions
  if (!init(tmp())) return;
  // A project whose own ignore file names the workspace: nothing would be added.
  const byParent = await of((root) => { init(root); fs.writeFileSync(path.join(root, '.gitignore'), '.stepwitness/\n'); });
  assert.deepEqual(topics(close(byParent)), []);
  // A file of the workspace that is tracked and changed would be added, whatever the ignore files say; a held index lock is no obstacle to the check.
  const tracked = await of((root) => { init(root); fs.writeFileSync(path.join(root, '.stepwitness', 'kept.txt'), 'a'); spawnSync('git', ['-C', root, 'add', '-f', '.stepwitness/kept.txt']); fs.writeFileSync(path.join(root, '.git', 'index.lock'), ''); });
  assert.match(items(close(tracked), 'workspace', 'gap')[0].detail, /would add 1 path\(s\)/);
  // The repository is found, and the check fails on a damaged index.
  const damaged = await of((root) => { init(root); fs.writeFileSync(path.join(root, '.git', 'index'), 'not an index'); });
  const d = close(damaged);
  assert.deepEqual([d.exitCode, topics(d)], [1, ['workspace']]);
  assert.match(items(d, 'workspace', 'gap')[0].detail, /Git failed.*index/);
  // Git cannot be started: a gap in a repository, and nothing to check where no directory above is one.
  const repo = await of((root) => init(root)), bare = await of(() => {});
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.match(items(close(repo), 'workspace', 'gap')[0].detail, /Git failed.*ENOENT/);
    assert.deepEqual(topics(close(bare)), []);
  } finally { process.env.PATH = saved; }
});

test('close: scenario code that holds the ID of a run can judge only that run, and is a gap; a comment, a run marker passed in and another feature are not', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK });
  const code = (name, text, dir = w.scen) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  const found = () => items(close(w), 'repeatable checks', 'gap').flatMap((i) => i.ids);
  code('run.mjs', "// first seen in run feat/20261214-0100\nconst runId = process.argv[2]; // such as feat/20261214-0100\n");
  code('check.py', '# reads the evidence of 20261214-0100\nimport sys\nprint(sys.argv[1])\n');
  code('README.md', 'Last run: feat/20261214-0100\n');
  code('run.mjs', "const runId = 'other/20261214-0100';\n", path.join(w.ws, 'scenarios', 'other'));
  assert.deepEqual([found(), close(w).exitCode], [[], 0]);
  code('run.mjs', "import x from './x.mjs';\nconst runId = 'feat/20261214-0100';\n");
  code('adapter.py', "PREFIX = 'e2e-P202612140100/'\n", path.join(w.scen, 'lib'));
  assert.deepEqual([found(), close(w).exitCode, close(w).summary.completeness], [['feat/lib/adapter.py:1', 'feat/run.mjs:2'], 1, 'unverifiable']);
  // Code left from an earlier run of the workspace is no more repeatable than code of this one.
  fs.mkdirSync(path.join(w.ws, 'runs', 'feat', '20261213-0900'), { recursive: true });
  code('run.mjs', "const evidence = '../../runs/feat/20261213-0900/interface';\n");
  code('adapter.py', 'import sys\nPREFIX = sys.argv[1]\n', path.join(w.scen, 'lib'));
  assert.deepEqual(found(), ['feat/run.mjs:1']);
  // A delivery is judged by what it sealed: code that a later run wrote does not reopen it.
  code('run.mjs', 'const runId = process.argv[2];\n');
  assert.equal(close(w, { mode: 'final', report: report(w) }).exitCode, 0);
  code('run.mjs', "const runId = 'feat/20261214-0100';\n");
  assert.equal(close(w, { mode: 'check' }).exitCode, 0);
});

// ---------- close: plans ----------

const PLAN_TEXT = `# Approved writes

| ID | Write | Expected result |
|---|---|---|
| W-01 | create one order | SUCCESS, one row |
| W-02 | create a duplicate | DUPLICATE, no row |
| W-03 | cancel the order | CANCELLED |
| W-04 | export the orders | one file |
| W-05 | purge the orders | NEEDS-DECISION: the contract does not say |
`;
const PLAN_IDS = ['W-01', 'W-02', 'W-03', 'W-04', 'W-05'];
/** A plan beside the workspace's other files, pinned; with `check`, also checked: 'independent', 'self' or 'revised'. */
function pinned(w, check) {
  const dir = path.join(w.ws, 'plans', 'feat');
  fs.mkdirSync(dir, { recursive: true });
  const plan = path.join(dir, 'plan.md'), receipt = path.join(dir, 'plan.receipt.json'), record = path.join(dir, 'plan.check.md');
  fs.writeFileSync(plan, PLAN_TEXT);
  const first = pinPlan({ plan, out: receipt, ids: PLAN_IDS });
  if (check) {
    fs.writeFileSync(record, 'Read by a checker. Nothing can touch data the run did not create.\n');
    if (check === 'revised') fs.writeFileSync(plan, PLAN_TEXT.replace('one file', 'one file of 12 rows'));
    pinPlan({ plan, out: receipt, ids: PLAN_IDS, check: { checked: first.plan.sha256, record, independent: check !== 'self' } });
  }
  return { plan, receipt, record };
}
/** One runner pass with one read per scenario ID, into `out`. */
async function runIds(w, out, ids, { derived = false, from = derived ? 'store-query' : 'document' } = {}) {
  const run = openRun({ outDir: path.join(w.run, out), log: () => {}, runId: RUN, target: 'local stub', inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { app: { fn: async () => OK } } });
  for (const id of ids) {
    await run.scenario({ id, title: id, kind: 'read', covers: ['OP1'] }, async (s) => {
      s.check('n', await s.call('app', 'one', {}), { type: derived ? 'derived' : 'specified', basis: derived ? 'counted from the seed file' : 'contract', ...(from && { from }), value: { outcome: 'ok', data: { n: 1 } } });
    });
  }
  run.finish(loadInventory(w.inv));
  cite(w, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/${out}/results.json))`);
}
const planItems = (r, kind) => r.summary.items.filter((i) => i.topic === 'plan' && (!kind || i.kind === kind));

test('close --plan: a plan delivered on its own needs no run directory; the pinned version, its check and what the plan holds are reconciled', () => {
  const lines = [];
  const closeP = (p) => closePlan({ receipt: p.receipt, log: (l) => lines.push(l) });
  const good = closeP(pinned(oneOp(), 'independent'));
  assert.deepEqual([good.exitCode, good.summary.mode, good.summary.completeness, good.summary.ids.length], [0, 'plan', 'verified-complete', 5]);
  assert.deepEqual(planItems(good).map((i) => i.kind), ['verified', 'judgment', 'verified', 'judgment']);
  assert.match(lines[0], /^Plan plan\.md \(list, 5 ID\(s\)\): verified/);
  assert.match(planItems(good, 'judgment')[0].detail, /a list plan: its IDs were given by hand/);
  assert.deepEqual(planItems(good, 'judgment')[1].ids, ['W-05 (NEEDS-DECISION)']);
  // No check on record is a gap; a check by the author and a revision after the check are for the delivery to state.
  const unchecked = closeP(pinned(oneOp()));
  assert.deepEqual([unchecked.exitCode, planItems(unchecked, 'gap').map((i) => i.detail)], [1, ['no check of the plan is on record: pin it again with the check options after the check']]);
  const self = closeP(pinned(oneOp(), 'self'));
  assert.deepEqual([self.exitCode, planItems(self, 'judgment').some((i) => /checked by its author: the delivery says that no independent check was done/.test(i.detail))], [0, true]);
  const revised = closeP(pinned(oneOp(), 'revised'));
  assert.deepEqual([revised.exitCode, planItems(revised, 'judgment').some((i) => /revised after the check: the delivery says whether the checker confirmed the repairs/.test(i.detail))], [0, true]);
  // The plan changed after the pin: the check is of another version.
  const moved = pinned(oneOp(), 'independent');
  fs.appendFileSync(moved.plan, '| W-06 | added later | SUCCESS |\n');
  const m = closeP(moved);
  assert.deepEqual([m.exitCode, m.summary.completeness], [1, 'unverifiable']);
  assert.match(planItems(m, 'gap')[0].detail, /the plan plan\.md changed since the pin: pinned [0-9a-f]{12}, now [0-9a-f]{12}; the receipt and its check do not cover this version/);
  // Command line.
  const ok = pinned(oneOp(), 'independent');
  const cli = spawnSync(process.execPath, [path.join(here, 'cli.mjs'), 'close', '--plan', ok.receipt], { encoding: 'utf8' });
  assert.deepEqual([cli.status, cli.stdout.startsWith('Plan plan.md (list, 5 ID(s)): verified')], [0, true]);
  assert.throws(() => parseCloseArgs(['--plan', ok.receipt, '--preview']), /--plan closes a plan on its own/);
  assert.throws(() => closePlan({ receipt: path.join(path.dirname(ok.receipt), 'none.json'), log: () => {} }), /does not exist/);
});

test('close: a run that executes a plan accounts for every selected ID once, by a record or by a stated reason; a held ID that ran and a changed plan are named', async () => {
  const w = oneOp(), p = pinned(w, 'independent');
  const plan = (over = {}) => ({ plan: { receipt: slashes(path.relative(w.run, p.receipt)), selected: PLAN_IDS, ...over } });
  runFile(w, plan());
  await runIds(w, 'interface', ['W-01', 'W-02', 'W-03', 'R-01']);
  // Two selected IDs have neither a record nor a reason. A read outside the plan is no part of this.
  const lost = close(w);
  assert.deepEqual([lost.exitCode, topics(lost), planItems(lost, 'gap').map((i) => [i.detail, i.ids])], [1, ['plan'], [['selected, with no record and no stated reason for not running', ['W-04', 'W-05']]]]);
  // Each has a stated reason: the selection is the records and the reasons, with no ID in both.
  runFile(w, plan({ notRun: [{ id: 'W-04', reason: 'the export bucket was not granted' }, { id: 'W-05', reason: 'held: NEEDS-DECISION' }] }));
  const whole = close(w);
  assert.deepEqual([whole.exitCode, planItems(whole, 'gap').length, whole.summary.completeness], [0, 0, 'verified-with-unfinished']);
  assert.ok(planItems(whole, 'verified').some((i) => i.detail === '5 selected ID(s): 3 with a record, 2 with a stated reason for not running'));
  assert.deepEqual(whole.summary.unfinished.filter((u) => u.startsWith('W-0')), ['W-04: not run -- the export bucket was not granted', 'W-05: not run -- held: NEEDS-DECISION']);
  assert.deepEqual([whole.summary.plan.kind, whole.summary.plan.ids, whole.summary.plan.selected, whole.summary.plan.withRecord, whole.summary.plan.withReason], ['list', 5, 5, 3, 2]);
  assert.match(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8'), /^- Plan \(list [0-9a-f]{12}\): 5 of 5 ID\(s\) selected; 3 with a record, 2 with a stated reason for not running$/m);
  // An ID with a record and a reason is counted twice; an unknown ID and a reason for an unselected ID are named.
  runFile(w, plan({ selected: ['W-01', 'W-02', 'W-03', 'W-99'], notRun: [{ id: 'W-01', reason: 'skipped' }, { id: 'W-04', reason: 'not granted' }] }));
  assert.deepEqual(planItems(close(w), 'gap').map((i) => [i.detail.split(':')[0].split(',')[0], i.ids]), [['selected', ['W-99']], ['selected', ['W-99']], ['counted twice', ['W-01']], ['plan.notRun names an ID that is not selected', ['W-04']]]);
  // A held ID ran.
  runFile(w, plan({ notRun: [{ id: 'W-04', reason: 'not granted' }] }));
  await runIds(w, 'held', ['W-05']);
  const held = close(w);
  assert.deepEqual(planItems(held, 'gap').map((i) => [i.detail, i.ids]), [['ran although the plan holds it', ['W-05 (NEEDS-DECISION)']]]);
  // The plan was edited after the pin.
  fs.appendFileSync(p.plan, 'edited during the run\n');
  assert.ok(planItems(close(w), 'gap').some((i) => /do not cover this version/.test(i.detail)));
  // The run file's plan entry has a shape.
  const bad = oneOp();
  runFile(bad, { plan: { receipt: 'x.json', selected: [], notRun: [{ id: 'W-01' }] } });
  assert.deepEqual(gaps(close(bad)).filter((i) => i.topic === 'request').map((i) => i.detail.replace('run.json: ', '').split(' ')[0]), ['plan.selected', 'each']);
});

test('close: passes are counted by the kind of expectation behind them, and a derived expectation is for the report to explain', async () => {
  const w = oneOp();
  runFile(w);
  await runIds(w, 'interface', ['A', 'B']);
  const plain = close(w);
  assert.deepEqual([plain.summary.passedBySource, plain.summary.items.filter((i) => i.kind === 'judgment' && i.topic === 'verdicts').length], [{ specified: 2 }, 0]);
  await runIds(w, 'derived', ['C'], { derived: true });
  const d = close(w);
  assert.deepEqual([d.exitCode, d.summary.passedBySource], [0, { specified: 2, derived: 1 }]);
  assert.match(d.summary.items.find((i) => i.kind === 'judgment' && i.topic === 'verdicts').detail, /1 scenario\(s\) passed on a derived expectation: the report names what each value was derived from/);
  assert.match(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8'), /^- Passed, by expectation source: specified 2, derived 1$/m);
});

// ---------- close: the page layer ----------

const PAGE_ITEMS = [{ id: 'op:list', kind: 'operation', name: 'list' }, { id: 'C1', kind: 'control', name: 'fund filter' }, { id: 'C2', kind: 'control', name: 'delete button' }];
const minutesAgo = (n) => new Date(Date.UTC(2026, 11, 15, 1, 0, 0) - n * 60000).toISOString();
/**
 * A page run in a fresh workspace: a capture of one read judged by capture-check, the controls counted by `reached`
 * from `actions` (records) and `items` (a plain list), and a run file with an exploration of `minutes` out of 40.
 */
function pageRun({ actions = [{ control: 'C1', action: 'fill', value: 'fund A', evidence: 'snap.yml' }, { control: 'C2', skipped: 'it deletes a record this run does not own' }], items, minutes = 35, exploration, requests = [{ op: 'list', params: { page: 0 }, outcome: 'ok' }] } = {}) {
  const w = workspace(PAGE_ITEMS);
  const file = (name, text) => { const f = path.join(w.run, name); fs.writeFileSync(f, text); return f; };
  const capture = file('capture.jsonl', [{ format: 'request-capture/1' }, ...requests.map((r, i) => ({ ts: '2026-12-15T00:30:00Z', ref: { file: 'net.jsonl', line: i + 1 }, ...r }))].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const rules = write(w.scen, 'rules.json', { format: 'request-rules/1', source: 'specified', basis: 'contract', operations: { list: { fields: { page: { type: 'integer' } } }, ...(requests.some((r) => r.op === 'save') && { save: { kind: 'write', fields: {} } }) } });
  file('snap.yml', 'snapshot');
  file('anomalies.md', '# Anomalies\n');
  w.check = () => runCheck({ capture: [capture], rules, inventory: w.inv, out: path.join(w.run, 'capcheck'), target: 'local stub', runId: RUN, log: () => {} });
  w.reach = (acts = actions, list = items) => writeReached({
    actions: acts ? file('actions.jsonl', [{ format: 'control-actions/1' }, ...acts].map((r) => JSON.stringify(r)).join('\n') + '\n') : undefined,
    items: list ? file('reached.txt', list.join('\n') + '\n') : undefined,
    inventory: w.inv, out: path.join(w.run, 'reached-results.json'), runId: RUN, log: () => {} });
  w.check();
  w.reach();
  cite(w, `Drive the page. verified 2026-12-15 ([results](../runs/${RUN}/capcheck/results.json))`);
  w.file = (over = {}) => runFile(w, { scope: { layers: ['page'], inventory: slashes(path.relative(w.run, w.inv)) },
    exploration: exploration === null ? undefined : { startedAt: minutesAgo(minutes), endedAt: minutesAgo(0), timeboxMinutes: 40, record: 'anomalies.md', ...exploration }, ...over });
  w.file();
  return w;
}
const pageItems = (r, kind) => r.summary.items.filter((i) => i.topic === 'page' && (!kind || i.kind === kind));

test('close: a page run counts a control by the record of an action on it; one left alone has its reason, and the exploration and the requests are on record', () => {
  const w = pageRun();
  const r = close(w);
  assert.deepEqual([r.exitCode, topics(r), r.summary.completeness], [0, [], 'verified-with-unfinished']);
  assert.deepEqual(pageItems(r).map((i) => [i.kind, i.detail]), [
    ['verified', '2 control(s): 1 operated by an action record with evidence, 1 left alone with a reason'],
    ['verified', 'requests of the target: 1 reached the backend, 0 stopped by the write gate (they show what the page sends, not what the backend does); 0 of a reference'],
    ['verified', 'exploration: 35 of 40 minutes; anomaly list anomalies.md'],
  ]);
  assert.deepEqual([r.summary.coverage.control, r.summary.unfinished], [{ tested: 1, total: 2, untested: ['C2'] }, ['control C2: not reached -- it deletes a record this run does not own']]);
  assert.deepEqual(r.summary.perOperation.map((o) => [o.id, o.reached, o.layers]), [['op:list', true, ['page']]]);
  assert.match(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8'), /^  - op:list: reached \(page\); cases judged 1\/1$/m);
  // The record that only counts coverage is no entry of the harness, and the page entry needs its recipe like any other.
  assert.deepEqual(r.summary.entries, [{ target: 'local stub', adapter: null, files: ['capcheck/results.json'] }]);
});

test('close: a control named only in a list, an action that does not count, and a control with neither action nor reason are gaps', () => {
  const listed = pageRun({ actions: [{ control: 'C1', action: 'fill', value: 'fund A', evidence: 'snap.yml' }], items: ['C2'] });
  assert.deepEqual(pageItems(close(listed), 'gap').map((i) => [i.detail, i.ids]), [['named as operated in a list, with no record of an action; a control counts by an action record with evidence', ['C2']]]);
  const empty = pageRun({ actions: [{ control: 'C1', action: 'fill', value: '', evidence: 'snap.yml' }, { control: 'C2', action: 'click', evidence: 'missing.png' }] });
  assert.deepEqual(pageItems(close(empty), 'gap').map((i) => [i.detail, i.ids]), [['an action record that does not count, and no reason on record for leaving the control so', ['C1: the action set an empty value', 'C2: the evidence missing.png does not exist']]]);
  // The explorer is gone: the control stays not operated, and its reason goes on record.
  empty.reach([{ control: 'C1', action: 'fill', value: '', evidence: 'snap.yml' }, { control: 'C1', skipped: 'only an empty value was set, and the session ended' }, { control: 'C2', action: 'click', evidence: 'snap.yml' }]);
  const stated = close(empty);
  assert.deepEqual([pageItems(stated, 'gap').length, stated.summary.unfinished], [0, ['control C1: not reached -- only an empty value was set, and the session ended']]);
  const silent = pageRun({ actions: [{ control: 'C1', action: 'fill', value: 'fund A', evidence: 'snap.yml' }] });
  const s = close(silent);
  assert.deepEqual([s.exitCode, pageItems(s, 'gap').map((i) => [i.detail, i.ids])], [1, [['not operated, with no reason on record', ['C2']]]]);
  // An inventory with no control gives the page layer no denominator.
  const bare = workspace([{ id: 'op:list', kind: 'operation', name: 'list' }]);
  runFile(bare, { scope: { layers: ['page'], inventory: slashes(path.relative(bare.run, bare.inv)) } });
  assert.ok(pageItems(close(bare), 'gap').some((i) => /the inventory holds no control/.test(i.detail)));
});

test('close: an exploration that ended well before its timebox with controls left needs its reason; none on record is for the report to state', () => {
  const early = pageRun({ minutes: 12 });
  const e = close(early);
  assert.deepEqual([e.exitCode, pageItems(e, 'gap').map((i) => i.detail)], [1, ['the exploration ended after 12 of 40 minutes with 1 control(s) not operated, and no reason for the early end is on record']]);
  early.file({ exploration: { startedAt: minutesAgo(12), endedAt: minutesAgo(0), timeboxMinutes: 40, record: 'anomalies.md', endedEarly: 'the usage limit stopped the session' } });
  assert.ok(pageItems(close(early), 'verified').some((i) => i.detail === 'exploration: 12 of 40 minutes; ended early: the usage limit stopped the session; anomaly list anomalies.md'));
  // Every control operated: an early end leaves nothing behind.
  const done = pageRun({ minutes: 12, actions: [{ control: 'C1', action: 'fill', value: 'x', evidence: 'snap.yml' }, { control: 'C2', action: 'click', evidence: 'snap.yml' }] });
  assert.deepEqual([close(done).exitCode, close(done).summary.completeness], [0, 'verified-complete']);
  const none = pageRun({ exploration: null });
  const n = close(none);
  assert.deepEqual([n.exitCode, pageItems(n, 'judgment').map((i) => i.detail)], [0, ['the run records no exploration: the report says why the page was not explored']]);
  const lost = pageRun({ exploration: { record: 'gone.md' } });
  assert.ok(pageItems(close(lost), 'gap').some((i) => i.detail === 'the anomaly list gone.md of the exploration does not exist'));
  const bad = pageRun();
  bad.file({ exploration: { startedAt: 'yesterday', endedAt: minutesAgo(0), timeboxMinutes: 0 } });
  assert.deepEqual(gaps(close(bad)).filter((i) => i.topic === 'request').map((i) => i.detail.replace('run.json: ', '').split(' ')[0]), ['exploration.startedAt', 'exploration.timeboxMinutes', 'exploration.record']);
});

test('close: a capture verdict edited by hand, a hand-written capture record and two versions of the inventory are gaps; a request the gate stopped is for the report to state', () => {
  const w = pageRun();
  const f = path.join(w.run, 'capcheck', 'results.json'), r = JSON.parse(fs.readFileSync(f, 'utf8'));
  r.scenarios[0].status = 'failed';
  fs.writeFileSync(f, JSON.stringify(r));
  const edited = close(w);
  assert.deepEqual(gaps(edited).map((i) => [i.topic, i.ids]), [['evidence', ['verdict-mismatch CAP/list']]]);
  // A results file in the capture's ID space that no tool wrote.
  const hand = pageRun();
  fs.mkdirSync(path.join(hand.run, 'manual'));
  write(path.join(hand.run, 'manual'), 'results.json', results([sc('CAP/export', 'page', 'passed', ['op:list'])]));
  assert.match(gaps(close(hand)).find((i) => i.topic === 'evidence').detail, /manual\/results\.json has no receipt/);
  // The inventory grows after the judgment: the two files counted against different lists.
  const grown = pageRun();
  write(grown.scen, 'inventory.json', { items: [...PAGE_ITEMS, { id: 'C3', kind: 'control', name: 'added later' }] });
  grown.reach([{ control: 'C1', action: 'fill', value: 'x', evidence: 'snap.yml' }, { control: 'C2', skipped: 'not owned' }, { control: 'C3', action: 'click', evidence: 'snap.yml' }]);
  const g = close(grown);
  assert.deepEqual(gaps(g).map((i) => i.topic).sort(), ['evidence', 'scope']);
  assert.deepEqual(gaps(g).find((i) => i.topic === 'scope').ids, ['capcheck/results.json (3 items)', 'reached-results.json (4 items)']);
  grown.check();
  assert.deepEqual(topics(close(grown)), []);
  // A write that the gate stopped shows the request's shape and nothing about the backend.
  const gated = pageRun({ requests: [{ op: 'list', params: { page: 0 }, outcome: 'ok' }, { op: 'save', params: { name: 'a' }, blocked: true }] });
  const q = close(gated);
  assert.ok(pageItems(q, 'judgment').some((i) => /^requests of the target: 1 reached the backend, 1 stopped by the write gate/.test(i.detail)));
  assert.deepEqual(q.summary.entries.map((x) => x.files), [['capcheck/results.json']]);
});

// ---------- the write boundary ----------

const HOLD = Object.fromEntries(PROPERTIES.map((p) => [p, { holds: true, basis: [`${p}: read in OrderService`] }]));
const CREATE = (over = {}) => ({ id: 'E-create', target: 'test', entry: 'app', operation: 'create', trace: { verdict: 'writes', basis: ['OrderService.create inserts one row'] },
  effects: [{ landing: 'table orders', shared: true }], properties: HOLD, need: 'one order to read back and delete', records: 'creates', limits: { maxAttempts: 2, creates: 1 },
  cleanup: ['delete the order, then read it back'], ...over });
const GET = { id: 'E-get', target: 'test', entry: 'app', operation: 'get', trace: { verdict: 'read-only', basis: ['OrderService.get only selects'] } };
const DELETE = CREATE({ id: 'E-delete', operation: 'delete', records: 'own', need: 'remove the order this run created', limits: { maxAttempts: 2 }, cleanup: [] });
const call = (operation, over = {}) => ({ target: 'test', entry: 'app', operation, input: {}, scenario: 'W-01', ...over });
const idGuard = { 'app delete': (input) => ({ ok: true, ids: [input.id] }) };

/** A run directory on a shared target with the given effect facts, the texts of a request and its reply, and a checked plan. */
function writeRun(operations = [GET, CREATE(), DELETE], { shared = true, rule, check = 'independent' } = {}) {
  const w = workspace([{ id: 'OP1', kind: 'operation', name: 'create', call: 'create' }]);
  runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared, ...(shared && { restricted: false }) }] });
  w.effects = (ops, r = rule) => write(w.run, 'effects.json', { format: 'effects/1', ...(r && { rule: r }), operations: ops });
  w.effects(operations);
  w.request = path.join(w.run, 'request-A1.md');
  w.reply = path.join(w.run, 'reply-A1.md');
  fs.writeFileSync(w.request, 'May the run create one order on test and delete it?\n');
  fs.writeFileSync(w.reply, 'Yes.\n');
  w.plan = pinned(w, check);
  w.approve = (ops = ['E-create', 'E-delete'], extra = {}) => createScope({ runDir: w.run, operations: ops, basis: 'approval', request: w.request, reply: w.reply, plan: w.plan.receipt, ...extra });
  w.open = (o) => openBoundary(w.run, o);
  w.ledger = () => readLedger(w.run).records;
  return w;
}
const code = (d) => (d.ok ? 'ok' : d.code);

test('boundary: a read-only run has none; a call goes out only when its operation is traced, a traced read needs no scope and leaves no ledger', () => {
  const bare = workspace();
  runFile(bare);
  assert.equal(openBoundary(bare.run), null);
  const w = writeRun([GET, CREATE(), CREATE({ id: 'E-sync', operation: 'sync', trace: { verdict: 'unknown', basis: ['the job is outside the code at hand'] }, records: 'none', limits: { maxAttempts: 1 }, cleanup: [] })]);
  const b = w.open();
  assert.deepEqual(b.admit(call('get')), { ok: true, read: true, operation: 'E-get' });
  assert.equal(fs.existsSync(path.join(w.run, 'ledger.jsonl')), false);
  // An operation that nobody traced, one on another environment, a write and an unfinished trace: none is sent.
  assert.deepEqual(['list', 'create', 'sync'].map((op) => code(b.admit(call(op)))), ['no-trace', 'no-scope', 'no-scope']);
  assert.equal(code(b.admit(call('get', { target: 'prod' }))), 'no-trace');
  assert.match(b.admit(call('list')).reason, /not in effects\.json: trace it before the call/);
  // Facts that cannot be read stop everything, the reads too.
  fs.writeFileSync(path.join(w.run, 'effects.json'), '{ "format": "effects/1", "operations": [{ "id": "E-get" }] }');
  assert.equal(code(b.admit(call('get'))), 'facts');
});

test('boundary: effects.json states each write in full; what is missing is named', () => {
  const bad = (over) => effectsProblems({ format: 'effects/1', operations: [CREATE(over)] });
  assert.deepEqual(effectsProblems({ format: 'effects/1', operations: [GET, CREATE(), DELETE] }), []);
  assert.match(bad({ effects: [] })[0], /lists each place it lands/);
  assert.match(bad({ effects: [{ landing: 'table orders' }] })[0], /shared true or false/);
  assert.match(bad({ need: '' })[0], /why the run needs the call/);
  assert.match(bad({ limits: { creates: 1 } })[0], /cap on send attempts/);
  assert.match(bad({ limits: { maxAttempts: 2 } })[0], /how many records the run needs to create/);
  assert.match(bad({ cleanup: [] })[0], /removed and read back/);
  assert.match(bad({ records: 'any' })[0], /records must be/);
  assert.match(bad({ properties: { own: { holds: true } } })[0], /holds with no basis/);
  assert.match(bad({ trace: { verdict: 'writes', basis: [] } })[0], /where the trace was read/);
  assert.match(bad({ limits: { maxAttempts: 2, creates: 1, rejectionsAreLimit: true } })[0], /needs limits\.expectedRejections/);
  assert.match(effectsProblems({ format: 'effects/1', operations: [GET, GET] }).join('|'), /used twice.*listed twice/);
  assert.match(effectsProblems({ format: 'effects/1', rule: { source: 'AGENTS.md' }, operations: [GET] })[0], /states where/);
});

test('boundary: an approval needs the request, the reply and, on something shared, a checked plan; the version is written once and its hash goes on the ledger', () => {
  const w = writeRun();
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create'], basis: 'approval', reply: w.reply, plan: w.plan.receipt }), /needs the request as a file/);
  fs.writeFileSync(w.reply, '  \n');
  assert.throws(() => w.approve(), /needs the reply as a file/);
  fs.writeFileSync(w.reply, 'Yes.\n');
  assert.throws(() => w.approve(['E-create'], { plan: undefined }), /needs the formal plan and its check/);
  assert.throws(() => w.approve(['E-get']), /traced read-only: it needs no scope/);
  assert.throws(() => w.approve(['E-none']), /lists no operation E-none/);
  const unchecked = writeRun(undefined, { check: null });
  assert.throws(() => unchecked.approve(), /has no check on record/);
  const a1 = w.approve();
  assert.deepEqual([a1.version, a1.scope.basis.kind, a1.scope.operations.map((o) => [o.id, o.shared, o.limits.maxAttempts]), a1.scope.plan.independent],
    ['A1', 'approval', [['E-create', true, 2], ['E-delete', true, 2]], true]);
  assert.deepEqual(w.ledger().map((r) => [r.seq, r.type, r.version, r.operations]), [[1, 'scope', 'A1', ['E-create', 'E-delete']]]);
  assert.equal(w.approve(['E-create']).version, 'A2');
  // A version edited after it was fixed stops every write of the run.
  fs.writeFileSync(a1.file, fs.readFileSync(a1.file, 'utf8').replace('"maxAttempts": 2', '"maxAttempts": 9'));
  const d = w.open().admit(call('create'));
  assert.deepEqual([d.code, /scope A1: it changed after it was fixed/.test(d.reason)], ['scope-changed', true]);
  // A version put there by hand is not one.
  const forged = writeRun();
  fs.mkdirSync(path.join(forged.run, 'scope'));
  fs.writeFileSync(path.join(forged.run, 'scope', 'A1.json'), JSON.stringify({ ...a1.scope, run: RUN }));
  assert.match(forged.open().admit(call('create')).reason, /the ledger holds no record of it/);
});

test('boundary: the project rule is a basis only with its source in the project and all four properties held; a local basis covers nothing shared', () => {
  const rule = { source: 'AGENTS.md', quote: 'This project adopts the four-property rule for its test environment.' };
  const w = writeRun();
  // Four properties filled in as held do not adopt the rule.
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create'], basis: 'rule' }), /declares no rule: the project has not adopted/);
  w.effects([GET, CREATE(), DELETE], rule);
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create'], basis: 'rule' }), /source AGENTS\.md does not exist in the project/);
  fs.writeFileSync(path.join(w.ws, '..', 'AGENTS.md'), '# Rules\n\nSomething else.\n');
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create'], basis: 'rule' }), /does not hold the quoted sentence/);
  fs.writeFileSync(path.join(w.ws, '..', 'AGENTS.md'), '# Rules\n\nThis project adopts the four-property\nrule for its test environment.\n');
  w.effects([GET, CREATE({ properties: { ...HOLD, recoverable: { holds: null } } }), DELETE], rule);
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create', 'E-delete'], basis: 'rule' }), /E-create: a property fails, is not confirmed or has no basis; put the operation into an authorization request/);
  w.effects([GET, CREATE(), DELETE], rule);
  const a1 = createScope({ runDir: w.run, operations: ['E-create'], basis: 'rule' });
  assert.deepEqual([a1.scope.basis, a1.scope.plan], [{ kind: 'rule', ...rule }, null]);
  assert.equal(code(w.open().admit(call('create'))), 'ok');
  // The declaration is withdrawn from the project: the version no longer sends.
  fs.writeFileSync(path.join(w.ws, '..', 'AGENTS.md'), '# Rules\n');
  assert.equal(code(w.open().admit(call('create'))), 'basis');
  assert.throws(() => createScope({ runDir: w.run, operations: ['E-create'], basis: 'local' }), /land on something shared: a local basis does not cover them/);
  // A local process that writes a shared store is held as shared.
  const local = writeRun([CREATE({ effects: [{ landing: 'local table', shared: false }, { landing: 'shared cache', shared: true }] })], { shared: false });
  assert.throws(() => createScope({ runDir: local.run, operations: ['E-create'], basis: 'local' }), /land on something shared/);
  const own = writeRun([CREATE({ effects: [{ landing: 'local table', shared: false }] })], { shared: false });
  assert.equal(createScope({ runDir: own.run, operations: ['E-create'], basis: 'local' }).scope.operations[0].shared, false);
  assert.equal(code(own.open().admit(call('create'))), 'ok');
});

test('boundary: a competing admission during the guard cannot spend the same attempt', () => {
  const w = writeRun();
  w.approve();
  const other = w.open();
  let competing;
  const owner = w.open({ guards: { 'app create': () => {
    try { competing = other.admit(call('create')); } catch (e) { competing = e; }
    return true;
  } } });
  const first = owner.admit(call('create'));
  assert.match(competing.message, /run is busy/);
  assert.equal(first.callId, 'C-1');
  assert.equal(other.admit(call('create')).code, 'unsettled');
  owner.settle(first.callId, { outcome: 'unknown' });
  assert.throws(() => other.settle(first.callId, { outcome: 'not-sent' }), /already has a result/);
  assert.deepEqual(w.ledger().map((r) => r.type), ['scope', 'attempt', 'result']);
});

test('boundary: the attempt is on the ledger before the call and holds its quota; retries count, and an outcome that is not known stops the next attempt until the state is read back', () => {
  const w = writeRun();
  w.approve();
  const b = w.open();
  assert.deepEqual(b.admit(call('create', { dry: true })), { ok: true, operation: 'E-create', scope: 'A1' });
  assert.equal(w.ledger().length, 1);
  const first = b.admit(call('create', { input: { name: 'run-1' } }));
  assert.deepEqual([first.ok, first.callId, first.scope], [true, 'C-1', 'A1']);
  assert.deepEqual(w.ledger().slice(-1).map((r) => [r.type, r.callId, r.scope, r.operation, r.scenario, /^[0-9a-f]{64}$/.test(r.input)]), [['attempt', 'C-1', 'A1', 'E-create', 'W-01', true]]);
  // The call is out and nothing came back: a crash here leaves exactly this.
  assert.deepEqual([code(b.admit(call('create'))), /C-1: it is not known whether the earlier attempt took effect/.test(b.admit(call('create')).reason)], ['unsettled', true]);
  b.settle('C-1', { outcome: 'unknown', detail: 'adapter timed out after 60000 ms' });
  assert.equal(code(b.admit(call('create'))), 'unsettled');
  assert.throws(() => b.record('read-back', { callId: 'C-1', found: 0 }), /evidence names where the read is kept/);
  b.record('read-back', { callId: 'C-1', found: 0, evidence: 'interface/evidence/W-01.json' });
  assert.equal(code(b.admit(call('create'))), 'unsettled');
  assert.throws(() => b.record('read-back', { callId: 'C-1', found: 1, resolution: 'absent-final', evidence: 'wrong' }), /absent-final/);
  b.record('read-back', { callId: 'C-1', found: 0, resolution: 'absent-final', evidence: 'terminal cancellation of the original request' });
  const second = b.admit(call('create'));
  assert.equal(second.callId, 'C-2');
  b.settle('C-2', { outcome: 'answered' });
  // The quota is not returned: two attempts went out under a cap of two.
  assert.deepEqual([code(b.admit(call('create'))), /2 of 2 send attempt\(s\) are used/.test(b.admit(call('create')).reason)], ['attempts', true]);
  // An attempt that the caller never sent does not count.
  const other = writeRun();
  other.approve();
  const o = other.open(), c1 = o.admit(call('delete', { ids: [] , dry: true }));
  assert.equal(c1.code, 'no-guard');
  const n1 = o.admit(call('create'));
  o.settle(n1.callId, { outcome: 'not-sent', detail: 'adapter did not start' });
  const n2 = o.admit(call('create'));
  o.settle(n2.callId, { outcome: 'answered' });
  assert.equal(code(o.admit(call('create', { dry: true }))), 'ok');
  assert.throws(() => o.settle('C-9', { outcome: 'answered' }), /no attempt C-9 is on the ledger/);
  assert.throws(() => o.settle('C-1', { outcome: 'sent' }), /outcome must be one of/);
});

test('boundary: what was fixed is what is sent; a changed limit, landing, shared flag, reply, plan or guard needs a new version', () => {
  const w = writeRun();
  const guards = path.join(w.ws, 'harness', 'guards.mjs');
  fs.mkdirSync(path.dirname(guards), { recursive: true });
  fs.writeFileSync(guards, 'export default {};\n');
  w.approve(['E-create', 'E-delete'], { guards });
  const b = w.open({ guardsFile: guards });
  const refused = (re, how = b) => { const d = how.admit(call('create', { dry: true })); assert.equal(d.ok, false, re); assert.match(d.reason, re); return d.code; };
  assert.equal(code(b.admit(call('create', { dry: true }))), 'ok');
  // The number was approved as 2: a table edited to 5 afterwards does not stretch the approval.
  w.effects([GET, CREATE({ limits: { maxAttempts: 5, creates: 1 } }), DELETE]);
  assert.equal(refused(/E-create is no longer what scope A1 fixed \(its limits\): fix a new version/), 'facts-changed');
  w.effects([GET, CREATE({ effects: [{ landing: 'table orders', shared: true }, { landing: 'shared cache', shared: true }] }), DELETE]);
  refused(/where it lands/);
  w.effects([GET, CREATE({ records: 'none' }), DELETE]);
  refused(/which records it may touch/);
  w.effects([GET, CREATE(), DELETE]);
  runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared: false }] });
  refused(/whether the target is shared/);
  runFile(w, { targets: [{ environment: 'staging', entry: 'rpc', shared: true }] });
  refused(/names target test; run\.json does not/);
  runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared: true }] });
  fs.writeFileSync(w.reply, 'Yes, and anything else you need.\n');
  assert.equal(refused(/scope A1: the reply it cites is gone or changed/), 'basis');
  fs.writeFileSync(w.reply, 'Yes.\n');
  fs.appendFileSync(w.plan.plan, '| W-06 | drop the table | gone |\n');
  refused(/its plan no longer matches the receipt/);
  fs.writeFileSync(w.plan.plan, PLAN_TEXT);
  refused(/it was fixed with the guards .*guards\.mjs; this run loads none/, w.open());
  fs.writeFileSync(guards, 'export default { "app create": () => true };\n');
  refused(/the guards changed after it was fixed/);
  // A new version on a new basis covers the changed facts, and the attempts made before still count.
  fs.writeFileSync(guards, 'export default {};\n');
  const c1 = b.admit(call('create'));
  b.settle(c1.callId, { outcome: 'answered', rejected: true });
  w.effects([GET, CREATE({ limits: { maxAttempts: 2, creates: 1, expectedRejections: 1, rejectionsAreLimit: true } }), DELETE]);
  refused(/its limits/);
  assert.equal(w.approve(['E-create']).version, 'A2');
  assert.equal(refused(/1 business rejection\(s\) reached the limit the scope states/, w.open()), 'rejections');
});

test('boundary: a call may touch only records that this run created and still holds, or that the scope names; on something shared the project guard reads them from the input', () => {
  const w = writeRun([GET, CREATE({ limits: { maxAttempts: 3, creates: 1 } }), DELETE, CREATE({ id: 'E-pin', operation: 'pin', records: { fixed: ['F-1'] }, limits: { maxAttempts: 2 }, cleanup: [] })]);
  w.approve(['E-create', 'E-delete', 'E-pin']);
  // No guard: the tool cannot tell which record the input names, so the shared change stays blocked.
  assert.deepEqual([w.open().admit(call('delete', { ids: ['N-1'] })).code, /with no check of the input before sending, the write stays blocked/.test(w.open().admit(call('delete', { ids: ['N-1'] })).reason)], ['no-guard', true]);
  const b = w.open({ guards: { ...idGuard, 'app pin': (input) => ({ ok: true, ids: [input.id] }), 'app create': (input) => (input.name?.startsWith('run-') ? true : 'the name does not carry the run marker') } });
  assert.match(b.admit(call('create', { input: { name: 'order' } })).reason, /the project's guard refused the input: the name does not carry the run marker/);
  assert.match(b.admit(call('delete', { input: { id: 'X-9' } })).reason, /X-9: not a record that this run created and registered/);
  const made = b.admit(call('create', { input: { name: 'run-1' } }));
  b.settle(made.callId, { outcome: 'answered' });
  // The caller's own claim does not replace what the guard read from the input.
  assert.equal(b.admit(call('delete', { input: { id: 'X-9' }, ids: ['N-1'] })).code, 'records');
  b.register(made.callId, 'N-1');
  assert.deepEqual([code(b.admit(call('create', { input: { name: 'run-2' } }))), /1 of 1 needed record\(s\) are created/.test(b.admit(call('create', { input: { name: 'run-2' } })).reason)], ['creates', true]);
  const gone = b.admit(call('delete', { input: { id: 'N-1' } }));
  assert.deepEqual([gone.ok, w.ledger().slice(-1)[0].ids], [true, ['N-1']]);
  b.settle(gone.callId, { outcome: 'answered' });
  b.record('cleaned', { id: 'N-1', callId: gone.callId });
  // A removed record is still this run's: its absence may be read back through an operation that changes state.
  assert.equal(code(b.admit(call('delete', { input: { id: 'N-1' }, dry: true }))), 'ok');
  assert.deepEqual([b.admit(call('pin', { input: { id: 'F-2' } })).code, code(b.admit(call('pin', { input: { id: 'F-1' }, dry: true })))], ['records', 'ok']);
  // A guard that throws, answers later or answers anything but true does not pass.
  for (const g of [() => { throw new Error('boom'); }, async () => true, () => undefined, () => ({ ok: false, reason: 'no' })]) {
    assert.equal(w.open({ guards: { 'app pin': g } }).admit(call('pin', { input: { id: 'F-1' } })).code, 'guard');
  }
  assert.throws(() => b.register('C-7', 'N-2'), /no attempt C-7/);
  assert.throws(() => b.record('cleaned', { id: 'N-9' }), /no created record N-9/);
  assert.throws(() => b.record('note', {}), /record type must be one of/);
});

test('boundary: once the needed records exist only a call that must be rejected goes out, within the rejections stated; one that the system accepts is over the limit and ends it', () => {
  const limits = { maxAttempts: 6, creates: 1, expectedRejections: 2 }, w = writeRun([GET, CREATE({ limits }), DELETE]);
  w.approve();
  const b = w.open({ guards: idGuard }), go = (over, answer) => { const d = b.admit(call('create', { input: over, ...over })); if (d.ok && answer) b.settle(d.callId, answer); return d; };
  go({ scenario: 'one' }, { outcome: 'answered', created: ['N-1'] });
  assert.deepEqual(w.ledger().slice(-2).map((r) => [r.type, r.ids ?? r.id]), [['result', ['N-1']], ['created', 'N-1']]);
  // A plain second creation stays here, before and after.
  assert.equal(go({ scenario: 'two' }).code, 'creates');
  const bad = go({ scenario: 'bad', rejection: true }, { outcome: 'answered', rejected: true });
  assert.deepEqual([bad.ok, w.ledger().find((r) => r.callId === bad.callId).expects], [true, 'rejection']);
  assert.deepEqual(writeItems(close(w), 'gap').filter((g) => /more was created/.test(g)), []);
  // The system accepts the next one: the record is registered, the run is over its limit, and nothing more of the kind goes out.
  const wrong = go({ scenario: 'worse', rejection: true }, { outcome: 'answered', created: ['N-2'] });
  assert.equal(wrong.ok, true);
  assert.match(go({ scenario: 'third', rejection: true }).reason, new RegExp(`the system accepted ${wrong.callId}, which had to be rejected: remove what it created and send no other`));
  const said = close(w);
  assert.match(writeItems(said, 'gap').join('\n'), /more was created than the scope version states as needed -- E-create: 2 record\(s\) created, 1 needed/);
  assert.match(writeItems(said, 'gap').join('\n'), /created, and not shown removed[^\n]*N-2/);
  assert.match(writeItems(said, 'judgment').join('\n'), /sent to be rejected, and the system accepted it[^\n]*worse/);
  assert.equal(b.admit(call('delete', { input: { id: 'N-2' } })).ok, true);
});

test('boundary: how many rejected calls may follow the creations comes from the scope, and an approval whose request did not say so covers none', () => {
  const after = (limits, { old = false, shared = true, answered = 0 } = {}) => {
    const w = writeRun([CREATE({ limits: { maxAttempts: 9, creates: 1, ...limits }, ...(!shared && { effects: [{ landing: 'own', shared: false }] }) })], { shared });
    const a = shared ? w.approve(['E-create']) : createScope({ runDir: w.run, operations: ['E-create'], basis: 'local' });
    if (old) {
      // A version of an earlier release lacks the mark; its hash on the ledger is that of the file as it was.
      const { rejectionsPastCreates, ...scope } = a.scope;
      assert.equal(rejectionsPastCreates, true);
      fs.writeFileSync(a.file, JSON.stringify(scope));
      const file = path.join(w.run, 'ledger.jsonl'), [head, line] = fs.readFileSync(file, 'utf8').trim().split('\n');
      fs.writeFileSync(file, `${head}\n${JSON.stringify({ ...JSON.parse(line), sha256: crypto.createHash('sha256').update(fs.readFileSync(a.file)).digest('hex') })}\n`);
    }
    const b = w.open();
    b.settle(b.admit(call('create')).callId, { outcome: 'answered', created: ['N-1'] });
    for (let i = 0; i < answered; i++) b.settle(b.admit(call('create', { rejection: true, scenario: `r${i}` })).callId, { outcome: 'answered', rejected: true });
    return b.admit(call('create', { rejection: true, scenario: 'last', dry: true }));
  };
  assert.match(after({}).reason, /to send a call that must be rejected, state limits\.expectedRejections/);
  assert.match(after({ expectedRejections: 2 }, { answered: 2 }).reason, /2 of 2 expected rejection\(s\) are used/);
  assert.equal(after({ expectedRejections: 2 }, { answered: 1 }).ok, true);
  assert.equal(after({ expectedRejections: 1, maxAttempts: 1 }).code, 'attempts');
  assert.match(after({ expectedRejections: 1 }, { old: true }).reason, /scope A1 rests on a request that did not say/);
});

test('boundary: createdId belongs to a creation; it finds the IDs in the answer, and an ID that is no exact number is left out', () => {
  assert.match(effectsProblems({ format: 'effects/1', operations: [CREATE({ createdId: '' })] })[0], /createdId is the path/);
  assert.match(effectsProblems({ format: 'effects/1', operations: [{ ...DELETE, createdId: 'id' }] })[0], /with records "creates"/);
  assert.deepEqual(idsAt({ id: 7 }, 'id'), ['7']);
  assert.deepEqual(idsAt({ page: { items: [{ id: 'a' }, { id: 'b' }, {}, { id: 'a' }] } }, 'page.items[].id'), ['a', 'b']);
  assert.deepEqual([idsAt(null, 'id'), idsAt({ id: 2 ** 60 }, 'id'), idsAt({ id: null }, 'id')], [[], [], []]);
});

test('boundary: an effect found after a call stays uncovered for that call; the version fixed afterwards covers only the calls after it', () => {
  const w = writeRun([GET, CREATE({ records: 'none', limits: { maxAttempts: 3 }, cleanup: [] })]);
  w.approve(['E-create']);
  const b = w.open(), c1 = b.admit(call('create'));
  b.settle(c1.callId, { outcome: 'answered' });
  assert.throws(() => b.record('discovery', { operation: 'E-none', effect: { landing: 'shared cache', shared: true } }), /lists no operation E-none/);
  assert.throws(() => b.record('discovery', { operation: 'E-create', effect: { landing: 'shared cache' } }), /with shared true or false/);
  b.record('discovery', { operation: 'E-create', callId: c1.callId, effect: { landing: 'shared cache', shared: true }, note: 'the job also refreshes the cache' });
  // Recorded, and the table not yet changed: the affected call stops all the same.
  assert.deepEqual([code(b.admit(call('create'))), /an effect of E-create was found after scope A1 was fixed \(ledger record 4\)/.test(b.admit(call('create')).reason)], ['discovery', true]);
  assert.match(writeFacts(w.run, []).items.filter((i) => i.kind === 'gap').map((i) => i.detail).join('|'), /the effect "shared cache" found for E-create is not in effects\.json/);
  w.effects([GET, CREATE({ records: 'none', limits: { maxAttempts: 3 }, cleanup: [], effects: [{ landing: 'table orders', shared: true }, { landing: 'shared cache', shared: true }] })]);
  assert.equal(code(b.admit(call('create'))), 'facts-changed');
  assert.equal(w.approve(['E-create']).version, 'A2');
  const c2 = b.admit(call('create'));
  assert.deepEqual([c2.callId, c2.scope], ['C-2', 'A2']);
  b.settle(c2.callId, { outcome: 'answered' });
  const facts = writeFacts(w.run, []);
  assert.deepEqual(facts.items.filter((i) => i.kind === 'gap'), []);
  const kept = facts.items.filter((i) => i.kind === 'judgment').map((i) => i.detail);
  assert.equal(kept.length, 1);
  assert.match(kept[0], /^C-1 went out before the effect "shared cache" \(shared\) of E-create was known: no basis covered that effect for those call\(s\), and a later version covers only the calls after it/);
  assert.deepEqual(facts.items.filter((i) => i.kind === 'verified').map((i) => i.detail).filter((d) => d.startsWith('scope')), ['scope A1 (approval, plan ../../../../plans/feat/plan.receipt.json) covered 1 attempt(s): E-create', 'scope A2 (approval, plan ../../../../plans/feat/plan.receipt.json) covered 1 attempt(s): E-create']);
  // Found before any call of the operation: nothing went out uncovered, and the report says what was stopped.
  const early = writeRun([GET, CREATE({ records: 'none', limits: { maxAttempts: 1 }, cleanup: [] })]);
  early.approve(['E-create']);
  early.open().record('discovery', { operation: 'E-create', effect: { landing: 'table orders', shared: true } });
  assert.match(writeFacts(early.run, []).items.filter((i) => i.kind === 'judgment')[0].detail, /was found during the run, before a call that it affects/);
});

/** One runner pass of a create, read back, delete and read back journey through the boundary; `step` can cut it short. */
async function journey(w, { until = 'end', guards = idGuard, deleteReply = { outcome: 'ok', data: {}, raw: 'deleted' }, out = 'interface' } = {}) {
  const store = new Map();
  const app = { fn: async ({ operation, input }) => {
    if (operation === 'create') { store.set('N-1', input.name); return { outcome: 'ok', data: { id: 'N-1' }, raw: 'created' }; }
    if (operation === 'get') return store.has(input.id) ? { outcome: 'ok', data: { id: input.id }, raw: 'found' } : { outcome: 'error', code: 'NOT_FOUND', message: 'no such order', raw: 'not found' };
    if (operation === 'delete') { if (deleteReply.outcome === 'ok') store.delete(input.id); return deleteReply; }
    throw new Error(`no operation ${operation}`);
  } };
  const boundary = openBoundary(w.run, { guards });
  const run = openRun({ outDir: path.join(w.run, out), log: () => {}, runId: RUN, target: 'test', allowWrites: true, boundary, adapters: { app },
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }] });
  const entry = await run.scenario({ id: 'W-01', title: 'create, read back, delete', kind: 'write', covers: ['OP1'] }, async (s) => {
    const made = await s.call('app', 'create', { name: 'run-1' });
    s.boundary.register(made.callId, made.data.id);
    s.check('created', await s.call('app', 'get', { id: made.data.id }), { type: 'derived', basis: 'the ID the create returned', value: { outcome: 'ok', data: { id: 'N-1' } } });
    if (until === 'created') return;
    const gone = await s.call('app', 'delete', { id: made.data.id });
    s.boundary.record('cleaned', { id: made.data.id, callId: gone.callId });
    if (until === 'cleaned') return;
    const after = await s.call('app', 'get', { id: made.data.id });
    s.boundary.record('read-back', { id: made.data.id, found: after.outcome === 'error' ? 0 : 1, evidence: `${out}/evidence/W-01.json` });
    s.check('gone', after, { type: 'specified', basis: 'contract: a deleted order is not found', value: { outcome: 'error', code: 'NOT_FOUND', message: 'no such order' } });
  });
  run.finish(loadInventory(w.inv));
  cite(w, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/${out}/results.json))`);
  return { entry, boundary, store };
}
const writeItems = (r, kind) => r.summary.items.filter((i) => i.topic === 'writes' && (!kind || i.kind === kind)).map((i) => `${i.detail}${i.ids ? ` -- ${i.ids.join('; ')}` : ''}`);

test('close: a write that went out with no effect facts is a gap; through the boundary the run closes once each call has its version and what it made is removed, read back and swept', async () => {
  // No effects.json: the scenario wrote, and nothing on record covered the call.
  const bare = workspace([{ id: 'OP1', kind: 'operation', name: 'create', call: 'create' }]);
  const says = (w, shared) => runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared }] });
  says(bare, false);
  const plain = openRun({ outDir: path.join(bare.run, 'interface'), log: () => {}, runId: RUN, target: 'test', allowWrites: true, adapters: { app: { fn: async () => ({ outcome: 'ok', data: { id: 'N-1' }, raw: 'created' }) } },
    inputs: [{ role: 'inventory', path: bare.inv }, { role: 'cases', path: bare.cases }] });
  await plain.scenario({ id: 'W-01', title: 'create', kind: 'write', covers: ['OP1'] }, async (s) => { s.check('made', await s.call('app', 'create', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { id: 'N-1' } } }); });
  await plain.scenario({ id: 'R-01', title: 'list', kind: 'read', covers: ['OP1'] }, async (s) => { s.check('made', await s.call('app', 'list', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { id: 'N-1' } } }); });
  plain.finish(loadInventory(bare.inv));
  cite(bare, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/interface/results.json))`);
  const noFacts = 'a write scenario reached the system, and the run directory holds no effects.json: no trace, scope or ledger stands behind the call -- W-01 (interface/results.json)';
  assert.deepEqual(writeItems(close(bare), 'gap'), [noFacts]);
  // The run file corrected afterwards: a read that nobody traced is a gap too on a target that others use.
  says(bare, true);
  assert.deepEqual(writeItems(close(bare), 'gap'), [noFacts, 'called on a shared target, and no trace shows whether the call writes: trace each and put it into effects.json -- list via app on test (R-01)']);
  // A read-only run gets no item of the topic at all.
  const reads = workspace();
  runFile(reads);
  await attempt(reads, 'interface', { one: OK, two: OK });
  assert.deepEqual(writeItems(close(reads)), []);

  const w = writeRun();
  w.approve();
  const { entry, boundary } = await journey(w);
  assert.deepEqual([entry.status, entry.called.map((c) => c.operation)], ['passed', ['create', 'get', 'delete']]);
  assert.deepEqual(w.ledger().map((r) => r.type), ['scope', 'attempt', 'result', 'created', 'attempt', 'result', 'cleaned', 'read-back']);
  // Cleaned and read back, and no query by the marker yet: a record the ledger does not know would go unseen.
  assert.deepEqual(writeItems(close(w), 'gap'), ['no query by the run marker is on the ledger after the last cleanup: a record the ledger does not know would go unseen']);
  boundary.record('sweep', { marker: 'run-', found: 0, evidence: 'interface/evidence/W-01.json' });
  const r = close(w);
  assert.deepEqual([writeItems(r, 'gap'), r.summary.completeness], [[], 'verified-complete']);
  assert.deepEqual(writeItems(r, 'verified'), ['effects.json traces 3 operation(s): 1 read-only, 2 state-changing',
    'scope A1 (approval, plan ../../../../plans/feat/plan.receipt.json) covered 2 attempt(s): E-create, E-delete',
    '2 attempt(s) and 1 created record(s), within what each scope version fixed',
    '1 created record(s): 1 removed and read back, 0 kept; the query by the marker run- finds 0']);
  assert.deepEqual(r.summary.writes.operations.map((o) => [o.id, o.attempts, o.maxAttempts, o.actualCreates, o.requiredCreates, o.actualRejections]), [['E-create', 1, 2, 1, 1, 0], ['E-delete', 1, 2, 0, 0, 0]]);
  assert.match(fs.readFileSync(path.join(w.run, 'delivery', 'facts.md'), 'utf8'), /- Writes, E-create create via app on test: 1 of at most 2 attempt\(s\); created 1 of 1 needed; business rejections 0\n/);
  // Delivered: the ledger and the scope take nothing more.
  close(w, { mode: 'final', report: report(w, '# Report\n\nOne order created, read back and removed.\n') });
  assert.throws(() => boundary.record('sweep', { marker: 'run-', found: 0, evidence: 'x' }), /delivered and sealed/);
  assert.throws(() => w.approve(), /delivered and sealed/);
  assert.equal(close(w, { mode: 'check' }).exitCode, 0);
});

test('close: a run sealed before calls to a shared target needed a trace is checked by what its own close asked for', async () => {
  const w = workspace(), says = (shared) => runFile(w, { targets: [{ environment: 'local stub', entry: 'rpc', shared }] });
  says(false);
  await attempt(w, 'interface', { one: OK, two: OK });
  says(true);
  assert.equal(writeItems(close(w), 'gap').length, 1);
  assert.equal(close(w, { mode: 'final', report: report(w) }).exitCode, 1);
  // The missing trace was a gap of this delivery, and stays one.
  assert.equal(writeItems(close(w, { mode: 'check' }), 'gap').length, 1);
  const file = path.join(w.run, 'delivery', 'summary.json'), { standard, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(standard >= 2);
  fs.writeFileSync(file, JSON.stringify(older));
  const r = close(w, { mode: 'check' });
  assert.deepEqual([r.exitCode, writeItems(r, 'gap')], [0, []]);
  assert.match(writeItems(r, 'judgment')[0], /no trace shows whether the call writes: the run was delivered before a trace was required -- one via app on local stub \(ONE\); two via app on local stub \(TWO\)$/);
});

test('close: what a run created and did not remove is named; the ledger says cleaned and the marker still finds a record is residue; kept needs a reason and, on something shared, an approval', async () => {
  const left = writeRun();
  left.approve();
  const l = await journey(left, { until: 'created' });
  // A read that found nothing before any cleanup shows no removal.
  l.boundary.record('read-back', { id: 'N-1', found: 0, evidence: 'interface/evidence/W-01.json' });
  assert.deepEqual(writeItems(close(left), 'gap'), ['created, and not shown removed: a record needs its cleanup and a read-back that finds nothing, or a kept record with the reason -- N-1 (C-1)',
    'no query by the run marker is on the ledger after the last cleanup: a record the ledger does not know would go unseen']);
  // The cleanup comes after that read: the earlier read does not stand for the one that is owed.
  l.boundary.record('cleaned', { id: 'N-1' });
  assert.match(writeItems(close(left), 'gap')[0], /N-1 \(C-1, cleaned, not read back\)/);
  const half = writeRun();
  half.approve();
  const h = await journey(half, { until: 'cleaned' });
  assert.match(writeItems(close(half), 'gap')[0], /N-1 \(C-1, cleaned, not read back\)/);
  // The read after the cleanup still finds the record: it is not removed.
  h.boundary.record('read-back', { id: 'N-1', found: 1, evidence: 'interface/evidence/W-01.json' });
  assert.match(writeItems(close(half), 'gap')[0], /N-1 \(C-1, cleaned, not read back\)/);
  h.boundary.record('read-back', { id: 'N-1', found: 0, evidence: 'interface/evidence/W-01.json' });
  h.boundary.record('sweep', { marker: 'run-', found: 1, evidence: 'sweep.json' });
  assert.deepEqual(writeItems(close(half), 'gap'), ['residue: the query by the marker run- still finds 1 record(s), and 0 are kept on record -- sweep.json']);
  // Kept as a failure scene.
  const kept = writeRun();
  kept.approve();
  const k = await journey(kept, { until: 'created' });
  assert.throws(() => k.boundary.record('kept', { id: 'N-1' }), /reason says why the record stays/);
  k.boundary.record('kept', { id: 'N-1', reason: 'the failure scene of W-01' });
  k.boundary.record('sweep', { marker: 'run-', found: 1, evidence: 'sweep.json' });
  assert.deepEqual(writeItems(close(kept), 'gap'), ['kept on something shared with no approval named -- N-1']);
  k.boundary.record('kept', { id: 'N-1', reason: 'the failure scene of W-01', approval: 'reply-A1.md: keep the failed order until Friday' });
  const r = close(kept);
  assert.deepEqual([writeItems(r, 'gap'), writeItems(r, 'judgment')], [[], ['created and kept; the report lists each with its reason -- N-1: the failure scene of W-01']]);
  // Two records from a call that needed one.
  const two = writeRun();
  two.approve();
  const t = await journey(two);
  t.boundary.register('C-1', 'N-2');
  assert.match(writeItems(close(two), 'gap').join('|'), /more was created than the scope version states as needed -- E-create: 2 record\(s\) created, 1 needed/);
});

test('close: a call that is not in the facts or did not pass the send point is a gap; an outcome that is not known stays unfinished until it is read back', async () => {
  const w = writeRun([CREATE(), DELETE]);
  w.approve();
  const { boundary } = await journey(w, { until: 'created' });
  // `get` went out: the boundary refused it, so the scenario was blocked before the read.
  const first = close(w);
  assert.equal(first.summary.counts.blocked, 1);
  assert.match(first.summary.unfinished.join('|'), /W-01: blocked -- app get: not sent: get via app on test is not in effects\.json/);
  // A second pass that did not go through the boundary, because the run file called the target unshared: its write is on no ledger.
  runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared: false }] });
  const loose = openRun({ outDir: path.join(w.run, 'interface-2'), log: () => {}, runId: RUN, target: 'test', allowWrites: true, adapters: { app: { fn: async () => ({ outcome: 'ok', data: {}, raw: 'done' }) } },
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }] });
  await loose.scenario({ id: 'W-02', title: 'delete by hand', kind: 'write', covers: ['OP1'] }, async (s) => { await s.call('app', 'delete', { id: 'X-9' }); await s.call('app', 'purge', {}); });
  loose.finish(loadInventory(w.inv));
  runFile(w, { targets: [{ environment: 'test', entry: 'rpc', shared: true, restricted: false }] });
  const gapsNow = writeItems(close(w), 'gap');
  assert.ok(gapsNow.includes('called, and not traced in effects.json -- purge via app on test (W-02)'), gapsNow.join('\n'));
  assert.ok(gapsNow.includes('a state-changing call reached the system with no attempt on the ledger: it did not pass the send point -- E-delete delete (W-02)'), gapsNow.join('\n'));
  // A timeout: the attempt stays, the outcome is not known, and nothing is sent again until the state is read.
  const lost = writeRun();
  lost.approve();
  const b = lost.open(), c = b.admit(call('create'));
  b.settle(c.callId, { outcome: 'unknown', detail: 'adapter timed out after 60000 ms' });
  const before = close(lost);
  assert.deepEqual([writeItems(before, 'gap'), before.summary.unfinished.filter((u) => u.startsWith('C-1'))],
    [['it is not known whether an attempt took effect, and no read-back is on the ledger; read the actual state before any retry -- C-1 (E-create)'], ['C-1 create: outcome not known']]);
  b.record('read-back', { callId: 'C-1', found: 0, evidence: 'readback.json' });
  assert.deepEqual(close(lost).summary.writes.unknown, ['C-1']);
  b.record('read-back', { callId: 'C-1', found: 0, resolution: 'absent-final', evidence: 'readback.json' });
  const after = close(lost);
  assert.deepEqual([writeItems(after, 'gap'), writeItems(after, 'judgment')], [[], ['an attempt returned with no known outcome and was read back afterwards; the report states what the read found -- C-1: 0 found (readback.json)']]);
  // A version removed from the run directory: its attempts stand on nothing.
  fs.rmSync(path.join(lost.run, 'scope', 'A1.json'));
  assert.match(writeItems(close(lost), 'gap').join('|'), /an attempt names a scope version that does not exist, was fixed after it, or does not cover its operation -- C-1 \(E-create, scope A1\)/);
  // A ledger edited by hand.
  const cut = writeRun();
  cut.approve();
  const cb = cut.open(), cc = cb.admit(call('create'));
  cb.settle(cc.callId, { outcome: 'answered' });
  const file = path.join(cut.run, 'ledger.jsonl'), lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, [lines[0], lines[1], lines[3]].join('\n') + '\n');
  assert.match(writeItems(close(cut), 'gap').join('|'), /ledger\.jsonl: record 2 carries seq 3; a record was removed, added by hand or reordered/);
  assert.equal(cb.admit(call('create')).code, 'ledger');
});

test('close: a call that went out as a traced read before its effect was found is kept as that, and is no bypass', async () => {
  const w = writeRun([GET, CREATE({ id: 'E-touch', operation: 'touch', trace: { verdict: 'read-only', basis: ['OrderService.touch only selects'] } })]);
  const b = w.open();
  const run = openRun({ outDir: path.join(w.run, 'interface'), log: () => {}, runId: RUN, target: 'test', boundary: b, adapters: { app: { fn: async () => OK } }, inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }] });
  await run.scenario({ id: 'R-01', title: 'touch', kind: 'read', covers: ['OP1'] }, async (s) => { s.check('n', await s.call('app', 'touch', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); });
  run.finish(loadInventory(w.inv));
  cite(w, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/interface/results.json))`);
  assert.deepEqual(writeItems(close(w), 'gap'), []);
  // The read turns out to write a status column.
  b.record('discovery', { operation: 'E-touch', effect: { landing: 'orders.last_seen', shared: true }, note: 'the list query writes the column on read' });
  w.effects([GET, CREATE({ id: 'E-touch', operation: 'touch', records: 'none', limits: { maxAttempts: 1 }, cleanup: [], effects: [{ landing: 'orders.last_seen', shared: true }] })]);
  const r = close(w);
  assert.deepEqual(writeItems(r, 'gap'), []);
  assert.match(writeItems(r, 'judgment')[0], /^touch was called in R-01 while it was traced as a read; the effect "orders\.last_seen" \(shared\) was found afterwards: no basis covered that effect for those call\(s\)/);
});

test('effects: the table and the request are generated from the facts, with caps and estimates told apart', () => {
  const w = writeRun([GET, CREATE({ limits: { maxAttempts: 2, creates: 1, expectedRejections: 3 }, properties: { ...HOLD, own: { holds: false, basis: ['the list shows it to every user'] } } }), DELETE]);
  const text = effectsText(w.run).join('\n');
  assert.match(text, /3 operation\(s\) traced: 1 read-only, 2 state-changing\./);
  // No line of the table opens a scenario block when it is put into a plan.
  assert.doesNotMatch(text, /^#+ E-/m);
  assert.match(text, /\n\*\*E-create: create\*\*\n/);
  assert.match(text, /The project declares no adoption of the four-property rule\./);
  assert.match(text, /\| E-create \| test, app \| create \| table orders \(shared\) \| fails \| holds \| holds \| holds \|/);
  assert.match(text, /- Limit, a cap: at most 2 send attempt\(s\), retries included; 1 record\(s\) to create\n- Business rejections expected: 3, an estimate, not a cap/);
  assert.match(text, /## Authorization request\n\nRun feat\/20261214-0100 asks to send[^\n]*\n\n- E-create create via app on test: lands on table orders \(shared\); at most 2 attempt\(s\), 1 record\(s\) created; 3 business rejection\(s\) expected, an estimate\. Up to 3 call\(s\) must be rejected and may go out after the needed records exist\. If the system accepts one, 1 record more than the limit is created, no other such call follows, and the record is removed like the rest; cleanup: [^\n]*; properties that do not hold or are not judged: own \(fails\)\n/);
  assert.match(text, /\nRead-only operation\(s\) of the run, listed for information: E-get get via app on test\.\n/);
  const local = writeRun([CREATE({ effects: [{ landing: 'local table', shared: false }] })], { shared: false });
  assert.doesNotMatch(effectsText(local.run).join('\n'), /## Authorization request/);
  fs.writeFileSync(path.join(local.run, 'effects.json'), '{}');
  assert.throws(() => effectsText(local.run), /effects\.json: format is undefined/);
});

// ---------- close: after a delivered report, after an interruption, local builds ----------

const NEXT = 'feat/20261215-0100';
/** A second run directory beside `w.run`, whose run file names the first as its prior run. */
function nextOf(w, prior, base = {}) {
  const next = { ...w, run: path.join(w.ws, 'runs', ...NEXT.split('/')) };
  fs.mkdirSync(next.run, { recursive: true });
  next.file = (p = prior, over = {}) => write(next.run, 'run.json', { format: 'verify-run/1', id: NEXT, request: { text: 'verify the fix of TWO', mode: 'run' },
    scope: { layers: ['interface'], inventory: slashes(path.relative(next.run, w.inv)) }, targets: [{ environment: 'local stub', entry: 'rpc', shared: false }], prior: p, ...base, ...over });
  next.file();
  return next;
}
/** A delivered run in which ONE passed and TWO failed, and the run directory that continues it. */
async function delivered(prior = { run: '../20261214-0100', intent: 'fix' }) {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: { outcome: 'ok', data: { n: 2 }, raw: 'n=2' } });
  const first = close(w, { mode: 'final', report: report(w, '# Report\n\nONE holds. TWO returns 2, the contract says 1.\n') });
  assert.deepEqual([first.exitCode, first.summary.counts.failed], [0, 1]);
  return { w, next: nextOf(w, prior) };
}
/** One runner pass in the continuing run: a scenario per operation in `outputs`, each expecting n = 1. */
async function again(next, outputs, out = 'interface') {
  const run = openRun({ outDir: path.join(next.run, out), log: () => {}, runId: NEXT, target: 'local stub', inputs: [{ role: 'inventory', path: next.inv }, { role: 'cases', path: next.cases }], adapters: { app: { fn: async ({ operation }) => outputs[operation] } } });
  for (const op of Object.keys(outputs)) {
    await run.scenario({ id: op.toUpperCase(), title: op, kind: 'read', covers: [op === 'one' ? 'OP1' : 'OP2'] }, async (s) => { s.check('n', await s.call('app', op, {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); });
  }
  run.finish(loadInventory(next.inv));
}

test('sealed: a delivered run directory takes no more output of any tool; the run directory beside it does', async () => {
  const { w, next } = await delivered();
  const sealed = /is a delivered run and is sealed; continue the work in a new run directory/;
  assert.throws(() => openRun({ outDir: path.join(w.run, 'interface-2'), log: () => {}, adapters: {} }), sealed);
  assert.throws(() => writeReached({ items: w.cases, out: path.join(w.run, 'reached-results.json'), log: () => {} }), sealed);
  assert.throws(() => runCheck({ capture: [w.cases], rules: w.cases, out: path.join(w.run, 'capcheck'), log: () => {} }), sealed);
  assert.throws(() => close(w), /delivered and sealed/);
  assert.equal(close(w, { mode: 'check' }).exitCode, 0);
  await again(next, { one: OK });
  assert.equal(fs.existsSync(path.join(next.run, 'interface', 'results.json')), true);
});

test('close: a run after a delivered report names it; an earlier failure keeps its verdict until this run judges it, and a fix needs its load and its reach on record', async () => {
  const { w, next } = await delivered();
  // New source and no new execution of TWO: the earlier failure stands, and nothing shows the fix.
  await again(next, { one: OK });
  let r = close(next);
  assert.deepEqual(items(r, 'prior', 'gap').map((i) => i.detail), [
    'the run verifies a fix, and nothing on record shows that the fix is loaded where the run executes (prior.fix.loaded)',
    'the run verifies a fix, and nothing on record shows that this run reached the fixed code (prior.fix.reached)']);
  assert.ok(r.summary.unfinished.includes('TWO: failed in the prior run, not judged in this run'), r.summary.unfinished.join('\n'));
  assert.match(items(r, 'prior', 'verified')[0].detail, /^continues feat\/20261214-0100 \(fix\), delivered .*: its report and every pinned file are unchanged$/);
  // The earlier result copied into this run is not this run's result.
  fs.cpSync(path.join(w.run, 'interface'), path.join(next.run, 'copied'), { recursive: true });
  const copied = close(next);
  const copiedGap = items(copied, 'evidence', 'gap').find((x) => x.detail.startsWith('copied/results.json'));
  assert.ok(copiedGap?.ids.includes('run-id-mismatch'), JSON.stringify(items(copied, 'evidence', 'gap')));
  fs.rmSync(path.join(next.run, 'copied'), { recursive: true });
  // The named evidence must exist; then this run's own record changes the verdict.
  next.file({ run: '../20261214-0100', intent: 'fix', fix: { loaded: 'loaded.txt', reached: 'reached.txt' } });
  assert.match(items(close(next), 'prior', 'gap')[0].detail, /prior\.fix\.loaded loaded\.txt does not exist/);
  fs.writeFileSync(path.join(next.run, 'loaded.txt'), 'GET /version answers build 4.1.2\n');
  fs.writeFileSync(path.join(next.run, 'reached.txt'), 'the log line that only the fix writes, at 01:02:03\n');
  await again(next, { two: OK }, 'interface-2');
  r = close(next);
  assert.deepEqual([items(r, 'prior', 'gap'), items(r, 'prior', 'judgment').map((i) => i.ids), r.summary.unfinished.filter((u) => /prior run/.test(u))], [[], [['TWO: failed -> limited (unstated)']], []]);
  assert.deepEqual(items(r, 'prior', 'verified').map((i) => i.detail)[1], 'the fix is loaded (loaded.txt) and this run reached it (reached.txt)');
  assert.deepEqual(r.summary.prior, { run: 'feat/20261214-0100', intent: 'fix', judgedAgain: 1, standing: 0 });
  assert.match(fs.readFileSync(path.join(next.run, 'delivery', 'facts.md'), 'utf8'), /- Continues feat\/20261214-0100 \(fix\): 1 earlier verdict\(s\) judged again in this run, 0 standing as they were\n/);
  // A repeat owes what passed before as well; a stated reason goes with the ID.
  fs.rmSync(path.join(next.run, 'interface'), { recursive: true });
  next.file({ run: '../20261214-0100', intent: 'repeat', notJudged: [{ id: 'ONE', reason: 'the operation is switched off this week' }] });
  r = close(next);
  assert.ok(r.summary.unfinished.includes('ONE: passed in the prior run, not judged in this run -- the operation is switched off this week'), r.summary.unfinished.join('\n'));
  assert.deepEqual(items(r, 'prior', 'judgment').map((i) => i.ids), [['TWO: failed -> limited (unstated)']]);
  // The earlier directory changed after its delivery, is this directory, or was never delivered.
  fs.appendFileSync(path.join(w.run, 'report.md'), 'An afterthought.\n');
  const changed = items(close(next), 'prior', 'gap')[0];
  assert.deepEqual([/differs from what was delivered: a delivered run stays as it is$/.test(changed.detail), changed.ids], [true, ['report.md: changed']]);
  next.file({ run: '.', intent: 'remaining' });
  assert.match(items(close(next), 'prior', 'gap')[0].detail, /^prior\.run is this run directory/);
  next.file({ run: '../20261213-0900', intent: 'remaining' });
  assert.match(items(close(next), 'prior', 'gap')[0].detail, /^prior\.run \.\.\/20261213-0900 is not a delivered run: it has no final close$/);
  next.file({ run: '../20261214-0100', intent: 'again', obligations: [{ id: 'N-1' }], fix: { loaded: 'x' } });
  assert.deepEqual(items(close(next), 'request', 'gap').map((i) => i.detail.replace('run.json: ', '')), ['prior.intent is one of repeat, remaining, fix', 'each of prior.obligations needs id and state',
    'prior.fix names the evidence that the fix is loaded and that this run reached it, as paths relative to the run directory']);
});

test('close: what the prior run left on the system is carried into the next run, or named', async () => {
  const w = writeRun();
  w.approve();
  const k = await journey(w, { until: 'created' });
  k.boundary.record('kept', { id: 'N-1', reason: 'the failure scene of W-01', approval: 'reply-A1.md: keep it until the fix' });
  // The create also made a second record that the run neither removed nor kept.
  k.boundary.register('C-1', 'N-2');
  k.boundary.record('sweep', { marker: 'run-', found: 1, evidence: 'sweep.json' });
  // A second create went out and nothing came back; the run was delivered with that stated.
  const lost = k.boundary.admit(call('delete', { input: { id: 'N-1' } }));
  k.boundary.settle(lost.callId, { outcome: 'unknown', detail: 'adapter timed out after 60000 ms' });
  assert.equal(close(w, { mode: 'final', report: report(w, '# Report\n\nThe order N-1 is kept. It is not known whether its deletion took effect.\n') }).exitCode, 1);
  const base = { targets: [{ environment: 'test', entry: 'rpc', shared: true }] };
  const next = nextOf(w, { run: '../20261214-0100', intent: 'remaining' }, base);
  assert.deepEqual(items(close(next), 'prior', 'gap').map((i) => [i.detail, i.ids]), [['the prior run left this open (a record not removed, or an attempt with no known outcome), and prior.obligations does not carry it', ['C-2', 'N-2', 'N-1']]]);
  next.file({ run: '../20261214-0100', intent: 'remaining', obligations: [{ id: 'N-1', state: 'kept as the failure scene; read first whether it still exists' }] });
  assert.deepEqual(items(close(next), 'prior', 'gap').map((i) => i.ids), [['C-2', 'N-2']]);
  next.file({ run: '../20261214-0100', intent: 'remaining', obligations: [{ id: 'N-1', state: 'kept as the failure scene' }, { id: 'C-2', state: 'read back in this run before any write' }, { id: 'N-2', state: 'remove it and read the removal back before any other write' }] });
  const r = close(next);
  assert.deepEqual([items(r, 'prior', 'gap'), items(r, 'prior', 'verified').map((i) => i.detail)[1]], [[], 'the 3 open data obligation(s) of the prior run are carried: C-2, N-2, N-1']);
});

test('close: an interrupted run goes on in its own directory; the attempt with no result is read back first, a write that succeeded is not sent again, and the interruption is on record', async () => {
  const w = writeRun();
  w.approve();
  // The process died after the create went out: its attempt is on the ledger, and no result.
  w.open({ guards: idGuard }).admit(call('create', { input: { name: 'run-1' } }));
  // A new process in the same directory.
  const resumed = w.open({ guards: idGuard });
  assert.equal(resumed.admit(call('create', { input: { name: 'run-1' } })).code, 'unsettled');
  assert.match(writeItems(close(w), 'gap').join('|'), /it is not known whether an attempt took effect[^|]*C-1 \(E-create\)/);
  // The state is read first: the order exists. It is registered, and the create is not sent again.
  resumed.record('read-back', { callId: 'C-1', found: 0, evidence: 'before-commit.json' });
  assert.equal(resumed.admit(call('create')).code, 'unsettled');
  const confirmed = { callId: 'C-1', found: 1, resolution: 'applied', evidence: 'readback.json' };
  assert.throws(() => resumed.record('read-back', confirmed), /register each created ID/);
  assert.equal(resumed.admit(call('create', { input: { name: 'another' } })).code, 'unsettled');
  resumed.register('C-1', 'N-1');
  resumed.record('read-back', confirmed);
  assert.deepEqual(close(w).summary.writes.left, ['N-1']);
  assert.equal(resumed.admit(call('create', { input: { name: 'run-1' } })).code, 'applied');
  const gone = resumed.admit(call('delete', { input: { id: 'N-1' } }));
  assert.equal(gone.ok, true);
  const shared = [{ environment: 'test', entry: 'rpc', shared: true }];
  runFile(w, { targets: shared, interruptions: [{ stoppedAt: '2026-12-14T02:00:00Z', resumedAt: '2026-12-14T05:30:00Z', reason: 'the session hit its usage limit' }] });
  const r = close(w);
  assert.deepEqual(items(r, 'interruption', 'judgment').map((i) => [i.detail, i.ids]), [['the run was interrupted 1 time(s) and went on in this directory; the report gives each period in its run context', ['2026-12-14T02:00:00Z to 2026-12-14T05:30:00Z: the session hit its usage limit']]]);
  runFile(w, { targets: shared, interruptions: [{ stoppedAt: '2026-12-14T05:30:00Z', resumedAt: '2026-12-14T02:00:00Z', reason: 'x' }] });
  assert.match(items(close(w), 'request', 'gap')[0].detail, /each of interruptions needs stoppedAt and resumedAt, in that order, and reason/);
});

test('close: a local build keeps three facts apart, and a store it shares with others makes its target shared', async () => {
  const w = workspace();
  const stores = [{ name: 'orders database of the test environment', shared: true }, { name: 'local cache', shared: false }];
  const target = (build, shared = false) => runFile(w, { targets: [{ environment: 'local stub', entry: 'rpc', shared, build }] });
  // Only the proof that it compiled.
  fs.writeFileSync(path.join(w.run, 'build.log'), 'BUILD SUCCESS\n');
  target({ changed: 'build.log', verifiesChange: true, stores });
  await attempt(w, 'interface', { one: OK, two: OK });
  let r = close(w);
  assert.deepEqual(items(r, 'build', 'gap').map((i) => i.detail), [
    'local stub: nothing on record shows that the running artifact holds the change (build.loaded); a build that succeeded shows only that the workspace compiles',
    'local stub: the run verifies a change, and nothing on record shows that a request of this run reached it (build.reached)',
    'local stub is a local process that connects to a shared store (orders database of the test environment): the target is shared, and its operations are held as on a shared environment']);
  fs.writeFileSync(path.join(w.run, 'loaded.txt'), 'the class file of the running process carries the new method\n');
  fs.writeFileSync(path.join(w.run, 'reached.txt'), 'the response field that only the change adds\n');
  target({ loaded: 'loaded.txt', reached: 'reached.txt', verifiesChange: true, stores }, true);
  r = close(w);
  assert.deepEqual([items(r, 'build', 'gap'), items(r, 'build', 'verified').map((i) => i.detail)],
    [[], ['local stub: local build; the artifact holds the change per loaded.txt, a request reached it per reached.txt; stores: orders database of the test environment (shared), local cache (not shared)']]);
  // A run that verifies no change needs no reach; the stores are still listed.
  target({ loaded: 'loaded.txt', stores: [] });
  assert.deepEqual(items(close(w), 'build', 'gap').map((i) => i.detail), ['local stub: the stores that the local process connects to are not listed (build.stores)']);
  target({ loaded: 'loaded.txt', stores: [{ name: 'local cache', shared: false }] });
  assert.deepEqual(items(close(w), 'build', 'gap'), []);
  target({ loaded: 'loaded.txt', stores: [{ name: 'db' }], verifiesChange: 'yes' });
  assert.deepEqual(items(close(w), 'request', 'gap').map((i) => i.detail.replace('run.json: ', '')), ['build.stores lists each store the local process connects to, as name and shared (true or false)', 'build.verifiesChange is true or false']);
  // A target with no build is no local build: the topic does not appear.
  runFile(w);
  assert.deepEqual(items(close(w), 'build'), []);
});

test('close: a run delivered by the earlier experimental close is sealed and can be a prior run; only its report is pinned', async () => {
  const w = workspace();
  runFile(w);
  await attempt(w, 'interface', { one: OK, two: OK });
  // What the earlier close left: a final contract status and a delivered event that pins the report.
  const reportFile = report(w, '# Report\n\nBoth hold.\n');
  fs.mkdirSync(path.join(w.run, 'close'));
  write(w.run, path.join('close', 'contract-status.json'), { format: 'contract-status/1', mode: 'final' });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(reportFile)).digest('hex');
  fs.writeFileSync(path.join(w.run, 'events.jsonl'), JSON.stringify({ seq: 1, type: 'delivered', report: { path: 'report.md', sha256: sha } }) + '\n');
  assert.throws(() => openRun({ outDir: path.join(w.run, 'interface-2'), log: () => {}, adapters: {} }), /is a delivered run and is sealed/);
  const next = nextOf(w, { run: '../20261214-0100', intent: 'remaining' });
  let r = close(next);
  assert.deepEqual([items(r, 'prior', 'gap'), items(r, 'prior', 'judgment').map((i) => i.detail)], [[],
    ['continues ../20261214-0100 (remaining), delivered by an earlier version: only its report is pinned (unchanged); its other files and its data obligations are not readable by this tool, so the report states what the prior run left and how this run carries it']]);
  assert.equal(r.summary.prior.earlier, true);
  fs.appendFileSync(reportFile, 'Edited later.\n');
  r = close(next);
  assert.deepEqual(items(r, 'prior', 'gap').map((i) => [i.detail, i.ids]), [['the report of the prior run ../20261214-0100 differs from what was delivered', ['report.md']]]);
  fs.rmSync(path.join(w.run, 'events.jsonl'));
  assert.match(items(close(next), 'prior', 'gap')[0].detail, /was closed by an earlier version, and its delivered report is not on record/);
});

test('ledger fields: a long record ID stays exact text; counts and nested values are parsed', () => {
  assert.deepEqual(parseLedgerFields(['id=1000000004326480010', 'callId=C-5', 'found=0', 'effect.landing=cache', 'effect.shared=true', 'ids=[1,2]', 'note=plain text', 'big=12345678901234567890']),
    { id: '1000000004326480010', callId: 'C-5', found: 0, effect: { landing: 'cache', shared: true }, ids: [1, 2], note: 'plain text', big: '12345678901234567890' });
  assert.equal(parseLedgerFields(['id=42']).id, '42');
  assert.throws(() => parseLedgerFields(['=x']), /write a field as key=value/);
});

test('close: a call that names its own target counts on that target, for the targets and for the harness entries', async () => {
  const w = workspace();
  runFile(w, { targets: [{ environment: 'svc', entry: 'rpc', shared: false }, { environment: 'db', entry: 'select', shared: false }] });
  const run = openRun({ outDir: path.join(w.run, 'interface'), log: () => {}, runId: RUN, target: 'svc', targets: { store: 'db' },
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { app: { fn: async () => OK }, store: { fn: async () => OK } } });
  await run.scenario({ id: 'ONE', title: 'one', kind: 'read', covers: ['OP1', 'OP2'] }, async (s) => {
    await s.call('store', 'count', {});
    s.check('n', await s.call('app', 'one', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } });
  });
  run.finish(loadInventory(w.inv));
  // The run target alone backs the app; the store answered on db.
  cite(w, `Drive through the app adapter. verified 2026-12-15 ([results](../runs/${RUN}/interface/results.json))`);
  const r = close(w);
  assert.deepEqual(items(r, 'targets'), []);
  assert.deepEqual(items(r, 'harness', 'verified').map((i) => i.detail.split(':')[0]).sort(), ['db via adapter store', 'svc via adapter app']);
  assert.deepEqual(r.summary.entries.map((e) => [e.target, e.adapter]).sort(), [['db', 'store'], ['svc', 'app']]);
});

// ---------- passes that judged little or nothing ----------

test('close: a pass that compared nothing or agreed on empty data is listed apart and counted as vacuous, worked out from the evidence', async () => {
  const w = workspace();
  runFile(w);
  const run = openRun({ outDir: path.join(w.run, 'interface'), log: () => {}, runId: RUN, target: 'local stub',
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }],
    adapters: { app: { fn: async ({ operation }) => (operation === 'one' ? { outcome: 'ok', data: { amount: 90 }, raw: '' } : { outcome: 'ok', data: { items: [] }, raw: '' }) } } });
  await run.scenario({ id: 'ONE', title: 'one', kind: 'read', covers: ['OP1'] }, async (s) => {
    s.check('amount', await s.call('app', 'one', {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { amount: 100 } }, compare: { paths: ['amuont'] } });
  });
  await run.scenario({ id: 'TWO', title: 'two', kind: 'read', covers: ['OP2'] }, async (s) => {
    await s.compare('same', { adapter: 'app', operation: 'two', input: {} }, { adapter: 'app', operation: 'two', input: {} });
  });
  run.finish(loadInventory(w.inv));
  cite(w, `Drive through the app adapter. verified 2026-12-14 ([results](../runs/${RUN}/interface/results.json))`);
  const { summary, exitCode } = close(w);
  // Both pass, nothing is a gap, and the delivery says that neither pass shows anything.
  assert.deepEqual([exitCode, summary.counts.passed, summary.passedBySource], [0, 2, { vacuous: 2 }]);
  const item = summary.items.find((i) => i.topic === 'surface');
  assert.equal(item.kind, 'judgment');
  assert.deepEqual(item.ids, ['ONE / amount: empty-surface, rule-matches-nothing, unjudged-expectation -- paths:amuont -- unjudged amount', 'TWO / same: empty-both']);
  // The marks come from the evidence, not from what the results file says: removing them there changes nothing.
  const file = path.join(w.run, 'interface', 'results.json'), res = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const s of res.scenarios) { s.flags = []; for (const c of s.checks) { delete c.flags; delete c.unjudged; delete c.unmatchedRules; } }
  fs.writeFileSync(file, JSON.stringify(res, null, 1) + '\n');
  assert.deepEqual(close(w).summary.items.find((i) => i.topic === 'surface').ids.length, 2);
  // The scan reads the same from any directory above the run, and writes nothing.
  const { scanSurface } = await import('../interface-check/recheck.mjs');
  const scan = scanSurface(w.ws);
  assert.deepEqual([scan.files.length, scan.vacuous.map((v) => `${v.id}/${v.check}`)], [1, ['ONE/amount', 'TWO/same']]);
});

// ---------- expectations across delivered runs ----------

/** A run directory of the feature beside w.run, with one scenario C1 whose check expects `expected` and sees `actual`. */
async function amountRun(w, id, expected, actual, over = {}) {
  const runId = `feat/${id}`, dir = path.join(w.ws, 'runs', 'feat', id);
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'run.json', { format: 'verify-run/1', id: runId, request: { text: 'verify the amount', mode: 'run' },
    scope: { layers: ['interface'], inventory: slashes(path.relative(dir, w.inv)) }, targets: [{ environment: 'local stub', entry: 'rpc', shared: false }], ...over });
  const run = openRun({ outDir: path.join(dir, 'interface'), log: () => {}, runId, target: 'local stub',
    inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { app: { fn: async () => ({ outcome: 'ok', data: { amount: actual }, raw: '' }) } } });
  await run.scenario({ id: 'C1', title: 'amount', kind: 'read', covers: ['OP1'] }, async (s) => {
    s.check('amount', await s.call('app', 'one', {}), { type: 'specified', basis: 'contract 1.2', value: { outcome: 'ok', data: { amount: expected } } });
  });
  run.finish(loadInventory(w.inv));
  cite(w, `Drive through the app adapter. verified 2026-12-18 ([results](../runs/${runId}/interface/results.json))`);
  return dir;
}
const closeAt = (dir, o = {}) => closeRun({ run: dir, log: () => {}, ...o });
const deliver = async (dir) => { const f = path.join(dir, 'report.md'); fs.writeFileSync(f, '# Report\n'); const r = closeAt(dir, { mode: 'final', report: f }); await new Promise((ok) => setTimeout(ok, 5)); return r; };
const expItems = (r, kind) => r.summary.items.filter((i) => i.topic === 'expectations' && (!kind || i.kind === kind));

test('close: a later change to a case table is stated on the delivered run and named on the run that changed the expectation', async () => {
  const w = oneOp();
  const r1 = await amountRun(w, 'r1', 90, 90);
  assert.equal((await deliver(r1)).exitCode, 0);
  // The case table lies outside the run directory; editing it afterwards does not unmake the delivery.
  fs.writeFileSync(w.cases, JSON.stringify({ cases: [{ edited: true }] }));
  const check = closeAt(r1, { mode: 'check' });
  assert.deepEqual([check.exitCode, gaps(check)], [0, []]);
  assert.deepEqual(items(check, 'evidence', 'judgment')[0].ids, ['input-changed ../../../../scenarios/feat/cases.json']);
  // The run made with the new expectation is where the change shows: no reason on record is a gap.
  const r2 = await amountRun(w, 'r2', 100, 90);
  let r = closeAt(r2);
  assert.deepEqual([r.exitCode, topics(r)], [1, ['expectations']]);
  assert.match(expItems(r, 'gap')[0].detail, /^the expectation of 1 check\(s\) differs from delivered run feat\/r1 \(.*\), and run\.json expectationChanges gives no reason/);
  assert.deepEqual(expItems(r, 'gap')[0].ids, ['C1 / amount: value; was {"data":{"amount":90},"outcome":"ok"}, now {"data":{"amount":100},"outcome":"ok"}']);
  // With its reason on record the change is stated, and the facts count it.
  write(r2, 'run.json', { ...JSON.parse(fs.readFileSync(path.join(r2, 'run.json'), 'utf8')), expectationChanges: [{ id: 'C1', check: 'amount', reason: 'contract 1.3 raises the fee to 100' }] });
  r = closeAt(r2);
  assert.deepEqual([r.exitCode, expItems(r, 'verified')[0].ids], [0, ['C1 / amount: value; was {"data":{"amount":90},"outcome":"ok"}, now {"data":{"amount":100},"outcome":"ok"} -- contract 1.3 raises the fee to 100']]);
  assert.deepEqual(r.summary.expectations, { baseline: 'feat/r1', deliveredAt: r.summary.expectations.deliveredAt, compared: 1, changed: 1, explained: 1, unexplained: 0, read: 0, own: 0, copied: 0 });
  assert.match(fs.readFileSync(path.join(r2, 'delivery', 'facts.md'), 'utf8'), /- Expectations against delivered run feat\/r1: 1 compared, 1 changed \(1 with a reason, 0 without\)\n/);
  // A run file entry must be whole.
  write(r2, 'run.json', { ...JSON.parse(fs.readFileSync(path.join(r2, 'run.json'), 'utf8')), expectationChanges: [{ id: 'C1', check: 'amount' }] });
  assert.ok(gaps(closeAt(r2)).some((i) => i.topic === 'request' && /each of expectationChanges needs id, check and reason/.test(i.detail)));
});

test('close: an expectation moved to the result it once contradicted needs the user\'s approval on record; the newest delivered run is the baseline', async () => {
  const w = oneOp();
  await deliver(await amountRun(w, 'r1', 90, 90));
  // r2 expects 100, sees 90 and fails; it is delivered.
  await deliver(await amountRun(w, 'r2', 100, 90, { expectationChanges: [{ id: 'C1', check: 'amount', reason: 'contract 1.3' }] }));
  // r3 copies the observed 90 back into the expectation: it passes, and a reason alone does not settle it.
  const r3 = await amountRun(w, 'r3', 90, 90, { expectationChanges: [{ id: 'C1', check: 'amount', reason: 'the service returns 90' }] });
  let r = closeAt(r3);
  assert.equal(r.summary.counts.passed, 1);
  assert.equal(r.summary.expectations.baseline, 'feat/r2');
  assert.deepEqual([r.exitCode, expItems(r, 'gap').map((i) => i.detail.split(':')[0])], [1, ['1 changed expectation(s) now equal what the target returned in delivered run feat/r2 (' + r.summary.expectations.deliveredAt.split(':')[0]]]);
  write(r3, 'run.json', { ...JSON.parse(fs.readFileSync(path.join(r3, 'run.json'), 'utf8')), expectationChanges: [{ id: 'C1', check: 'amount', reason: 'contract 1.3 was withdrawn', approvedBy: 'the user, in the chat on 2026-12-18' }] });
  r = closeAt(r3);
  assert.deepEqual([r.exitCode, expItems(r, 'gap')], [0, []]);
  assert.match(expItems(r, 'verified')[0].ids[0], /\(approved by the user, in the chat on 2026-12-18\)$/);
  // An entry that names no change is stated; a run with the same expectations says so.
  const r4 = await amountRun(w, 'r4', 90, 90, { expectationChanges: [{ id: 'C1', check: 'amount', reason: 'none' }] });
  await deliver(r3);
  r = closeAt(r4);
  assert.deepEqual([r.exitCode, expItems(r).map((i) => [i.kind, i.detail.split(' since')[0].split(' in delivered')[0]])], [0, [
    ['judgment', 'expectationChanges names a check whose expectation did not change'], ['verified', '1 check(s) expect what they expected']]]);
  // Without an earlier delivered run there is nothing to compare.
  const lone = oneOp();
  assert.deepEqual(expItems(closeAt(await amountRun(lone, 'r1', 90, 90))).map((i) => i.kind), ['n-a']);
});

test('expectations: the fingerprint ignores the order of rule entries and keys, and any changed leaf of the expected value changes it', async () => {
  const { fingerprint, expectationOf } = await import('./expectation.mjs');
  const R = seeded(41);
  const scalar = () => R.pick([0, 1, 'p', true, null]);
  const value = (d) => (d >= 3 || R.chance(0.3) ? scalar() : R.chance(0.4) ? Array.from({ length: R.int(3) + 1 }, () => value(d + 1)) : Object.fromEntries(['a', 'b', 'c'].filter(() => R.chance(0.7)).map((k) => [k, value(d + 1)])));
  const reorder = (v) => (Array.isArray(v) ? v.map(reorder) : v && typeof v === 'object' ? Object.fromEntries(R.shuffle(Object.entries(v)).map(([k, x]) => [k, reorder(x)])) : v);
  const leaves = (v, at = []) => (Array.isArray(v) ? v.flatMap((x, i) => leaves(x, [...at, i])) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => leaves(x, [...at, k])) : [at]);
  const J = JSON.stringify;
  await holds(800, () => {
    const data = value(0), names = ['amount', 'items', 'page.size', 'x'];
    const compare = { paths: R.shuffle(names).slice(0, R.int(3)), ignore: R.shuffle(names).slice(0, R.int(2)), keys: { page: R.shuffle(['a', 'b', 'c']).slice(0, 2) } };
    const check = { kind: 'value', source: 'specified', basis: 'doc', expected: { outcome: 'ok', data }, compare };
    const fp = fingerprint(expectationOf(check));
    const shuffled = { ...check, expected: reorder(check.expected), compare: { keys: { page: [...compare.keys.page].reverse() }, ignore: R.shuffle(compare.ignore), paths: R.shuffle(compare.paths) } };
    if (fingerprint(expectationOf(shuffled)) !== fp) return `order changed the fingerprint: ${J(check)}`;
    for (const at of leaves(data)) {
      const changed = structuredClone(data);
      if (!at.length) { if (fingerprint(expectationOf({ ...check, expected: { outcome: 'ok', data: J(data) + 'x' } })) === fp) return `root changed, same fingerprint: ${J(data)}`; continue; }
      let o = changed;
      for (const k of at.slice(0, -1)) o = o[k];
      const k = at.at(-1), x = o[k];
      o[k] = typeof x === 'number' ? x + 1 : typeof x === 'string' ? `${x}x` : typeof x === 'boolean' ? !x : 0;
      if (fingerprint(expectationOf({ ...check, expected: { outcome: 'ok', data: changed } })) === fp) return `leaf ${J(at)} of ${J(data)} changed, same fingerprint`;
    }
    return null;
  });
});

test('invariant: the changes named without a reason are exactly the changed or removed expectations that run.json leaves unexplained', async () => {
  const { compareExpectations, fingerprint } = await import('./expectation.mjs');
  const R = seeded(42);
  const entry = (id, check, value, status = 'passed', scenarioStatus = 'passed') => {
    const expectation = { kind: 'value', source: 'specified', basis: 'doc', value, rules: {} };
    return [`${id}\u0000${check}`, { id, check, status, scenarioStatus, expectation, fingerprint: fingerprint(expectation), observed: { outcome: 'ok', data: 'seen' } }];
  };
  await holds(1000, () => {
    const then = new Map(), now = new Map(), owed = new Set(), changes = [];
    const ids = Array.from({ length: R.int(4) + 1 }, (_, i) => `S${i}`);
    for (const id of ids) {
      const ran = R.chance(0.8), checks = Array.from({ length: R.int(3) + 1 }, (_, i) => `c${i}`);
      for (const c of checks) {
        then.set(...entry(id, c, R.int(3)));
        const act = R.pick(['keep', 'change', 'remove']), v = then.get(`${id}\u0000${c}`).expectation.value;
        if (act === 'keep' && ran) now.set(...entry(id, c, v));
        if (act === 'change' && ran) now.set(...entry(id, c, v + 1));
        const counts = ran && act !== 'keep';
        if (counts) owed.add(`${id}/${c}`);
        if (R.chance(0.4)) changes.push({ id, check: c, reason: 'r' });
      }
      // A scenario that did not run here removes nothing; a check new here has nothing to compare.
      if (ran) { now.set(...entry(id, 'new', 7)); if (!checks.some((c) => now.has(`${id}\u0000${c}`))) now.set(...entry(id, 'keepalive', 1)); }
    }
    const said = new Set(changes.map((x) => `${x.id}/${x.check}`));
    const cmp = compareExpectations(now, then, changes);
    const got = cmp.unexplained.map((x) => `${x.id}/${x.check}`).sort(), want = [...owed].filter((k) => !said.has(k)).sort();
    if (J(got) !== J(want)) return `unexplained ${J(got)}, expected ${J(want)}`;
    const ok = cmp.explained.map((x) => `${x.id}/${x.check}`).sort(), okWant = [...owed].filter((k) => said.has(k)).sort();
    if (J(ok) !== J(okWant)) return `explained ${J(ok)}, expected ${J(okWant)}`;
    const staleWant = changes.filter((x) => !owed.has(`${x.id}/${x.check}`)).length;
    return cmp.stale.length !== staleWant && `stale ${cmp.stale.length}, expected ${staleWant}`;
  });
  function J(x) { return JSON.stringify(x); }
});

test('expectations: what a run made itself is taken out by its name, so the same record in another place, a second record and any other value still show', async () => {
  const { madeBy, withoutOwn, compareExpectations, fingerprint } = await import('./expectation.mjs');
  const runOf = (ids, id) => { const w = writeRun([CREATE({ limits: { maxAttempts: 5, creates: 5 } })]); w.approve(['E-create']); const b = w.open(); for (const x of ids) b.settle(b.admit(call('create', { scenario: 'W-01', input: x })).callId, { outcome: 'answered', created: [x] }); return madeBy(w.run, id); };
  const made = { then: runOf(['700001', '700002', '41'], 'feat/20261201-0900'), now: runOf(['700005', '700006', '42'], 'feat/20261202-1000') };
  const differs = (then, now, basis = ['doc', 'doc']) => {
    const of = (value, b) => { const expectation = { kind: 'value', source: 'derived', basis: b, value: { outcome: 'ok', data: value }, rules: {} }; return new Map([['S\u0000c', { id: 'S', check: 'c', status: 'passed', scenarioStatus: 'passed', expectation, fingerprint: fingerprint(expectation), observed: null }]]); };
    const r = compareExpectations(of(now, basis[1]), of(then, basis[0]), [], made);
    return [r.unexplained.length, r.own.length].join();
  };
  const no = '0,1', yes = '1,0';
  assert.equal(differs({ id: 700001 }, { id: 700005 }), no);
  assert.equal(differs({ id: '700001', by: 'order 700001' }, { id: '700005', by: 'order 700005' }), no);
  assert.equal(differs(1, 1, ['read after run feat/20261201-0900, marker m-202612010900', 'read after run feat/20261202-1000, marker m-202612021000']), no);
  // A short number is a record only when it is the whole value.
  assert.equal(differs({ id: 41 }, { id: 42 }), no);
  assert.equal(differs(1, 1, ['clause 41', 'clause 42']), yes);
  // The time of the run in a marker counts beside letters and signs, and never as a part of a longer number.
  const mark = (a, b) => differs({ no: a }, { no: b });
  for (const form of ['X#Y', 'job_#_1', 'job-#-1', '#']) for (const t of [['202612010900', '202612021000'], ['20261201-0900', '20261202-1000']]) assert.equal(mark(...t.map((x) => form.replace('#', x))), no, form);
  for (const form of ['X#05', '7#', 'X#5Y']) assert.equal(mark(...['202612010900', '202612021000'].map((x) => form.replace('#', x))), yes, form);
  // Shortened, of another run or minute, or on one side only, it is a value like any other; and so is a record ID beside letters.
  assert.deepEqual([mark('X12010900', 'X12021000'), mark('X202612010900', 'X202612021001'), mark('X202611300900', 'X202612021000'), mark('X202612010900', 'X9'), mark('X202612010900Y', 'X202612021000Z'), mark('X700001', 'X700005')], Array(6).fill(yes));
  // The second record where the first stood, a record where a plain value stood, and a changed amount beside an ID.
  assert.equal(differs({ id: 700001 }, { id: 700006 }), yes);
  assert.equal(differs({ id: 90 }, { id: 700005 }), yes);
  assert.equal(differs({ id: 700001, fee: 90 }, { id: 700005, fee: 100 }), yes);
  assert.equal(differs({ id: 700001 }, { id: 700001 }), '0,0');
  const R = seeded(43), own = ['700001', '700002', '41'], next = ['700005', '700006', '42'];
  await holds(500, () => {
    const at = R.int(3), to = R.int(3), extra = R.int(50) + 100, other = R.chance(0.5) ? extra : extra + 1;
    const want = at === to && extra === other ? no : yes, got = differs([own[at], extra], [next[to], other]);
    return got !== want && `${own[at]},${extra} -> ${next[to]},${other}: ${got}, expected ${want}`;
  });
  assert.equal(withoutOwn(null, made.now), null);
});

// ---------- an expectation that each run reads itself ----------

/** A run beside w.run with one scenario R: `body(s)` calls the adapters of `answers`, { adapter: (operation, input) => data }. */
async function readRun(w, id, answers, body, { kind = 'read', targets = {}, ...over } = {}) {
  const runId = `feat/${id}`, dir = path.join(w.ws, 'runs', 'feat', id);
  fs.mkdirSync(dir, { recursive: true });
  const environments = ['local stub', ...Object.values(targets)];
  write(dir, 'run.json', { format: 'verify-run/1', id: runId, request: { text: 'verify it', mode: 'run' }, scope: { layers: ['interface'], inventory: slashes(path.relative(dir, w.inv)) }, targets: environments.map((environment) => ({ environment, entry: 'rpc', shared: false })), ...over });
  const adapters = Object.fromEntries(Object.entries(answers).map(([name, f]) => [name, { fn: async ({ operation, input }) => ({ outcome: 'ok', data: f(operation, input), raw: '' }), ...(targets[name] && { target: targets[name] }) }]));
  const run = openRun({ outDir: path.join(dir, 'interface'), log: () => {}, runId, target: 'local stub', allowWrites: true, inputs: [{ role: 'inventory', path: w.inv }], adapters });
  await run.scenario({ id: 'R', title: 'reads', kind, covers: ['OP1'] }, body);
  run.finish(loadInventory(w.inv));
  return dir;
}
/** What the close of a second run says of the expectations when the first run is delivered: [changes without a reason, values read afresh, moved to a contradicted result], and the lines. */
async function secondRun(first, second) {
  const w = oneOp();
  await deliver(await readRun(w, '20261201-0900', ...first));
  const r = closeAt(await readRun(w, '20261202-0900', ...second)), e = r.summary.expectations;
  return { r, said: [e.unexplained, e.read, e.copied], lines: expItems(r).flatMap((i) => i.ids ?? []), text: expItems(r).map((i) => i.detail).join('\n'), facts: fs.readFileSync(path.join(w.ws, 'runs', 'feat', '20261202-0900', 'delivery', 'facts.md'), 'utf8') };
}
const derived = (data, over = {}) => ({ type: 'derived', from: 'store-query', basis: 'the row in the store', value: { outcome: 'ok', data }, ...over });

test('close: a value that each run reads itself is expected by where it was read; the same value taken over by the script is a stated one', async () => {
  // A warehouse: the stock moves between two runs, and the page shows what the store holds.
  const stock = (n) => ({ app: () => ({ sku: 'K-1', left: n }), store: () => ({ rows: [{ left: n }] }) });
  const body = (take) => async (s) => { const row = await s.call('store', 'stock.bySku', { sku: 'K-1' }); s.check('left', await s.call('app', 'stock.get', { sku: 'K-1' }), derived({ sku: 'K-1', left: take(s, row) })); };
  const { numbersNotAsserted } = await import('./expectation.mjs');
  const read = body((s, row) => s.read(row, 'rows[0].left')), plain = body((s, row) => row.data.rows[0].left);
  let x = await secondRun([stock(5), read], [stock(7), read]);
  assert.deepEqual([x.said, gaps(x.r).filter((g) => g.topic === 'expectations')], [[0, 1, 0], []]);
  assert.deepEqual(x.lines, ['R / left: was 5, now 7, left from store stock.bySku {"sku":"K-1"} at rows[0].left']);
  x = await secondRun([stock(5), plain], [stock(7), plain]);
  assert.deepEqual(x.said, [1, 0, 0]);
  assert.match(x.text, /A value that the script takes afresh from an earlier answer of its run needs no entry once it goes in with s\.read/);
  // The first run after the script takes to s.read states the new form once; the run after it has nothing to state.
  x = await secondRun([stock(5), plain], [stock(5), read]);
  assert.deepEqual([x.said, x.lines], [[1, 0, 0], ['R / left: value, reads; was {"data":{"left":5,"sku":"K-1"},"outcome":"ok"}, now {"data":{"left":"<read>","sku":"K-1"},"outcome":"ok"} (nothing read; now left from store stock.bySku {"sku":"K-1"} at rows[0].left)']]);
  // The table that a reader judges by names where the value came from.
  assert.match(x.facts, /"left":5.* ← the row in the store（store-query），本轮现读 left from store stock\.bySku/);
  // A planned number that the run only read is asserted by nothing: the check would pass on any other in the store.
  const held = { kind: 'value', value: { outcome: 'ok', data: { left: 5, of: 8 } } }, asserted = (e) => numbersNotAsserted('5 of 8 are left', [{ expectation: e }]);
  assert.deepEqual([asserted(held), asserted({ ...held, reads: [{ at: ['data', 'left'] }] })], [[], ['5']]);
});

test('close: what a run reads is another expectation when the question, the source, the place, the moment or a stated part beside it changed', async () => {
  // A mail queue: a message is sent, its journal line carries a serial and a time of the day, and the status is fixed by the contract.
  const mail = (serial) => ({ app: () => ({ id: serial, status: 'SENT' }), journal: (op, input) => ({ lines: [{ serial, before: serial - 1 }], of: input }), copy: () => ({ lines: [{ serial }] }) });
  const check = ({ adapter = 'journal', operation = 'line.find', input = { box: 'out' }, path: at = 'lines[0].serial', status = 'SENT', late = false, expect = {} } = {}) => async (s) => {
    const early = !late && await s.call(adapter, operation, input);
    await s.call('app', 'mail.send', { to: 'a' });
    const line = early || await s.call(adapter, operation, input);
    s.check('line', await s.call('app', 'mail.get', {}), derived({ id: s.read(line, at), status }, expect));
  };
  const w = { kind: 'write' };
  const says = async (change, a = 41, b = 57) => { const x = await secondRun([mail(a), check(), w], [mail(b), check(change), w]); return [...x.said, x.lines.join('\n')]; };
  assert.deepEqual((await says({})).slice(0, 3), [0, 1, 0]);
  const changed = async (change, line, ...n) => { const [unexplained, read, , lines] = await says(change, ...n); assert.deepEqual([unexplained, read], [1, 0], lines); assert.match(lines, line); };
  await changed({ input: { box: 'archive' } }, /^R \/ line: reads; was id from journal line\.find \{"box":"out"\} at lines\[0\]\.serial, now id from journal line\.find \{"box":"archive"\}/);
  await changed({ operation: 'line.last' }, /now id from journal line\.last/);
  await changed({ adapter: 'copy' }, /now id from copy line\.find/);
  await changed({ path: 'lines[0].before' }, /now id from journal .* at lines\[0\]\.before/);
  // Read after the sending where it was read before it: the same question, and another answer is wanted.
  await changed({ late: true }, /now id from journal line\.find .* after app mail\.send/);
  await changed({ status: 'QUEUED' }, /^R \/ line: value; was \{"data":\{"id":"<read>","status":"SENT"\}.*, now \{"data":\{"id":"<read>","status":"QUEUED"\}/);
  await changed({ expect: { basis: 'another rule' } }, /^R \/ line: basis;/);
  await changed({ expect: { compare: { paths: ['id'] } } }, /^R \/ line: rules;/);
  // The changed question shows also where it happens to give the same value.
  await changed({ input: { box: 'archive' } }, /reads/, 41, 41);
  // The source runs somewhere else now, although its name stayed.
  const x = await secondRun([mail(41), check(), { ...w, targets: { journal: 'journal of test' } }], [mail(57), check(), { ...w, targets: { journal: 'journal of the copy' } }]);
  assert.deepEqual([x.said.slice(0, 2), /on journal of test .*, now .* on journal of the copy /.test(x.lines.join())], [[1, 0], true]);
});

test('close: a reference or a source asked with a value read in the run is the same one while that value comes from the same place', async () => {
  // A catalogue: the newest title differs each day, and two editions of the service are compared on it.
  const shop = (id) => ({ app: () => ({ id, name: 'n' }), other: () => ({ id, name: 'n' }), feed: () => ({ items: [{ id }, { id: id + 1 }] }), store: (op, input) => ({ name: 'n', of: input.id }) });
  const newest = (at) => async (s) => { const f = await s.call('feed', 'latest', {}), id = s.read(f, at); await s.compare('same', { adapter: 'app', operation: 'get', input: {} }, { adapter: 'other', operation: 'get', input: { id } }); };
  const chained = (at) => async (s) => { const f = await s.call('feed', 'latest', {}), row = await s.call('store', 'byId', { id: s.read(f, at) }); s.check('name', await s.call('app', 'get', {}), derived({ of: s.read(row, 'of') }, { compare: { paths: ['of'], commonKeysOnly: true } })); };
  for (const body of [newest, chained]) {
    assert.equal((await secondRun([shop(3), body('items[0].id')], [shop(8), body('items[0].id')])).said[0], 0, String(body));
    const x = await secondRun([shop(3), body('items[0].id')], [shop(8), body('items[1].id')]);
    assert.deepEqual([x.said[0], x.lines.length], [1, 1], String(body));
  }
});

test('close: a value cannot be called read when the record of the run does not hold it, and a read does not hide a result that was moved to', async () => {
  // The desk of a library: the due day is worked out, and the shelf keeps it.
  const desk = (due, shelf = due) => ({ app: () => ({ due }), shelf: () => ({ due: shelf }) });
  const read = async (s) => { const card = await s.call('shelf', 'card.get', {}); s.check('due', await s.call('app', 'book.get', {}), derived({ due: s.read(card, 'due') })); };
  const said = (n) => async (s) => { await s.call('shelf', 'card.get', {}); s.check('due', await s.call('app', 'book.get', {}), { ...derived({ due: n }), reads: [{ at: ['data', 'due'], call: 0, path: ['due'] }] }); };
  assert.deepEqual((await secondRun([desk(9), said(9)], [desk(12), said(12)])).said, [1, 0, 0], 'a label of the script is no record');
  // A label written into the evidence counts only where the record bears it out, and the evidence no longer matches its pin.
  const w = oneOp();
  await deliver(await readRun(w, '20261201-0900', desk(9), read));
  const dir = await readRun(w, '20261202-0900', desk(12, 10), said(12)), file = fs.readdirSync(path.join(dir, 'interface', 'evidence')).map((f) => path.join(dir, 'interface', 'evidence', f))[0];
  const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
  ev.checks[0].reads = [{ at: ['data', 'due'], call: 0, path: ['due'] }];
  fs.writeFileSync(file, JSON.stringify(ev));
  const r = closeAt(dir);
  assert.deepEqual([r.summary.expectations.unexplained, r.summary.expectations.read], [1, 0]);
  assert.match(JSON.stringify(gaps(r)), /evidence-changed.*read-mismatch R \/ due/);
  // An expectation that moves to the result it contradicted needs the user, whether it was stated, turned into a read or read all along.
  const state = (n) => async (s) => s.check('due', await s.call('app', 'book.get', {}), derived({ due: n }));
  assert.deepEqual((await secondRun([desk(9), state(10)], [desk(9), read])).said, [1, 0, 1]);
  const moved = await secondRun([desk(9, 10), read], [desk(9), read]);
  assert.deepEqual([moved.said, gaps(moved.r).some((g) => /now equal what the target returned/.test(g.detail))], [[0, 1, 1], true]);
});

test('close: a value read in another answer of the entry under test shows that the system agrees with itself, and is counted so', async () => {
  // A clock-in terminal: the answer to the stamp and the later list come from the same service.
  const clock = { app: (op) => (op === 'stamp' ? { at: '08:01' } : { at: '08:01', kind: 'IN' }) };
  const closeOf = async (over, data = (s, a) => s.read(a), answers = clock) => {
    const w = oneOp(), r = closeAt(await readRun(w, '20261201-0900', answers, async (s) => {
      const a = await s.call(answers.shelf ? 'shelf' : 'app', 'stamp', {}), b = await s.call('app', 'list', {});
      s.check('at', b, derived(data(s, a), { compare: { paths: ['at'] }, ...over }));
    }));
    return [r.summary.passedBySource, items(r, 'origins').map((i) => i.detail.replace(/^\d+ passed check\(s\) /, '').slice(0, 44))];
  };
  const self = 'expect a value read from the code under test', twice = 'expect a value that this run read in another';
  assert.deepEqual(await closeOf({}), [{ 'target-code': 1 }, [self, twice]]);
  assert.deepEqual(await closeOf({ from: 'reference-system' }), [{ 'target-code': 1 }, [self, twice]]);
  // With the invariant that links the two answers, or beside a stated part, it stands as the script says, and the report is told.
  assert.deepEqual(await closeOf({ from: 'invariant' }), [{ derived: 1 }, [twice]]);
  assert.deepEqual(await closeOf({ compare: {} }, (s, a) => ({ at: s.read(a, 'at'), kind: 'IN' })), [{ derived: 1 }, [twice]]);
  assert.deepEqual(await closeOf({}, undefined, { ...clock, shelf: () => ({ at: '08:01' }) }), [{ derived: 1 }, []]);
});

test('invariant: read parts are expected by their place and stated parts by their value, wherever they stand in the expected value', async () => {
  const { compareExpectations, expectationOf, fingerprint } = await import('./expectation.mjs');
  const { fillReads, ReadValue, whollyRead, withoutRead } = await import('../interface-check/reads.mjs');
  const R = seeded(44), J = JSON.stringify;
  const tree = (leaf, d = 0) => (d >= 3 || R.chance(0.35) ? leaf() : R.chance(0.4) ? Array.from({ length: R.int(3) + 1 }, () => tree(leaf, d + 1)) : Object.fromEntries(['a', 'b.c', '7'].filter(() => R.chance(0.7)).map((k) => [k, tree(leaf, d + 1)])));
  const entry = (value, reads, record) => {
    const e = expectationOf({ kind: 'value', source: 'derived', basis: 'b', expected: value, reads, calls: [1], compare: {} }, [{ adapter: 'store', operation: 'q', input: {}, stdout: { outcome: 'ok', data: record } }, { adapter: 'app', operation: 'g', stdout: { outcome: 'ok', data: 0 } }]);
    return new Map([['S\u0000c', { id: 'S', check: 'c', status: 'passed', scenarioStatus: 'passed', expectation: e, fingerprint: fingerprint(e), observed: null }]]);
  };
  await holds(800, () => {
    // One shape, twice: the read leaves differ between the runs, and a stated leaf may.
    const slots = [], shape = tree(() => { slots.push(R.chance(0.5)); return slots.length - 1; }), n = slots.length;
    const other = R.chance(0.5) ? slots.findIndex((x) => !x) : -1;
    const build = (record, bump) => { const fill = (v) => (typeof v === 'number' ? (slots[v] ? new ReadValue(0, [v], record[v]) : 100 + v + (v === other ? bump : 0)) : Array.isArray(v) ? v.map(fill) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))); return fillReads({ outcome: 'ok', data: fill(shape) }); };
    const one = Array.from({ length: n }, (_, i) => i), two = one.map((i) => i + 1000);
    const a = build(one, 0), b = build(two, 1), cmp = compareExpectations(entry(b.value, b.reads, two), entry(a.value, a.reads, one));
    const want = other >= 0 ? 'changed' : slots.some(Boolean) ? 'read' : 'same';
    const got = cmp.unexplained.length ? 'changed' : cmp.read.length ? 'read' : 'same';
    if (got !== want) return `${J(shape)} read ${J(slots)} other ${other}: ${got}, expected ${want}`;
    // The same reads against a record that holds something else are stated values.
    if (slots.some(Boolean) && expectationReads(entry(b.value, b.reads, one)) !== 0) return 'a value that its record does not hold counts as read';
    const places = a.reads.map((r) => r.at);
    if (J(withoutRead(a.value, places)).split('<read>').length - 1 !== places.length) return `not every read is taken out of ${J(a.value)}`;
    const empty = (v) => v && typeof v === 'object' && (Object.keys(v).length === 0 || Object.values(v).some(empty));
    return whollyRead(a.value.data, places.map((p) => p.slice(1))) !== (n > 0 && slots.every(Boolean) && !empty(shape)) && `whollyRead ${J(a)}`;
  });
  function expectationReads(m) { return m.get('S\u0000c').expectation.reads?.length ?? 0; }
});

// ---------- where a stated value came from ----------

test('close: a pass on a value read from the code under test is counted apart; a stated value with no origin is for the report to state', async () => {
  const w = oneOp();
  runFile(w);
  await runIds(w, 'interface', ['A']);
  await runIds(w, 'code', ['B'], { from: 'target-code' });
  await runIds(w, 'bare', ['C'], { from: null });
  const r = close(w);
  assert.deepEqual([r.exitCode, r.summary.counts.passed, r.summary.passedBySource], [0, 3, { specified: 2, 'target-code': 1 }]);
  const origins = r.summary.items.filter((i) => i.topic === 'origins');
  assert.deepEqual(origins.map((i) => [i.kind, i.ids]), [['judgment', ['B / n']], ['judgment', ['C / n']]]);
  assert.match(origins[0].detail, /^1 passed check\(s\) expect a value read from the code under test \(from target-code\): each shows that the code agrees with itself/);
  // The origin is kept in the results file and in the evidence, and the recheck judges it the same.
  const res = JSON.parse(fs.readFileSync(path.join(w.run, 'code', 'results.json'), 'utf8'));
  assert.equal(res.scenarios[0].checks[0].from, 'target-code');
  assert.deepEqual(r.summary.results.find((x) => x.path === 'code/results.json').problems, []);
});

test('interface-check: a case table names where a stated value came from, from a fixed list', async () => {
  const { normalizeCase } = await import('../interface-check/cli.mjs');
  const c = (expect) => normalizeCase({ id: 'X-1', title: 'x', kind: 'read', target: { adapter: 'a', operation: 'op', input: {} }, expect }, 0, { dir: '.' });
  const value = { outcome: 'ok', data: { limit: 50000 } };
  assert.equal(c({ type: 'derived', basis: 'OrderService line 40', from: 'target-code', value }).case.expect.from, 'target-code');
  assert.equal(c({ type: 'specified', basis: 'contract 1.2', value }).case.expect.from, undefined);
  assert.deepEqual(c({ type: 'specified', basis: 'contract 1.2', from: 'code', value }).errors, ['case X-1: specified expectation from must be one of document, user, reference-system, store-query, invariant, calculation, target-code']);
});

test('command lines: each one runs through a linked skill directory, and an import runs none', () => {
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'link-')), 'scripts'), scripts = path.resolve(here, '..');
  fs.symlinkSync(scripts, link, 'junction');
  const tools = fs.readdirSync(scripts).filter((d) => fs.existsSync(path.join(scripts, d, 'cli.mjs')));
  assert.deepEqual(tools.sort(), ['capture-check', 'interface-check', 'plan-check', 'results', 'ui']);
  for (const tool of tools) {
    const direct = spawnSync(process.execPath, [path.join(scripts, tool, 'cli.mjs')], { encoding: 'utf8' });
    for (const flags of [[], ['--preserve-symlinks-main']]) {
      const r = spawnSync(process.execPath, [...flags, path.join(link, tool, 'cli.mjs')], { encoding: 'utf8' });
      assert.deepEqual([r.status, r.stderr], [2, direct.stderr], tool);
    }
    assert.match(direct.stderr, /usage/);
    const url = JSON.stringify(pathToFileURL(path.join(link, tool, 'cli.mjs')).href);
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${url})`], { encoding: 'utf8' });
    assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, '', ''], tool);
  }
});
