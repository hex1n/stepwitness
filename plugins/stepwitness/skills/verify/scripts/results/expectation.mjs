// What each check of an interface run expected, as its evidence shows it, and how it compares with an earlier delivered run.
// The expectation of a check is its source and basis, the value it was judged against (a stated value, the baseline of an
// observed check, or the reference call of a comparison), and the rules it was judged by. A part that the run read itself
// (s.read) is expected by where it was read, whatever stood there that day. A delivered run pins its evidence, so its expectations are on record as they were when the report went out; no separate list is kept.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { observationOfCall, resultOf } from '../interface-check/core.mjs';
import { pathText, readHolds, sourcesOf, valueAt, whollyRead, withoutRead } from '../interface-check/reads.mjs';
import { ledgerState, readLedger } from './boundary.mjs';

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

const judgedCall = (check) => check.calls?.[0] ?? check.builtFrom;
/** The reads of a check that its evidence bears out: the value is what the record of that call holds, and it is not the answer being checked. Any other part of an expected value is a stated one, whatever the check says of it. */
const readsOf = (check, calls) => (check.kind === 'value' ? check.reads ?? [] : []).filter((r) => r.call !== judgedCall(check) && readHolds(check.expected, r, calls));

/** Which reads of a check came through the entry whose answer it checks: 'entry' when one did, 'unknown' when the code built the checked value and names no call, else null. */
export function readsOwnAnswer(check, calls = []) {
  const reads = readsOf(check, calls), judged = calls[judgedCall(check)];
  if (!reads.length) return null;
  return !judged ? 'unknown' : reads.some((r) => sameEntry(calls[r.call], judged)) ? 'entry' : null;
}
const sameEntry = (a, b) => a.adapter === b.adapter && a.target === b.target;

/**
 * The expectation an evidence check was judged against, or null when the check had none (an observed check with no
 * baseline yet, a hand-made or an earlier evidence file). `calls` are the evidence calls of its scenario, `writes` says
 * that it is a write scenario. Returns { kind, source, from?, basis, value?, reads?, reference?, rules, expectedErrors? };
 * `from` says where a stated value came from, `reads` where each part that the run read itself was read. A value that
 * holds nothing but answers of the entry it checks is that code agreeing with itself, unless it stands on an invariant.
 */
export function expectationOf(check, calls = [], writes = false) {
  const rules = normalRules(check.compare);
  if (check.kind === 'value' || check.kind === 'observed') {
    if (!('expected' in check)) return null;
    const reads = readsOf(check, calls), judged = calls[judgedCall(check)];
    const itself = reads.length && judged && check.from !== 'invariant' && reads.every((r) => sameEntry(calls[r.call], judged)) && whollyRead({ data: check.expected?.data }, reads.map((r) => r.at));
    return { kind: check.kind, source: check.source ?? null, from: itself ? 'target-code' : check.from, basis: check.basis ?? null, value: check.expected, ...(reads.length && { reads: sourcesOf(reads, calls, writes) }), rules };
  }
  if (check.kind === 'reference') {
    const [t, r] = [calls[check.calls?.[0]], calls[check.calls?.[1]]];
    if (!r) return null;
    // The reference call names the expectation; its input counts only where it is not the target's own input.
    const { input, reads } = sourcesOf([{ at: [], call: check.calls[1], path: [] }], calls)[0];
    const reference = { adapter: r.adapter, operation: r.operation, ...(canonical(r.input) !== canonical(t?.input) && { input, ...(reads && { reads }) }) };
    return { kind: 'reference', source: check.source ?? 'derived', basis: check.basis ?? null, reference, rules, expectedErrors: sortedUnique(check.expectedErrors) };
  }
  return null;
}

/** The fingerprint of an expectation: the sha256 of its canonical JSON. */
export const fingerprint = (x) => crypto.createHash('sha256').update(canonical(x)).digest('hex');

/** An expectation with `<read>` for each part that the run read itself: what it states. */
const stated = (e) => (e?.reads ? { ...e, value: withoutRead(e.value, e.reads.map((r) => r.at)) } : e);

/** The parts in which two expectations differ, in words: value, reads, reference, rules, expected errors, source, basis, kind. */
export function changedParts(a, b) {
  const parts = [['kind', 'kind'], ['value', 'value'], ['reads', 'reads'], ['reference', 'reference'], ['rules', 'rules'], ['expectedErrors', 'expected errors'], ['source', 'source'], ['from', 'from'], ['basis', 'basis']];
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
 * Returns Map `${id}\u0000${check}` -> { id, check, status, scenarioStatus, expectation, fingerprint, observed, ownAnswer }.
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
      const expectation = expectationOf(c, calls, s.kind === 'write');
      out.set(`${s.id}\u0000${c.name}`, { id: s.id, check: c.name, status: c.status, scenarioStatus: s.status, expectation, fingerprint: expectation && fingerprint(expectation), observed: observedOf(c, calls), ownAnswer: readsOwnAnswer(c, calls) });
    }
  }
  return out;
}

// ---------- what a check asserted, for a reader ----------

const SHOWN_MAX = 160;
/** A value as text, cut at SHOWN_MAX with a note that says so and where the whole of it is. */
export function shown(value, where) {
  const t = typeof value === 'string' ? value : canonical(value);
  return t.length <= SHOWN_MAX ? t : `${t.slice(0, SHOWN_MAX)}……（共 ${t.length} 字，全文见 ${where}）`;
}

/** The part of a stated result that the rules judge, where plain paths name it; else all of its data. */
function judgedPart({ value, rules }) {
  if (value?.outcome === 'error') return `业务错误 ${value.code}${value.message === undefined ? '' : `：${value.message}`}`;
  const paths = rules?.paths, at = (p) => p.split('.').reduce((v, k) => v?.[k], value?.data);
  if (!paths?.length || paths.some((p) => p.includes('[') || at(p) === undefined)) return value?.data;
  return Object.fromEntries(paths.map((p) => [p, at(p)]));
}

/** One check in words: what it held the answer to, and where that came from. `a` is an entry of a record's `asserted`. */
export function assertedText(a, where) {
  const e = a.expectation, source = [a.basis, a.from && `（${a.from}）`].filter(Boolean).join('');
  if (e?.kind === 'reference') return `与参照 ${e.reference.adapter} ${e.reference.operation} 的答复一致`;
  if (e?.kind === 'observed') return `与先前记录的答复一致 ${shown(judgedPart(e), where)}`;
  return `${e ? shown(judgedPart(e), where) : a.check} ← ${source || '没有写出处'}${e?.reads ? `，本轮现读 ${e.reads.map(readText).join('、')}` : ''}`;
}

const placeText = (at) => pathText(at[0] === 'data' && at.length > 1 ? at.slice(1) : at);
/** One read in words: the part of the expected value, the question that gave it and the place in the answer. */
function readText(r) {
  const at = placeText(r.at), input = r.input === undefined || canonical(r.input) === '{}' ? '' : ` ${brief(r.input)}`;
  return `${at} from ${r.adapter} ${r.operation}${r.target ? ` on ${r.target}` : ''}${input}${r.path && r.path !== at ? ` at ${r.path}` : ''}${r.after ? ` after ${r.after.join(', ')}` : ''}`
    + `${r.reads ? ` (asked with ${r.reads.map(readText).join('; ')})` : ''}`;
}

const NUMBER = /(?<![\w:-]|\d\.|第\s?)\d+(?:,\d{3})*(?:\.\d+)?(?![\w:-]|\.\d)(%?)/g;
const numbersIn = (text) => [...String(text).matchAll(NUMBER)].map((m) => ({ text: m[0], n: Number(m[0].replace(/[,%]/g, '')), percent: m[1] === '%' }));
/** Every number a value holds: numbers, those inside its texts, and the length of each list. */
function numbersOf(v, out = new Set()) {
  if (typeof v === 'number') out.add(v);
  else if (typeof v === 'string') { if (v.trim() !== '' && Number.isFinite(Number(v))) out.add(Number(v)); for (const x of numbersIn(v)) out.add(x.n); }
  else if (Array.isArray(v)) { out.add(v.length); v.forEach((x) => numbersOf(x, out)); }
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbersOf(x, out));
  return out;
}

/**
 * The numbers that a planned result names and that no asserted value holds, as they stand in the text. A cue for the
 * reader and no verdict: it compares digits, so another unit, a duration or a count in words shows up or slips by. Empty
 * when a check states no value of its own, such as a comparison with a reference: then there is nothing to look in. A
 * number that the run read itself is not asserted: the check would pass on any other that stood there.
 */
export function numbersNotAsserted(text, asserted) {
  if (!asserted.length || asserted.some((a) => a.expectation && a.expectation.kind !== 'value')) return [];
  const held = new Set();
  for (const a of asserted) numbersOf(a.expectation ? stated(a.expectation).value : a.check, held);
  return [...new Set(numbersIn(text).filter((x) => !held.has(x.n) && !(x.percent && held.has(x.n / 100))).map((x) => x.text))];
}

// ---------- what a run made itself ----------

/** From this many characters on, a record ID inside a longer text is taken for the record. A shorter one can be any number. */
const ID_IN_TEXT = 6;

/**
 * What a run made and has on record, as { text, name, whole? }: each created record of its ledger by the operation and the
 * scenario that created it and its place among them, and the ID and the time of the run. Two runs that each name their
 * own thing in the same place expect the same. `whole`: recognised only as a whole value, not inside a longer text.
 * `time`: recognised beside letters too, as in a marker `job202612010900a`, because twelve digits of this very minute are no
 * other number; beside another digit they are part of one.
 */
export function madeBy(dir, runId) {
  const { attempts, created } = ledgerState(readLedger(dir).records), count = new Map(), made = new Map();
  for (const c of created) {
    const a = attempts.find((x) => x.callId === c.callId);
    if (!a || made.has(c.id)) continue;
    const by = `${a.name} via ${a.entry} on ${a.target}${a.scenario ? `, ${a.scenario}` : ''}`, n = (count.get(by) ?? 0) + 1;
    count.set(by, n);
    made.set(c.id, { text: c.id, name: `<record ${n} of ${by}>`, whole: c.id.length < ID_IN_TEXT });
  }
  const time = /(\d{8})-(\d{4})(?:-\d+)?$/.exec(runId ?? '');
  return [...made.values(), ...(runId ? [{ text: runId, name: '<this run>' }] : []), ...(time ? [{ text: time[0], name: '<time of this run>', time: true }, { text: `${time[1]}-${time[2]}`, name: '<time of this run>', time: true }, { text: time[1] + time[2], name: '<digits of the time of this run>', time: true }] : [])]
    .sort((a, b) => b.text.length - a.text.length);
}

const escaped = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An expectation with everything that `made` lists replaced by its name: in the value, the basis, the input of a reference and what was asked for a read. */
export function withoutOwn(expectation, made) {
  if (!expectation || !made.length) return expectation;
  const exact = new Map(made.map((m) => [m.text, m.name])), inside = made.filter((m) => !m.whole);
  const re = inside.length && new RegExp(inside.map((m) => { const beside = m.time ? '\\d' : '\\w'; return `(?<!${beside})${escaped(m.text)}(?!${beside})`; }).join('|'), 'g');
  const text = (t) => exact.get(t) ?? (re ? t.replace(re, (m) => exact.get(m)) : t);
  const swap = (v) => (typeof v === 'string' ? text(v) : typeof v === 'number' ? exact.get(String(v)) ?? v : Array.isArray(v) ? v.map(swap)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), swap(x)])) : v);
  const asked = (reads) => reads.map((r) => ({ ...r, path: text(r.path), input: swap(r.input), ...(r.reads && { reads: asked(r.reads) }) }));
  return { ...expectation, ...(expectation.kind === 'value' && { value: swap(expectation.value) }), ...(expectation.reads && { reads: asked(expectation.reads) }), basis: swap(expectation.basis), ...(expectation.reference && { reference: swap(expectation.reference) }) };
}

const brief = (v) => { const t = canonical(v); return t.length > 80 ? `${t.slice(0, 77)}...` : t; };

/**
 * Compare the expectations of this run with those of an earlier delivered run. `changes` are run.json's
 * expectationChanges ([{ id, check, reason, approvedBy? }]). Returns { explained, unexplained, copied, read, own, stale }:
 * - a check whose expectation changed, or that is gone from a scenario this run judged (passed or failed), is
 *   explained by an entry with a reason, or unexplained;
 * - copied: a changed expectation whose value is what the target returned in the earlier run, where that check
 *   failed: the expectation moved to the result it once contradicted. An entry with approvedBy settles it. This holds for
 *   a value that each run read too, because what it was read from can have been moved;
 * - read: the two differ only in what stood where each run read it: the same question, asked of the same source, after the
 *   same changes, at the same place of the answer. That is no change, and an entry for it is not stale;
 * - own: the two differ only where each names what its own run made (`made`, a list of madeBy for each side). That is no
 *   change, and an entry for it is not stale;
 * - stale: entries that name no change.
 * A check new in this run, or one with no expectation on either side, has no earlier version to compare.
 */
export function compareExpectations(now, then, changes = [], made = { now: [], then: [] }) {
  const said = new Map(changes.map((x) => [`${x.id}\u0000${x.check}`, x]));
  const used = new Set(), explained = [], unexplained = [], copied = [], read = [], own = [];
  const judgedNow = new Set([...now.values()].filter((x) => x.scenarioStatus === 'passed' || x.scenarioStatus === 'failed').map((x) => x.id));
  for (const [key, old] of then) {
    if (!old.expectation) continue;
    const cur = now.get(key);
    let what;
    if (cur?.expectation) {
      if (cur.fingerprint === old.fingerprint) continue;
      what = changedParts(withoutOwn(stated(old.expectation), made.then), withoutOwn(stated(cur.expectation), made.now));
      if (!what.length) {
        used.add(key);
        const item = { id: old.id, check: old.check, what: changedParts(old.expectation, cur.expectation), from: old.expectation, to: cur.expectation };
        if (!cur.expectation.reads) own.push(item);
        else {
          read.push(item);
          if (movedToResult(old, cur) && !said.get(key)?.approvedBy) copied.push(item);
        }
        continue;
      }
    } else if (!cur && judgedNow.has(old.id)) what = ['removed'];
    else continue;
    const entry = said.get(key);
    if (entry) used.add(key);
    const item = { id: old.id, check: old.check, what, from: old.expectation, to: cur?.expectation ?? null, ...(entry && { reason: entry.reason, ...(entry.approvedBy && { approvedBy: entry.approvedBy }) }) };
    if (entry) explained.push(item); else unexplained.push(item);
    if (movedToResult(old, cur) && !entry?.approvedBy) copied.push(item);
  }
  const stale = changes.filter((x) => !used.has(`${x.id}\u0000${x.check}`));
  return { explained, unexplained, copied, read, own, stale };
}
/** The scenarios that expect something else than in an earlier run, whether run.json gives a reason or not. Each side: { dir, id, records }. */
export function editedScenarios(now, then) {
  const cmp = compareExpectations(expectationsOfRun(now.dir, now.records), expectationsOfRun(then.dir, then.records), [], { now: madeBy(now.dir, now.id), then: madeBy(then.dir, then.id) });
  return new Set(cmp.unexplained.map((x) => x.id));
}
/** Whether a check that failed now expects what the target returned then. */
const movedToResult = (old, cur) => cur?.expectation?.value !== undefined && old.status === 'failed' && !!old.observed && canonical(cur.expectation.value) === canonical(old.observed);

/** One line per change, for the delivery: the check, what changed, and the earlier and the current value. */
export function changeLine(x) {
  // Show the part that changed first: the value, the reference call, the rules, the expected errors, the source or the basis.
  // A part that was read shows as such, beside where it was read when that changed.
  const part = { value: 'value', reads: 'reads', reference: 'reference', rules: 'rules', 'expected errors': 'expectedErrors', source: 'source', from: 'from', basis: 'basis', kind: 'kind' }[x.what[0]] ?? 'value';
  const where = (e) => e?.reads?.map(readText).join('; ') || 'nothing read', pick = (e) => (part === 'reads' ? where(e) : brief(stated(e)?.[part] ?? null));
  return `${x.id} / ${x.check}: ${x.what.join(', ')}${x.what.includes('removed') ? '' : `; was ${pick(x.from)}, now ${pick(x.to)}`}${part === 'value' && x.what.includes('reads') ? ` (${where(x.from)}; now ${where(x.to)})` : ''}${x.reason ? ` -- ${x.reason}` : ''}${x.approvedBy ? ` (approved by ${x.approvedBy})` : ''}`;
}

/** One line per expectation whose read values moved: each value that differs, as it was and as it is, and where it is read. */
export function readLine(x) {
  const moved = x.to.reads.flatMap((r) => { const [was, now] = [x.from, x.to].map((e) => brief(valueAt(e.value, r.at))); return was === now ? [] : [`was ${was}, now ${now}, ${readText(r)}`]; });
  return `${x.id} / ${x.check}: ${moved.join('; ') || 'only what each run made itself differs'}`;
}
