// What a repeat of a delivered run may write, and the project's scripts that belong to it.
import fs from 'node:fs';
import path from 'node:path';
import { EFFECTS_FILE, changesState, coveringScope, ledgerState, readLedger, readScopes, repeatProblem, snapshot, unsettled, unstated } from './boundary.mjs';
import { runSync } from './child.mjs';

export const callKey = (o) => JSON.stringify([o.target, o.entry, o.operation]);
const isText = (x) => typeof x === 'string' && x.trim() !== '';

/** The effect facts of a run, or null. */
const rowsOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, EFFECTS_FILE), 'utf8')).operations ?? []; } catch { return []; } };
const rowIn = (dir, key) => rowsOf(dir).find((o) => o?.trace && callKey(o) === key);

/**
 * A target as the run to repeat names it, or the newest run that does. What a later run found shared stays so. Whether it is
 * restricted comes from the runs that say so, delivered or not (`runs`, oldest first), where one that says yes settles it, or
 * from `unrestricted`: the environments that the caller states are not. That cannot take back what a run recorded.
 */
export function targetsOf(delivered, prior, runs = delivered, unrestricted = []) {
  const said = (environment) => {
    const all = runs.flatMap((r) => r.run.targets.filter((t) => t.environment === environment && typeof t.restricted === 'boolean').map((t) => ({ run: r.name, restricted: t.restricted })));
    return all.find((x) => x.restricted) ?? all[0];
  };
  for (const e of unrestricted) {
    if (!delivered.some((r) => r.run.targets.some((t) => t.environment === e))) throw new Error(`--unrestricted ${e}: no delivered run of the feature names that target`);
    if (said(e)?.restricted) throw new Error(`--unrestricted ${e}: run ${said(e).run} records it as restricted. A write there needs the user's direction and a run of its own, not a repeat`);
  }
  return (environment) => {
    const named = [...delivered].reverse().flatMap((r) => r.run.targets.filter((t) => t.environment === environment).map((t) => ({ r, t })));
    const own = named.find((x) => x.r === prior) ?? named[0];
    if (!own) return null;
    const restricted = said(environment)?.restricted ?? (unrestricted.includes(environment) ? false : undefined);
    const newer = named.filter((x) => delivered.indexOf(x.r) >= delivered.indexOf(own.r));
    return { ...own.t, shared: newer.some((x) => x.t.shared === true || (x.t.build?.stores ?? []).some((s) => s.shared)), ...(restricted !== undefined && { restricted }) };
  };
}

/**
 * Decide each state-changing operation of a repeat. calls: the calls of its write cases; unsettledIn: the runs whose attempts
 * with no known outcome forbid another; stated: the rows given with
 * --effects, by call; companions: a script of the repeat writes, whatever the cases do. An operation goes out again when nothing it touches is shared, or when a delivered run fixed a scope for
 * it that still stands and that it still matches. The operations beside it in that scope, such as the deletion that cleans up,
 * come along. Returns { rows (for effects.json), groups (the scope versions to fix), guards, held: Map of call to reason,
 * dropped: [reason] for an operation that no case calls, environments, unstated: the shared targets that only lack the word on
 * whether they are restricted }.
 */
export function carryWrites({ delivered, prior, unsettledIn, calls, stated, targetOf, companions = false }) {
  const held = new Map(), dropped = [], silent = new Set(), rows = new Map(), groups = new Map(), wanted = new Map(calls.map((c) => [callKey(c), true])), seen = new Set();
  const beside = (r) => { for (const v of readScopes(r.dir, readLedger(r.dir).records)) for (const o of v.scope?.operations ?? []) if (!wanted.has(callKey(o))) wanted.set(callKey(o), false); };
  for (const [k, row] of stated) if (changesState(row) && !wanted.has(k)) wanted.set(k, false);
  if (calls.length || stated.size || companions) beside(prior);
  const open = unsettledIn.flatMap((r) => ledgerState(readLedger(r.dir).records).attempts.filter(unsettled).map((a) => ({ run: r.name, id: a.callId, key: callKey({ target: a.target, entry: a.entry, operation: a.name }) })));
  let guards = null;

  function decide(key) {
    const [target, entry, operation] = JSON.parse(key), call = { target, entry, operation };
    const newest = stated.get(key) ?? delivered.map((r) => rowIn(r.dir, key)).findLast(Boolean);
    if (!newest) return 'no run traced it, so this is a first write';
    if (!changesState(newest)) { rows.set(key, newest); return null; }
    const covered = (r) => coveringScope(r.dir, call);
    const from = covered(prior) ? prior : delivered.findLast(covered) ?? (rowIn(prior.dir, key) ? prior : delivered.findLast((r) => rowIn(r.dir, key)));
    if (from) beside(from);
    const then = from && rowIn(from.dir, key), source = from && covered(from);
    // The newest facts count. The limits go with the selection that is repeated: a later run of a part needed fewer.
    const row = stated.get(key) ?? { ...newest, limits: JSON.stringify(then?.records) === JSON.stringify(newest.records) ? then.limits : newest.limits };
    const t = targetOf(target);
    if (!t) return `no run file names its target ${target}`;
    rows.set(key, row);
    if (t.restricted === true) return `${target} is restricted: a write there needs the user's direction for this run`;
    const lost = open.filter((a) => a.key === key);
    if (lost.length) return `it is not known whether ${lost.map((a) => `${a.id} of ${a.run}`).join(', ')} took effect: read the actual state first`;
    const run = { targets: [t] }, guard = source?.guards ?? null;
    if (guard && !fs.existsSync(guard)) return `its guards ${guard} are gone`;
    if (guard && guards && guard !== guards) return `it was sent with the guards ${guard}, and this repeat loads ${guards}`;
    if (!snapshot(row, run).shared) { guards ??= guard; add('local', null, key); return null; }
    if (!source) return 'no delivered run fixed a scope for it, so this is a first write';
    const why = repeatProblem(source, row, run, guard ?? undefined);
    if (why === unstated(target)) silent.add(target);
    if (why) return why;
    guards ??= guard;
    add(source.file, source, key);
    return null;
  }
  function add(name, source, key) {
    if (!groups.has(name)) groups.set(name, { source, keys: [] });
    groups.get(name).keys.push(key);
  }

  for (let todo; (todo = [...wanted.keys()].filter((k) => !seen.has(k))).length;) for (const key of todo) {
    seen.add(key);
    const why = decide(key);
    if (!why) continue;
    if (wanted.get(key)) held.set(key, why); else { const [target, entry, operation] = JSON.parse(key); dropped.push(`${operation} via ${entry} on ${target}: ${why}`); }
  }
  const sent = [...groups.values()].flatMap((g) => g.keys);
  return { rows, held, dropped, groups: [...groups.values()], guards, unstated: [...silent], environments: [...new Set(sent.map((k) => JSON.parse(k)[0]))] };
}

// ---------- the project's scripts ----------

export const SCRIPTS_FILE = 'repeat.json';
const SCRIPTS_FORMAT = 'repeat-scripts/1';

/** The scripts that belong to each repeat of a feature, from scenarios/{feature}/repeat.json; [] when there is none. */
export function repeatScripts(workspace, feature) {
  const file = path.join(workspace, 'scenarios', feature, SCRIPTS_FILE);
  if (!fs.existsSync(file)) return [];
  let x;
  try { x = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file} is not JSON: ${e.message}`); }
  const bad = [], names = new Set();
  if (x?.format !== SCRIPTS_FORMAT || !Array.isArray(x.scripts)) throw new Error(`${file}: write { "format": "${SCRIPTS_FORMAT}", "scripts": [...] }`);
  x.scripts.forEach((s, i) => {
    const at = `script ${isText(s?.name) ? s.name : `#${i + 1}`}`;
    if (!/^[A-Za-z0-9][\w.-]*$/.test(s?.name ?? '') || names.has(s.name)) bad.push(`${at}: name is unique and holds letters, digits, ".", "_" and "-"`);
    names.add(s?.name);
    if (!['read', 'write'].includes(s?.kind)) bad.push(`${at}: kind is read or write`);
    if (!Array.isArray(s?.command) || !s.command.length || !s.command.every(isText)) bad.push(`${at}: command lists the program and its arguments`);
    if (s?.target !== undefined && !isText(s.target)) bad.push(`${at}: target is an environment of the run`);
    if (s?.cleanup !== undefined && (typeof s.cleanup !== 'boolean' || (s.cleanup && s.kind !== 'write'))) bad.push(`${at}: cleanup is true or false, and a cleanup is a write`);
    if (s?.timeoutMs !== undefined && !(s.timeoutMs > 0)) bad.push(`${at}: timeoutMs is a time in milliseconds`);
  });
  if (bad.length) throw new Error(`${file}: ${bad.join('; ')}`);
  return x.scripts.map((s) => ({ ...s, dir: path.dirname(file) }));
}

/** The files that a script's command names, for telling its results from others. */
export const filesOf = (s) => s.command.map((c) => path.resolve(s.dir, c)).filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());

/** Run one script against a run directory and say how it ended, as lines. */
export function runScript(s, { dir, runId, target }) {
  const values = { run: dir, runId, out: path.join(dir, s.name), target };
  const [exe, ...args] = s.command.map((c) => c.replace(/\{(run|runId|out|target)\}/g, (_, k) => values[k]));
  const r = runSync(exe, args, { cwd: s.dir, timeout: s.timeoutMs ?? 600000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const said = r.error ? r.error.message : `exit ${r.status ?? r.signal}`;
  const tail = r.status === 0 ? [] : `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split(/\r?\n/).filter(Boolean).slice(-6).map((l) => `    ${l}`);
  return [`- script ${s.name}${s.cleanup ? ' (cleanup)' : ''}: ${said}`, ...tail];
}
