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

const sha256Text = (text) => crypto.createHash('sha256').update(text).digest('hex');

export function inventoryPin(file) {
  const bytes = fs.readFileSync(file), sha256 = sha256Text(bytes), inventory = JSON.parse(bytes), itemHashes = itemHashesOf(inventory);
  return { sha256, ...(itemHashes && { itemHashes, withoutLinks: hashOf(bareOf(inventory)) }) };
}

/** An inventory whose scenarios name no checks: without the lists, or with `empty` ones where a list stood. */
const bareOf = (inventory, empty = false) => ({ ...inventory, items: inventory.items.map(({ requiredChecks, ...item }) => (empty && requiredChecks ? { ...item, requiredChecks: [] } : item)) });

function itemHashesOf({ items = [], basis = [] }) {
  if (!items.some((i) => i.kind === 'scenario')) return null;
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
  return Object.fromEntries(hashes);
}

/** The text of an inventory without its `requiredChecks` members, each with the comma that joined it, or with `empty` lists; every other character stays. */
function textWithoutLinks(text, empty) {
  const tokens = [...text.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}:,]/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, t: m[0] }));
  let out = '', from = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].t !== '"requiredChecks"' || tokens[i + 1]?.t !== ':' || tokens[i + 2]?.t !== '[') continue;
    let last = i + 2;
    for (let depth = 0; last < tokens.length; last++) {
      if ('[{'.includes(tokens[last].t)) depth++;
      else if (']}'.includes(tokens[last].t) && --depth === 0) break;
    }
    if (empty) { out += text.slice(from, tokens[i + 2].at) + '[]'; from = tokens[last].end; i = last; continue; }
    const first = tokens[i - 1]?.t === ',', next = tokens[last + 1];
    out += text.slice(from, first ? tokens[i - 1].at : tokens[i].at);
    from = tokens[last].end;
    if (!first && next?.t === ',') from = next.end + /^\s*/.exec(text.slice(next.end))[0].length;
    i = last;
  }
  return out + text.slice(from);
}

/**
 * The pin of an inventory as it stands now, to hold earlier evidence against. When scenarios name their checks, `linkless`
 * is the same inventory without these links: its item hashes, and the hash of the file as it was before the first link came
 * in, for a receipt that holds no other. A hash that agrees proves that nothing else changed. The file before can have had the
 * layout of this one, or one that a serializer writes, and an empty list of checks where a list stands now.
 */
export function scopePinOf(file) {
  const pin = inventoryPin(file), text = fs.readFileSync(file, 'utf8'), inventory = JSON.parse(text);
  if (!pin.itemHashes || !inventory.items.some((i) => i.requiredChecks?.length)) return pin;
  const bare = [false, true].map((empty) => bareOf(inventory, empty));
  const layouts = bare.flatMap((b) => [0, 1, 2, 4, '\t'].flatMap((indent) => ['', '\n'].map((end) => JSON.stringify(b, null, indent) + end)));
  const texts = [textWithoutLinks(text, false), textWithoutLinks(text, true), ...layouts].flatMap((t) => { const lf = t.replace(/\r\n/g, '\n'); return [t, lf, lf.replace(/\n/g, '\r\n')]; });
  return { ...pin, linkless: { files: new Set(texts.map(sha256Text)), itemHashes: bare.map(itemHashesOf) } };
}

/** Whether an earlier inventory file is the current one before its scenarios named their checks, and nothing else differs. */
export function onlyLinksAdded(pin, previous) {
  if (!previous?.sha256 || !pin?.linkless || previous.sha256 === pin.sha256) return false;
  if (pin.linkless.files.has(previous.sha256)) return true;
  // A receipt that hashes the inventory without its links also shows which links it had: each is still there, unchanged.
  return !!previous.withoutLinks && previous.withoutLinks === pin.withoutLinks && Object.keys(pin.itemHashes).every((id) => relation(pin, previous, id));
}

/** An item by its hash: 'same', 'linked' when only its first checks were named since, or null. */
function relation(pin, previous, id) {
  const then = previous.itemHashes?.[id]?.hash;
  return !then ? null : then === pin.itemHashes?.[id]?.hash ? 'same' : pin.linkless?.itemHashes.some((h) => h[id]?.hash === then) ? 'linked' : null;
}

/**
 * How an item of an earlier inventory relates to the current one: 'same', 'linked' when it only had not named its checks
 * yet, or null when it differs. `covers` are the items named by the case that gave the evidence.
 */
export function itemMatch(pin, previous, id, covers = []) {
  if (!pin || !previous?.sha256) return null;
  if (previous.sha256 === pin.sha256) return 'same';
  if (pin.linkless?.files.has(previous.sha256)) return pin.linkless.itemHashes.some((h) => h[id]?.hash === pin.itemHashes[id]?.hash) ? 'same' : 'linked';
  // Include links inferred from a case, but never borrow a removed scene's calls.
  if (!onlyLinksAdded(pin, previous) && !covers.every((key) => key === id || relation(pin, previous, key) === 'same' ||
    (previous.itemHashes?.[key]?.kind === 'scenario' && pin.itemHashes?.[key]?.kind === 'scenario'))) return null;
  return relation(pin, previous, id);
}

export const matchesItem = (...args) => itemMatch(...args) !== null;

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
