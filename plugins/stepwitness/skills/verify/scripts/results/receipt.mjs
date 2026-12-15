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

/** Pin a file by content: its path from `baseDir` with forward slashes, and its SHA-256. `extra` keys (role, id) come first. */
export function pinFile(file, baseDir, extra = {}) {
  return { ...extra, path: path.relative(baseDir, path.resolve(file)).split(path.sep).join('/'), sha256: sha256File(file) };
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
