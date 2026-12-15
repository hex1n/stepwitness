import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holds, seeded } from '../testing/random.mjs';
import { countStatuses, coverage, hiddenTotals, loadInventory, mergeFiles, reachedResults, readActions, summaryLines, writeReached, FORMAT } from './results.mjs';
import { openRun } from '../interface-check/core.mjs';
import { runCheck } from '../capture-check/core.mjs';
import { closePlan, closeRun } from './close.mjs';
import { pinPlan } from '../plan-check/pin.mjs';
import { parseCloseArgs } from './cli.mjs';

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
  assert.match(facts, /^Run feat\/20261214-0100: verified-with-unfinished -- what ran has evidence behind it; some of what the request called for is not done/);
  assert.match(facts, /^  - OP1: not reached; cases judged 0\/0 \(no case covers it\)$/m);
  const skipped = workspace();
  runFile(skipped);
  const run = openRun({ outDir: path.join(skipped.run, 'interface'), log: () => {}, runId: RUN, grep: /^ONE$/, inputs: [{ role: 'inventory', path: skipped.inv }], adapters: { app: { fn: async () => OK } } });
  for (const [id, item, op] of [['ONE', 'OP1', 'one'], ['TWO', 'OP2', 'two']]) await run.scenario({ id, title: id, kind: 'read', covers: [item] }, async (s) => { s.check('n', await s.call('app', op, {}), { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: { n: 1 } } }); });
  run.finish(loadInventory(skipped.inv));
  close(skipped);
  assert.match(fs.readFileSync(path.join(skipped.run, 'delivery', 'facts.md'), 'utf8'), /^  - OP2: not reached; cases judged 0\/0 \(a case covers it and did not run\)$/m);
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
  const outDir = path.join(w.ws, 'runs', ...id.split('/'), out);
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
async function runIds(w, out, ids, { derived = false } = {}) {
  const run = openRun({ outDir: path.join(w.run, out), log: () => {}, runId: RUN, target: 'local stub', inputs: [{ role: 'inventory', path: w.inv }, { role: 'cases', path: w.cases }], adapters: { app: { fn: async () => OK } } });
  for (const id of ids) {
    await run.scenario({ id, title: id, kind: 'read', covers: ['OP1'] }, async (s) => {
      s.check('n', await s.call('app', 'one', {}), { type: derived ? 'derived' : 'specified', basis: derived ? 'counted from the seed file' : 'contract', value: { outcome: 'ok', data: { n: 1 } } });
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
  assert.deepEqual([plain.summary.passedBySource, plain.summary.items.filter((i) => i.kind === 'judgment').length], [{ specified: 2 }, 0]);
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
