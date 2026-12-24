import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTable } from '../interface-check/cli.mjs';
import { pinPlan } from '../plan-check/pin.mjs';
import { createScope, openBoundary, readLedger } from './boundary.mjs';
import { closeRun } from './close.mjs';
import { compareRepeat, rerun } from './rerun.mjs';

// A repeat of a delivered run that wrote: what goes out again and on what, what it leaves, and what it holds back.

const put = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 1)); return file; };
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
const quiet = () => {};
const url = (rel) => JSON.stringify(pathToFileURL(path.join(import.meta.dirname, rel)).href);

// The system: a store of orders with numbers of its own, reached through a process per call, as in a project. behave.json changes what it does.
const SHOP = `import fs from 'node:fs';
const at = (n) => new URL(n, import.meta.url), load = (n, or) => { try { return JSON.parse(fs.readFileSync(at(n), 'utf8')); } catch { return or; } };
let b = ''; process.stdin.on('data', (d) => { b += d; }).on('end', () => {
  const { operation, input, caseId } = JSON.parse(b), db = load('store.json', { next: 700001, orders: {} }), how = load('behave.json', {});
  fs.appendFileSync(at('calls.log'), operation + ' ' + caseId + '\\n');
  if (how.kill === caseId) process.kill(process.ppid, 'SIGKILL');
  const ok = (data) => ({ outcome: 'ok', data, raw: data }), no = (code) => ({ outcome: 'error', code, raw: code });
  const create = () => { const id = db.next++; db.orders[id] = input; return ok({ id, state: how.state ?? 'NEW' }); };
  const out = operation === 'create' ? (input.qty > 0 || how.acceptsAny ? create() : no('QTY'))
    : operation === 'remove' ? (delete db.orders[input.id] ? ok({ removed: true }) : no('NONE'))
    : operation === 'row' ? ok({ serial: 'N' + input.id * 7, state: db.orders[input.id] ? 'NEW' : 'NONE' })
    : operation === 'find' ? ok({ ids: Object.keys(db.orders).map(Number) }) : no('UNKNOWN');
  fs.writeFileSync(at('store.json'), JSON.stringify(db));
  console.log(JSON.stringify(how.lost === caseId ? { outcome: 'unavailable', reason: 'the connection broke' } : out));
});`;
// The project's script: it checks the order that this run made and, with "clean", removes and reads back all that the ledger lists.
const SCRIPT = `import fs from 'node:fs';
import { openRun } from ${url('../interface-check/core.mjs')};
import { loadAdapters, loadInventory } from ${url('../interface-check/core.mjs')};
import { openBoundary, readLedger } from ${url('./boundary.mjs')};
import { fileURLToPath } from 'node:url';
const [mode, dir, runId, target, out] = process.argv.slice(2), here = (n) => fileURLToPath(new URL(n, import.meta.url));
const guardsFile = here('../../harness/guards.mjs'), guards = fs.existsSync(guardsFile) ? (await import(new URL('../../harness/guards.mjs', import.meta.url).href)).default : { 'app remove': (input) => ({ ok: true, ids: [String(input.id)] }) };
const boundary = openBoundary(dir, { guards, guardsFile });
const inventory = here('./inventory.json');
const run = openRun({ outDir: out, adapters: loadAdapters(here('../../harness/adapters.json')), target, allowWrites: true, runId, boundary, inputs: [{ role: 'script', path: here('./order.mjs') }, { role: 'inventory', path: inventory }] });
const made = readLedger(dir).records.filter((r) => r.type === 'created').map((r) => Number(r.id));
if (mode === 'flow') await run.scenario({ id: 'FLOW', title: 'the store holds the order', kind: 'read', covers: ['OP-find'] }, async (s) => {
  s.check('ids', await s.call('app', 'find', {}), { type: 'derived', from: 'store-query', basis: 'order ' + made.join(', ') + ' of run ' + runId, value: { outcome: 'ok', data: { ids: made } } });
});
if (mode === 'clean') await run.scenario({ id: 'CLEAN', title: 'nothing is left', kind: 'write', covers: ['OP-remove', 'OP-find'] }, async (s) => {
  for (const id of made) { const gone = await s.call('app', 'remove', { id }); s.boundary.record('cleaned', { id: String(id), callId: gone.callId }); }
  const left = await s.call('app', 'find', {});
  for (const id of made) s.boundary.record('read-back', { id: String(id), found: left.data.ids.includes(id) ? 1 : 0, evidence: out });
  s.boundary.record('sweep', { marker: 'all', found: left.data.ids.length, evidence: out });
  s.check('empty', left, { type: 'specified', from: 'invariant', basis: 'a run removes what it made', value: { outcome: 'ok', data: { ids: [] } } });
});
run.finish(loadInventory(inventory));
`;
const op = (operation) => ({ id: `OP-${operation}`, kind: 'operation', name: operation, call: operation });
const CREATE = { id: 'create-one', title: 'an order is created', kind: 'write', target: { adapter: 'app', operation: 'create', input: { qty: 1 } }, compare: { paths: ['state'] }, covers: ['OP-create'],
  expect: { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: { state: 'NEW' } } } };
const REJECT = { id: 'reject-qty', title: 'a quantity below 1 is rejected', kind: 'write', target: { adapter: 'app', operation: 'create', input: { qty: -1 } }, covers: ['OP-create'],
  expect: { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'error', code: 'QTY' } } };
const HOLD = { holds: true, basis: ['read in the source'] };
const facts = (target, shared, over = {}) => ({ format: 'effects/1', operations: [
  { id: 'E-create', target, entry: 'app', operation: 'create', trace: { verdict: 'writes', basis: ['inserts one row'] }, effects: [{ landing: 'table orders', shared }], properties: { own: HOLD, contained: HOLD, needed: HOLD, recoverable: HOLD },
    need: 'one order', records: 'creates', createdId: 'id', limits: { maxAttempts: 3, creates: 1, expectedRejections: 1 }, cleanup: ['remove the order, then find it gone'], ...over },
  { id: 'E-remove', target, entry: 'app', operation: 'remove', trace: { verdict: 'writes', basis: ['deletes one row'] }, effects: [{ landing: 'table orders', shared }], properties: { own: HOLD, contained: HOLD, needed: HOLD, recoverable: HOLD },
    need: 'cleanup', records: 'own', limits: { maxAttempts: 5 }, cleanup: [] },
  { id: 'E-find', target, entry: 'app', operation: 'find', trace: { verdict: 'read-only', basis: ['only selects'] } }] });

function shop({ shared = false, cases = [CREATE, REJECT], scripts = true, target = shared ? 'test' : 'local' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-')), ws = path.join(root, '.stepwitness'), feat = path.join(ws, 'scenarios', 'feat'), at = (n) => path.join(ws, 'harness', n);
  put(path.join(ws, '.gitignore'), '*\n');
  put(at('shop.mjs'), SHOP);
  put(path.join(feat, 'order.mjs'), SCRIPT);
  const p = { root, ws, target, shared, cases: put(path.join(feat, 'cases.json'), { cases }), inventory: put(path.join(feat, 'inventory.json'), { items: ['create', 'remove', 'find'].map(op) }),
    adapters: put(at('adapters.json'), { app: { command: [process.execPath, 'shop.mjs'], simulated: [] } }) };
  if (scripts) put(path.join(feat, 'repeat.json'), { format: 'repeat-scripts/1', scripts: ['flow', 'clean'].map((name) => ({ name, kind: name === 'clean' ? 'write' : 'read', ...(name === 'clean' && { cleanup: true }), command: [process.execPath, 'order.mjs', name, '{run}', '{runId}', '{target}', '{out}'] })) });
  p.guards = at('guards.mjs');
  p.behave = (x) => put(at('behave.json'), x);
  p.orders = () => (fs.existsSync(at('store.json')) ? Object.keys(json(at('store.json')).orders) : []);
  p.calls = () => { const f = at('calls.log'), l = fs.existsSync(f) ? read(f).trim().split('\n') : []; fs.rmSync(f, { force: true }); return l; };
  p.targets = [{ environment: target, entry: 'http', shared, ...(shared && { restricted: false }), simulated: [] }];
  p.dir = (name) => path.join(ws, 'runs', 'feat', name);
  p.script = (name, dir) => { const r = spawnSync(process.execPath, [path.join(feat, 'order.mjs'), name, dir, `feat/${path.basename(dir)}`, target, path.join(dir, name)], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  p.deliver = (dir) => closeRun({ run: dir, mode: 'final', report: put(path.join(dir, 'report.md'), '# Report\n'), log: quiet });
  p.again = async (over = {}) => { const lines = []; const r = await rerun({ workspace: root, feature: 'feat', text: 'fixed, run it again', log: (l) => lines.push(l), ...over }); return { ...r, text: lines.join('\n'), calls: p.calls() }; };
  return p;
}
/** The first run, as an executor makes it: scope on the local basis or on an approval, table, scripts, delivery. */
async function first(p, name = '20261201-0900', { effects = facts(p.target, p.shared), grep, scope = true, scripts = true, targets = p.targets, deliver = true } = {}) {
  const dir = p.dir(name);
  put(path.join(dir, 'run.json'), { format: 'verify-run/1', id: `feat/${name}`, request: { text: 'verify it', mode: 'run' }, scope: { layers: ['interface'], inventory: '../../../scenarios/feat/inventory.json' }, targets });
  put(path.join(dir, 'effects.json'), effects);
  if (scope) {
    const operations = ['E-create', 'E-remove'];
    if (!p.shared) createScope({ runDir: dir, operations, basis: 'local' });
    else {
      const plans = path.join(p.ws, 'plans', 'feat'), plan = put(path.join(plans, 'plan.md'), '# Plan\n\n| ID | Do | Expect |\n|---|---|---|\n| W-01 | create | made |\n'), out = path.join(plans, 'receipt.json'), one = pinPlan({ plan, out, ids: ['W-01'] });
      pinPlan({ plan, out, ids: ['W-01'], check: { checked: one.plan.sha256, record: put(path.join(plans, 'check.md'), 'checked\n'), independent: true } });
      createScope({ runDir: dir, operations, basis: 'approval', request: put(path.join(dir, 'request.md'), 'May I create one order and remove it?\n'), reply: put(path.join(dir, 'reply.md'), 'Yes.\n'), plan: out, guards: put(p.guards, "export default { 'app remove': (input) => ({ ok: true, ids: [String(input.id)] }) };\n") });
    }
  }
  await runTable({ cases: p.cases, adapters: p.adapters, inventory: p.inventory, out: path.join(dir, 'interface'), 'run-id': `feat/${name}`, target: p.target, grep, boundary: dir, 'allow-writes': scope, ...(p.shared && scope && { guards: p.guards }), log: quiet });
  if (scripts) for (const s of ['flow', 'clean']) p.script(s, dir);
  if (deliver) p.deliver(dir);
  p.calls();
  return dir;
}
const statuses = (dir, out = 'interface') => Object.fromEntries(json(dir, out, 'results.json').scenarios.map((s) => [s.id, s.status]));
const summary = (dir) => json(dir, 'delivery', 'summary.json');
const gapsOf = (dir) => summary(dir).items.filter((i) => i.kind === 'gap').map((i) => `${i.topic}: ${i.detail}${i.ids ? ` -- ${i.ids.join('; ')}` : ''}`);
const ledger = (dir) => readLedger(dir).records;

test('repeat on a target of its own: the write cases go out under a scope of the new run, the scripts run, and what it created is removed and read back', async () => {
  const p = shop(), one = await first(p);
  assert.deepEqual(gapsOf(one).filter((g) => !g.startsWith('harness')), []);
  p.behave({ state: 'OPEN' });
  const bad = await p.again();
  assert.deepEqual([bad.calls, statuses(bad.run)], [['create create-one', 'create reject-qty', 'find FLOW', 'remove CLEAN', 'find CLEAN'], { 'create-one': 'failed', 'reject-qty': 'passed' }]);
  p.behave({});
  const r = await p.again({ from: one });
  assert.deepEqual([r.exitCode, gapsOf(r.run), statuses(r.run), p.orders()], [0, [], { 'create-one': 'passed', 'reject-qty': 'passed' }, []]);
  assert.match(r.text, /^- E-create create via app on local: at most 3 attempt\(s\), up to 1 record\(s\) before the cleanup; A1, nothing shared$/m);
  assert.deepEqual(json(r.run, 'scope', 'A1.json').basis, { kind: 'local' });
  assert.deepEqual(ledger(r.run).filter((x) => ['created', 'cleaned', 'sweep'].includes(x.type)).map((x) => x.type), ['created', 'cleaned', 'sweep']);
  // The scripts are part of the repeat, so nothing is named as not run, and every verdict has its earlier one beside it.
  assert.match(read(r.run, 'comparison.md'), /^Both passed: 4\. Passed before, and not now: 0\. Passes now, and did not before: 0\. Not passed in either run: 0\. New in this run: 0\. Judged before and not now: 0\.$/m);
  assert.doesNotMatch(r.text, /Not run in this run directory|Open on the systems/);
  assert.equal(ledger(one).length, readLedger(one).records.length);
  // Asked for reads alone, it sends no write and says that the cases were not meant to run.
  const reads = await p.again({ readsOnly: true });
  assert.deepEqual([reads.calls, statuses(reads.run), fs.existsSync(path.join(reads.run, 'ledger.jsonl'))], [['find FLOW'], { 'create-one': 'skipped', 'reject-qty': 'skipped' }, false]);
});

test('repeat: a cleanup that is not listed leaves the record named, with how to remove it, and the comparison follows what runs in the directory afterwards', async () => {
  const p = shop({ scripts: false });
  await first(p);
  const r = await p.again(), [id] = p.orders();
  assert.equal(r.exitCode, 1);
  assert.match(r.text, new RegExp(`^Open on the systems after this repeat\\..*:\\n- ${id} is not shown removed \\(C-1, create on local\\)\\. Cleanup: remove the order, then find it gone$`, 'm'));
  assert.match(gapsOf(r.run).join('\n'), new RegExp(`created, and not shown removed[^\\n]*${id} \\(C-1\\)`));
  assert.match(read(r.run, 'comparison.md'), /^Not run in this run directory yet\. .*:\n- flow\/results\.json on local: .*order\.mjs\n- clean\/results\.json on local: .*order\.mjs$/m);
  assert.match(read(r.run, 'comparison.md'), /^Judged before and not now:\n- (?:FLOW|CLEAN): passed in/m);
  for (const s of ['flow', 'clean']) p.script(s, r.run);
  const cli = spawnSync(process.execPath, [path.join(import.meta.dirname, 'cli.mjs'), 'close', '--run', r.run, '--preview'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout);
  assert.match(read(r.run, 'comparison.md'), /^Both passed: 4\..* Judged before and not now: 0\.$/m);
  assert.doesNotMatch(read(r.run, 'comparison.md'), /Not run in this run directory/);
  assert.deepEqual([gapsOf(r.run), p.orders()], [[], []]);
  p.deliver(r.run);
  assert.equal(compareRepeat(r.run), null);
});

test('repeat: one that is killed midway leaves on its ledger what went out and what is open, and goes on in its directory', async () => {
  const p = shop({ cases: [CREATE, { ...CREATE, id: 'create-two' }, REJECT] }), over = { limits: { maxAttempts: 4, creates: 2, expectedRejections: 1 } };
  await first(p, undefined, { effects: facts('local', false, over) });
  p.behave({ kill: 'create-two' });
  const dead = spawnSync(process.execPath, [path.join(import.meta.dirname, 'cli.mjs'), 'rerun', '--workspace', p.root, '--feature', 'feat', '--text', 'again'], { encoding: 'utf8' });
  // Windows has no signals: a killed process ends with code 1 there, as a repeat with a gap does. Only one that ran to its end wrote comparison.md.
  assert.deepEqual([dead.signal, dead.status], process.platform === 'win32' ? [null, 1] : ['SIGKILL', null]);
  const dir = p.dir(fs.readdirSync(p.dir('.')).sort().at(-1));
  assert.equal(fs.existsSync(path.join(dir, 'comparison.md')), false);
  for (const until = Date.now() + 5000; p.orders().length < 2 && Date.now() < until;) await new Promise((go) => setTimeout(go, 20));
  const [known, lost] = p.orders();
  p.behave({});
  closeRun({ run: dir, mode: 'preview', log: quiet });
  const said = gapsOf(dir).join('\n');
  assert.match(said, new RegExp(`created, and not shown removed[^\\n]*-- ${known} \\(C-1\\)`));
  assert.match(said, /it is not known whether an attempt took effect[^\n]*C-2 \(E-create\)/);
  // Another repeat names what the stopped one left, and does not send the operation whose last attempt nobody settled.
  p.calls();
  const next = await p.again();
  assert.deepEqual(next.calls.filter((c) => c.startsWith('create')), []);
  assert.match(next.text, new RegExp(`^Run ${path.basename(dir)} stopped before its delivery and left this open\\. .*:\\n- ${known} is not shown removed`, 'm'));
  assert.match(next.text, new RegExp(`^- create-one: .* whether C-2 of ${path.basename(dir)} took effect`, 'm'));
  fs.rmSync(next.run, { recursive: true });
  // In the same directory: the second order is found, put on the ledger, and both are removed by the project's script.
  const b = openBoundary(dir);
  b.register('C-2', lost);
  b.record('read-back', { callId: 'C-2', found: 1, resolution: 'applied', evidence: 'find' });
  p.script('clean', dir);
  closeRun({ run: dir, mode: 'preview', log: quiet });
  assert.deepEqual([gapsOf(dir).filter((g) => g.startsWith('writes')), p.orders()], [[], []]);
});

test('repeat: an accepted creation whose record nobody registered is a gap, and the next run carries it; a run delivered before that rule is only told', async () => {
  const p = shop({ scripts: false }), effects = facts('local', false, { createdId: undefined });
  const one = await first(p, undefined, { effects, scripts: false });
  assert.match(gapsOf(one).join('\n'), /the system accepted a creation, and no created record is registered for it.*-- C-1 \(E-create, create-one\)/);
  const r = await p.again();
  assert.match(r.text, /^- an accepted creation has no registered record \(C-1, create on local\)\. Cleanup: remove the order/m);
  assert.deepEqual(json(r.run, 'run.json').prior.obligations.map((o) => o.id), ['C-1']);
  openBoundary(r.run).record('read-back', { callId: 'C-1', found: 0, evidence: 'find' });
  closeRun({ run: r.run, mode: 'preview', log: quiet });
  assert.doesNotMatch(gapsOf(r.run).join('\n'), /no created record is registered/);
  put(path.join(one, 'delivery', 'summary.json'), { ...summary(one), standard: 3 });
  const check = closeRun({ run: one, mode: 'check', log: quiet }).summary.items.filter((i) => /no created record is registered/.test(i.detail));
  assert.deepEqual(check.map((i) => i.kind), ['judgment']);
  assert.deepEqual(json((await p.again({ from: one })).run, 'run.json').prior.obligations, []);
});

test('repeat on a shared target: what a delivered run was approved for goes out again under a scope that names it, and so does a repeat of the repeat', async () => {
  const p = shop({ shared: true });
  const one = await first(p);
  const r = await p.again();
  assert.deepEqual([statuses(r.run), p.orders()], [{ 'create-one': 'passed', 'reject-qty': 'passed' }, []], r.text);
  assert.match(r.text, /^- E-create create via app on test: at most 3 attempt\(s\), up to 1 record\(s\) before the cleanup; A1, the scope A1 of 20261201-0900 \(approval\)$/m);
  const scope = json(r.run, 'scope', 'A1.json');
  assert.deepEqual([scope.basis.kind, scope.basis.of, scope.basis.run, scope.basis.source.path, scope.operations.map((o) => o.id)], ['repeat', 'approval', 'feat/20261201-0900', '../../20261201-0900/scope/A1.json', ['E-create', 'E-remove']]);
  assert.deepEqual(gapsOf(r.run), []);
  assert.match(summary(r.run).items.map((i) => i.detail).join('\n'), /scope A1 \(repeat of scope A1 of feat\/20261201-0900, approval, guards [^)]*\) covered 3 attempt\(s\)/);
  p.deliver(r.run);
  const again = await p.again();
  assert.deepEqual([json(again.run, 'scope', 'A1.json').basis.run, statuses(again.run)['create-one'], gapsOf(again.run)], ['feat/20261201-0900', 'passed', []]);
  // The limits bind the repeat as they bound the run: a fourth attempt does not go out.
  assert.equal(openBoundary(again.run, { guardsFile: p.guards }).admit({ target: 'test', entry: 'app', operation: 'create', input: { qty: 9 }, scenario: 'x' }).code, 'creates');
  // What stood behind the approval has changed since, the guards or the plan: the repeat's basis is gone with it.
  const guards = read(p.guards);
  put(p.guards, 'export default {};\n');
  assert.match((await p.again({ from: one })).text, /^- create-one: create via app on test: scope A1 of 20261201-0900: the guards changed after it was fixed/m);
  put(p.guards, guards);
  put(path.join(p.ws, 'plans', 'feat', 'plan.md'), '# Another plan\n');
  const held = await p.again({ from: one });
  assert.deepEqual([statuses(held.run)['create-one'], held.calls.filter((c) => c.startsWith('create'))], ['blocked', []]);
  assert.match(held.text, /^- create-one: create via app on test: scope A1 of 20261201-0900: its plan no longer matches the receipt/m);
});

test('repeat on a shared target: an earlier approval is not enough while no run says whether the target is restricted; the word is given once and kept', async () => {
  const look = { id: 'look', title: 'find', kind: 'read', target: { adapter: 'app', operation: 'find', input: {} }, covers: ['OP-find'], expect: { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: { ids: [] } } } };
  const p = shop({ shared: true, cases: [look, CREATE] });
  delete p.targets[0].restricted;
  const one = await first(p), before = read(one, 'run.json');
  assert.match(summary(one).items.map((i) => i.detail).join('\n'), /run\.json does not say whether the target is restricted/);
  const wrote = (r) => r.calls.filter((c) => /^(create|remove)/.test(c));
  const held = await p.again();
  assert.deepEqual([statuses(held.run), wrote(held), p.orders()], [{ look: 'passed', 'create-one': 'blocked' }, [], []], held.text);
  assert.match(held.text, /^Writes to test did not go out: no run says whether test is restricted.*\n- It is not: run the same command again with --unrestricted test\..*\n- It is: set "restricted": true on test in .*run\.json/m);
  // It is no first write: nothing asks for a trace, an approval or a scope.
  assert.doesNotMatch(held.text, /Held back, and not sent/);
  assert.equal('restricted' in json(held.run, 'run.json').targets[0], false);
  await assert.rejects(p.again({ unrestricted: ['tset'] }), /--unrestricted tset: no delivered run of the feature names that target/);
  const cli = spawnSync(process.execPath, [path.join(import.meta.dirname, 'cli.mjs'), 'rerun', '--workspace', p.root, '--feature', 'feat', '--text', 'again', '--unrestricted', 'test'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const next = p.dir(fs.readdirSync(p.dir('.')).sort().at(-1));
  assert.deepEqual([wrote({ calls: p.calls() }), statuses(next)['create-one'], json(next, 'run.json').targets[0].restricted, p.orders()], [['create create-one', 'remove CLEAN'], 'passed', false, []]);
  p.deliver(next);
  assert.equal(read(one, 'run.json'), before);
  // Later repeats need no word, also one of the first run.
  assert.deepEqual([wrote(await p.again()).length, wrote(await p.again({ from: one })).length], [2, 2]);
  // Recorded as restricted, also in a run that is not delivered yet, it stays so whatever the command says.
  const stop = await p.again();
  put(path.join(stop.run, 'run.json'), { ...json(stop.run, 'run.json'), targets: [{ ...json(stop.run, 'run.json').targets[0], restricted: true }] });
  p.calls();
  await assert.rejects(p.again({ unrestricted: ['test'] }), /--unrestricted test: run .* records it as restricted/);
  const never = await p.again();
  assert.deepEqual(wrote(never), []);
  assert.match(never.text, /^- create-one: .*test is restricted: a write there needs the user's direction for this run$/m);
});

test('repeat: a target of its own needs no word on restriction, and one whose write lands on something shared does', async () => {
  const p = shop();
  await first(p);
  assert.equal('restricted' in json((await p.again()).run, 'run.json').targets[0], false);
  assert.deepEqual(p.orders(), []);
  const q = shop();
  q.shared = true; q.targets = [{ ...q.targets[0], shared: false }];
  await first(q, undefined, { effects: facts('local', true) });
  const r = await q.again();
  assert.deepEqual(r.calls.filter((c) => c.startsWith('create')), []);
  assert.match(r.text, /^Writes to local did not go out: no run says whether local is restricted/m);
});

test('repeat on a shared target: a write that no earlier scope covers is held back with its reason and the way on, and the rest goes on', async () => {
  const look = { id: 'look', title: 'find', kind: 'read', target: { adapter: 'app', operation: 'find', input: {} }, covers: ['OP-find'], expect: { type: 'specified', from: 'document', basis: 'contract', value: { outcome: 'ok', data: { ids: [] } } } };
  const reasonOf = async (change, over = {}) => {
    const p = shop({ shared: true, cases: [look, CREATE] }), dir = await first(p, undefined, over);
    const extra = await change?.(p, dir), r = await p.again(extra);
    assert.deepEqual([statuses(r.run).look, statuses(r.run)['create-one'], r.calls.filter((c) => /^create/.test(c)), p.orders()], ['passed', 'blocked', [], []], r.text);
    assert.match(r.text, /Held back, and not sent\..*first write.*\n- create-one: .*\n {2}node ".*cli\.mjs" run .* --grep '\^\(\?:create-one\)\$' --target test --out ".*interface-held" .* --allow-writes$/m);
    return /^- create-one: (.*)$/m.exec(r.text)[1];
  };
  const none = { scope: false, scripts: false };
  assert.match(await reasonOf(null, none), /no delivered run fixed a scope for it, so this is a first write/);
  const raised = (over) => (p) => ({ effects: put(path.join(p.root, 'traces.json'), facts('test', true, over)) });
  assert.match(await reasonOf(raised({ limits: { maxAttempts: 9, creates: 5, expectedRejections: 1 } })), /it is not what scope A1 of 20261201-0900 covered \(its limits\)/);
  assert.match(await reasonOf(raised({ effects: [{ landing: 'table orders', shared: true }, { landing: 'mail', shared: true }] })), /covered \(where it lands\)/);
  // A later run found another landing, or called the target restricted: its word counts.
  assert.match(await reasonOf((p) => first(p, '20261202-0900', { grep: '^look$', scope: false, scripts: false, effects: facts('test', true, { effects: [{ landing: 'mail', shared: true }] }) }).then(() => undefined)), /covered \(where it lands\)/);
  assert.match(await reasonOf((p) => first(p, '20261202-0900', { grep: '^look$', scope: false, scripts: false, targets: [{ ...p.targets[0], restricted: true }] }).then(() => undefined)), /test is restricted: a write there needs the user's direction for this run/);
  // An attempt with no known outcome is no reason to send another.
  const lost = shop({ shared: true, cases: [look, CREATE] });
  lost.behave({ lost: 'create-one' });
  await first(lost, undefined, { scripts: false });
  lost.behave({});
  const r = await lost.again();
  assert.match(r.text, /^- create-one: create via app on test: it is not known whether C-1 of 20261201-0900 took effect: read the actual state first$/m);
  assert.deepEqual(r.calls.filter((c) => /^create/.test(c)), []);
});

test('repeat: on a target of its own a write that nobody traced is held back, and the printed rows, given back, send it', async () => {
  const p = shop({ scripts: false }), dir = await first(p, undefined, { effects: { format: 'effects/1', operations: facts('local', false).operations.slice(2) }, scope: false, scripts: false });
  const r = await p.again();
  assert.deepEqual([r.exitCode, r.calls, statuses(r.run)], [1, [], { 'create-one': 'blocked', 'reject-qty': 'blocked' }]);
  assert.match(gapsOf(r.run).join('\n'), /every selected scenario was skipped or held back before it was sent; the run verified nothing/);
  assert.match(r.text, /no run traced it, so this is a first write/);
  const given = await p.again({ from: dir, effects: put(path.join(p.root, 'traces.json'), facts('local', false)) });
  assert.deepEqual([statuses(given.run), given.calls.length], [{ 'create-one': 'passed', 'reject-qty': 'passed' }, 2]);
});

test('repeat: the widest selection and the cases left out count writes, and a later run of a part does not lend its smaller limits', async () => {
  const p = shop({ cases: [CREATE, { ...CREATE, id: 'create-two' }] }), two = { limits: { maxAttempts: 2, creates: 2 } };
  await first(p, undefined, { effects: facts('local', false, two) });
  const part = await first(p, '20261202-0900', { effects: facts('local', false, { limits: { maxAttempts: 1, creates: 1 } }), grep: '^create-two$' });
  const r = await p.again();
  assert.match(r.text, /repeats 20261201-0900/);
  assert.deepEqual(statuses(r.run), { 'create-one': 'passed', 'create-two': 'passed' });
  const small = await p.again({ from: part });
  assert.match(small.text, /^Saved cases outside the earlier run, so this repeat did not run them: create-one on local$/m);
});

test('affected repeat: a write case runs when its scenario has no current pass', async () => {
  const p = shop();
  const scene = { id: 'S1', kind: 'scenario', name: 'create', view: 'flow', expect: 'the order is NEW', clauses: ['R1'], requiredChecks: [{ case: 'create-one', check: 'result' }] };
  put(p.inventory, { basis: [{ id: 'R', source: 'doc', numbered: false, clauses: [{ id: 'R1', text: 'an order starts as NEW' }] }], items: [scene, ...['create', 'remove', 'find'].map((o) => ({ ...op(o), basis: 'R' }))], notApplicable: Object.fromEntries(['input', 'rule', 'state', 'failure', 'impact'].map((v) => [v, 'nothing here'])) });
  put(p.cases, { cases: [{ ...CREATE, covers: ['S1', 'OP-create'] }, REJECT] });
  p.behave({ state: 'OPEN' });
  await first(p);
  p.behave({});
  const r = await p.again({ affected: true });
  assert.match(r.text, /^Affected scenarios: S1\. Saved cases: create-one\.$/m);
  assert.deepEqual([r.calls, statuses(r.run), p.orders()], [['create create-one', 'remove CLEAN', 'find CLEAN'], { 'create-one': 'passed' }, []]);
  assert.match(read(r.run, 'comparison.md'), /^\| S1 create \| 失败 \| 通过 \| — \|$/m);
});

test('repeat: a value that each run made itself is no change of an expectation; anything else that changed still is', async () => {
  const p = shop(), one = await first(p), r = await p.again();
  const said = summary(r.run);
  assert.deepEqual([gapsOf(r.run), said.expectations.own, said.expectations.changed], [[], 1, 0]);
  assert.match(said.items.find((i) => /name a record that this run created/.test(i.detail)).ids[0], /^FLOW \/ ids: value, basis; was .*700001.*, now .*700002/);
  // The script now expects one more order than this run made: the numbers of the run do not cover it.
  const script = path.join(p.ws, 'scenarios', 'feat', 'order.mjs');
  put(script, read(script).replace('data: { ids: made }', 'data: { ids: [...made, 5] }'));
  const changed = await p.again({ from: one });
  assert.match(gapsOf(changed.run).join('\n'), /expectations: the expectation of 1 check\(s\) differs .* -- FLOW \/ ids: value;/);
});

test('repeat: a value read by the ID that the run made is asked for by that record, so neither the ID nor the value is a change; asked for another record it is', async () => {
  const p = shop(), script = path.join(p.ws, 'scenarios', 'feat', 'order.mjs'), old = read(script), effects = facts(p.target, false);
  put(p.adapters, { ...json(p.adapters), store: { command: [process.execPath, 'shop.mjs'], simulated: [] } });
  effects.operations.push(...['app', 'store'].map((entry) => ({ id: `E-row-${entry}`, target: p.target, entry, operation: 'row', trace: { verdict: 'read-only', basis: ['only selects'] } })));
  const [from, to] = [old.indexOf("  s.check('ids'"), old.indexOf('\n', old.indexOf("  s.check('ids'"))], asks = (id) => put(script, `${old.slice(0, from)}  const row = await s.call('store', 'row', { id: ${id} });
  s.check('serial', await s.call('app', 'row', { id: made[0] }), { type: 'derived', from: 'store-query', basis: 'the row of the order', value: { outcome: 'ok', data: { serial: s.read(row, 'serial'), state: 'NEW' } } });${old.slice(to)}`);
  asks('made[0]');
  const one = await first(p, undefined, { effects }), r = await p.again(), said = summary(r.run);
  assert.deepEqual([gapsOf(r.run).filter((g) => !g.startsWith('harness')), said.expectations.read, said.expectations.changed], [[], 1, 0], r.text);
  assert.match(said.items.find((i) => /each run read itself/.test(i.detail)).ids[0], /^FLOW \/ serial: was "N4900007", now "N4900014", serial from store row \{"id":700002\}$/);
  // Asked for the record before it, which gives the value of the earlier run.
  asks('made[0] - 1');
  const changed = await p.again({ from: one });
  assert.match(gapsOf(changed.run).join('\n'), /differs .* -- FLOW \/ serial: reads; was serial from store row \{"id":700001\}/);
});

const PLANNED = (extra = {}) => ({ basis: [{ id: 'R', source: 'doc', numbered: false, clauses: [{ id: 'R1', text: 'an order starts as NEW' }] }],
  items: [{ id: 'S1', kind: 'scenario', name: 'create', view: 'flow', expect: 'the order is NEW', clauses: ['R1'], requiredChecks: [{ case: 'create-one', check: 'result' }], ...extra }, ...['create', 'remove', 'find'].map((o) => ({ ...op(o), basis: 'R' }))], notApplicable: Object.fromEntries(['input', 'rule', 'state', 'failure', 'impact'].map((v) => [v, 'nothing here'])) });

test('repeat: an edited case stands once in the comparison, with its earlier status, and its earlier pass is no evidence for the new text', async () => {
  const p = shop({ scripts: false }), covers = ['S1', 'OP-create'], edited = (over) => put(p.cases, { cases: [{ ...CREATE, covers, ...over }, REJECT] });
  put(p.inventory, PLANNED());
  edited({});
  const one = await first(p, undefined, { scripts: false }), sent = { ...CREATE.expect, value: { outcome: 'ok', data: { state: 'SENT' } } };
  const count = /^Both passed: 1\. Passed before, and not now: 0\. Passes now, and did not before: 0\. Not passed in either run: 0\. New in this run: 0\. Case or expectation changed: 1\. Judged before and not now: 0\.$/m;
  for (const [change, now, label] of [[{ expect: sent }, 'failed', '失败'], [{ target: { ...CREATE.target, input: { qty: 2 } } }, 'passed', '通过'], [{ compare: {}, expect: { ...sent, value: { outcome: 'ok', data: {} } } }, 'failed', '失败']]) {
    edited(change);
    const r = await p.again({ from: one }), text = read(r.run, 'comparison.md'), s = summary(r.run);
    assert.match(text, count);
    assert.match(text, new RegExp(`^Case or expectation changed, so the new verdict can come from the check and not from the system:\\n- create-one: passed -> ${now}`, 'm'));
    assert.equal(text.match(/^- create-one:/gm).length, 1);
    assert.match(text, new RegExp(`^\\| S1 create \\| 通过 \\| ${label} \\| 不可比（用例或预期已变更：create-one，新判定可能来自检查本身）`, 'm'));
    assert.doesNotMatch(s.unfinished.join('\n'), /create-one: passed in the prior run, not judged/);
    assert.ok(s.items.find((i) => /^judged again/.test(i.detail)).ids.includes(`create-one: passed -> ${now} (the case or its expectation changed, so the new status can come from the check)`));
    assert.equal(s.scenarioVerdicts[0].state, now);
    // The earlier pass was of the earlier text: with the new text not run, nothing is proven.
    const reads = await p.again({ from: one, readsOnly: true });
    assert.match(read(reads.run, 'comparison.md'), /^- create-one: passed -> skipped/m);
    assert.notEqual(summary(reads.run).scenarioVerdicts[0].state, 'passed');
    assert.ok(summary(reads.run).unfinished.includes('create-one: passed in the prior run, not judged in this run'));
  }
});

test('repeat: scenario code whose expectation changed is marked like an edited case, and an edit that also leaves the real system is no new answer to its failure', async () => {
  const p = shop(), covers = ['S1', 'OP-find'], script = path.join(p.ws, 'scenarios', 'feat', 'order.mjs');
  put(p.inventory, PLANNED({ requiredChecks: [{ case: 'FLOW', check: 'ids' }] }));
  put(script, read(script).replace("covers: ['OP-find'] }, async (s) => {\n  s.check('ids'", "covers: ['S1', 'OP-find'] }, async (s) => {\n  s.check('ids'"));
  assert.ok(read(script).includes(JSON.stringify(covers).replaceAll('"', "'").replace(',', ', ')));
  const one = await first(p);
  put(script, read(script).replace('data: { ids: made }', 'data: { ids: [...made, 5] }'));
  const text = read((await p.again({ from: one })).run, 'comparison.md');
  assert.match(text, /^- FLOW: passed -> failed -- /m);
  assert.match(text, /^\| S1 create \| 通过 \| 失败 \| 不可比（用例或预期已变更：FLOW/m);
  // Two tables hold a case of the same ID: the one that did not run is not taken for judged by the other.
  const d = shop({ scripts: false }), second = path.join(d.ws, 'scenarios', 'feat', 'more.json'), dir = d.dir('20261201-0900');
  put(second, { cases: [{ ...CREATE, target: { ...CREATE.target, input: { qty: 5 } } }] });
  await first(d, undefined, { scripts: false, deliver: false });
  await runTable({ cases: second, adapters: d.adapters, inventory: d.inventory, out: path.join(dir, 'more'), 'run-id': 'feat/20261201-0900', target: 'local', boundary: dir, 'allow-writes': true, log: () => {} });
  const { judgedAgain, assessed } = await import('./assessment.mjs'), { loadResults, walk } = await import('./close.mjs');
  const all = loadResults(dir, walk(dir, () => false), 'feat/20261201-0900').flatMap((x) => assessed(x, json(dir, 'run.json'))).map((x) => ({ ...x, triggered: true }));
  const mine = all.filter((x) => x.id === 'create-one'), again = judgedAgain(mine, mine.slice(0, 1));
  assert.deepEqual([mine.length, again.size, again.get(mine[0]) === mine[0]], [2, 1, true]);
  // The real system failed; the case is reworded and now meets a stand-in.
  const q = shop({ scripts: false });
  q.behave({ state: 'OPEN' });
  await first(q, undefined, { scripts: false });
  q.behave({});
  put(q.cases, { cases: [{ ...CREATE, target: { ...CREATE.target, input: { qty: 3 } } }, REJECT] });
  put(q.adapters, { app: { command: [process.execPath, 'shop.mjs'], simulated: ['the store'] } });
  const r = await q.again();
  assert.match(read(r.run, 'comparison.md'), /^- create-one: failed -> limited \(stand-in\)/m);
  assert.ok(summary(r.run).unfinished.includes('create-one: failed in the prior run, not judged in this run'));
});

test('repeat: a comparison does not call a case that was not sent another path', async () => {
  const p = shop({ shared: true });
  await first(p);
  const r = await p.again({ readsOnly: true }), text = read(r.run, 'comparison.md');
  assert.match(text, /^- create-one: passed -> skipped -- write scenario/m);
  assert.match(text, /New in this run: 0\. Case or expectation changed: 1\. Judged before and not now: 1\.$/m);
  // The script expects the orders of its run, and this one made none: the pass is of another expectation.
  assert.match(text, /^Case or expectation changed, so the new verdict can come from the check and not from the system:\n- FLOW: passed -> passed$/m);
});

test('repeat of a local build: the version that still runs keeps the evidence that it is loaded; without a version the run says what is missing', async () => {
  const p = shop(), build = { loaded: 'loaded.txt', reached: 'reached.txt', stores: [{ name: 'orders', shared: false }] };
  const dir = await first(p, undefined, { targets: [{ ...p.targets[0], version: 'b1', build }], deliver: false });
  put(path.join(dir, 'loaded.txt'), 'b1'); put(path.join(dir, 'reached.txt'), 'yes');
  p.deliver(dir);
  const unknown = await p.again();
  assert.match(unknown.text, /run\.json gives no build\.loaded for local: nothing shows that the earlier build still runs/);
  const version = (v) => put(path.join(p.ws, 'harness', 'versions.json'), { local: { command: [process.execPath, '-e', `console.log("${v}")`] } });
  version('b1');
  const same = json((await p.again()).run, 'run.json').targets[0];
  assert.deepEqual([same.version, same.build.loaded, same.build.reached], ['b1', '../20261201-0900/loaded.txt', undefined]);
  version('b2');
  const other = json((await p.again()).run, 'run.json').targets[0];
  assert.deepEqual([other.version, other.build.loaded], ['b2', undefined]);
});

test('repeat.json: what it cannot use is named before anything runs', async () => {
  const p = shop();
  await first(p);
  const file = path.join(p.ws, 'scenarios', 'feat', 'repeat.json'), bad = (x) => { put(file, x); return p.again(); }, one = (over) => ({ format: 'repeat-scripts/1', scripts: [{ name: 'x', kind: 'read', command: ['node'], ...over }] });
  await assert.rejects(bad('{'), /repeat\.json is not JSON/);
  await assert.rejects(bad({ scripts: [] }), /"format": "repeat-scripts\/1"/);
  await assert.rejects(bad(one({ name: '../x' })), /name is unique and holds letters/);
  await assert.rejects(bad(one({ kind: 'both' })), /kind is read or write/);
  await assert.rejects(bad(one({ command: [] })), /command lists the program/);
  await assert.rejects(bad(one({ cleanup: true })), /a cleanup is a write/);
  assert.deepEqual([fs.readdirSync(p.dir('.')), p.calls()], [['20261201-0900'], []]);
});
