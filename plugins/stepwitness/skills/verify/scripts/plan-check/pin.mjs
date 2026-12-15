// Plan receipts (plan-receipt/1): which version of a plan was resolved and checked, pinned by content hash,
// so that a later reader can tell whether the plan in front of it is the one that was checked.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File, toolIdentity } from '../results/receipt.mjs';
import { lintPlan, parsePlan, resolvePlan } from './core.mjs';

export const PLAN_RECEIPT = 'plan-receipt/1';
const HOLDS = ['NEEDS-DECISION', 'BLOCKED'];
const SHA_RE = /^[0-9a-f]{64}$/;
const posix = (p) => p.split(path.sep).join('/');
const rel = (fromFile, file) => posix(path.relative(path.dirname(path.resolve(fromFile)), path.resolve(file)));
const at = (fromFile, p) => path.resolve(path.dirname(path.resolve(fromFile)), p);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The IDs of a list plan: each must stand in the plan as a whole token; a hold token on the same line holds it. */
function listIds(text, ids) {
  const lines = text.split(/\r?\n/);
  return ids.map((id) => {
    const token = new RegExp(`(^|[^A-Za-z0-9._-])${esc(id)}($|[^A-Za-z0-9_-])`);
    const hits = lines.filter((l) => token.test(l));
    if (!hits.length) throw new Error(`ID ${id} does not stand in the plan`);
    return { id, held: HOLDS.filter((h) => hits.some((l) => l.includes(h))) };
  });
}

/**
 * Pin a plan. options: { plan, out, resolved?, ids?, base?, check? }.
 *   A plan with a scenario tree: `resolved` is where its resolve output is written; lint errors stop the pin.
 *   A list plan: `ids` lists its IDs. A plan with scenario blocks and no format declaration is neither.
 *   base: the receipt of the plan this one changes; its version is pinned, and its IDs stay in force unless restated.
 *   check: { checked (the hash of the version the checker read), record (its findings file), independent, by }.
 *     The checked version must be the one pinned before at `out`, or the current one.
 * Returns the receipt, also written to `out`.
 */
export function pinPlan({ plan: planFile, out, resolved: resolvedFile, ids, base: baseFile, check }) {
  if (!planFile || !out) throw new Error('pin needs the plan and --out');
  const text = fs.readFileSync(planFile, 'utf8');
  const plan = parsePlan(text);
  const sha256 = sha256File(planFile);
  const receipt = { format: PLAN_RECEIPT, tool: toolIdentity('plan-check pin', fileURLToPath(import.meta.url)), pinnedAt: new Date().toISOString(), plan: { path: rel(out, planFile), sha256 } };
  if (plan.handoff) {
    if (ids) throw new Error('--ids is for a list plan; this plan declares a scenario tree, and its IDs come from the tree');
    if (!resolvedFile) throw new Error('a plan with a scenario tree needs --resolved FILE: where its resolve output goes');
    const errors = lintPlan(plan).filter((f) => f.level === 'error');
    if (errors.length) throw new Error(`lint has ${errors.length} error(s); repair them before the pin`);
    const resolved = resolvePlan(plan, { planPath: rel(resolvedFile, planFile), planText: text });
    fs.writeFileSync(resolvedFile, JSON.stringify(resolved, null, 1) + '\n');
    Object.assign(receipt, { kind: 'tree', resolved: { path: rel(out, resolvedFile), sha256: sha256File(resolvedFile) }, ids: resolved.ids.map((r) => ({ id: r.id, held: [...new Set(r.status.map((s) => s.token))] })) });
  } else {
    if (plan.nodes.length) throw new Error(`the plan has scenario blocks (${plan.nodes.slice(0, 3).map((n) => n.id).join(', ')}) and no execution-anchors/v1 declaration; restore the declaration, a list plan has no scenario blocks`);
    if (resolvedFile) throw new Error('--resolved is for a plan with a scenario tree');
    if (!ids?.length && !baseFile) throw new Error('a list plan needs --ids: the IDs it holds');
    Object.assign(receipt, { kind: 'list', ids: listIds(text, ids ?? []) });
  }
  if (baseFile) {
    const b = checkPlanReceipt(baseFile);
    if (b.problems.length) throw new Error(`the base receipt cannot be used: ${b.problems.map((p) => p.detail).join('; ')}`);
    receipt.base = { path: rel(out, baseFile), sha256: sha256File(baseFile), plan: { sha256: b.receipt.plan.sha256 } };
  }
  if (check) {
    if (!SHA_RE.test(check.checked ?? '')) throw new Error('--checked is the SHA-256 of the plan version the checker read');
    if (!check.record || !fs.existsSync(check.record)) throw new Error('--check-record is the file that holds what the check found');
    if (typeof check.independent !== 'boolean') throw new Error('say --independent or --self-check');
    let before = null;
    try { before = readJson(out).plan?.sha256 ?? null; } catch { /* no earlier pin */ }
    if (check.checked !== sha256 && check.checked !== before) throw new Error(`the checked version ${check.checked.slice(0, 12)} is neither the plan as it is now (${sha256.slice(0, 12)}) nor the version pinned before (${before ? before.slice(0, 12) : 'none'}); pin the plan before the check`);
    receipt.check = { checked: check.checked, record: { path: rel(out, check.record), sha256: sha256File(check.record) }, independent: check.independent, ...(check.by && { by: check.by }) };
  } else receipt.check = null;
  fs.writeFileSync(out, JSON.stringify(receipt, null, 1) + '\n');
  return receipt;
}

/**
 * Check a plan receipt against the disk. Returns { receipt, problems: [{ code, detail }], ids, chain }:
 * `ids` are the IDs in force ([{ id, held, from }]: the plan's own, then those of its base that it does not restate),
 * `chain` the plan files from this one down to its first base.
 * Codes: receipt-unreadable, receipt-format, plan-missing, plan-changed, resolved-missing, resolved-changed,
 * base-missing, base-changed, record-missing, record-changed, and each code of the base with the prefix `base:`.
 */
export function checkPlanReceipt(file, seen = new Set()) {
  const problems = [], bad = (code, detail) => problems.push({ code, detail });
  let r;
  try { r = readJson(file); } catch (e) { return { receipt: null, problems: [{ code: 'receipt-unreadable', detail: `${path.basename(file)} cannot be read: ${e.code ?? e.message}` }], ids: [], chain: [] }; }
  if (r?.format !== PLAN_RECEIPT || !r.plan?.path || !Array.isArray(r.ids)) return { receipt: null, problems: [{ code: 'receipt-format', detail: `${path.basename(file)} is not a ${PLAN_RECEIPT} receipt` }], ids: [], chain: [] };
  const pinned = (what, p, code) => {
    const f = at(file, p.path);
    if (!fs.existsSync(f)) bad(`${code}-missing`, `${what} ${p.path} is gone`);
    else if (sha256File(f) !== p.sha256) bad(`${code}-changed`, `${what} ${p.path} changed since the pin: pinned ${p.sha256.slice(0, 12)}, now ${sha256File(f).slice(0, 12)}`);
  };
  pinned('the plan', r.plan, 'plan');
  if (r.resolved) pinned('the resolve output', r.resolved, 'resolved');
  if (r.check?.record) pinned('the check record', r.check.record, 'record');
  let ids = r.ids.map((i) => ({ ...i, from: r.plan.path })), chain = [r.plan.path];
  if (r.base) {
    const baseFile = at(file, r.base.path), key = fs.existsSync(baseFile) ? fs.realpathSync(baseFile) : baseFile;
    if (seen.has(key)) bad('base-changed', 'the base receipts refer to each other');
    else if (!fs.existsSync(baseFile)) bad('base-missing', `the base receipt ${r.base.path} is gone`);
    else {
      if (sha256File(baseFile) !== r.base.sha256) bad('base-changed', `the base receipt ${r.base.path} changed since the pin`);
      const b = checkPlanReceipt(baseFile, new Set([...seen, fs.realpathSync(file)]));
      for (const p of b.problems) bad(`base:${p.code}`, `base: ${p.detail}`);
      const own = new Set(ids.map((i) => i.id));
      ids = [...ids, ...b.ids.filter((i) => !own.has(i.id))];
      chain = [...chain, ...b.chain.map((p) => rel(file, at(baseFile, p)))];
    }
  }
  return { receipt: r, problems, ids, chain };
}
