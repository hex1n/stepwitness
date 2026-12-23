#!/usr/bin/env node
// Entry point of the user-interface host: `open` holds a session (run it in the background), `do` sends it a list of
// actions and prints what came of them, `close` ends it, `doctor` proves a driver on a local fixture.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertNotSealed, withRunLock } from '../results/receipt.mjs';
import { examine } from './doctor.mjs';
import { loadClient, loadDriver, openSession } from './host.mjs';

const USAGE = `usage:
  node cli.mjs open --clients FILE --client NAME --run DIR [--minutes N] [--scenario ID] [--allow-writes --guards FILE.mjs]
  node cli.mjs do --run DIR --client NAME (--steps FILE | JSON) [--full]
  node cli.mjs close --run DIR --client NAME [--reason TEXT]
  node cli.mjs doctor (--clients FILE --client NAME | --driver NAME|FILE)`;
const VALUED = ['clients', 'client', 'run', 'minutes', 'scenario', 'guards', 'steps', 'driver', 'reason'], FLAGS = ['allow-writes', 'full'];
const SHOWN = 6000, IDLE = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (k === null) opts._.push(argv[i]);
    else if (FLAGS.includes(k)) opts[k] = true;
    else if (!VALUED.includes(k)) throw new Error(`unknown option --${k}`);
    else if (i + 1 >= argv.length) throw new Error(`--${k} needs a value`);
    else opts[k] = argv[++i];
  }
  return opts;
}
const need = (opts, ...names) => { for (const n of names) if (!opts[n]) throw new Error(`--${n} is required`); };
const outOf = (opts) => path.join(path.resolve(opts.run), 'ui', opts.client);
/** A file appears whole or not at all: the other process may look at any moment. */
const put = (file, value) => { fs.writeFileSync(`${file}.part`, JSON.stringify(value)); fs.renameSync(`${file}.part`, file); };

/** The actions as the session gets them: a file to upload is named from the caller's folder, not from the folder the session runs in. */
export const prepared = (actions, cwd = process.cwd()) => [actions].flat().map((a) => (a?.do === 'upload' && a.value ? { ...a, value: Array.isArray(a.value) ? a.value.map((f) => path.resolve(cwd, f)) : path.resolve(cwd, a.value) } : a));

/** What one list of actions did, in a few lines. */
export function report(r, { full = false } = {}) {
  const lines = [];
  for (const x of r.results ?? []) {
    lines.push(`${x.skipped ? 'left alone' : x.ok ? 'ok' : 'FAILED'} ${x.do}${x.control ? ` ${x.control}` : ''}${x.error ? `: ${x.error}` : ''}${x.evidence ? ` -> ${x.evidence}` : ''}`);
    for (const q of x.requests ?? []) lines.push(`  ${q.matched ? 'matched' : 'observed'} ${q.blocked ? (q.injected ? 'INJECTED' : 'STOPPED') : q.outcome} ${q.operations.join(' + ')} ${JSON.stringify(q.params).slice(0, full ? undefined : 400)}${q.status ? ` HTTP ${q.status}` : ''}${q.code !== undefined ? ` code ${q.code}` : ''}${q.reason ? ` (${q.reason})` : ''} capture.jsonl:${q.line}`);
    if (x.snapshot !== undefined) lines.push(full || x.snapshot.length <= SHOWN ? x.snapshot : `${x.snapshot.slice(0, SHOWN)}\n... ${x.snapshot.length - SHOWN} more characters in ${x.evidence}; narrow it with "within"`);
  }
  for (const n of r.notes ?? []) lines.push(`note ${n}`);
  lines.push(r.error ? `error: ${r.error}` : `at ${r.where}; ${r.minutesLeft} minute(s) left`);
  return lines.join('\n');
}

async function open(opts) {
  need(opts, 'clients', 'client', 'run');
  const client = loadClient(opts.clients, opts.client), driver = await loadDriver(client), out = outOf(opts), steps = path.join(out, 'steps');
  const minutes = Number(opts.minutes ?? 30);
  if (!(minutes > 0)) throw new Error('--minutes is a positive number');
  const alive = path.join(out, 'open.json'), before = fs.existsSync(alive) ? JSON.parse(fs.readFileSync(alive, 'utf8')) : null;
  if (before && running(before.pid)) throw new Error(`a session of ${opts.client} is open in this run (process ${before.pid}); close it first`);
  const guardsFile = opts.guards && path.resolve(opts.guards), guards = guardsFile ? (await import(pathToFileURL(guardsFile).href)).default : {};
  const session = await openSession({ client, driver, out, runDir: path.resolve(opts.run), allowWrites: !!opts['allow-writes'], guards, guardsFile, minutes, scenario: opts.scenario });
  let reason, closeAnswer;
  try {
    fs.mkdirSync(steps, { recursive: true });
    const taken = new Set(fs.readdirSync(steps));
    await session.settle(500, 15_000);
    const first = await session.opening();
    put(alive, { pid: process.pid });
    console.log(report({ results: [{ do: 'open', ok: true, requests: first.requests }], notes: first.notes, where: first.where, minutesLeft: Math.round(minutes) }));
    console.log('ready');
    while (!session.over) {
      const next = fs.readdirSync(steps).filter((f) => /^\d+\.json$/.test(f) && !taken.has(f)).sort()[0];
      if (!next) { await sleep(IDLE); continue; }
      taken.add(next);
      const asked = JSON.parse(fs.readFileSync(path.join(steps, next), 'utf8'));
      fs.rmSync(path.join(steps, next)); // it can hold a password; what the actions did is in the records
      const answer = path.join(steps, next.replace('.json', '.out.json'));
      if (asked.close) { reason = asked.reason; closeAnswer = answer; break; }
      let r;
      try { r = await session.run(asked.actions); } catch (e) { r = { error: e.message }; }
      put(answer, r);
    }
  } finally {
    let stopped = false;
    try {
      withRunLock(opts.run, () => {
        put(alive, { pid: process.pid, closing: true });
        for (const pending of fs.readdirSync(steps).filter((f) => /^\d+\.json$/.test(f))) {
          fs.unlinkSync(path.join(steps, pending));
          put(path.join(steps, pending.replace('.json', '.out.json')), { error: 'the session closed before this request ran' });
        }
      });
      stopped = true;
    } finally {
      await session.close(reason);
      if (stopped) {
        if (closeAnswer) put(closeAnswer, { closed: true });
        fs.rmSync(alive, { force: true });
      }
    }
  }
  console.log('closed');
}

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Hand one request to the open session through its folder, and wait for the answer. */
async function ask(opts, request) {
  need(opts, 'run', 'client');
  const out = outOf(opts), steps = path.join(out, 'steps'), alive = path.join(out, 'open.json');
  assertNotSealed(out);
  if (!fs.existsSync(alive)) throw new Error(`no session of ${opts.client} is open in ${opts.run}`);
  const { pid, name } = withRunLock(opts.run, () => {
    assertNotSealed(out);
    const { pid, closing } = JSON.parse(fs.readFileSync(alive, 'utf8'));
    if (closing || !running(pid)) throw new Error('the session has ended');
    // The number is claimed by a file that stays, so that no other caller gets it, not even after the session took the request away.
    let name;
    for (let n = fs.readdirSync(steps).reduce((m, f) => Math.max(m, parseInt(f, 10) || 0), 0) + 1; !name; n++) {
      const next = String(n).padStart(3, '0');
      try { fs.writeFileSync(path.join(steps, `${next}.claim`), '', { flag: 'ax' }); name = next; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    put(path.join(steps, `${name}.json`), request);
    return { pid, name };
  });
  const answer = path.join(steps, `${name}.out.json`);
  while (!fs.existsSync(answer)) {
    if (!running(pid)) {
      if (fs.existsSync(answer)) break;
      withRunLock(opts.run, () => {
        assertNotSealed(out);
        fs.rmSync(path.join(steps, `${name}.json`), { force: true });
      });
      throw new Error('the session ended before it answered; see its output');
    }
    await sleep(IDLE);
  }
  return JSON.parse(fs.readFileSync(answer, 'utf8'));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const opts = parseArgs(rest);
    if (cmd === 'open') await open(opts);
    else if (cmd === 'do') {
      const text = opts.steps ? fs.readFileSync(opts.steps, 'utf8') : opts._[0];
      if (!text) throw new Error('give the actions as --steps FILE or as one JSON argument');
      const r = await ask(opts, { actions: prepared(JSON.parse(text)) });
      console.log(report(r, opts));
      process.exitCode = r.error || r.results.some((x) => !x.ok) ? 1 : 0;
    } else if (cmd === 'close') {
      const reply = await ask(opts, { close: true, reason: opts.reason });
      if (!reply.closed) throw new Error(reply.error);
      const alive = path.join(outOf(opts), 'open.json');
      for (const until = Date.now() + 60_000; fs.existsSync(alive);) { if (Date.now() > until) throw new Error('the session was told to close and has not ended after a minute; see its output'); await sleep(IDLE); }
      console.log('closed');
    }
    else if (cmd === 'doctor') {
      if (!opts.driver) need(opts, 'clients', 'client');
      const client = opts.driver ? { driver: opts.driver, dir: process.cwd() } : loadClient(opts.clients, opts.client), driver = await loadDriver(client);
      const { url, cookies, initScript, ...tools } = client.options ?? {}, about = driver.describe({ ...client.options, dir: client.dir }), r = await examine(driver, { options: { ...tools, dir: client.dir } });
      for (const c of r.checks) console.log(`${c.ok ? 'ok' : 'FAILED'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`);
      for (const u of about.uncovered ?? []) console.log(`cannot stop ${u.id}: ${u.what}`);
      if (!r.ok) console.log(`needs: ${about.needs.join('; ')}`);
      process.exitCode = r.ok ? 0 : 1;
    } else { console.error(USAGE); process.exitCode = 2; }
  } catch (e) { console.error(`error: ${e.message}`); process.exitCode = 2; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
