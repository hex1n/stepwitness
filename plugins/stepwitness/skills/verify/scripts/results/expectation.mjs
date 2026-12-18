// What each check of an interface run expected, as its evidence shows it, and how it compares with an earlier delivered run.
// The expectation of a check is its source and basis, the value it was judged against (a stated value, the baseline of an
// observed check, or the reference call of a comparison), and the rules it was judged by. A delivered run pins its
// evidence, so its expectations are on record as they were when the report went out; no separate list is kept.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { observationOfCall, resultOf } from '../interface-check/core.mjs';

/** JSON with object keys sorted, so two equal values give the same text whatever their key order. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
const sortedUnique = (xs) => [...new Set((xs ?? []).map(String))].sort();

/** The comparison rules in one form: the order of the entries of a rule list does not change what the rules judge. */
export function normalRules(compare = {}) {
  const out = {};
  for (const k of ['paths', 'ignore', 'unordered']) if (compare[k]?.length) out[k] = sortedUnique(compare[k]);
  if (compare.keys && Object.keys(compare.keys).length) out.keys = Object.fromEntries(Object.keys(compare.keys).sort().map((p) => [p, sortedUnique(compare.keys[p])]));
  if (compare.commonKeysOnly) out.commonKeysOnly = true;
  return out;
}

/**
 * The expectation an evidence check was judged against, or null when the check had none (an observed check with no
 * baseline yet, a hand-made or an earlier evidence file). `calls` are the evidence calls of its scenario.
 * Returns { kind, source, from?, basis, value?, reference?, rules, expectedErrors? }; `from` says where a stated value came from.
 */
export function expectationOf(check, calls = []) {
  const rules = normalRules(check.compare);
  if (check.kind === 'value' || check.kind === 'observed') {
    if (!('expected' in check)) return null;
    return { kind: check.kind, source: check.source ?? null, from: check.from, basis: check.basis ?? null, value: check.expected, rules };
  }
  if (check.kind === 'reference') {
    const [t, r] = [calls[check.calls?.[0]], calls[check.calls?.[1]]];
    if (!r) return null;
    // The reference call names the expectation; its input counts only where it is not the target's own input.
    const reference = { adapter: r.adapter, operation: r.operation, ...(canonical(r.input) !== canonical(t?.input) && { input: r.input }) };
    return { kind: 'reference', source: check.source ?? 'derived', basis: check.basis ?? null, reference, rules, expectedErrors: sortedUnique(check.expectedErrors) };
  }
  return null;
}

/** The fingerprint of an expectation: the sha256 of its canonical JSON. */
export const fingerprint = (x) => crypto.createHash('sha256').update(canonical(x)).digest('hex');

/** The parts in which two expectations differ, in words: value, reference, rules, expected errors, source, basis, kind. */
export function changedParts(a, b) {
  const parts = [['kind', 'kind'], ['value', 'value'], ['reference', 'reference'], ['rules', 'rules'], ['expectedErrors', 'expected errors'], ['source', 'source'], ['from', 'from'], ['basis', 'basis']];
  return parts.filter(([k]) => canonical(a?.[k]) !== canonical(b?.[k])).map(([, w]) => w);
}

/** What the check observed, as a result ({ outcome, data } or { outcome, code, message }), or null. */
function observedOf(check, calls) {
  const obs = check.calls?.length ? (calls[check.calls[0]] ? observationOfCall(calls[check.calls[0]]) : null) : check.actual ?? null;
  return obs?.usable ? JSON.parse(canonical(resultOf(obs))) : null;
}

/**
 * The checks of the interface records of a run, each with its expectation as the evidence shows it.
 * records: the counted records ({ id, file, evidence, status, layer }) with `file` relative to `dir`.
 * Returns Map `${id}\u0000${check}` -> { id, check, status, scenarioStatus, expectation, fingerprint, observed }.
 * A record whose evidence cannot be read gives nothing: the evidence topic reports it.
 */
export function expectationsOfRun(dir, records) {
  const out = new Map();
  for (const s of records) {
    if (s.coverageOnly || s.layer !== 'interface' || !s.evidence) continue;
    let ev;
    try { ev = JSON.parse(fs.readFileSync(path.resolve(dir, path.dirname(s.file), s.evidence), 'utf8')); } catch { continue; }
    if (ev?.id !== s.id) continue;
    const calls = ev.calls ?? [];
    for (const c of ev.checks ?? []) {
      const expectation = expectationOf(c, calls);
      out.set(`${s.id}\u0000${c.name}`, { id: s.id, check: c.name, status: c.status, scenarioStatus: s.status, expectation, fingerprint: expectation && fingerprint(expectation), observed: observedOf(c, calls) });
    }
  }
  return out;
}

const brief = (v) => { const t = canonical(v); return t.length > 80 ? `${t.slice(0, 77)}...` : t; };

/**
 * Compare the expectations of this run with those of an earlier delivered run. `changes` are run.json's
 * expectationChanges ([{ id, check, reason, approvedBy? }]). Returns { explained, unexplained, copied, stale }:
 * - a check whose expectation changed, or that is gone from a scenario this run judged (passed or failed), is
 *   explained by an entry with a reason, or unexplained;
 * - copied: a changed expectation whose value is what the target returned in the earlier run, where that check
 *   failed: the expectation moved to the result it once contradicted. An entry with approvedBy settles it;
 * - stale: entries that name no change.
 * A check new in this run, or one with no expectation on either side, has no earlier version to compare.
 */
export function compareExpectations(now, then, changes = []) {
  const said = new Map(changes.map((x) => [`${x.id}\u0000${x.check}`, x]));
  const used = new Set(), explained = [], unexplained = [], copied = [];
  const judgedNow = new Set([...now.values()].filter((x) => x.scenarioStatus === 'passed' || x.scenarioStatus === 'failed').map((x) => x.id));
  for (const [key, old] of then) {
    if (!old.expectation) continue;
    const cur = now.get(key);
    let what;
    if (cur?.expectation) {
      if (cur.fingerprint === old.fingerprint) continue;
      what = changedParts(old.expectation, cur.expectation);
    } else if (!cur && judgedNow.has(old.id)) what = ['removed'];
    else continue;
    const entry = said.get(key);
    if (entry) used.add(key);
    const item = { id: old.id, check: old.check, what, from: old.expectation, to: cur?.expectation ?? null, ...(entry && { reason: entry.reason, ...(entry.approvedBy && { approvedBy: entry.approvedBy }) }) };
    if (entry) explained.push(item); else unexplained.push(item);
    const value = cur?.expectation?.value;
    if (value !== undefined && old.status === 'failed' && old.observed && canonical(value) === canonical(old.observed) && !entry?.approvedBy) copied.push(item);
  }
  const stale = changes.filter((x) => !used.has(`${x.id}\u0000${x.check}`));
  return { explained, unexplained, copied, stale };
}

/** One line per change, for the delivery: the check, what changed, and the earlier and the current value. */
export function changeLine(x) {
  // Show the part that changed first: the value, the reference call, the rules, the expected errors, the source or the basis.
  const part = { value: 'value', reference: 'reference', rules: 'rules', 'expected errors': 'expectedErrors', source: 'source', from: 'from', basis: 'basis', kind: 'kind' }[x.what[0]] ?? 'value';
  const pick = (e) => (e ? e[part] ?? null : null);
  return `${x.id} / ${x.check}: ${x.what.join(', ')}${x.what.includes('removed') ? '' : `; was ${brief(pick(x.from))}, now ${brief(pick(x.to))}`}${x.reason ? ` -- ${x.reason}` : ''}${x.approvedBy ? ` (approved by ${x.approvedBy})` : ''}`;
}
