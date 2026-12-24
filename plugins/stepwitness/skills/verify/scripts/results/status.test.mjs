import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { runCheck } from '../capture-check/core.mjs';
import { openRun } from '../interface-check/core.mjs';
import { runTable } from '../interface-check/cli.mjs';
import { closeRun } from './close.mjs';
import { numbersNotAsserted } from './expectation.mjs';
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
const REAL = { ...TEST, simulated: [] };
const readOnly = (dir, calls) => put(path.join(dir, 'effects.json'), { format: 'effects/1', operations: calls.map(([target, entry, operation], i) => ({ id: `E-${i + 1}`, target, entry, operation, trace: { verdict: 'read-only', basis: ['only selects'] } })) });
/** Trace each read of the project's table in the run directory, as a run on a shared target needs it. */
function trace(p, dir, target) {
  const adapters = JSON.parse(fs.readFileSync(p.adapters, 'utf8')), rows = new Map();
  for (const c of JSON.parse(fs.readFileSync(p.cases, 'utf8')).cases.filter((x) => x.kind === 'read')) {
    for (const t of [c.target, ...(c.expect.type === 'reference' ? [{ operation: c.target.operation, ...c.expect }] : [])]) {
      const row = { target: adapters[t.adapter]?.target ?? target, entry: t.adapter, operation: t.operation, trace: { verdict: 'read-only', basis: ['only selects'] } };
      rows.set(JSON.stringify([row.target, row.entry, row.operation]), row);
    }
  }
  if (rows.size) put(path.join(dir, 'effects.json'), { format: 'effects/1', operations: [...rows.values()].map((r, i) => ({ id: `E-${i + 1}`, ...r })) });
}
/** Run the project's table once in runs/feat/{name} and, unless told otherwise, deliver it. */
async function run(p, name, { target = TEST, targets = [target], grep, deliver = true, exclusions, traced = true } = {}) {
  const dir = path.join(p.ws, 'runs', 'feat', name), id = `feat/${name}`;
  put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify it', mode: 'run' }, scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json', exclusions }, targets });
  const file = path.join(dir, 'run.json'), said = fs.readFileSync(file, 'utf8');
  if (traced) trace(p, dir, target.environment);
  // A run of a version that sent without asking: the calls went out, and nothing on record says what they do.
  else put(file, { ...JSON.parse(said), targets: targets.map((t) => ({ ...t, shared: false })) });
  await runTable({ cases: p.cases, adapters: p.adapters, inventory: p.inventory, out: path.join(dir, 'interface'), 'run-id': id, target: target.environment, grep, log: quiet });
  put(file, said);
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

test('multi-target cases inherit dependencies per call in either order and track each deployment', async () => {
  const scenarios = ['inherit', 'override', 'silent', 'same', 'both'];
  const p = project({ inventory: plan(scenarios.map((id) => scene(id, 'flow', ['R1']))), cases: [], answers: {} });
  const targets = [{ ...TEST, version: '1' }, { ...TEST, environment: 'service', simulated: ['login'], version: '1' },
    { environment: 'local', entry: 'file', shared: false }];
  const fn = async () => ({ outcome: 'ok', data: 1, raw: '1' });
  const adapters = { app: { fn }, api: { fn, target: 'service' }, real: { fn, simulated: [] }, file: { fn }, stub: { fn, simulated: ['clock'] } };
  const routes = { inherit: ['app', 'api'], override: ['real', 'app'], silent: ['app', 'file'], same: ['real', 'api'], both: ['stub', 'api'] };
  for (const reverse of [false, true]) {
    const id = 'feat/' + (reverse ? '20261202-0900' : '20261201-0900'), dir = path.join(p.ws, 'runs', id);
    put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify', mode: 'run' },
      scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json' }, targets });
    readOnly(dir, [['test', 'app', 'a'], ['service', 'api', 'a'], ['service', 'real', 'a'], ['test', 'stub', 'a']]);
    const runner = openRun({ runId: id, outDir: path.join(dir, 'interface'), adapters, target: 'test', log: quiet,
      targets: { real: 'service', file: 'local' }, inputs: [{ role: 'inventory', path: p.inventory }] });
    for (const [name, calls] of Object.entries(routes)) {
      await runner.scenario({ id: name, title: name, kind: 'read', covers: [name] }, async (s) => {
        for (const entry of reverse ? [...calls].reverse() : calls) {
          s.check(entry, await s.call(entry, 'a', {}), { type: 'specified', basis: 'contract', from: 'document', value: { outcome: 'ok', data: 1 } });
        }
      });
    }
    runner.finish(loadInventory(p.inventory));
    const current = status(p, { feature: 'feat' });
    assert.deepEqual(current.states, { inherit: 'stand-in', override: 'passed', silent: 'unstated', same: 'stand-in', both: 'stand-in', 'OP-A': 'untested' });
    assert.deepEqual(current.feature.records.find((s) => s.id === 'both').simulated, ['clock', 'login']);
    assert.equal(current.feature.records.length, scenarios.length);
    const summary = closeRun({ run: dir, mode: 'preview', log: quiet }).summary;
    assert.ok(summary.items.some((i) => i.topic === 'stand-ins' && i.ids.includes('api: login on service')));
  }
  put(path.join(p.ws, 'harness', 'versions.json'), { service: { command: [process.execPath, '-e', 'console.log("2")'] } });
  assert.equal(status(p).states.override, 'open');
});

test('read-only table and rerun keep the reference adapter target and its simulated dependencies', async () => {
  const p = project({ inventory: { items: [op('A', 'a')] }, answers: { a: 1 },
    cases: [one('A', 'a', 'A', { expect: { type: 'reference', adapter: 'ref' } })] });
  const command = [process.execPath, 'app.mjs'];
  put(p.adapters, { app: { command }, ref: { command, target: 'reference' }, unused: { command, target: 'elsewhere' } });
  await run(p, '20261201-0900', { targets: [TEST, { ...TEST, environment: 'reference', simulated: ['clock'] }] });
  assert.equal(status(p).states.A, 'stand-in');
  const r = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', log: quiet });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.run, 'run.json'))).targets.map((t) => t.environment), ['test', 'reference']);
  assert.match(fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8'), /limited \(stand-in\) -> limited \(stand-in\)/);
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

test('required checks: an accepted job cannot pass without completion, with or without explicit links', async () => {
  for (const explicit of [false, true]) {
    const requiredChecks = ['accept', 'finish'].map((id) => ({ case: id, check: 'result' }));
    const inventory = plan([{ ...scene('JOB', 'flow', ['R1']), expect: 'accepted and finished', ...(explicit && { requiredChecks }) }]);
    const p = project({ inventory, answers: { a: 1, b: 'down' }, cases: [
      one('accept', 'a', 'JOB', { covers: ['OP-A', 'JOB'] }), one('finish', 'b', 'JOB'),
    ] });
    const dir = await run(p, '20261201-1120');
    const current = () => status(p, { feature: 'feat' });
    assert.deepEqual(current().states, { JOB: 'open', 'OP-A': 'passed' });
    for (const text of [current().text, fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8')]) {
      assert.match(text, /^\| JOB .*未验证.*finish.*blocked/m);
    }
    p.answer({ a: 1, b: 0 });
    await run(p, '20261202-1120');
    assert.equal(current().states.JOB, 'failed');
    p.answer({ a: 1, b: 1 });
    await run(p, '20261203-1120');
    assert.equal(current().states.JOB, 'passed');
  }
});

test('required checks: a skipped step does not disappear from a scenario when status is computed', async () => {
  const p = project({ inventory: plan([scene('S', 'flow', ['R1'])]), answers: { a: 1 },
    cases: [one('read', 'a', 'S', { covers: ['S', 'OP-A'] }), one('save', 'b', 'S', { kind: 'write' })] });
  const dir = await run(p, '20261201-1120');
  assert.deepEqual(p.calls(), ['a']);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json')));
  assert.equal(summary.scenarioVerdicts[0].state, 'open');
  assert.match(status(p, { feature: 'feat' }).text, /^\| S .*未验证.*save.*skipped/m);
});

test('required checks: a verdict on a prior inventory cannot hide a newly blocked step', async () => {
  const job = scene('JOB', 'flow', ['R1']);
  const p = project({ inventory: plan([job]), answers: { a: 1, b: 1 },
    cases: [one('accept', 'a', 'JOB'), one('finish', 'b', 'JOB')] });
  await run(p, '20261201-1120');
  assert.equal(status(p).states.JOB, 'passed');
  job.expect = 'accepted and finished within the new deadline';
  put(p.inventory, plan([job]));
  p.answer({ a: 1, b: 'down' });
  const dir = await run(p, '20261202-1120');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'))).scenarioVerdicts[0].state, 'open');
  assert.match(status(p, { feature: 'feat' }).text, /^\| JOB .*未验证.*finish blocked/m);
});

test('required checks: selection, separate runs and a changed inventory cannot manufacture a complete result', async () => {
  const requiredChecks = [{ case: 'accept', check: 'result' }, { case: 'finish', check: 'result' }];
  const job = { ...scene('JOB', 'flow', ['R1']), requiredChecks };
  const p = project({ inventory: plan([job]), answers: { a: 1, b: 1 },
    cases: [one('accept', 'a', 'JOB', { covers: ['OP-A', 'JOB'] }), one('finish', 'b', 'JOB')] });
  const page = writePlan({ workspace: p.root, feature: 'feat', log: quiet });
  assert.match(fs.readFileSync(page.file, 'utf8'), /accept\/result.*finish\/result/);
  put(path.join(p.ws, 'harness', 'HARNESS.md'), 'verified 2026-12-01 [proof](../runs/feat/20261201-1120/interface/results.json)');
  const partial = await run(p, '20261201-1120', { grep: '^accept$' });
  const summary = JSON.parse(fs.readFileSync(path.join(partial, 'delivery', 'summary.json')));
  assert.equal(summary.counts.passed, 1);
  assert.equal(summary.completeness, 'verified-with-unfinished');
  assert.ok(summary.unfinished.some((u) => u.includes('JOB') && u.includes('finish/result')));
  await run(p, '20261202-1120', { grep: '^finish$' });
  assert.equal(status(p).states.JOB, 'open');
  await run(p, '20261203-1120');
  assert.equal(status(p).states.JOB, 'passed');
  job.requiredChecks.push({ case: 'finish', check: 'archived' });
  put(p.inventory, plan([job]));
  assert.equal(status(p).states.JOB, 'open');
  await run(p, '20261204-1120');
  assert.match(status(p, { feature: 'feat' }).text, /^\| JOB .*未验证.*finish\/archived/m);
});

test('required checks: shared coverage alone proves no outcome and explicit names separate the verdicts', async () => {
  const check = (name) => ({ case: 'pair', check: name });
  const named = (id, ...names) => ({ ...scene(id, 'flow', ['R1']), requiredChecks: names.map(check) });
  const inventory = plan([named('accepted', 'first'), named('archived', 'last'), named('both', 'first', 'last'), named('limited', 'self'), named('duplicate', 'repeat'), scene('other', 'flow', ['R1'])]);
  const p = project({ inventory, cases: [], answers: {} });
  const id = 'feat/20261201-1120', dir = path.join(p.ws, 'runs', id);
  put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify', mode: 'run' },
    scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json' }, targets: [TEST] });
  readOnly(dir, [['test', 'app', 'a']]);
  const runner = openRun({ runId: id, outDir: path.join(dir, 'interface'), target: 'test', log: quiet,
    inputs: [{ role: 'inventory', path: p.inventory }], adapters: { app: { fn: async () => ({ outcome: 'ok', data: 1, raw: '1' }) } } });
  await runner.scenario({ id: 'pair', title: 'pair', kind: 'read', covers: inventory.items.map((i) => i.id) }, async (s) => {
    const obs = await s.call('app', 'a', {});
    s.check('first', obs, { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: 1 } });
    s.check('self', obs, { type: 'specified', from: 'target-code', basis: 'implementation', value: { outcome: 'ok', data: 1 } });
    for (const data of [1, 2]) s.check('repeat', obs, { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data } });
    s.check('last', obs, { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: 2 } });
  });
  runner.finish(loadInventory(p.inventory));
  assert.deepEqual(status(p).states, { accepted: 'passed', archived: 'failed', both: 'failed', limited: 'open', duplicate: 'open', other: 'open', 'OP-A': 'failed' });
  const { summary } = closeRun({ run: dir, mode: 'preview', log: quiet });
  assert.equal(summary.counts.failed, 1);
  assert.ok(summary.unfinished.some((u) => u.includes('pair/repeat') && u.includes('重名')));
  assert.ok(summary.unfinished.some((u) => u.includes('other') && u.includes('pair')));
});

test('required checks: reject malformed or repeated bindings', () => {
  const p = project({ inventory: plan([]), cases: [], answers: {} });
  const pair = { case: 'a', check: 'result' };
  for (const requiredChecks of [[], {}, [null], [{ case: ' ' }], [{ case: 'a', check: 1 }], [pair, pair]]) {
    put(p.inventory, plan([{ ...scene('S1', 'rule', ['R1']), requiredChecks }]));
    assert.throws(() => loadInventory(p.inventory), /inventory scenario S1.*requiredChecks/);
  }
});

test('scenario table links planned controls to operations without borrowing another scenario’s verdict', async () => {
  const inventory = plan([
    { ...scene('S1', 'flow', ['R1']), controls: ['C1'], name: 'search | orders', expect: 'first\nrow' },
    { ...scene('S2', 'input', ['R1']), controls: ['C1'], operations: ['OP-A'] },
    scene('S3', 'rule', ['R1']),
    scene('S4', 'failure', ['R1']),
  ]);
  inventory.items.push({ id: 'C1', kind: 'control', name: 'Search', triggers: ['OP-A'] });
  const p = project({ inventory, answers: { a: 1, b: 2 }, cases: [
    one('read', 'a', 'OP-A', { covers: ['OP-A', 'S1'] }),
    one('other', 'b', 'OP-A', { covers: ['S4', 'OP-A'] }),
  ] });
  const row = (t, id) => t.split('\n').find((line) => line.startsWith('| ' + id + ' '));
  const sheet = writePlan({ workspace: p.root, feature: 'feat', log: quiet });
  const planned = fs.readFileSync(sheet.file, 'utf8');
  assert.match(planned, /场景 \| 页面控件 \| 关联接口 \| 预期结果 \| 验证状态/);
  assert.ok(row(planned, 'S1').includes('search \\| orders'));
  assert.match(row(planned, 'S1'), /C1 Search.*OP-A.*a.*first row.*计划/);
  assert.match(row(planned, 'S3'), /未关联.*未关联/);
  assert.deepEqual(p.calls(), []);
  const dir = await run(p, '20261201-1120', { deliver: false });
  const capture = put(path.join(dir, 'ui', 'actions.jsonl'), [
    { format: 'control-actions/1' }, { control: 'C1', action: 'click', evidence: 'shot.txt' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  put(path.join(dir, 'ui', 'shot.txt'), 'Search');
  assert.equal(spawnReached(capture, p.inventory, path.join(dir, 'reached-results.json'), 'feat/20261201-1120'), 0);
  closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), 'test'), log: quiet });
  const facts = fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8');
  for (const output of [facts, status(p, { feature: 'feat' }).text]) {
    assert.match(row(output, 'S1'), /C1 Search.*已操作.*OP-A.*a.*已到达.*first row.*通过/);
    assert.match(row(output, 'S2'), /C1 Search.*OP-A.*未证实.*未执行/);
    assert.doesNotMatch(row(output, 'S2'), /已到达|通过/);
    assert.match(row(output, 'S3'), /未关联.*未关联.*未执行/);
    assert.match(row(output, 'S4'), /OP-A.*未证实.*失败/);
  }
  assert.doesNotMatch(status(p).text, /场景 \| 页面控件/);
  assert.deepEqual(p.calls(), ['a', 'b']);
  assert.equal(fs.readFileSync(sheet.file, 'utf8'), planned);
  assert.equal(fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8'), facts);
  inventory.items.find((i) => i.id === 'S1').expect = 'a different result';
  put(p.inventory, inventory);
  const stale = row(status(p, { feature: 'feat' }).text, 'S1');
  assert.match(stale, /a different result.*清单已变更/);
  assert.doesNotMatch(stale, /通过|已到达/);
  assert.equal(status(p).states.C1, 'operated');
  inventory.items[0].call = 'another';
  put(p.inventory, inventory);
  const changed = status(p, { feature: 'feat' });
  assert.equal(changed.states.C1, 'untested');
  assert.match(row(changed.text, 'S1'), /无动作证据/);
  inventory.items[0].call = 'a';
  put(p.inventory, inventory);
  put(capture, '{"format":"control-actions/1"}');
  assert.match(row(status(p, { feature: 'feat' }).text, 'S1'), /无动作证据/);
});

test('scenario table: the planned result, what the cases asserted and where the value came from stand side by side, and a number that no assertion holds is pointed out', async () => {
  const fee = (id, data, over = {}) => one(id, id, 'S1', { covers: ['S1', 'OP-A'], expect: { type: 'specified', from: 'document', basis: 'docs/req.md §3', value: { outcome: 'ok', data } }, ...over.case });
  const go = async (expect, cases, answers, over = {}) => {
    const p = project({ inventory: plan([{ ...scene('S1', 'rule', ['R1']), expect, ...over.scene }]), cases, answers });
    put(p.adapters, { app: { command: [process.execPath, 'app.mjs'], simulated: [] }, old: { command: [process.execPath, 'app.mjs'], simulated: [] } });
    put(path.join(p.ws, 'harness', 'HARNESS.md'), 'The app and its earlier entry. verified 2026-12-01 ([results](../runs/feat/20261201-0900/interface/results.json))\n');
    const dir = await run(p, '20261201-0900', { target: REAL }), { items } = JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'), 'utf8'));
    const row = (text) => text.split('\n').find((l) => l.startsWith('| S1 '));
    const inRun = row(fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8')), cells = inRun.split(' | ');
    return { expected: cells[3], asserted: cells[4], state: cells[5], head: JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'), 'utf8')).conclusion.sentence, pointed: items.filter((i) => i.topic === 'assertions').map((i) => [i.kind, ...i.ids]), across: row(status(p, { feature: 'feat' }).text).split(' | ')[4] };
  };
  // The case asserts 7 where the plan says 5, and the system wrongly answers 7: the check passes, and the row shows both.
  const wrong = await go('the fee is 5', [fee('a', { fee: 7 })], { a: { fee: 7 } });
  assert.deepEqual([wrong.expected, wrong.state], ['the fee is 5', '通过']);
  assert.equal(wrong.asserted, 'a：{"fee":7} ← docs/req.md §3（document）（预期里的 5 不在断言的值里，请核对）');
  assert.equal(wrong.across, wrong.asserted);
  assert.deepEqual(wrong.pointed, [['judgment', 'S1: 5 of "the fee is 5"; asserted a：{"fee":7} ← docs/req.md §3（document）']]);
  assert.equal(wrong.head, '要求验的 1 个场景都通过：系统的答复与用例断言一致；其中 1 个场景的断言里找不到预期写的数字，先核对再采信。');
  const right = await go('the fee is 5', [fee('a', { fee: 5 })], { a: { fee: 5 } });
  assert.deepEqual([right.asserted, right.pointed, right.head], ['a：{"fee":5} ← docs/req.md §3（document）', [], '要求验的 1 个场景都通过：系统的答复与用例断言一致。']);
  // A long value is cut, and says so; the number is looked for in the whole of it.
  const rows = Array.from({ length: 80 }, (_, i) => ({ row: `r${i}` })).concat({ fee: 5 }), long = await go('the fee is 5', [fee('a', rows)], { a: rows });
  assert.match(long.asserted, /^a：\[\{"row":"r0"\}.*……（共 \d+ 字，全文见 interface\/evidence\/a-[0-9a-f]{16}\.json） ← docs/);
  assert.match(long.across, /全文见 20261201-0900\/interface\/evidence\/a-/);
  assert.deepEqual(long.pointed, []);
  // Only the parts that the rules judge, where they are named by plain paths.
  const part = await go('the fee is 5', [fee('a', { fee: 5, note: 'x' }, { case: { compare: { paths: ['fee'] } } })], { a: { fee: 5, note: 'y' } });
  assert.match(part.asserted, /^a：\{"fee":5\} ← /);
  // A comparison states no value, so there is no number to look for.
  const reference = await go('the fee is 5', [one('a', 'a', 'S1', { expect: { type: 'reference', adapter: 'old' } })], { a: { fee: 7 } });
  assert.deepEqual([reference.asserted, reference.pointed], ['a：与参照 old a 的答复一致', []]);
  // A failure gives what came instead, and a scenario that did not pass is not pointed at twice.
  const failed = await go('the fee is 5', [fee('a', { fee: 5 })], { a: { fee: 7 } });
  assert.deepEqual([failed.asserted, failed.state, failed.pointed], ['a：{"fee":5} ← docs/req.md §3（document），实际 fee 为 7', '失败', []]);
  // Named checks only: another case of the scenario proves nothing for it.
  const named = await go('the fee is 5', [fee('a', { fee: 5 }), fee('b', { fee: 7 })], { a: { fee: 5 }, b: { fee: 7 } }, { scene: { requiredChecks: [{ case: 'a', check: 'result' }] } });
  assert.equal(named.asserted, 'a：{"fee":5} ← docs/req.md §3（document）');
});

test('assertions: digits are looked for as values, and what is no stated number is left alone', () => {
  const of = (text, value, kind = 'value') => numbersNotAsserted(text, [{ check: 'result', expectation: { kind, value: { outcome: 'ok', data: value } } }]);
  assert.deepEqual(of('手续费为 5 元', { fee: 7 }), ['5']);
  for (const [text, value] of [['手续费为 5 元', { fee: '5.00' }], ['返回 2 条', [{}, {}]], ['费率 5%', { rate: 0.05 }], ['余额 1,000', { left: 1000 }], ['见第 3 条、R3、2026-12-23 10:00 和 v2', {}], ['状态变为已完成', { state: 'DONE' }]]) assert.deepEqual(of(text, value), [], text);
  assert.deepEqual(of('先扣 5 元，再退 3 元', { note: '退 3 元' }), ['5']);
  assert.deepEqual([of('手续费为 5 元', { fee: 7 }, 'reference'), of('手续费为 5 元', { fee: 7 }, 'observed'), numbersNotAsserted('5', [])], [[], [], []]);
  // A page rule is its own statement.
  assert.deepEqual(numbersNotAsserted('at most 100 per page, never 200', [{ check: 'params.size: integer 1..100', expectation: null }]), ['200']);
});

test('close: a case that no scenario names is listed with its title and what it asserted, in facts.md and not in the output', async () => {
  const p = project({ answers: { a: { fee: 7 } }, cases: [one('A', 'a', 'OP-A', { title: 'the fee is 5', expect: { type: 'specified', basis: 'docs/req.md §3', value: { outcome: 'ok', data: { fee: 7 } } } })], inventory: { items: [op('OP-A', 'a')] } });
  const dir = await run(p, '20261201-0900', { target: REAL, deliver: false }), lines = [];
  closeRun({ run: dir, mode: 'preview', log: (l) => lines.push(l) });
  const listed = '- passed · the fee is 5 · A：{"fee":7} ← docs/req.md §3';
  assert.ok(fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8').endsWith(`${listed}\n`));
  assert.ok(!lines.includes(listed));
  assert.match(lines.at(-1), /^What the 1 case\(s\) outside the scenario table asserted/);
});

test('scenario table keeps limited evidence, shared cases and pending decisions distinct', async () => {
  const inventory = plan([
    { ...scene('S1', 'flow', ['R1']), controls: [], operations: ['OP-A'], requiredChecks: [{ case: 'both', check: 'result' }] },
    { ...scene('S2', 'rule', ['R1']), operations: ['OP-A'] },
    { ...scene('S3', 'failure', ['R1']), expect: 'NEEDS-DECISION' },
  ]);
  const p = project({ inventory, answers: { a: 1 }, cases: [one('both', 'a', 'OP-A', { covers: ['S1', 'S2', 'OP-A'] })] });
  const dir = await run(p, '20261201-1120', { target: { ...TEST, simulated: ['login'] } });
  const current = () => status(p, { feature: 'feat' }).text;
  assert.match(current(), /^\| S1 .*不适用.*OP-A.*未证实.*仅替身通过/m);
  assert.match(current(), /^\| S2 .*未关联.*OP-A.*未证实.*用例通过待关联.*both/m);
  assert.match(current(), /^\| S3 .*预期待定/m);
  inventory.items = inventory.items.filter((i) => i.id !== 'S2');
  put(p.inventory, inventory);
  assert.match(current(), /^\| S1 .*OP-A.*未证实/m);
  const result = path.join(dir, 'interface', 'results.json');
  const untrusted = JSON.parse(fs.readFileSync(result));
  delete untrusted.receipt;
  put(result, untrusted);
  assert.match(current(), /^\| S1 .*未验证.*证据复核失败/m);
  assert.doesNotMatch(current(), /^\| S1 .*通过/m);
});

test('scenario table respects an explicitly inapplicable operation and a missing control record', async () => {
  const inventory = plan([{ ...scene('S1', 'flow', ['R1']), operations: [], controls: ['C1'] }]);
  inventory.items.push({ id: 'C1', kind: 'control', name: 'Search', triggers: ['OP-A'] });
  const p = project({ inventory, answers: { a: 1 }, cases: [one('read', 'a', 'OP-A', { covers: ['OP-A', 'S1'] })] });
  const dir = await run(p, '20261201-1120');
  const facts = fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8');
  assert.match(facts, /^\| S1 .*无动作证据.*\| 不适用 \|/m);
});

test('scenario table checks reference kinds and keeps old inventories usable', () => {
  const inventory = plan([scene('S1', 'flow', ['R1'])]);
  const p = project({ inventory, cases: [], answers: {} });
  assert.equal(loadInventory(p.inventory).items.length, 2);
  for (const links of [{ controls: ['OP-A'] }, { operations: ['S1'] }, { controls: 'C1' }, { operations: ['missing'] }]) {
    put(p.inventory, plan([{ ...scene('S1', 'flow', ['R1']), ...links }]));
    assert.throws(() => loadInventory(p.inventory), /inventory scenario S1/);
  }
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
  assert.deepEqual(status(p).states, { 'OP-A': 'open' });
  await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet });
  assert.deepEqual(status(p).states, { 'OP-A': 'passed' });
  assert.match(status(p).text, /^Version of test: build 8, the one the verdicts rest on$/m);
  put(path.join(p.ws, 'harness', 'versions.json'), { test: { command: [process.execPath, '-e', 'process.exit(3)'] } });
  assert.match(status(p).text, /now unknown: the command ended with exit code 3 and printed no version/);
});

test('rerun: the saved cases run again in a new directory beside the untouched earlier run; verdicts are compared, a write that no run traced is held back, and the run can be delivered', async () => {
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
  assert.match(compared, /^- W: skipped -> blocked -- not sent: w via app on test: no run traced it, so this is a first write/m);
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
  assert.match(compared, /^Not run in this run directory yet\. .*:\n- page\/results\.json on test: written by no tool on record$/m);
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

test('rerun: an earlier run on a shared target with no trace is not repeated until its reads are traced; the traces then stay for the next repeat', async () => {
  const p = project({ answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-B')], inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b')] } });
  await run(p, '20261201-0900', { target: REAL, traced: false });
  const dirs = () => fs.readdirSync(path.join(p.ws, 'runs', 'feat')).length, sent = p.calls().length, go = (o) => rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet, ...o });
  let said;
  await assert.rejects(go(), (e) => { said = e.message; return /^20261201-0900 called 2 operation\(s\) on a shared target with no trace on record.* No run was made\.\n.*--effects FILE:\n/.test(said); });
  const file = path.join(p.root, 'traces.json'), facts = JSON.parse(said.slice(said.indexOf('{ "format"')));
  put(file, facts);
  await assert.rejects(go({ effects: file }), /--effects .*trace\.verdict must be one of/);
  await assert.rejects(go({ effects: path.join(p.root, 'gone.json') }), /--effects .*gone\.json cannot be read: ENOENT/);
  const [a, b] = facts.operations, read = (o) => ({ ...o, trace: { verdict: 'read-only', basis: ['Dao.select'] } });
  put(file, { format: 'effects/1', operations: [read(a)] });
  await assert.rejects(go({ effects: file }), /called 1 operation\(s\).*\n.*\n.*\n  .*"operation": "b"/);
  const writes = { ...b, trace: { verdict: 'unknown', basis: ['the job is elsewhere'] }, effects: [{ landing: 'table t', shared: true }], need: 'x', records: 'none', limits: { maxAttempts: 1 }, cleanup: [] };
  put(file, { format: 'effects/1', operations: [read(a), writes] });
  await assert.rejects(go({ effects: file }), /traces\.json traces b via app as state-changing: case B is marked as a read/);
  assert.deepEqual([dirs(), p.calls().length], [1, sent]);
  put(file, { format: 'effects/1', operations: [read(a), read(b)] });
  const r = await go({ effects: file });
  assert.deepEqual([r.exitCode, p.calls().slice(sent)], [0, ['a', 'b']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.run, 'effects.json'), 'utf8')).operations.map((o) => o.operation), ['a', 'b']);
  closeRun({ run: r.run, mode: 'final', report: put(path.join(r.run, 'report.md'), '# Report\n'), log: quiet });
  assert.equal((await go()).exitCode, 0);
  // A repeat of the first run finds the traces where a later run left them.
  assert.equal((await go({ from: path.join(p.ws, 'runs', 'feat', '20261201-0900') })).exitCode, 0);
  // A target that nobody shares asks for nothing.
  const local = project({ answers: { a: 1 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  await run(local, '20261201-0900', { target: { environment: 'local', entry: 'http', shared: false, simulated: [] }, traced: false });
  assert.equal((await rerun({ workspace: local.root, feature: 'feat', text: 'again', log: quiet })).exitCode, 0);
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

test('scenario verdicts: delivery, status and rerun count outcomes separately from the checks that produced them', async () => {
  const requiredChecks = ['accept', 'finish'].map((id) => ({ case: id, check: 'result' }));
  const p = project({ inventory: plan([{ ...scene('JOB', 'flow', ['R1']), requiredChecks, expect: 'accepted and finished' },
    scene('LATER', 'flow', ['R1'])]), answers: { a: 1, b: 0 }, cases: [
    one('accept', 'a', 'JOB', { covers: ['OP-A', 'JOB'] }), one('finish', 'b', 'JOB'),
  ] });
  put(path.join(p.ws, 'harness', 'HARNESS.md'), 'verified 2026-12-01 [proof](../runs/feat/20261201-1120/interface/results.json)');
  const first = await run(p, '20261201-1120');
  const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
  const previous = read(first, 'delivery/summary.json');
  assert.equal(JSON.parse(previous).scenarioCounts.failed, 1);
  p.answer({ a: 1, b: 1 });
  const next = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', now: new Date(2026, 11, 2), log: quiet });
  const summary = JSON.parse(read(next.run, 'delivery/summary.json')), current = status(p, { feature: 'feat' });
  const expected = { total: 2, passed: 1, failed: 0, 'stand-in': 0, unstated: 0, unlinked: 0, open: 0, untested: 1 };
  assert.deepEqual(summary.scenarioCounts, expected);
  assert.deepEqual(current.feature.scenarioCounts, expected);
  assert.equal(summary.counts.passed, 2);
  const compared = read(next.run, 'comparison.md'), facts = read(next.run, 'delivery/facts.md');
  for (const text of [facts, current.text, compared]) assert.match(text, /业务场景共 2 项，通过 1，失败 0，仅替身通过 0，依赖未声明 0，用例通过待关联 0，未验证 0，未执行 1/);
  assert.match(facts, /^- Cases .*selected 2: passed 2/m);
  assert.match(compared, /^\| JOB .*\| 失败 \| 通过 \|/m);
  assert.match(compared, /^\| LATER .*\| 未执行 \| 未执行 \|/m);
  assert.match(compared, /^- finish: failed -> passed$/m);
  assert.equal(read(first, 'delivery/summary.json'), previous);
});

test('scenario verdicts: a rerun reports missing evidence and a changed inventory never inherits a pass', async () => {
  const job = { ...scene('JOB', 'flow', ['R1']), requiredChecks: [{ case: 'read', check: 'result' }] };
  const p = project({ inventory: plan([job]), answers: { a: 1 }, cases: [one('read', 'a', 'JOB', { covers: ['JOB', 'OP-A'] })] });
  const first = await run(p, '20261201-1120');
  job.requiredChecks.push({ case: 'publish', check: 'result' });
  put(p.inventory, plan([job, scene('NEW', 'rule', ['R1'])]));
  const next = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', from: first, log: quiet });
  const text = fs.readFileSync(path.join(next.run, 'comparison.md'), 'utf8');
  assert.match(text, /^\| JOB .*\| 不可比 \| 未验证 \|.*publish\/result/m);
  assert.match(text, /清单已变更/);
  assert.match(text, /^\| NEW .*\| 不可比 \| 未执行 \|/m);
  assert.equal(status(p).states.JOB, 'open');
});

test('scenario verdicts: a removed case leaves its required result open without crediting the operation', async () => {
  const job = { ...scene('JOB', 'flow', ['R1']), requiredChecks: [{ case: 'read', check: 'result' }] };
  const p = project({ inventory: plan([job]), answers: { a: 1 }, cases: [one('read', 'a', 'JOB', { covers: ['JOB', 'OP-A'] })] });
  const first = await run(p, '20261201-1120');
  put(p.cases, { cases: [] });
  const checked = closeRun({ run: first, mode: 'check', log: quiet }).summary;
  const current = status(p, { feature: 'feat' });
  assert.equal(checked.scenarioCounts.open, 1);
  assert.deepEqual(current.feature.scenarioCounts, checked.scenarioCounts);
  assert.deepEqual(current.states, { JOB: 'open', 'OP-A': 'untested' });
  assert.match(current.text, /^\| JOB .*未验证.*case changed/m);
});

test('scenario verdicts: an invalid receipt is an evidence gap, not a missing execution or a comparable pass', async () => {
  const p = project({ inventory: plan([scene('JOB', 'flow', ['R1'])]), answers: { a: 1 },
    cases: [one('read', 'a', 'JOB', { covers: ['JOB', 'OP-A'] })] });
  const first = await run(p, '20261201-1120');
  const file = path.join(first, 'interface', 'results.json');
  const bad = JSON.parse(fs.readFileSync(file));
  delete bad.receipt;
  put(file, bad);
  const old = closeRun({ run: first, mode: 'check', log: quiet }).summary;
  assert.equal(old.scenarioCounts.open, 1);
  assert.equal(status(p).feature.scenarioCounts.open, 1);
  assert.equal(status(p).states['OP-A'], 'untested');
});

test('scenario verdicts: losing one receipt cannot strengthen a split outcome', async () => {
  const p = project({ inventory: plan([scene('JOB', 'flow', ['R1'])]), answers: { a: 1, b: 0 },
    cases: [one('accept', 'a', 'JOB', { covers: ['JOB', 'OP-A'] }), one('finish', 'b', 'JOB')] });
  const dir = await run(p, '20261201-1120', { grep: '^accept$', deliver: false });
  const out = path.join(dir, 'second');
  await runTable({ cases: p.cases, adapters: p.adapters, inventory: p.inventory, out, 'run-id': 'feat/20261201-1120',
    target: TEST.environment, grep: '^finish$', log: quiet });
  assert.equal(status(p).states.JOB, 'failed');
  const file = path.join(out, 'results.json'), bad = JSON.parse(fs.readFileSync(file));
  delete bad.receipt;
  put(file, bad);
  const { summary } = closeRun({ run: dir, mode: 'preview', log: quiet });
  assert.equal(summary.scenarioCounts.open, 1);
  assert.deepEqual(status(p).states, { JOB: 'open', 'OP-A': 'passed' });
  assert.ok(summary.unfinished.some((u) => /JOB.*finish.*证据复核失败/.test(u)));
});

test('scenario verdicts: the real failure remains current when the rerun used a stand-in', async () => {
  const p = project({ inventory: plan([scene('JOB', 'flow', ['R1'])]), answers: { a: 2 },
    cases: [one('read', 'a', 'JOB', { covers: ['JOB', 'OP-A'] })] });
  await run(p, '20261201-1120');
  put(p.adapters, { app: { command: [process.execPath, 'app.mjs'], simulated: ['login'] } });
  p.answer({ a: 1 });
  const next = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', log: quiet });
  const summary = JSON.parse(fs.readFileSync(path.join(next.run, 'delivery', 'summary.json')));
  assert.equal(summary.scenarioCounts['stand-in'], 1);
  assert.equal(status(p).feature.scenarioCounts.failed, 1);
  assert.match(fs.readFileSync(path.join(next.run, 'comparison.md'), 'utf8'), /^\| JOB .*\| 失败 \| 仅替身通过 \|.*不可比/m);
});

test('real failure survives a stand-in rerun, and only a comparable real pass settles it', async () => {
  const p = project({ answers: { a: 2 }, cases: [one('A', 'a', 'OP-A')], inventory: { items: [op('OP-A', 'a')] } });
  const entry = (simulated) => put(p.adapters, { app: { command: [process.execPath, 'app.mjs'], simulated } });
  entry([]);
  await run(p, '20261201-0900');
  p.answer({ a: 1 });
  entry(['login']);
  const r = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', now: new Date(2026, 11, 2), log: quiet });
  assert.deepEqual(status(p).states, { 'OP-A': 'failed' });
  const comparison = fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8');
  assert.doesNotMatch(comparison, /failed -> passed/);
  assert.match(comparison, /stand-in/);
  assert.match(fs.readFileSync(path.join(r.run, 'delivery', 'facts.md'), 'utf8'), /A: failed in the prior run, not judged/);
  entry([]);
  await run(p, '20261203-0900');
  assert.deepEqual(status(p).states, { 'OP-A': 'passed' });
});

test('target-code is a regression check in the delivery, status and comparison', async () => {
  const c = one('A', 'a', 'OP-A');
  c.expect.from = 'target-code';
  const p = project({ answers: { a: 1 }, cases: [c], inventory: { items: [op('OP-A', 'a')] } });
  const dir = await run(p, '20261201-0900');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'))).passedBySource, { 'target-code': 1 });
  assert.deepEqual(status(p).states, { 'OP-A': 'open' });
  assert.match(status(p).text, /target-code/);
  const r = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', log: quiet });
  assert.match(fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8'), /target-code/);
});

test('each operation uses only its own capture headers in either file order', () => {
  for (const reverse of [false, true]) {
    const p = project({ answers: {}, cases: [], inventory: { items: [op('A', 'a'), op('B', 'b')] } });
    const id = 'feat/20261201-0900', dir = path.join(p.ws, 'runs', id);
    put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify', mode: 'run' }, scope: { layers: ['page'], inventory: '../../../scenarios/feat/inventory.json' }, targets: [TEST] });
    const capture = ['a', 'b'].map((op) => put(path.join(dir, op, 'capture.jsonl'), [
      { format: 'request-capture/1', client: op, target: 'test', simulated: op === 'a' ? [] : ['bridge'] },
      { op, params: { page: 1 }, ts: '2026-12-01T09:00:00Z', ref: { file: 'requests.jsonl', line: 1 }, outcome: 'ok' },
    ].map((x) => JSON.stringify(x)).join('\n')));
    const rule = { source: 'specified', basis: 'doc', fields: { page: { type: 'number' } } };
    const rules = put(path.join(p.ws, 'scenarios', 'feat', 'rules.json'), { format: 'request-rules/1', operations: { a: rule, b: rule } });
    assert.equal(runCheck({ capture: reverse ? capture.reverse() : capture, rules, inventory: p.inventory, out: path.join(dir, 'check'), runId: id, log: quiet }), 0);
    assert.deepEqual(status(p).states, { A: 'passed', B: 'stand-in' });
    const sameName = put(path.join(dir, 'repeat', 'capture.jsonl'), [
      { format: 'request-capture/1', client: 'b', target: 'test', simulated: [] },
      { op: 'b', params: { page: 3 }, ts: '2026-12-01T09:00:00Z', ref: { file: 'requests.jsonl', line: 1 }, outcome: 'ok' },
    ].map((x) => JSON.stringify(x)).join('\n'));
    const out = path.join(dir, reverse ? 'first' : 'after');
    runCheck({ capture: [sameName], rules, inventory: p.inventory, out, runId: id, log: quiet });
    const delivery = closeRun({ run: dir, log: quiet }).summary;
    assert.ok(delivery.items.some((i) => i.topic === 'stand-ins' && i.ids.includes('b: bridge on test')));
    fs.rmSync(out, { recursive: true });
    const another = put(path.join(dir, 'extra', 'capture.jsonl'), [
      { format: 'request-capture/1', client: 'mobile', target: 'other', simulated: ['bridge'] },
      { op: 'a', params: { page: 2 }, ts: '2026-12-01T09:00:00Z', ref: { file: 'requests.jsonl', line: 1 }, outcome: 'ok' },
    ].map((x) => JSON.stringify(x)).join('\n'));
    runCheck({ capture: reverse ? [another, ...capture] : [...capture, another], rules, inventory: p.inventory, out: path.join(dir, 'check'), runId: id, log: quiet });
    assert.deepEqual(status(p).states, { A: 'open', B: 'stand-in' });
    assert.match(status(p).text, /mixed entries/);
  }
});

test('scenario revisions: a display edit keeps evidence, a changed expectation, clause or linked call affects only its dependents', async () => {
  const a = { ...scene('S1', 'flow', ['R1']), operations: ['OP-A'] }, b = scene('S2', 'rule', ['R2']);
  const inventory = plan([a, b], ['R1', 'R2']);
  const p = project({ inventory, answers: { a: 1, b: 1 }, cases: [
    one('first', 'a', 'S1', { covers: ['S1', 'OP-A'] }), one('second', 'b', 'S2'),
  ] });
  const first = await run(p, '20261201-0900');
  const snapshot = fs.readFileSync(path.join(first, 'interface', 'results.json'), 'utf8');
  const verdicts = () => {
    put(p.inventory, inventory);
    const { states } = status(p, { feature: 'feat' });
    return [states.S1, states.S2];
  };
  inventory.items[0].name = 'new label';
  a.first = true;
  inventory.items.reverse();
  assert.deepEqual(verdicts(), ['passed', 'passed']);
  assert.match(status(p, { feature: 'feat' }).text, /^\| S1 .*new label.*已到达.*通过/m);
  a.expect = 'a is 2';
  assert.deepEqual(verdicts(), ['open', 'passed']);
  a.expect = 'a is 1';
  inventory.basis[0].clauses[1].text = 'new business rule';
  assert.deepEqual(verdicts(), ['passed', 'open']);
  inventory.basis[0].clauses[1].text = 'statement R2';
  inventory.items.find((i) => i.id === 'OP-A').call = 'another';
  assert.deepEqual(verdicts(), ['open', 'passed']);
  assert.equal(fs.readFileSync(path.join(first, 'interface', 'results.json'), 'utf8'), snapshot);
});

test('scenario revisions: old receipts cannot carry a pass across a changed inventory', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1'])]);
  const p = project({ inventory, answers: { a: 1 }, cases: [one('first', 'a', 'S1')] });
  const dir = await run(p, '20261201-0900', { deliver: false });
  const file = path.join(dir, 'interface', 'results.json'), data = JSON.parse(fs.readFileSync(file));
  delete data.receipt.inputs.find((i) => i.role === 'inventory').itemHashes;
  put(file, data);
  assert.equal(status(p).states.S1, 'passed');
  inventory.items[0].name = 'reworded';
  put(p.inventory, inventory);
  assert.equal(status(p).states.S1, 'open');
});

test('affected rerun: only the changed scenario runs, with all its checks and without narrowing the next repeat', async () => {
  const a = { ...scene('S1', 'flow', ['R1']), requiredChecks: ['go.1', 'done'].map((id) => ({ case: id, check: 'result' })) };
  const b = scene('S2', 'rule', ['R2']), inventory = plan([a, b], ['R1', 'R2']);
  const p = project({ inventory, answers: { a: 1, b: 1, z: 1 }, cases: [
    one('go.1', 'a', 'S1', { covers: ['S1', 'OP-A'] }), one('done', 'b', 'S1'), one('goX1', 'z', 'S2'),
  ] });
  put(path.join(p.ws, 'harness', 'HARNESS.md'), 'verified 2026-12-01 [proof](../runs/feat/20261201-0900/interface/results.json)');
  const first = await run(p, '20261201-0900');
  const options = { workspace: p.root, feature: 'feat', text: 'repeat', now: new Date(2026, 11, 2), log: quiet };
  const again = () => rerun({ ...options, affected: true });
  assert.equal((await again()).run, null);
  assert.deepEqual(p.calls(), ['a', 'b', 'z']);
  assert.equal(fs.readdirSync(path.dirname(first)).length, 1);
  a.expect = 'check submission and completion';
  put(p.inventory, inventory);
  const r = await again();
  assert.deepEqual(p.calls(), ['a', 'b', 'z', 'a', 'b']);
  const summary = JSON.parse(fs.readFileSync(path.join(r.run, 'delivery', 'summary.json')));
  assert.equal(summary.scenarioCounts.passed, 1);
  assert.equal(summary.scenarioCounts.untested, 1);
  const comparison = fs.readFileSync(path.join(r.run, 'comparison.md'), 'utf8');
  assert.match(comparison, /^\| S1 .*不可比.*清单已变更/m);
  assert.match(comparison, /^\| S2 .*\| 通过 \| 未执行 \|/m);
  assert.equal(status(p).feature.scenarioCounts.passed, 2);
  closeRun({ run: r.run, mode: 'final', report: put(path.join(r.run, 'report.md'), '# Report'), log: quiet });
  assert.equal((await again()).run, null);
  b.expect = 'changed second';
  put(p.inventory, inventory);
  await again();
  assert.deepEqual(p.calls().slice(3), ['a', 'b', 'z']);
  await rerun(options);
  assert.deepEqual(p.calls().slice(6), ['a', 'b', 'z']);
});

test('affected rerun: the saved selection and write boundary still apply when a deployment changes', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'input', ['R1'])]);
  const p = project({ inventory, answers: { a: 1, b: 1, w: 1 }, cases: [
    one('A', 'a', 'S1'), one('B', 'b', 'S2'), one('W', 'w', 'S2', { kind: 'write' }),
  ] });
  await run(p, '20261201-0900', { grep: '^(A|W)', target: { ...TEST, version: '1' } });
  const table = JSON.parse(fs.readFileSync(p.cases));
  table.cases.push(one('A2', 'b', 'S1'));
  put(p.cases, table);
  put(path.join(p.ws, 'harness', 'versions.json'), { test: { command: [process.execPath, '-e', 'console.log("2")'] } });
  const cmd = childProcess.spawnSync(process.execPath, [path.join(import.meta.dirname, 'cli.mjs'), 'rerun', '--affected', '--workspace', p.root,
    '--feature', 'feat', '--text', 'new deployment'], { encoding: 'utf8' });
  assert.equal(cmd.status, 0, cmd.stderr + cmd.stdout);
  assert.deepEqual(p.calls(), ['a', 'a']);
  assert.match(cmd.stdout, /S2/);
  assert.match(cmd.stdout, /outside .*A2/i);
});

test('only the case whose expected result changed needs new evidence', async () => {
  const a = one('A', 'a', 'A'), b = one('B', 'b', 'B');
  const p = project({ answers: { a: 1, b: 1 }, inventory: { items: [op('A', 'a'), op('B', 'b')] }, cases: [a, b] });
  await run(p, '20261201-0900');
  a.expect.value.data = 2;
  put(p.cases, { cases: [a, b] });
  assert.deepEqual(status(p).states, { A: 'open', B: 'passed' });
  assert.match(status(p).text, /case changed/);
  p.answer({ a: 2, b: 1 });
  await run(p, '20261202-0900');
  assert.deepEqual(status(p).states, { A: 'passed', B: 'passed' });
  assert.doesNotMatch(status(p).text, /case changed/);
  p.answer({ a: 3, b: 1 });
  await run(p, '20261203-0900');
  assert.equal(status(p).states.A, 'failed');
  a.expect.value.data = 3;
  put(p.cases, { cases: [a, b] });
  assert.equal(status(p).states.A, 'open');
  await run(p, '20261204-0900');
  assert.equal(status(p).states.A, 'passed');
  assert.doesNotMatch(status(p).text, /case changed|also failed/);
});

test('status: an edited case that now calls another operation leaves no trace of its earlier text, and until it runs its earlier status shows', async () => {
  const a = one('A', 'a', 'A'), p = project({ answers: { a: 1, b: 1 }, inventory: { items: [op('A', 'a'), op('B', 'b')] }, cases: [a, one('B', 'b', 'B')] });
  await run(p, '20261201-0900');
  put(p.cases, { cases: [{ ...a, target: { ...a.target, operation: 'b' } }, one('B', 'b', 'B')] });
  assert.match(status(p).text, /^- A on test: limited check \(case changed; passed in 20261201-0900, before the edit\); business correctness remains open$/m);
  await run(p, '20261202-0900');
  assert.doesNotMatch(status(p).text, /case changed/);
});

test('scenario revisions: an inferred operation change leaves the other step insufficient, a basis alone depends on every clause', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), { ...scene('S2', 'rule'), basis: 'R' }], ['R1', 'R2']);
  const p = project({ inventory, answers: { a: 1, b: 1, z: 1 }, cases: [
    one('start', 'a', 'S1', { covers: ['S1', 'OP-A'] }), one('end', 'b', 'S1'), one('other', 'z', 'S2'),
  ] });
  await run(p, '20261201-0900');
  inventory.items[0].call = 'new';
  put(p.inventory, inventory);
  assert.equal(status(p).states.S1, 'open');
  inventory.items[0].call = 'a';
  inventory.basis[0].clauses[1].text = 'changed';
  put(p.inventory, inventory);
  const { states } = status(p);
  assert.equal(states.S1, 'passed');
  assert.equal(states.S2, 'open');
});

test('affected rerun: a pending scenario whose only case is a first write opens a run that holds it back; asked for reads alone, it creates none', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1'])]);
  const p = project({ inventory, answers: { a: 1 }, cases: [one('write', 'a', 'S1', { kind: 'write' })] });
  const first = await run(p, '20261201-0900');
  const options = { workspace: p.root, feature: 'feat', text: 'repeat', affected: true, readsOnly: true, log: quiet };
  assert.deepEqual(await rerun(options), { exitCode: 1, run: null });
  const held = await rerun({ ...options, readsOnly: false });
  assert.equal(held.exitCode, 1);
  assert.match(fs.readFileSync(path.join(held.run, 'delivery', 'facts.md'), 'utf8'), /the run verified nothing/);
  fs.rmSync(held.run, { recursive: true });
  put(path.join(first, 'report.md'), '# Different');
  await assert.rejects(rerun(options), /differs from its delivery/);
  assert.equal(fs.readdirSync(path.dirname(first)).length, 1);
  assert.deepEqual(p.calls(), []);
});

test('affected rerun: a shared case brings along all checks needed by the second scenario', async () => {
  const a = { ...scene('S1', 'flow', ['R1']), requiredChecks: [{ case: 'both', check: 'result' }] };
  const b = { ...scene('S2', 'rule', ['R1']), requiredChecks: ['both', 'finish'].map((id) => ({ case: id, check: 'result' })) };
  const c = { ...scene('S3', 'input', ['R1']), requiredChecks: [{ case: 'third', check: 'result' }] };
  const inventory = plan([a, b, c]);
  const p = project({ inventory, answers: { a: 1, b: 1, z: 1 }, cases: [
    one('both', 'a', 'S1', { covers: ['S1', 'S2', 'S3'] }), one('finish', 'b', 'S2'), one('third', 'z', 'S3'),
  ] });
  await run(p, '20261201-0900');
  a.name = 'different condition';
  put(p.inventory, inventory);
  assert.equal(status(p).states.S2, 'passed');
  const repeat = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', affected: true, log: quiet });
  assert.deepEqual(p.calls(), ['a', 'b', 'z', 'a', 'b']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(repeat.run, 'delivery', 'summary.json'))).scenarioCounts.passed, 2);
});

const compound = () => ({
  ...scene('S1', 'flow', ['R1']), expect: 'the requested items arrive in order',
  outcomes: [{ id: 'set', text: 'all items arrive' }, { id: 'order', text: 'original order' }],
  requiredChecks: [{ case: 'items', check: 'result', outcome: 'set' }, { case: 'sort', check: 'result', outcome: 'order' }],
});

test('outcomes: each result needs a check even when every clause and view is covered', () => {
  const s = compound(), p = project({ inventory: plan([s]), cases: [], answers: {} });
  const check = () => {
    put(p.inventory, plan([s]));
    return writePlan({ workspace: p.root, feature: 'feat', log: quiet });
  };
  const full = check();
  assert.equal(full.exitCode, 0);
  assert.match(fs.readFileSync(full.file, 'utf8'), /order.*original order.*sort\/result/);
  s.requiredChecks.pop();
  const partial = check();
  assert.equal(partial.exitCode, 1);
  assert.equal(partial.open.length, 1);
  assert.match(partial.open[0], /S1.*order.*original order.*未关联检查/);
  assert.match(status(p).text, /S1.*order.*未关联检查/);
  s.requiredChecks = [];
  assert.equal(check().open.length, 2);
  delete s.requiredChecks;
  assert.equal(check().open.length, 2);
});

test('outcomes: reject ambiguous or dangling mappings without loosening legacy validation', () => {
  const load = (over) => loadInventory(project({ inventory: plan([{ ...compound(), ...over }]), cases: [], answers: {} }).inventory);
  for (const outcomes of [[], 'single', [null], [{ id: 'x', text: '' }], [...compound().outcomes, ...compound().outcomes]]) {
    assert.throws(() => load({ outcomes }), /outcomes/);
  }
  for (const outcome of [undefined, 'typo']) {
    assert.throws(() => load({ requiredChecks: [{ case: 'items', check: 'result', outcome }] }), /outcome/);
  }
  assert.throws(() => load({ outcomes: undefined }), /outcome/);
  assert.throws(() => load({ outcomes: undefined, requiredChecks: [] }), /requiredChecks/);
  assert.throws(() => load({ requiredChecks: compound().requiredChecks.map((r) => ({ ...r, case: 'items' })) }), /distinct/);
});

test('outcomes: a missing binding leaves a partial pass open in delivery and status but keeps a proven failure', async () => {
  const s = compound();
  s.requiredChecks.pop();
  const p = project({ inventory: plan([s]), cases: [one('items', 'a', 'S1')], answers: { a: 1 } });
  const dir = await run(p, '20261201-0900');
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json')));
  assert.equal(summary.scenarioCounts.open, 1);
  assert.match(summary.scenarioVerdicts[0].missing.join(), /order.*未关联检查/);
  assert.equal(summary.unfinished.filter((x) => x.includes('order') && x.includes('未关联检查')).length, 1);
  assert.equal(status(p).states.S1, 'open');
  p.answer({ a: 2 });
  await run(p, '20261201-1000');
  assert.equal(status(p).states.S1, 'failed');
  delete s.requiredChecks;
  put(p.inventory, plan([s]));
  await run(p, '20261201-1100');
  assert.equal(status(p).states.S1, 'open');
});

test('outcomes: reordering keeps the proof, a changed result or reassigned check invalidates it', async () => {
  const s = compound(), p = project({ inventory: plan([s]), cases: [one('items', 'a', 'S1'), one('sort', 'b', 'S1')], answers: { a: 1, b: 1 } });
  await run(p, '20261201-0900');
  const current = () => { put(p.inventory, plan([s])); return status(p).states.S1; };
  assert.equal(current(), 'passed');
  s.outcomes.reverse();
  s.requiredChecks.reverse();
  assert.equal(current(), 'passed');
  s.outcomes[0].text = 'reverse order';
  assert.equal(current(), 'open');
  s.outcomes[0].text = 'original order';
  [s.requiredChecks[0].outcome, s.requiredChecks[1].outcome] = ['set', 'order'];
  assert.equal(current(), 'open');
});

test('outcomes: affected rerun keeps an unbound result open without dispatching unrelated reads', async () => {
  const s = compound(), p = project({ inventory: plan([s]), cases: [one('items', 'a', 'S1'), one('sort', 'b', 'S1')], answers: { a: 1, b: 1 } });
  await run(p, '20261201-0900');
  delete s.requiredChecks;
  put(p.inventory, plan([s]));
  const repeat = await rerun({ workspace: p.root, feature: 'feat', text: 'repeat', affected: true, log: quiet });
  assert.deepEqual(repeat, { exitCode: 1, run: null });
  assert.deepEqual(p.calls(), ['a', 'b']);
  assert.equal(status(p).states.S1, 'open');
});

test('outcomes: a pending result stays visible even with every check bound and passing', async () => {
  const s = compound();
  s.outcomes[1].text = 'NEEDS-DECISION which order?';
  const p = project({ inventory: plan([s]), cases: [one('items', 'a', 'S1'), one('sort', 'b', 'S1')], answers: { a: 1, b: 1 } });
  const full = writePlan({ workspace: p.root, feature: 'feat', log: quiet });
  assert.equal(full.exitCode, 1);
  assert.match(full.open.join(), /S1.*order.*预期待定/);
  await run(p, '20261201-0900');
  assert.equal(status(p).states.S1, 'open');
});

test('declared cases: without required checks a scenario needs every case that its table holds for it', async () => {
  const p = project({ inventory: plan([scene('S1', 'flow', ['R1'])]), answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'S1', { covers: ['S1', 'OP-A'] }), one('B', 'b', 'S1')] });
  const dir = await run(p, '20261201-0900', { target: REAL, grep: '^A$' });
  const verdict = () => JSON.parse(fs.readFileSync(path.join(dir, 'delivery', 'summary.json'), 'utf8')).scenarioVerdicts[0];
  assert.deepEqual([verdict().state, verdict().missing], ['open', ['B 缺少证据']]);
  assert.equal(status(p).states.S1, 'open');
  await run(p, '20261202-0900', { target: REAL });
  assert.equal(status(p).states.S1, 'passed');
  // A case that joins the table later is owed now. The delivery of the earlier run speaks for the table that it ran.
  const full = path.join(p.ws, 'runs', 'feat', '20261202-0900');
  put(p.cases, { cases: [...JSON.parse(fs.readFileSync(p.cases)).cases, one('C', 'a', 'S1')] });
  assert.match(status(p, { feature: 'feat' }).text, /^\| S1 .*未验证（C 缺少证据）/m);
  assert.equal(closeRun({ run: full, mode: 'check', log: quiet }).summary.scenarioVerdicts[0].state, 'passed');
});

test('partial repeat: a pass keeps the earlier complete evidence, a failure ends it until the whole set passes again', async () => {
  for (const explicit of [false, true]) {
    const job = { ...scene('S1', 'flow', ['R1']), ...(explicit && { requiredChecks: ['A', 'B'].map((id) => ({ case: id, check: 'result' })) }) };
    const p = project({ inventory: plan([job]), answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'S1', { covers: ['S1', 'OP-A'] }), one('B', 'b', 'S1')] });
    const s1 = () => status(p, { feature: 'feat' }), row = () => s1().text.split('\n').find((l) => l.startsWith('| S1 '));
    await run(p, '20261201-0900', { target: REAL });
    await run(p, '20261202-0900', { target: REAL, grep: '^A$' });
    assert.equal(s1().states.S1, 'passed');
    p.answer({ a: 2, b: 1 });
    await run(p, '20261203-0900', { target: REAL, grep: '^A$' });
    assert.equal(s1().states.S1, 'failed');
    // The system changed after the complete run, so a pass of the repaired case alone does not bring that run back.
    p.answer({ a: 1, b: 1 });
    await run(p, '20261204-0900', { target: REAL, grep: '^A$' });
    assert.equal(s1().states.S1, 'open');
    assert.match(row(), /未验证（.*B/);
    await run(p, '20261205-0900', { target: REAL });
    assert.equal(s1().states.S1, 'passed');
  }
});

test('partial repeat: a failure of the case under another revision of the scenario still ends the evidence', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1'])]), job = inventory.items.at(-1);
  const p = project({ inventory, answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'S1'), one('B', 'b', 'S1')] });
  await run(p, '20261201-0900', { target: REAL });
  job.expect = 'reworded';
  put(p.inventory, inventory);
  p.answer({ a: 2, b: 1 });
  await run(p, '20261202-0900', { target: REAL, grep: '^A$' });
  job.expect = 'a is 1';
  put(p.inventory, inventory);
  assert.equal(status(p).states.S1, 'open');
  assert.match(status(p, { feature: 'feat' }).text, /^\| S1 .*A 在 20261202-0900 失败过/m);
});

test('partial repeat: another version on record, or another environment, is no repeat of the complete run', async () => {
  const at = (environment, version) => ({ ...REAL, environment, version });
  const make = () => project({ inventory: plan([scene('S1', 'flow', ['R1'])]), answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'S1'), one('B', 'b', 'S1')] });
  // The complete evidence is of version 1, and a later run says that version 2 is deployed.
  let p = make();
  await run(p, '20261201-0900', { target: at('test', '1') });
  await run(p, '20261202-0900', { target: at('test', '1'), grep: '^A$' });
  assert.equal(status(p).states.S1, 'passed');
  await run(p, '20261203-0900', { target: at('test', '2'), grep: '^A$' });
  assert.equal(status(p).states.S1, 'open');
  // A pass elsewhere takes nothing away. A failure elsewhere is current until it passes there.
  p = make();
  await run(p, '20261201-0900', { target: at('test', '1') });
  await run(p, '20261202-0900', { target: at('staging', '2'), grep: '^A$' });
  assert.equal(status(p).states.S1, 'passed');
  p.answer({ a: 2, b: 1 });
  await run(p, '20261203-0900', { target: at('staging', '2'), grep: '^A$' });
  assert.equal(status(p).states.S1, 'failed');
  p.answer({ a: 1, b: 1 });
  await run(p, '20261204-0900', { target: at('staging', '2'), grep: '^A$' });
  assert.equal(status(p).states.S1, 'passed');
  // Known to run another version now, the old evidence is due again; the failure that a later pass settled stays settled.
  put(path.join(p.ws, 'harness', 'versions.json'), Object.fromEntries(['test', 'staging'].map((e) => [e, { command: [process.execPath, '-e', 'console.log("3")'] }])));
  assert.equal(status(p).states.S1, 'open');
});

test('partial repeat: an attempt that did not arrive keeps the evidence and is named', async () => {
  const p = project({ inventory: plan([scene('S1', 'flow', ['R1'])]), answers: { a: 1, b: 1 }, cases: [one('A', 'a', 'S1'), one('B', 'b', 'S1')] });
  await run(p, '20261201-0900', { target: REAL });
  p.answer({ a: 1, b: 'down' });
  await run(p, '20261202-0900', { target: REAL });
  assert.equal(status(p).states.S1, 'passed');
  assert.match(status(p).text, /^- S1: its evidence is of 20261201-0900; a later attempt did not reach the system: B \(blocked\) in 20261202-0900$/m);
  p.answer({ a: 1, b: 1 });
  await run(p, '20261203-0900', { target: REAL, grep: '^B$' });
  assert.doesNotMatch(status(p).text, /did not reach the system/);
});

test('rerun: a delivered run of a part does not become the scope, and what the repeat leaves out is named', async () => {
  const p = project({ inventory: plan([scene('S1', 'flow', ['R1'])]), answers: { a: 1, b: 1, c: 1 }, cases: [one('A', 'a', 'S1'), one('B', 'b', 'S1'), one('C', 'c', 'S1')] });
  const go = async (over = {}) => { const from = p.calls().length, lines = [], r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: (l) => lines.push(l), ...over }); return { r, calls: p.calls().slice(from), text: lines.join('\n') }; };
  await run(p, '20261201-0900', { target: REAL });
  const part = await run(p, '20261202-0900', { target: REAL, grep: '^A$' });
  p.answer({ a: 1, b: 2, c: 2 });
  const whole = await go();
  assert.deepEqual(whole.calls, ['a', 'b', 'c']);
  assert.match(whole.text, /repeats 20261201-0900/);
  assert.doesNotMatch(whole.text, /did not run them/);
  assert.equal(status(p).states.S1, 'failed');
  const one1 = await go({ from: part });
  assert.deepEqual(one1.calls, ['a']);
  assert.match(fs.readFileSync(path.join(one1.r.run, 'comparison.md'), 'utf8'), /^Saved cases outside the earlier run, so this repeat did not run them: B on test, C on test$/m);
});

test('rerun: neither of two runs holds the other, so the newest is repeated and the rest is named; a case that left the table widens nothing', async () => {
  const cases = [one('A', 'a', 'OP-A'), one('B', 'b', 'OP-A'), one('C', 'c', 'OP-A')];
  const p = project({ inventory: { items: [op('OP-A', ['a', 'b', 'c'])] }, answers: { a: 1, b: 1, c: 1 }, cases });
  await run(p, '20261201-0900', { target: REAL, grep: '^(A|B)$' });
  await run(p, '20261202-0900', { target: REAL, grep: '^(B|C)$' });
  const go = async () => { const n = p.calls().length, lines = []; const r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', log: (l) => lines.push(l) }); fs.rmSync(r.run, { recursive: true }); return [p.calls().slice(n), lines.join('\n')]; };
  let [calls, text] = await go();
  assert.deepEqual(calls, ['b', 'c']);
  assert.match(text, /did not run them: A on test$/m);
  await run(p, '20261203-0900', { target: REAL, grep: '^B$' });
  put(p.cases, { cases: cases.slice(1, 2) });
  [calls, text] = await go();
  assert.deepEqual(calls, ['b']);
  assert.match(text, /repeats 20261203-0900/);
});

test('rerun: what the runs after the repeated one put on record still holds', async () => {
  const hold = { holds: true, basis: ['read in the source'] }, a = one('A', 'a', 'OP-A'), b = one('B', 'b', 'OP-B');
  const p = project({ answers: { a: 1, b: 1 }, cases: [a, b], inventory: { items: [op('OP-A', 'a'), op('OP-B', 'b')] } });
  await run(p, '20261201-0900', { target: REAL, traced: false });
  // The later run changes an expectation with a reason: the repeat of the earlier one does not ask for it again.
  a.expect.value.data = 2;
  put(p.cases, { cases: [a, b] });
  p.answer({ a: 2, b: 1 });
  const dir = await run(p, '20261202-0900', { target: REAL, grep: '^A$', deliver: false }), file = path.join(dir, 'run.json');
  put(file, { ...JSON.parse(fs.readFileSync(file)), expectationChanges: [{ id: 'A', check: 'result', reason: 'the rule changed' }] });
  const traced = path.join(dir, 'effects.json');
  put(traced, { format: 'effects/1', operations: [{ id: 'E-a', target: 'test', entry: 'app', operation: 'a', trace: { verdict: 'read-only', basis: ['selects only'] } },
    { id: 'E-b', target: 'test', entry: 'app', operation: 'b', trace: { verdict: 'writes', basis: ['updates a counter'] }, effects: [{ landing: 'table t', shared: true }],
      properties: { own: hold, contained: hold, needed: hold, recoverable: hold }, need: 'to read it', records: 'none', limits: { maxAttempts: 1 }, cleanup: ['none'] }] });
  closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  // It also found that B writes. The earlier run has no effect facts, so nothing at the send point would stop the call.
  const again = () => rerun({ workspace: p.root, feature: 'feat', text: 'again', log: quiet }), sent = p.calls().length;
  await assert.rejects(again(), /20261202-0900 traced b via app as state-changing, after 20261201-0900: case B is marked as a read/);
  assert.equal(p.calls().length, sent);
  assert.equal(fs.readdirSync(path.join(p.ws, 'runs', 'feat')).length, 2);
  put(p.cases, { cases: [a, { ...b, kind: 'write' }] });
  const r = await again();
  assert.deepEqual(p.calls().slice(sent), ['a']);
  const summary = JSON.parse(fs.readFileSync(path.join(r.run, 'delivery', 'summary.json')));
  assert.deepEqual(summary.items.filter((i) => i.kind === 'gap' && i.topic === 'expectations'), []);
});

test('affected rerun: it selects what status shows as not passed, also when a run outside the baseline says so', async () => {
  const p = project({ inventory: plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), answers: { a: 1, b: 1, c: 1 }, cases: [one('A', 'a', 'S1'), one('B', 'b', 'S1'), one('C', 'c', 'S2')] });
  const go = async () => { const n = p.calls().length, r = await rerun({ workspace: p.root, feature: 'feat', text: 'again', affected: true, log: quiet }); return { ...r, calls: p.calls().slice(n) }; };
  await run(p, '20261201-0900', { target: REAL });
  await run(p, '20261202-0900', { target: REAL, grep: '^A$' });
  assert.equal(status(p).states.S1, 'passed');
  assert.deepEqual(await go(), { exitCode: 0, run: null, calls: [] });
  p.answer({ a: 2, b: 1, c: 1 });
  await run(p, '20261203-0900', { target: REAL, grep: '^A$' });
  assert.equal(status(p).states.S1, 'failed');
  p.answer({ a: 1, b: 1, c: 1 });
  const r = await go();
  assert.deepEqual(r.calls, ['a', 'b']);
  assert.deepEqual(status(p).states, { S1: 'passed', S2: 'passed', 'OP-A': 'untested' });
});

// Links between a scenario and the checks that prove it, and an attempt that broke off.

/** Run one script case `pair` in runs/feat/{name}: it calls each of `calls` and checks each answer as c1, c2 ... against 1. */
async function pair(p, name, { covers, calls = ['a'], answers = {}, out = 'interface', simulated = [], adapters = p.adapters, script = 'v1', input = {}, pins = [], as = 'pair', value = {}, prior } = {}) {
  const id = `feat/${name}`, dir = path.join(p.ws, 'runs', id);
  put(path.join(dir, 'run.json'), { format: 'verify-run/1', id, request: { text: 'verify', mode: 'run' },
    scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json' }, targets: [REAL], ...(prior && { prior: { run: `../${prior}`, intent: 'repeat' } }) });
  readOnly(dir, ['a', 'b'].map((o) => ['test', 'app', o]));
  const app = { simulated, fn: async ({ operation }) => (answers[operation] === 'down' ? { outcome: 'unavailable', reason: 'no connection' } : { outcome: 'ok', data: answers[operation] ?? 1, raw: '1' }) };
  const runner = openRun({ runId: id, outDir: path.join(dir, out), target: 'test', log: quiet, adapters: { app },
    inputs: [{ role: 'inventory', path: p.inventory }, ...(adapters ? [{ role: 'adapters', path: adapters }] : []),
      ...(script ? [{ role: 'script', path: put(path.join(p.ws, 'scenarios', 'feat', `${script}.mjs`), `// ${script}`) }] : []), ...pins] });
  await runner.scenario({ id: as, title: as, kind: 'read', covers }, async (s) => {
    for (const [i, o] of calls.entries()) s.check(`c${i + 1}`, await s.call('app', o, input), { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: value[o] ?? 1 } });
  });
  runner.finish(loadInventory(p.inventory));
  return dir;
}
const link = (s, ...checks) => { s.requiredChecks = checks.map((check) => ({ case: 'pair', check })); };
const preview = (dir) => closeRun({ run: dir, mode: 'preview', log: quiet }).summary;
/** Leave only the hash of the whole inventory in a receipt, as 0.15.0 wrote it. */
const asOldReceipt = (dir) => { const f = path.join(dir, 'interface', 'results.json'), d = JSON.parse(fs.readFileSync(f)); delete d.receipt.inputs.find((i) => i.role === 'inventory').itemHashes; put(f, d); };

test('links: a passed case that several scenarios share leaves them waiting for the link, apart from what is not verified, and no report can call that a pass', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), p = project({ inventory, cases: [], answers: {} });
  put(path.join(p.ws, 'harness', 'HARNESS.md'), 'verified 2026-12-01 [proof](../runs/feat/20261201-0900/interface/results.json)');
  const dir = await pair(p, '20261201-0900', { covers: ['S1', 'S2', 'OP-A'] });
  const now = status(p, { feature: 'feat' });
  assert.deepEqual([now.states.S1, now.states.S2], ['unlinked', 'unlinked']);
  assert.match(now.text, /用例通过待关联 2，未验证 0/);
  assert.match(now.text, /^\| S1 .*用例通过待关联（pair 缺少检查关联）/m);
  assert.match(now.text, /^- .*requiredChecks.*S1, S2/m);
  const summary = preview(dir);
  assert.deepEqual([summary.scenarioCounts.unlinked, summary.scenarioCounts.passed, summary.scenarioCounts.open], [2, 0, 0]);
  assert.deepEqual([summary.completeness, summary.conclusion.state], ['verified-with-unfinished', 'incomplete']);
  assert.match(summary.conclusion.sentence, /2 个场景的用例通过，待写明由哪条检查证明/);
  assert.throws(() => closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n\n全部通过。\n'), log: quiet }), /contradicts the evidence/);
});

test('links: a shared case that failed is not waiting for a link only, and one on a stand-in says so', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), p = project({ inventory, cases: [], answers: {} });
  await pair(p, '20261201-0900', { covers: ['S1', 'S2'], answers: { a: 2 } });
  assert.deepEqual([status(p).states.S1, status(p).states.S2], ['open', 'open']);
  const q = project({ inventory, cases: [], answers: {} });
  await pair(q, '20261201-0900', { covers: ['S1', 'S2'], simulated: ['login'] });
  assert.match(status(q, { feature: 'feat' }).text, /^\| S1 .*用例通过待关联（pair 缺少检查关联，仅替身）/m);
});

test('links: a shared case that ran again alone takes nothing from the run that holds every case', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]);
  const p = project({ inventory, answers: { a: 1, b: 1 }, cases: [one('both', 'a', 'S1', { covers: ['S1', 'S2'] }), one('own', 'b', 'S1')] });
  await run(p, '20261201-0900');
  assert.equal(status(p).states.S1, 'unlinked');
  await run(p, '20261202-0900', { grep: '^both$' });
  assert.equal(status(p).states.S1, 'unlinked');
});

test('links: naming the checks keeps the evidence, with a receipt that hashes each item and with one that hashes the file', async () => {
  for (const old of [false, true]) {
    const s1 = scene('S1', 'flow', ['R1']), s2 = scene('S2', 'rule', ['R1']), s3 = scene('S3', 'state', ['R1']), inventory = plan([s1, s2, s3]), p = project({ inventory, cases: [], answers: {} });
    // One item per line, as a person keeps it: no serializer writes this.
    const lines = (inv) => `{ "basis": ${JSON.stringify(inv.basis)},\n  "notApplicable": ${JSON.stringify(inv.notApplicable)},\n  "items": [\n${inv.items.map((i) => `    ${JSON.stringify(i)}`).join(',\n')}\n  ] }\n`;
    put(p.inventory, lines(inventory));
    const dir = await pair(p, '20261201-0900', { covers: ['S1', 'S2', 'S3', 'OP-A'], calls: ['a', 'b'] });
    if (old) asOldReceipt(dir);
    link(s1, 'c1');
    link(s2, 'c1', 'c2');
    put(p.inventory, lines(inventory));
    assert.deepEqual([status(p).states.S1, status(p).states.S2, status(p).states.S3], ['passed', 'passed', 'unlinked'], `old receipt: ${old}`);
    // The run goes on in its directory: that the links came later is stated, and is no gap in the evidence.
    const summary = preview(dir);
    assert.deepEqual([summary.scenarioCounts.passed, summary.items.filter((i) => i.kind === 'gap' && i.topic === 'evidence')], [2, []]);
    assert.ok(summary.items.some((i) => i.kind === 'judgment' && i.topic === 'evidence' && /links/.test(i.detail)));
    // Another edit beside the links: the file hash proves nothing any more, the item hashes still tell which item it was.
    s1.expect = 'a is 3';
    put(p.inventory, lines(inventory));
    assert.deepEqual([status(p).states.S1, status(p).states.S2], ['open', old ? 'open' : 'passed']);
    assert.ok(preview(dir).items.some((i) => i.kind === 'gap' && i.topic === 'evidence'));
  }
});

test('links: a script that rewrites the inventory with the links keeps old evidence when the file was in a usual layout before', async () => {
  const s1 = scene('S1', 'flow', ['R1']), s2 = scene('S2', 'rule', ['R1']), inventory = plan([s1, s2]), p = project({ inventory, cases: [], answers: {} });
  put(p.inventory, JSON.stringify(inventory, null, 2).replace(/\n/g, '\r\n'));
  asOldReceipt(await pair(p, '20261201-0900', { covers: ['S1', 'S2'] }));
  link(s1, 'c1');
  put(p.inventory, JSON.stringify(inventory, null, 2) + '\n');
  assert.deepEqual([status(p).states.S1, status(p).states.S2], ['passed', 'unlinked']);
});

test('links: a changed or removed link needs fresh evidence, and a new one cannot turn an earlier failure into a pass', async () => {
  const s1 = scene('S1', 'flow', ['R1']), s2 = scene('S2', 'rule', ['R1']), inventory = plan([s1, s2]), p = project({ inventory, cases: [], answers: {} });
  link(s1, 'c1');
  put(p.inventory, inventory);
  await pair(p, '20261201-0900', { covers: ['S1'], calls: ['a', 'b'] });
  assert.equal(status(p).states.S1, 'passed');
  link(s1, 'c2');
  put(p.inventory, inventory);
  assert.equal(status(p).states.S1, 'open');
  delete s1.requiredChecks;
  put(p.inventory, inventory);
  assert.equal(status(p).states.S1, 'open');

  // The case of S2 alone failed in c2. Naming c1 afterwards leaves S2 open until it runs again.
  const q = project({ inventory, cases: [], answers: {} });
  await pair(q, '20261201-0900', { covers: ['S2'], calls: ['a', 'b'], answers: { b: 2 } });
  assert.equal(status(q).states.S2, 'failed');
  link(s2, 'c1');
  put(q.inventory, inventory);
  assert.equal(status(q).states.S2, 'open');
  assert.match(status(q, { feature: 'feat' }).text, /^\| S2 .*未验证（.*pair.*失败/m);
  await pair(q, '20261202-0900', { covers: ['S2'], calls: ['a', 'b'], answers: { b: 2 } });
  assert.equal(status(q).states.S2, 'passed');
});

test('attempts: one that broke off gives way to the same case run to its end on the same path, and stays listed', async () => {
  const s1 = scene('S1', 'flow', ['R1']), inventory = plan([s1]), covers = ['S1', 'OP-A'], calls = ['a', 'b'];
  for (const [answers, wanted, state] of [[{}, [1, 1, 0, 0], 'passed'], [{ b: 2 }, [1, 0, 1, 0], 'failed']]) {
    const p = project({ inventory, cases: [], answers: {} }), name = '20261201-0900';
    await pair(p, name, { covers, calls, answers: { b: 'down' } });
    const dir = await pair(p, name, { covers, calls, answers, out: 'retry' }), summary = preview(dir), c = summary.counts;
    assert.deepEqual([c.selected, c.passed, c.failed, c.blocked], wanted);
    assert.deepEqual(summary.retried.map((r) => [r.id, r.counted, r.attempts.map((a) => a.status)]), [['pair', 'retry/results.json', ['blocked', state]]]);
    assert.equal(status(p).states.S1, state);
    assert.match(fs.readFileSync(path.join(dir, 'delivery', 'facts.md'), 'utf8'), /补跑后才有结论（1）：\n {2}- 用例 pair：interface\/results\.json 受阻/);
  }
});

test('attempts: one that broke off stands when it had failed a check, or when the later one ran from another or an unpinned adapter file or script, took another path or broke off too', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1'])]), name = '20261201-0900', down = { b: 'down' };
  const again = async (first, second) => {
    const p = project({ inventory, cases: [], answers: {} }), common = { covers: ['S1'], calls: ['a', 'b'] };
    await pair(p, name, { ...common, answers: down, ...(typeof first === 'function' ? first(p) : first) });
    const { counts } = preview(await pair(p, name, { ...common, out: 'retry', ...second(p) }));
    return [counts.passed, counts.failed, counts.blocked];
  };
  assert.deepEqual(await again({ answers: { a: 2, b: 'down' } }, () => ({})), [1, 1, 0]);
  assert.deepEqual(await again({}, (p) => ({ adapters: put(path.join(p.ws, 'harness', 'mock.json'), { app: { command: ['mock'] } }) })), [1, 0, 1]);
  assert.deepEqual(await again({ adapters: null }, () => ({ adapters: null })), [1, 0, 1]);
  assert.deepEqual(await again({}, () => ({ script: 'v2' })), [1, 0, 1]);
  assert.deepEqual(await again({ script: null }, () => ({ script: null })), [1, 0, 1]);
  // The same script on another record, or judged by another file of expected values, is another check.
  assert.deepEqual(await again({ input: { id: 1 } }, () => ({ input: { id: 2 } })), [1, 0, 1]);
  const expected = (v) => (p) => ({ pins: [{ role: 'expectations', path: put(path.join(p.ws, 'scenarios', 'feat', `expected-${v}.json`), { v }) }] });
  assert.deepEqual(await again(expected(1), expected(2)), [1, 0, 1]);
  // So is one that expects another value where the first had judged, or that makes a repeated call once.
  assert.deepEqual(await again({}, () => ({ answers: { a: 2 }, value: { a: 2 } })), [1, 0, 1]);
  assert.deepEqual(await again({ calls: ['a', 'a', 'b'] }, () => ({})), [1, 0, 1]);
  assert.deepEqual(await again({}, () => ({ calls: ['b'] })), [1, 0, 1]);
  assert.deepEqual(await again({}, () => ({ answers: down })), [0, 0, 1]);
});

test('links: a shared case that also failed or broke off, in the run or in a later one, is not waiting for a link only', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), covers = ['S1', 'S2'];
  const after = async (...runs) => {
    const p = project({ inventory, cases: [], answers: {} });
    for (const [name, over] of runs) await pair(p, name, { covers, ...over });
    return status(p).states.S1;
  };
  // The later attempt takes another path each time: fewer or more calls, or another script.
  assert.equal(await after(['20261201-0900', { answers: { a: 2 } }], ['20261201-0900', { calls: ['a', 'b'], out: 'retry' }]), 'open');
  assert.equal(await after(['20261201-0900', { calls: ['a', 'b'], answers: { b: 'down' } }], ['20261201-0900', { calls: ['a', 'b'], script: 'v2', out: 'retry' }]), 'open');
  assert.equal(await after(['20261201-0900', { calls: ['a', 'b'] }], ['20261202-0900', { answers: { a: 2 } }]), 'open');
  assert.equal(await after(['20261201-0900', { calls: ['a', 'b'] }], ['20261202-0900', { calls: ['a', 'b'], answers: { b: 'down' } }]), 'open');
  // A failure stands until the same path passes; a pass on another path or on a stand-in does not settle it.
  assert.equal(await after(['20261201-0900', { answers: { a: 2 } }], ['20261202-0900', { calls: ['a', 'b'] }]), 'open');
  assert.equal(await after(['20261201-0900', { answers: { a: 2 } }], ['20261202-0900', { simulated: ['login'] }]), 'open');
  // An attempt that never arrived takes nothing away, and a later pass on the same path settles an earlier run.
  assert.equal(await after(['20261201-0900', { answers: { a: 'down' } }], ['20261201-0900', { out: 'retry' }]), 'unlinked');
  assert.equal(await after(['20261201-0900', { answers: { a: 2 } }], ['20261202-0900', {}]), 'unlinked');
});

test('links: a link chosen afterwards cannot leave out a failure or a break of a case whose other covered ID does not exist', async () => {
  for (const [covers, answers, old] of [[['S1', 'GONE'], { b: 2 }, true], [['S1', 'GONE'], { b: 2 }, false], [['S1'], { b: 'down' }, false]]) {
    const s1 = scene('S1', 'flow', ['R1']), inventory = plan([s1]), p = project({ inventory, cases: [], answers: {} });
    const dir = await pair(p, '20261201-0900', { covers, calls: ['a', 'b'], answers });
    if (old) asOldReceipt(dir);
    link(s1, 'c1');
    put(p.inventory, inventory);
    assert.equal(status(p).states.S1, 'open', JSON.stringify([covers, answers, old]));
  }
});

test('links: links added in stages, or into an empty list, keep the evidence, and the row says that they came later', async () => {
  const s1 = scene('S1', 'flow', ['R1']), s2 = scene('S2', 'rule', ['R1']), s3 = { ...scene('S3', 'state', ['R1']), outcomes: [{ id: 'O', text: 'done' }], requiredChecks: [] }, inventory = plan([s1, s2, s3]), p = project({ inventory, cases: [], answers: {} });
  link(s1, 'c1');
  put(p.inventory, inventory);
  const dir = await pair(p, '20261201-0900', { covers: ['S1', 'S2', 'S3'] });
  link(s2, 'c1');
  s3.requiredChecks = [{ case: 'pair', check: 'c1', outcome: 'O' }];
  put(p.inventory, JSON.stringify(inventory, null, 2));
  const now = status(p, { feature: 'feat' });
  assert.deepEqual([now.states.S1, now.states.S2, now.states.S3], ['passed', 'passed', 'passed']);
  assert.match(now.text, /^\| S1 .*\| 通过 \|/m);
  assert.match(now.text, /^\| S2 .*\| 通过（检查关联在运行后补写） \|/m);
  const evidence = () => preview(dir).items.filter((i) => i.topic === 'evidence' && i.kind !== 'verified').map((i) => i.kind);
  assert.deepEqual(evidence(), ['judgment']);
  // Changing the link that the run had is no added link.
  link(s1, 'c2');
  put(p.inventory, inventory);
  assert.deepEqual([status(p).states.S1, status(p).states.S2], ['open', 'passed']);
  assert.ok(evidence().includes('gap'));
});

test('attempts: a delivery sealed under the earlier rule is checked by that rule', async () => {
  const inventory = plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), p = project({ inventory, cases: [], answers: {} }), name = '20261201-0900', common = { covers: ['S1', 'S2'], calls: ['a', 'b'] };
  await pair(p, name, { ...common, answers: { b: 'down' } });
  const dir = await pair(p, name, { ...common, out: 'retry' });
  closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  const check = () => { const { counts, scenarioCounts } = closeRun({ run: dir, mode: 'check', log: quiet }).summary; return [counts.selected, counts.blocked, scenarioCounts.unlinked, scenarioCounts.open]; };
  assert.deepEqual(check(), [1, 0, 2, 0]);
  const file = path.join(dir, 'delivery', 'summary.json');
  put(file, { ...JSON.parse(fs.readFileSync(file)), standard: 4 });
  assert.deepEqual(check(), [2, 1, 0, 2]);
});

test('links: a link chosen afterwards leaves out no other case that broke off, and a break after a complete pass takes nothing away', async () => {
  const s1 = scene('S1', 'flow', ['R1']), bare = plan([s1]), linked = plan([{ ...s1, requiredChecks: [{ case: 'pair', check: 'c1' }] }]), common = { covers: ['S1'], calls: ['a', 'b'] };
  const p = project({ inventory: bare, cases: [], answers: {} });
  await pair(p, '20261201-0900', common);
  await pair(p, '20261201-0900', { ...common, as: 'other', out: 'other', answers: { b: 'down' } });
  assert.equal(status(p).states.S1, 'open');
  put(p.inventory, linked);
  assert.equal(status(p).states.S1, 'open');

  const q = project({ inventory: bare, cases: [], answers: {} });
  await pair(q, '20261201-0900', common);
  await pair(q, '20261202-0900', { ...common, answers: { b: 'down' } });
  assert.equal(status(q).states.S1, 'passed');
  put(q.inventory, linked);
  assert.equal(status(q).states.S1, 'passed');
});

test('attempts: a sealed run that continues another is checked by its own rule for both runs', async () => {
  const p = project({ inventory: plan([scene('S1', 'flow', ['R1']), scene('S2', 'rule', ['R1'])]), cases: [], answers: {} }), common = { covers: ['S1', 'S2'], calls: ['a', 'b'] };
  const deliver = (dir) => closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  await pair(p, '20261201-0900', { ...common, answers: { b: 'down' } });
  deliver(await pair(p, '20261201-0900', { ...common, out: 'retry' }));
  const dir = await pair(p, '20261202-0900', { ...common, prior: '20261201-0900' });
  deliver(dir);
  const check = () => { const { prior, unfinished } = closeRun({ run: dir, mode: 'check', log: quiet }).summary; return [prior.scenarios.map((s) => s.state), unfinished.some((u) => u.startsWith('pair: blocked in the prior run'))]; };
  assert.deepEqual(check(), [['unlinked', 'unlinked'], false]);
  const file = path.join(dir, 'delivery', 'summary.json');
  put(file, { ...JSON.parse(fs.readFileSync(file)), standard: 4 });
  assert.deepEqual(check(), [['open', 'open'], true]);
});

test('links: a break holds a later link back until one run passes the whole set; an attempt that never arrived or a failure against an earlier text does not', async () => {
  const s1 = scene('S1', 'flow', ['R1']), s2 = scene('S2', 'rule', ['R1']), bare = plan([s1, s2]), linked = plan([{ ...s1, requiredChecks: [{ case: 'pair', check: 'c1' }] }, s2]);
  const other = { covers: ['S1'], calls: ['a', 'b'], as: 'other', out: 'other' }, down = { b: 'down' };
  const afterLink = async (...runs) => {
    const p = project({ inventory: bare, cases: [], answers: {} });
    for (const [name, over] of runs) await pair(p, name, { covers: ['S1'], ...over });
    put(p.inventory, linked);
    return status(p).states.S1;
  };
  const day1 = '20261201-0900', day2 = '20261202-0900';
  // The case that broke off passes alone later, whole or without the step that it never got to: no run has the whole set.
  assert.equal(await afterLink([day1, {}], [day1, { ...other, answers: down }], [day2, other]), 'open');
  assert.equal(await afterLink([day1, {}], [day1, { ...other, answers: down }], [day2, { ...other, calls: ['a'] }]), 'open');
  assert.equal(await afterLink([day1, {}], [day1, { ...other, answers: down }], [day2, {}], [day2, other]), 'passed');
  assert.equal(await afterLink([day1, {}], [day1, { ...other, answers: { a: 'down' } }]), 'passed');
  assert.equal(await afterLink([day1, { covers: ['S1', 'S2'] }], [day1, other], [day2, { ...other, answers: down }]), 'passed');

  const edited = plan([s1, s2]), p = project({ inventory: edited, cases: [], answers: {} });
  await pair(p, day1, { covers: ['S1', 'S2'], answers: { a: 2 } });
  edited.items = edited.items.map((i) => (i.id === 'S1' ? { ...i, expect: 'a is one' } : i));
  put(p.inventory, edited);
  await pair(p, day2, { covers: ['S1', 'S2'], calls: ['a', 'b'] });
  assert.deepEqual([status(p).states.S1, status(p).states.S2], ['unlinked', 'open']);
});

test('attempts: damaged evidence of an attempt that broke off is a gap and never ends the close', async () => {
  for (const damaged of ['{}', 'null', '{"calls":[null],"checks":[]}', 'no json']) {
    const p = project({ inventory: plan([scene('S1', 'flow', ['R1'])]), cases: [], answers: {} }), name = '20261201-0900', common = { covers: ['S1'], calls: ['a', 'b'] };
    const dir = await pair(p, name, { ...common, answers: { b: 'down' } });
    await pair(p, name, { ...common, out: 'retry' });
    const [record] = JSON.parse(fs.readFileSync(path.join(dir, 'interface', 'results.json'))).scenarios, file = path.join(dir, 'interface', record.evidence);
    assert.ok(fs.existsSync(file));
    put(file, damaged);
    const summary = preview(dir);
    assert.deepEqual([summary.counts.selected, summary.counts.blocked], [2, 1], damaged);
    assert.ok(summary.items.some((i) => i.kind === 'gap' && i.topic === 'evidence'), damaged);
  }
});
