import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holds, seeded } from '../testing/random.mjs';
import { countStatuses, coverage, hiddenTotals, loadInventory, mergeFiles, reachedResults, summaryLines, writeReached, FORMAT } from './results.mjs';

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

test('reachedResults makes one triggered unverified record that covers each reached ID once', () => {
  const r = reachedResults({ ids: ['C1', 'OP1', 'C1'], inventory: INVENTORY, now: 'T' });
  assert.equal(r.format, FORMAT);
  assert.equal(r.scenarios.length, 1);
  const [s] = r.scenarios;
  assert.deepEqual([s.id, s.layer, s.kind, s.status, s.triggered], ['REACHED/page', 'page', 'read', 'unverified', true]);
  assert.deepEqual(s.covers, ['C1', 'OP1']);
  assert.deepEqual(r.run.declaredCovers, ['C1', 'OP1']);
  assert.deepEqual(r.coverage.control, { tested: 1, total: 1, untested: [] });
  assert.equal(s.coverageOnly, true);
  assert.deepEqual([r.counts.unverified, r.counts.selected], [0, 0]);
  assert.equal(reachedResults({ ids: ['X'], id: 'EXP-1', layer: 'interface', evidence: 'explore/findings.md' }).scenarios[0].evidence, 'explore/findings.md');
});

test('reachedResults rejects an empty list and, with an inventory, an unknown ID', () => {
  assert.throws(() => reachedResults({ ids: [] }), /at least one inventory item ID/);
  assert.throws(() => reachedResults({ ids: ['C1', 'C9'], inventory: INVENTORY }), /not in the inventory: C9/);
});

test('writeReached reads an items file, and the merge counts the reached controls as tested', () => {
  const dir = tmp();
  const items = path.join(dir, 'reached.txt');
  fs.writeFileSync(items, '# explorer reached\r\nC1\r\n\r\nOP2\n');
  const out = path.join(dir, 'reached.json');
  assert.equal(writeReached({ items, inventory: write(dir, 'inv.json', INVENTORY), out, log: () => {} }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).scenarios[0].covers, ['C1', 'OP2']);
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
