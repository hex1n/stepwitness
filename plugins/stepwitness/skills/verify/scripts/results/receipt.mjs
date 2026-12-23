// Evidence receipts (evidence-receipt/1): which run a results file belongs to, and the files it read and wrote, pinned by content hash.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RECEIPT_FORMAT = 'evidence-receipt/1';

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

/** A run ID is given by the caller, never guessed from a directory name: segments of letters, digits, `.`, `_`, `-`, joined by `/`. */
export function checkRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    throw new Error(`run id ${JSON.stringify(runId)}: use segments of letters, digits, ".", "_" and "-", each starting with a letter or digit, joined by "/"`);
  }
  return runId;
}

export const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Keep the file digest for integrity. Item digests only decide whether earlier
// evidence still describes the current condition and its referenced inputs.
const ordered = (value) => JSON.stringify(value, (_, v) => !v || typeof v !== 'object' || Array.isArray(v) ? v
  : Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])));
const hashOf = (v) => crypto.createHash('sha256').update(ordered(v)).digest('hex');

export function inventoryPin(file) {
  const bytes = fs.readFileSync(file);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const { items = [], basis = [] } = JSON.parse(bytes);
  if (!items.some((i) => i.kind === 'scenario')) return { sha256 };
  const sources = new Map(basis.map((b) => [b.id, b]));
  const clauses = new Map(basis.flatMap((b) => (b.clauses ?? []).map((c) => [c.id, [b.id, b.source, c]])));
  const hashes = new Map();
  // Operations have no outgoing links. A control can trigger operations and
  // a scenario can require both, regardless of the order in the inventory.
  for (const kind of ['operation', 'control', 'scenario']) {
    for (const item of items) {
      if (item.kind !== kind) continue;
      const { first, name, ...contract } = item;
      if (kind === 'scenario' || (kind === 'operation' && !item.call)) contract.name = name;
      for (const k of ['controls', 'operations', 'triggers', 'clauses', 'outcomes', 'requiredChecks', 'call']) {
        if (Array.isArray(item[k])) contract[k] = item[k].map(ordered).sort();
      }
      const links = [...(item.controls ?? []), ...(item.operations ?? []), ...(item.triggers ?? [])];
      const basis = sources.get(item.basis);
      const cited = item.clauses?.map((id) => clauses.get(id)) ?? (kind === 'scenario' ? basis?.clauses : []);
      hashes.set(item.id, { kind, hash: hashOf([contract, basis?.source,
        (cited ?? []).map(ordered).sort(), links.sort().map((id) => hashes.get(id))]) });
    }
  }
  return { sha256, itemHashes: Object.fromEntries(hashes) };
}

export function matchesItem(pin, previous, id, covers = []) {
  if (!pin || !previous?.sha256) return false;
  if (previous.sha256 === pin.sha256) return true;
  const same = (key) => {
    const a = previous.itemHashes?.[key], b = pin.itemHashes?.[key];
    return !!a?.hash && a.hash === b?.hash;
  };
  // Include links inferred from a case, but never borrow a removed scene's calls.
  return same(id) && covers.every((key) => same(key) ||
    (previous.itemHashes?.[key]?.kind === 'scenario' && pin.itemHashes?.[key]?.kind === 'scenario'));
}

/** Pin a file by content: its path from `baseDir` with forward slashes, and its SHA-256. `extra` keys (role, id) come first. */
export function pinFile(file, baseDir, extra = {}) {
  const cases = extra.role === 'cases' ? caseHashes(file) : null;
  const digest = extra.role === 'inventory' ? inventoryPin(file) : { sha256: sha256File(file) };
  return { ...extra, ...(cases && { cases }), path: path.relative(baseDir, path.resolve(file)).split(path.sep).join('/'), ...digest };
}

/** One case changing leaves the others comparable, even when their shared file has changed. */
export function caseHashes(file) {
  let table;
  try { table = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!Array.isArray(table?.cases)) return null;
  return Object.fromEntries(table.cases.filter((c) => c?.id).map(({ title, remarks, ...contract }) =>
    [contract.id, crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex')]));
}

/** How a run directory was delivered: 'final' by `results close --final`, 'earlier' by the earlier experimental close (close/contract-status.json), or null. */
export function deliveredBy(dir) {
  const mode = (file) => { try { return JSON.parse(fs.readFileSync(path.join(dir, ...file), 'utf8')).mode; } catch { return null; } };
  if (mode(['delivery', 'summary.json']) === 'final') return 'final';
  if (mode(['close', 'contract-status.json']) === 'final') return 'earlier';
  return null;
}

/** The delivered run directory that holds `target`, or null: the nearest directory at or above it that a final close sealed. */
export function sealedRun(target) {
  for (let dir = path.resolve(target); ; dir = path.dirname(dir)) {
    if (deliveredBy(dir)) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/** A delivered run is sealed: no tool writes into it again. */
export function assertNotSealed(target) {
  const dir = sealedRun(target);
  if (dir) throw new Error(`${dir} is a delivered run and is sealed; continue the work in a new run directory`);
}

/** Serialize short synchronous changes against the same local run, including final close.
 * Keep the lock outside the pinned tree. Never steal one on a timeout: its owner may still be running.
 */
export function withRunLock(dir, change) {
  const file = fs.realpathSync(dir) + '.stepwitness-lock';
  let fd;
  const until = Date.now() + 5000;
  while (fd === undefined) {
    try { fd = fs.openSync(file, 'wx'); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner;
      try { owner = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      if (owner === String(process.pid) || Date.now() >= until) throw new Error(`run is busy: ${file}; check the owner before recovering an interrupted run`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    fs.writeFileSync(fd, String(process.pid));
    return change();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(file);
  }
}

/** Whether the process of a marker still runs. A number that was given to another process reads as running. */
export const running = (pid) => { if (!(Number.isInteger(pid) && pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * What the markers of a client's UI session in a run say: null when there is none, else { live, detail }. When the owner is
 * gone the detail names the files. Nothing removes them by itself: a write that the session sent may have no known outcome.
 */
export function uiSession(runDir, client) {
  const files = ['active.json', 'open.json'].map((f) => path.join(runDir, 'ui', client, f)).filter((f) => fs.existsSync(f));
  if (!files.length) return null;
  const pids = files.map((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).pid; } catch { return null; } });
  const live = pids.find(running), names = files.map((f) => f.split(path.sep).join('/')).join(' and '), pid = pids.find(Number.isInteger);
  if (live !== undefined) return { live: true, detail: `a session of ${client} is open in this run (process ${live}); close it first` };
  const ledger = path.join(runDir, 'ledger.jsonl');
  return { live: false, detail: `the session of ${client} (${pid === undefined ? 'its marker names no process' : `process ${pid}`}) ended without closing and left ${names}. `
    + `${fs.existsSync(ledger) ? `First reconcile ${ledger.split(path.sep).join('/')}: a write that it sent may have no known outcome, so read the actual state back and record it` : 'The run holds no write ledger, so no write of the session passed the gate'}. Then remove ${names}` };
}

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The tool that wrote a receipt: its name, the plugin version (null in a copy outside a plugin) and the hash of its core source file. */
export function toolIdentity(name, sourceFile) {
  let version = null;
  for (const dir of ['.claude-plugin', '.codex-plugin']) {
    try { version = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, dir, 'plugin.json'), 'utf8')).version ?? null; } catch { continue; }
    if (version) break;
  }
  return { name, version, sha256: sha256File(sourceFile) };
}

/**
 * Build a receipt. inputs: [{ role, path, sha256 }] the files the run read; evidence: [{ id, path, sha256 }] the
 * evidence file of each record. Paths are relative to the results file that will carry the receipt.
 */
export function buildReceipt({ tool, runId, target = null, inputs = [], evidence = [] }) {
  return { format: RECEIPT_FORMAT, tool, runId: checkRunId(runId), target, inputs, evidence };
}

/**
 * Check a results object's receipt against the disk and, when given, the run it is claimed for.
 * Returns problems [{ code, id?, path?, detail }]; an empty list means every pinned file is present and unchanged.
 * Codes: no-receipt, receipt-format, run-id-mismatch, input-missing, input-changed, evidence-missing,
 * evidence-changed, evidence-unpinned (a judged record the receipt pins no evidence for).
 */
export function checkReceipt(results, resultsFile, { runId } = {}) {
  const r = results.receipt;
  if (!r) return [{ code: 'no-receipt', detail: 'the results file carries no receipt, so nothing ties it to a tool run' }];
  if (r.format !== RECEIPT_FORMAT) return [{ code: 'receipt-format', detail: `receipt format is ${JSON.stringify(r.format)}, expected ${RECEIPT_FORMAT}` }];
  const problems = [];
  if (runId !== undefined && r.runId !== runId) problems.push({ code: 'run-id-mismatch', detail: `the receipt is of run ${JSON.stringify(r.runId)}, not ${JSON.stringify(runId)}` });
  const dir = path.dirname(path.resolve(resultsFile));
  for (const [what, list] of [['input', r.inputs ?? []], ['evidence', r.evidence ?? []]]) {
    for (const p of list) {
      const at = { ...(p.id !== undefined && { id: p.id }), path: p.path };
      const file = path.resolve(dir, p.path);
      if (!fs.existsSync(file)) problems.push({ code: `${what}-missing`, ...at, detail: `${what} file is gone` });
      else if (sha256File(file) !== p.sha256) problems.push({ code: `${what}-changed`, ...at, detail: `${what} file differs from the content the run pinned` });
    }
  }
  const pinned = new Set((r.evidence ?? []).map((e) => e.id));
  for (const s of results.scenarios ?? []) {
    if (!s.coverageOnly && !pinned.has(s.id)) problems.push({ code: 'evidence-unpinned', id: s.id, detail: 'the receipt pins no evidence file for this record' });
  }
  return problems;
}
