import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { runCheck } from '../capture-check/core.mjs';
import { runTable } from '../interface-check/cli.mjs';
import { closeRun } from './close.mjs';
import { writePlan } from './plan.mjs';
import { rerun } from './rerun.mjs';
import { loadInventory, reachedResults } from './results.mjs';
import { printStatus } from './status.mjs';

const put = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file; };
const quiet = () => {};
const spawnReached = (actions, inventory, out, id) => childProcess.spawnSync(process.execPath, [path.join(import.meta.dirname, 'cli.mjs'), 'reached', '--actions', actions, '--inventory', inventory, '--out', out, '--run-id', id]).status;
// An adapter in its own process, as in a project: it answers each operation from answers.json, so a test changes the system by changing that file.
const ADAPTER = `import fs from 'node:fs';
let b = ''; process.stdin.on('data', (d) => { b += d; }).on('end', () => {
  const { operation } = JSON.parse(b);
  fs.appendFileSync(new URL('./calls.log', import.meta.url), operation + '\\n');
  const data = JSON.parse(fs.readFileSync(new URL('./answers.json', import.meta.url), 'utf8'))[operation];
  console.log(JSON.stringify(data === 'down' ? { outcome: 'unavailable', reason: 'no connection' } : { outcome: 'ok', data, raw: String(data) }));
});`;
const op = (id, call, over = {}) => ({ id, kind: 'operation', name: id, call, ...over });
/** A saved case: the operation answers 1. */
const one = (id, operation, covers, over = {}) => ({ id, title: id, kind: 'read', target: { adapter: 'app', operation, input: {} }, expect: { type: 'specified', basis: 'contract', value: { outcome: 'ok', data: 1 } }, covers: [covers], ...over });

const scene = (id, view, clauses) => ({ id, kind: 'scenario', name: `condition ${id}`, view, expect: 'a is 1', ...(clauses && { clauses }) });
/** An inventory with a scenario plan: the statements `ids`, the operation OP-A and `scenes`; a view with no scenario has a reason, unless a caller replaces them. */
const plan = (scenes, ids = ['R1']) => ({ basis: [{ id: 'R', source: 'doc', numbered: false, clauses: ids.map((id) => ({ id, text: `statement ${id}` })) }], items: [op('OP-A', 'a', { basis: 'R' }), ...scenes],
  notApplicable: Object.fromEntries(['flow', 'input', 'rule', 'state', 'failure', 'impact'].filter((v) => !scenes.some((s) => s.view === v)).map((v) => [v, 'nothing here'])) });

/** A project whose feature `feat` has an inventory, a case table and an adapter. */
function project({ inventory, cases, answers }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-')), ws = path.join(root, '.stepwitness');
  put(path.join(ws, '.gitignore'), '*\n');
  put(path.join(ws, 'harness', 'app.mjs'), ADAPTER);
  const p = { root, ws, inventory: put(path.join(ws, 'scenarios', 'feat', 'inventory.json'), inventory), cases: put(path.join(ws, 'scenarios', 'feat', 'cases.json'), { cases }),
    adapters: put(path.join(ws, 'harness', 'adapters.json'), { app: { command: [process.execPath, 'app.mjs'] } }) };
  p.answer = (a) => put(path.join(ws, 'harness', 'answers.json'), a);
  p.calls = () => { const f = path.join(ws, 'harness', 'calls.log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n') : []; };
  p.answer(answers);
  return p;
}
const TEST = { environment: 'test', entry: 'http', shared: true };
/** Run the project's table once in runs/feat/{name} and, unless told otherwise, deliver it. */
async function run(p, name, { target = TEST, grep, deliver = true, exclusions } = {}) {
  const dir = path.join(p.ws, 'runs', 'feat', name), id = `feat/${name}`;
  put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify it', mode: 'run' }, scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json', exclusions }, targets: [target] });
  await runTable({ cases: p.cases, adapters: p.adapters, inventory: p.inventory, out: path.join(dir, 'interface'), 'run-id': id, target: target.environment, grep, log: quiet });
  if (deliver) closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  return dir;
}
function status(p, over = {}) {
  const lines = [], { features } = printStatus({ workspace: p.root, log: (l) => lines.push(l), ...over });
  const states = Object.fromEntries((features[0]?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i.state])));
  return { text: lines.join('\n'), states, feature: features[0] };
}

test('inventory: a basis needs its source, a total is a count, and an item names a basis that exists', () => {
  const load = (x) => loadInventory(put(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inv-')), 'i.json'), x));
  assert.equal(load({ items: [op('A', 'a')] }).items.length, 1);
  assert.equal(load({ basis: [{ id: 'R', source: 'doc', total: 3 }], items: [op('A', 'a', { basis: 'R' })] }).basis[0].total, 3);
  assert.throws(() => load({ basis: [{ id: 'R' }], items: [] }), /needs id and source/);
  assert.throws(() => load({ basis: [{ id: 'R', source: 'doc', total: 0 }], items: [] }), /total is the number of items/);
  assert.throws(() => load({ basis: [{ id: 'R', source: 'doc' }], items: [op('A', 'a', { basis: 'S' })] }), /basis "S" is not in the inventory's basis list/);
});

test('status: the total comes from the source and not from the list; what only a stand-in answered is no real pass; close leaves the missing items unfinished', async () => {
  const p = project({ answers: { a: 1, b: 2, c: 1 }, cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B')],
    inventory: { basis: [{ id: 'R-1', source: 'findings.pdf, page 3', total: 10 }], items: [op('OP-A', 'a', { basis: 'R-1' }), op('OP-B', 'b', { basis: 'R-1' }), op('OP-C', 'c', { basis: 'R-1' })] } });
  const local = await run(p, '20261201-0900', { target: { environment: 'local', entry: 'http', shared: false, simulated: ['login service'] } });
  let s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'stand-in', 'OP-B': 'failed', 'OP-C': 'untested' });
  assert.match(s.text, /^R-1 \(findings\.pdf, page 3\): 10 in total$/m);
  assert.match(s.text, /passed 0, passed only with stand-ins 1, .* failed 1, not verified 0, not tested 8 \(7 of them not even listed\)/);
  assert.match(s.text, /passed only with stand-ins for login service: OP-A/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(local, 'delivery', 'summary.json'), 'utf8')).unfinished.includes('R-1: 7 of 10 not listed in the inventory -- the source is findings.pdf, page 3'));
  // The same cases on the shared environment settle it; the local failure still shows.
  p.answer({ a: 1, b: 1, c: 1 });
  await run(p, '20261202-0900');
  s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'passed', 'OP-B': 'passed', 'OP-C': 'untested' });
  assert.match(s.text, /also failed: B on local/);
});

test('status: a target of its own that does not say what is real is told apart; an empty list of stand-ins says that all is real', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900', { target: { environment: 'local', entry: 'http', shared: false } });
  const s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'unstated' });
  assert.match(s.text, /Items with no basis: 1 in total by the inventory alone/);
  assert.match(s.text, /^- no source is on record for this scope: the list was chosen by whoever wrote it/m);
  await run(p, '20261202-0900', { target: { environment: 'local', entry: 'http', shared: false, simulated: [] } });
  assert.deepEqual(status(p).states, { 'OP-A': 'passed' });
});

test('status and close: the entry that a case used says whether a stand-in took part, so one run tells a real entry from a simulated one', async () => {
  const p = project({ answers: { a: 1, b: 1, c: 1 }, inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b'), op('OP-C', 'c')] },
    cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B', { target: { adapter: 'direct', operation: 'b', input: {} } }), one('C', 'c', 'OP-C', { target: { adapter: 'quiet', operation: 'c', input: {} } })] });
  const command = [process.execPath, 'app.mjs'];
  put(p.adapters, { app: { command, simulated: [] }, direct: { command, simulated: ['login service'] }, quiet: { command } });
  // The run file claims that all is real, as a run once did while it made up the login itself.
  const dir = await run(p, '20261201-0900', { target: { ...TEST, simulated: [] } });
  const s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'passed', 'OP-B': 'stand-in', 'OP-C': 'passed' });
  assert.match(s.text, /passed only with stand-ins for login service: OP-B/);
  const summary = fs.readFileSync(path.join(dir, 'delivery', 'summary.json'), 'utf8');
  assert.match(summary, /direct: login service/);
  assert.match(summary, /does not state whether a stand-in takes part[^\]]*quiet/);
  put(p.adapters, { app: { command, simulated: 'login' } });
  await assert.rejects(run(p, '20261202-0900'), /"simulated" lists what a stand-in replaces/);
});

test('status: a page verdict takes the target and the stand-ins from the client that recorded the capture', () => {
  for (const [simulated, state] of [[[], 'passed'], [['login service'], 'stand-in']]) {
    const p = project({ answers: {}, cases: [], inventory: { items: [{ id: 'P-1', kind: 'operation', name: 'list', call: ['api.list', 'list'] }, { id: 'C-1', kind: 'control', name: 'query' }, { id: 'C-2', kind: 'control', name: 'reset' }] } }), id = 'feat/20261201-0900', dir = path.join(p.ws, 'runs', 'feat', '20261201-0900');
    put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'x', mode: 'run' }, scope: { layers: ['page'], inventory: '../../../scenarios/feat/inventory.json' }, targets: [{ environment: 'test', entry: 'shop', shared: true, simulated: [] }] });
    const capture = put(path.join(dir, 'ui', 'capture.jsonl'), [{ format: 'request-capture/1', client: 'shop', target: 'test', simulated }, { op: 'list', params: { page: 1 }, ts: '2026-12-01T09:00:00Z', ref: { file: 'requests.jsonl', line: 1 }, outcome: 'ok' }, { op: 'list', params: { page: 2 }, ts: '2026-12-01T09:00:01Z', ref: { file: 'requests.jsonl', line: 2 }, blocked: true, injected: true }].map((l) => JSON.stringify(l)).join('\n'));
    const rules = put(path.join(p.ws, 'scenarios', 'feat', 'rules.json'), { format: 'request-rules/1', operations: { list: { source: 'specified', basis: 'doc', fields: { page: { type: 'number' } } } } });
    assert.equal(runCheck({ capture: [capture], rules, inventory: p.inventory, out: path.join(dir, 'check'), runId: id, log: quiet }), 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'check', 'results.json'), 'utf8')).run.target, 'test');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'check', 'results.json'), 'utf8')).run.requests.target, { total: 2, reached: 1, gated: 0, injected: 1, unanswered: 0 });
    const actions = put(path.join(dir, 'ui', 'actions.jsonl'), [{ format: 'control-actions/1' }, { control: 'C-1', action: 'click', evidence: 'capture.jsonl:2' }].map((l) => JSON.stringify(l)).join('\n'));
    assert.equal(spawnReached(actions, p.inventory, path.join(dir, 'reached-results.json'), id), 0);
    assert.deepEqual(status(p).states, { 'P-1': state, 'C-1': 'operated', 'C-2': 'untested' });
    assert.match(status(p).text, /operated with no verdict of its own 1, not tested 1/);
  }
});

test('status: a later run of some cases does not hide an earlier failure of another; a case dropped from its table no longer counts; a result edited by hand is refused', async () => {
  const p = project({ answers: { a: 1, x: 2 }, cases: [one('A1', 'a', 'OP-A'), one('A2', 'x', 'OP-A')], inventory: { items: [op('OP-A', ['a', 'x'])] } });
  await run(p, '20261201-0900');
  const second = await run(p, '20261202-0900', { grep: '^A1$', deliver: false });
  let s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'failed' });
  assert.match(s.text, /failed: OP-A \(A2 on test\)/);
  assert.match(s.text, /run 20261202-0900 stopped before its delivery/);
  put(p.cases, { cases: [one('A1', 'a', 'OP-A'), one('A3', 'a', 'OP-A')] });
  s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'passed' });
  assert.match(s.text, /scenarios\/feat\/cases\.json changed after the last run that used it/);
  assert.match(s.text, /saved cases that no run has judged: A3/);
  // Without the earlier run, only the edited file is left, and it proves nothing.
  fs.rmSync(path.join(p.ws, 'runs', 'feat', '20261201-0900'), { recursive: true });
  const file = path.join(second, 'interface', 'results.json'), r = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete r.receipt;
  fs.writeFileSync(file, JSON.stringify(r));
  s = status(p);
  assert.deepEqual(s.states, { 'OP-A': 'untested' });
  assert.match(s.text, /not counted, .*20261202-0900\/interface\/results\.json \(no receipt\)/);
});

test('status: a run that passed all of its own short list is not done; the missing source and what the run left out stay open', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900', { exclusions: [{ what: 'writes', reason: 'not authorized' }] });
  const { text, states } = status(p);
  assert.deepEqual(states, { 'OP-A': 'passed' });
  assert.match(text, /^- left out of the last run: writes -- not authorized$/m);
  assert.doesNotMatch(text, /Open: nothing/);
  // A sourced count of operations is still no statement of the conditions; a complete plan whose scenario passed is.
  put(p.inventory, { basis: [{ id: 'R', source: 'the request', total: 1 }], items: [op('OP-A', 'a', { basis: 'R' })] });
  await run(p, '20261202-0900');
  assert.match(status(p).text, /^- no scenario plan: /m);
  put(p.inventory, plan([scene('S1', 'flow', ['R1'])]));
  put(p.cases, { cases: [one('A', 'a', 'OP-A', { covers: ['OP-A', 'S1'] })] });
  await run(p, '20261203-0900');
  assert.match(status(p).text, /^Open: nothing$/m);
});

test('plan: a scenario names its view, its expected result and what it shows', () => {
  const load = (x) => loadInventory(put(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inv-')), 'i.json'), x));
  assert.equal(load(plan([scene('S1', 'flow', ['R1'])])).items.at(-1).basis, 'R');
  assert.throws(() => load(plan([scene('S1', 'happy', ['R1'])])), /view is one of flow, input/);
  assert.throws(() => load(plan([{ ...scene('S1', 'flow', ['R1']), expect: ' ' }])), /needs expect/);
  assert.throws(() => load(plan([scene('S1', 'flow', ['R9'])])), /no basis holds the clause "R9"/);
  assert.throws(() => load(plan([scene('S1', 'flow')])), /name the clauses that it shows, or its basis/);
  assert.throws(() => load({ basis: [{ id: 'R', source: 'doc', numbered: false, clauses: [{ id: 'R1' }] }], items: [] }), /needs id and text/);
  assert.throws(() => load({ items: [], notApplicable: { flow: '' } }), /gives a reason/);
});

test('plan: the numbers of the source that the plan does not hold are named, and two results of one number do not hide another', () => {
  const numbered = (clauses, over = {}) => ({ ...plan([scene('S1', 'flow', clauses.map((c) => c.id))]), basis: [{ id: 'R', source: 'doc', total: 3, clauses, ...over }], items: [scene('S1', 'flow', clauses.map((c) => c.id))] });
  const open = (inv) => { const p = project({ answers: {}, cases: [], inventory: inv }); return { p, open: writePlan({ workspace: p.root, feature: 'feat', log: quiet }).open }; };
  const c = (id, no) => ({ id, text: id, no });
  const { p, open: gaps } = open(numbered([c('1a', 1), c('1b', 1), c('3', 3)]));
  assert.deepEqual(gaps, ['R: the plan does not hold number 2 of its source, doc']);
  assert.match(status(p).text, /^- R: the plan does not hold number 2 of its source, doc$/m);
  assert.deepEqual(open(numbered([c('1', 1), c('2', 2), c('3', 3)])).open, []);
  assert.throws(() => open(numbered([c('1', 1), { id: '2', text: 'two' }])), /clause 2 needs no, its number in the source, from 1 to 3/);
  assert.throws(() => open(numbered([c('1', 1)], { total: undefined })), /give total, the highest number of the source's own list, or "numbered": false/);
});

test('plan: a statement or a view with no scenario is open, and the page for the user shows it', () => {
  const p = project({ answers: { a: 1 }, cases: [], inventory: { ...plan([{ ...scene('S1', 'flow', ['R1']), first: true }, { ...scene('S2', 'rule', ['R1']), expect: 'NEEDS-DECISION: a | b' }], ['R1', 'R2']), notApplicable: { input: 'no input' } } });
  const lines = [], r = writePlan({ workspace: p.root, feature: 'feat', log: (l) => lines.push(l) });
  assert.equal(r.exitCode, 1);
  assert.match(lines[0], /^feat: 2 scenarios \(flow 1, input 0, rule 1, /);
  assert.equal(lines[1], 'Run first: S1');
  assert.ok(r.open.includes('no scenario shows R2: statement R2'));
  assert.ok(r.open.includes('no scenario of the view "state", and no reason'));
  assert.ok(!r.open.some((o) => o.includes('"input"')));
  assert.ok(r.open.some((o) => o.startsWith('S2 waits for a decision')));
  const page = fs.readFileSync(r.file, 'utf8');
  assert.match(page, /\| R2 \| statement R2 \| none \|/);
  assert.match(page, /NEEDS-DECISION: a \\\| b/);
  assert.match(page, /None: no input/);
  assert.equal(writePlan({ workspace: put(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-')), '.stepwitness', 'scenarios', 'feat', 'inventory.json'), plan([scene('S1', 'flow', ['R1'])])).split('.stepwitness')[0], feature: 'feat', log: quiet }).exitCode, 0);
});

test('plan: every operation reached and passed is not the end while a scenario has no result', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A', { covers: ['OP-A', 'S1'] })], inventory: plan([scene('S1', 'flow', ['R1']), scene('S2', 'failure', ['R1'])]) });
  const dir = await run(p, '20261201-0900'), { text, states } = status(p);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'), 'utf8'));
  assert.deepEqual(summary.coverage.operation.untested, []);
  assert.ok(summary.unfinished.some((u) => u.startsWith('scenario S2: not reached')));
  assert.deepEqual(states, { S1: 'passed', S2: 'untested', 'OP-A': 'passed' });
  assert.match(text, /^Scenarios \(the scenario plan\): 2 in total$/m);
  assert.match(text, /^- not tested: S2$/m);
});

test('reached: an exploration cannot count a scenario', () => {
  assert.throws(() => reachedResults({ ids: ['S1'], inventory: plan([scene('S1', 'flow', ['R1'])]) }), /a scenario needs a verdict/);
});

test('status: a run that did not reach the system takes no earlier verdict away', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900');
  p.answer({ a: 'down' });
  await run(p, '20261202-0900');
  const s = status(p);
  assert.deepEqual([s.states, s.feature.records.map((r) => [r.run, r.status])], [{ 'OP-A': 'passed' }, [['20261201-0900', 'passed']]]);
});

test('status: no inventory, no workspace and a workspace elsewhere in the project are each named', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900', { deliver: false });
  fs.rmSync(p.inventory);
  put(path.join(p.root, '.scratch', 'task', '.stepwitness', '.gitignore'), '*\n');
  const s = status(p);
  assert.match(s.text, /no inventory \(scenarios\/feat\/inventory\.json\): how much there is to verify is not on record/);
  assert.match(s.text, /Other workspaces, not counted above\n- \.scratch\/task\/\.stepwitness/);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-')), lines = [];
  assert.deepEqual(printStatus({ cwd: bare, log: (l) => lines.push(l) }), { exitCode: 0, features: [] });
  assert.match(lines[0], /^No \.stepwitness in /);
  assert.throws(() => printStatus({ workspace: p.root, feature: 'other', log: quiet }), /holds no feature other/);
});

test('status and rerun: a deployment after the verdicts makes them old; a rerun records the version that it ran on', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900', { target: { ...TEST, version: 'build 7' } });
  assert.match(status(p).text, /Version of test: verdicts rest on build 7\. A newer deployment cannot be ruled out here/);
  put(path.join(p.ws, 'harness', 'versions.json'), { test: { command: [process.execPath, '-e', 'console.log("build 8")'] } });
  assert.match(status(p).text, /- test now runs build 8; verdicts rest on build 7: run again/);
  await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet });
  assert.match(status(p).text, /^Version of test: build 8, the one the verdicts rest on$/m);
  put(path.join(p.ws, 'harness', 'versions.json'), { test: { command: [process.execPath, '-e', 'process.exit(3)'] } });
  assert.match(status(p).text, /now unknown: the command ended with exit code 3 and printed no version/);
});

test('rerun: the saved cases run again in a new directory beside the untouched earlier run; verdicts are compared, a write is not sent, and the run can be delivered', async () => {
  const p = project({ answers: { a: 1, b: 2, c: 1, w: 1 }, cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B'), one('C', 'c', 'OP-C'), one('W', 'w', 'OP-W', { kind: 'write' })],
    inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b'), op('OP-C', 'c'), op('OP-W', 'w')] } });
  const first = await run(p, '20261201-0900');
  p.answer({ a: 1, b: 1, c: 5, w: 1 });
  const lines = [], r = await rerun({ workspace: p.root, feature: 'feat', text: 'fixed, run it again', now: new Date(2026, 11, 2, 9, 5), log: (l) => lines.push(l) });
  assert.equal(path.basename(r.run), '20261202-0905');
  assert.equal(r.exitCode, 0, lines.join('\n'));
  assert.equal(p.calls().includes('w'), false);
  const saved = JSON.parse(fs.readFileSync(path.join(r.run, 'run.json'), 'utf8'));
  assert.deepEqual([saved.request.text, saved.prior.run, saved.prior.intent], ['fixed, run it again', '../20261201-0900', 'repeat']);
  const compared = fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8');
  assert.match(compared, /^Both passed: 1\. Passed before, and not now: 1\. Passes now, and did not before: 1\. Not passed in either run: 1\. New in this run: 0\. Judged before and not now: 0\.$/m);
  assert.match(compared, /^- B: failed -> passed$/m);
  assert.match(compared, /^- C: passed -> failed -- .*expected 1, got 5 \[interface\/evidence\/.*\.json\]$/m);
  assert.match(compared, /^- W: skipped -> skipped -- write scenario/m);
  assert.equal(closeRun({ run: first, mode: 'check', log: quiet }).summary.items.at(-1).detail.endsWith('every pinned file are unchanged'), true);
  const done = closeRun({ run: r.run, mode: 'final', report: put(path.join(r.run, 'report.md'), '# Report\n'), log: quiet });
  assert.deepEqual([done.exitCode, done.summary.completeness], [0, 'verified-with-unfinished']);
  // A second rerun starts from the newest delivered run, in a directory of its own, and adds no second harness line.
  const harness = fs.readFileSync(path.join(p.ws, 'harness', 'HARNESS.md'), 'utf8');
  const again = await rerun({ workspace: p.root, feature: 'feat', text: 'again', now: new Date(2026, 11, 2, 9, 5), log: quiet });
  assert.equal(path.basename(again.run), '20261202-0905-2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(again.run, 'run.json'), 'utf8')).prior.run, '../20261202-0905');
  assert.equal(fs.readFileSync(path.join(p.ws, 'harness', 'HARNESS.md'), 'utf8'), harness);
});

test('rerun: it keeps what the earlier run selected, names a changed table and lists results that it cannot repeat', async () => {
  const p = project({ answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B')], inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b')] } });
  const dir = await run(p, '20261201-0900', { grep: '^A$', deliver: false });
  put(path.join(dir, 'page', 'results.json'), { format: 'scenario-results/1', run: { target: 'test', startedAt: '2026-12-01T00:00:00Z' }, scenarios: [{ id: 'P', title: 'P', layer: 'page', kind: 'read', status: 'passed', covers: [], triggered: true }] });
  put(path.join(dir, 'local', 'results.json'), { format: 'scenario-results/1', run: { target: 'local', startedAt: '2026-12-01T00:00:00Z' }, scenarios: [{ id: 'L', title: 'L', layer: 'interface', kind: 'write', status: 'failed', covers: [], triggered: true }] });
  closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  put(p.cases, { cases: [one('A', 'a', 'OP-A', { title: 'reworded' }), one('B', 'b', 'OP-B')] });
  const r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet });
  const results = JSON.parse(fs.readFileSync(path.join(r.run, 'interface', 'results.json'), 'utf8'));
  assert.deepEqual(results.scenarios.filter((s) => s.status !== 'skipped').map((s) => s.id), ['A']);
  const compared = fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8');
  assert.match(compared, /Changed since the earlier run, .*: scenarios\/feat\/cases\.json/);
  assert.match(compared, /^- P: passed in page\/results\.json$/m);
  assert.match(compared, /^Not run by this command\. .*:\n- page\/results\.json on test: written by no tool on record$/m);
  // A check that wrote with no effect facts on record cannot run again as saved; its verdict stays open in the close.
  assert.match(compared, /^Left out: it writes, .*:\n- local\/results\.json on local: written by no tool on record$/m);
  assert.match(fs.readFileSync(path.join(r.run, 'delivery', 'facts.md'), 'utf8'), /^- L: failed in the prior run, not judged in this run$/m);
});

test('rerun: a call that the earlier run traced as state-changing is refused at the send point, even in a case marked as a read', async () => {
  const p = project({ answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B')], inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b')] } });
  const dir = await run(p, '20261201-0900', { deliver: false }), hold = { holds: true, basis: ['read in the source'] };
  put(path.join(dir, 'effects.json'), { format: 'effects/1', operations: [
    { id: 'E-a', target: 'test', entry: 'app', operation: 'a', trace: { verdict: 'read-only', basis: ['selects only'] } },
    { id: 'E-b', target: 'test', entry: 'app', operation: 'b', trace: { verdict: 'writes', basis: ['updates a counter'] }, effects: [{ landing: 'table t', shared: true }],
      properties: { own: hold, contained: hold, needed: hold, recoverable: hold }, need: 'to read it', records: 'none', limits: { maxAttempts: 1 }, cleanup: ['none'] }] });
  closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  const before = p.calls().filter((c) => c === 'b').length;
  const r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet });
  const byId = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(r.run, 'interface', 'results.json'), 'utf8')).scenarios.map((s) => [s.id, s.status]));
  assert.deepEqual([byId, p.calls().filter((c) => c === 'b').length], [{ A: 'passed', B: 'blocked' }, before]);
});

test('rerun: with nothing to repeat or an unusable table it says so and leaves no directory', async () => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  const go = (o) => rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet, ...o });
  await run(p, '20261201-0900', { deliver: false });
  await assert.rejects(go(), /no delivered run with a case table/);
  await assert.rejects(go({ text: ' ' }), /--text is required/);
  closeRun({ run: path.join(p.ws, 'runs', 'feat', '20261201-0900'), mode: 'final', report: put(path.join(p.ws, 'runs', 'feat', '20261201-0900', 'report.md'), '# Report\n'), log: quiet });
  put(p.cases, { cases: [one('A', 'a', 'OP-GONE')] });
  await assert.rejects(go(), /covers OP-GONE, which the inventory lacks/);
  assert.deepEqual(fs.readdirSync(path.join(p.ws, 'runs', 'feat')), ['20261201-0900']);
});

test('rerun: where a process with pipes is refused, the adapters, Git and the version command run through files, and no file is left', async (t) => {
  const p = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(p, '20261201-0900');
  put(path.join(p.ws, 'harness', 'versions.json'), { test: { command: [process.execPath, '-e', 'console.log("build 8")'] } });
  // The refusal as the Codex sandbox on Windows gives it: spawn throws, spawnSync returns the error, and nothing starts.
  const denied = () => Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }), piped = (o) => !o?.stdio || [].concat(o.stdio).includes('pipe');
  const { spawn, spawnSync } = childProcess;
  let refusals = 0;
  t.mock.method(childProcess, 'spawn', (c, a, o) => { if (piped(o)) { refusals++; throw denied(); } return spawn(c, a, o); });
  t.mock.method(childProcess, 'spawnSync', (c, a, o) => { if (piped(o)) { refusals++; return { error: denied(), status: null, stdout: null, stderr: null }; } return spawnSync(c, a, o); });
  syncBuiltinESMExports();
  const left = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('stepwitness-')).length, before = left();
  try {
    const r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet });
    assert.equal(r.exitCode, 0, fs.readFileSync(path.join(r.run, 'delivery', 'facts.md'), 'utf8'));
    assert.match(fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8'), /^Both passed: 1\./m);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.run, 'run.json'), 'utf8')).targets[0].version, 'build 8');
    assert.ok(refusals >= 3);
    assert.equal(left(), before);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
