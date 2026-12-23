// Capture check: judge recorded requests against field rules offline, count field coverage, list error responses.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORMAT, countStatuses, coverage, loadInventory, summaryLines } from '../results/results.mjs';
import { assertNotSealed, buildReceipt, checkReceipt, pinFile, toolIdentity } from '../results/receipt.mjs';

export const CAPTURE_FORMAT = 'request-capture/1';
export const RULES_FORMAT = 'request-rules/1';
export const TYPES = ['string', 'integer', 'number', 'boolean', 'null', 'array', 'object', 'integer-string', 'number-string'];
const SOURCES = new Set(['specified', 'derived', 'observed']);
const OUTCOMES = new Set(['ok', 'error', 'unavailable']);
const FILE_KEYS = new Set(['format', 'title', 'source', 'basis', 'note', 'operations']);
const OP_KEYS = new Set(['title', 'kind', 'closed', 'reference', 'source', 'basis', 'note', 'fields']);
const FIELD_KEYS = new Set(['type', 'pattern', 'enum', 'required', 'minimum', 'maximum', 'source', 'basis', 'note']);
const MAX_REFS = 10;
const MAX_DIFFS = 20;

// ---------- values and paths ----------

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** JSON type of a value, with integers told apart from other numbers. */
export function valueType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/** Whether a value satisfies one rule type name. */
export function matchesType(v, t) {
  switch (t) {
    case 'integer': return Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer-string': return typeof v === 'string' && /^-?\d+$/.test(v);
    case 'number-string': return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v);
    default: return valueType(v) === t;
  }
}

/** Empty for coverage: null, '', [] or {}. 0 and false are values. */
export const isEmpty = (v) => v === null || v === '' || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);

/** Parse a field path such as "a.b", "sorts[].field" or "matrix[][]" into tokens; "[]" stands for every array element. */
export function parsePath(p) {
  if (typeof p !== 'string' || !p) throw new Error(`field path must be a non-empty string`);
  const tokens = [];
  for (const seg of p.split('.')) {
    const m = /^([^.[\]]+)((?:\[\])*)$/.exec(seg);
    if (!m) throw new Error(`bad field path "${p}"`);
    tokens.push(m[1], ...Array(m[2].length / 2).fill('[]'));
  }
  return tokens;
}

/**
 * Values at a parsed path: { values: [{ path, value }], absent: [path] }. `absent` lists concrete paths whose
 * parent object exists but lacks the last key; a missing intermediate object yields nothing. An array element
 * that is not an object lacks the key like an empty object does.
 */
export function select(root, tokens) {
  const values = [], absent = [];
  (function walk(node, i, at) {
    if (i === tokens.length) return values.push({ path: at, value: node });
    const t = tokens[i];
    if (t === '[]') { if (Array.isArray(node)) node.forEach((x, k) => walk(x, i + 1, `${at}[${k}]`)); return; }
    if (!isObject(node)) { if (i === tokens.length - 1 && tokens[i - 1] === '[]') absent.push(`${at}.${t}`); return; }
    const p = at ? `${at}.${t}` : t;
    if (Object.hasOwn(node, t)) walk(node[t], i + 1, p);
    else if (i === tokens.length - 1) absent.push(p);
  })(root, 0, '');
  return { values, absent };
}

export const refText = (ref) => `${ref.file}${ref.line != null ? `:${ref.line}` : ref.entry != null ? `#${ref.entry}` : ''}`;

// ---------- inputs ----------

/** Validate one capture record; returns an error text or null. */
function checkRecord(r) {
  if (!isObject(r)) return 'not an object';
  if (typeof r.op !== 'string' || !r.op) return '"op" must be a non-empty string';
  if (!isObject(r.params)) return '"params" must be an object';
  if (typeof r.ts !== 'string' || !r.ts) return '"ts" must be a string';
  if (!isObject(r.ref) || typeof r.ref.file !== 'string' || !r.ref.file) return '"ref" needs "file"';
  if (r.ref.line != null && !(Number.isInteger(r.ref.line) && r.ref.line > 0)) return '"ref.line" must be a positive integer';
  if (r.blocked !== undefined && typeof r.blocked !== 'boolean') return '"blocked" must be a boolean';
  if (r.label !== undefined && typeof r.label !== 'string') return '"label" must be a string';
  if (r.reference !== undefined && typeof r.reference !== 'boolean') return '"reference" must be a boolean';
  if (r.blocked) {
    if (r.outcome !== undefined) return 'a blocked request has no "outcome"';
  } else if (!OUTCOMES.has(r.outcome)) return `"outcome" must be one of ${[...OUTCOMES].join('/')} unless "blocked" is true`;
  if (r.outcome === 'error' && !['string', 'number'].includes(typeof r.code)) return 'outcome error needs a string or number "code"';
  if (r.message !== undefined && r.message !== null && typeof r.message !== 'string') return '"message" must be a string';
  return null;
}

/** Parse one request-capture/1 JSONL text: a format header line, then one request per line. */
export function parseCapture(text, file = '<capture>') {
  const out = [];
  let header = null;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const where = `${file}:${i + 1}`;
    let r;
    try { r = JSON.parse(line); } catch { throw new Error(`${where}: not one JSON value`); }
    if (!header) {
      if (!isObject(r) || r.format !== CAPTURE_FORMAT) throw new Error(`${where}: first line must be the header {"format":"${CAPTURE_FORMAT}"}`);
      header = r;
      return;
    }
    const bad = checkRecord(r);
    if (bad) throw new Error(`${where}: ${bad}`);
    out.push({ ...r, at: where, entry: entryOf(header) });
  });
  if (!header) throw new Error(`${file}: empty; a capture file starts with the header {"format":"${CAPTURE_FORMAT}"}`);
  return out;
}

/** The client that recorded each capture file, from its header: { entry, target, simulated }. A header without a client gives none. */
function entryOf(h) {
  return typeof h.client === 'string'
    ? { entry: h.client, target: h.target ?? null, ...(Array.isArray(h.simulated) && { simulated: h.simulated }) }
    : null;
}
function entriesOf(files) {
  return files.map((f) => entryOf(JSON.parse(fs.readFileSync(f, 'utf8').split(/\r?\n/).find((l) => l.trim())))).filter(Boolean);
}

/** Load capture files; a directory contributes its *.jsonl files (not recursive), sorted by name. */
export function loadCapture(paths) {
  const files = [];
  for (const p of paths) {
    if (fs.statSync(p).isDirectory()) files.push(...fs.readdirSync(p).filter((f) => f.endsWith('.jsonl')).sort().map((f) => path.join(p, f)));
    else files.push(p);
  }
  if (!files.length) throw new Error(`no capture files in ${paths.join(', ')}`);
  return { files, requests: files.flatMap((f) => parseCapture(fs.readFileSync(f, 'utf8'), f)) };
}

const unknownKeys = (o, allowed, where) => {
  const bad = Object.keys(o).filter((k) => !allowed.has(k));
  if (bad.length) throw new Error(`${where}: unknown key${bad.length > 1 ? 's' : ''} ${bad.join(', ')}`);
};

function checkSource(o, where) {
  if (o.source !== undefined && !SOURCES.has(o.source)) throw new Error(`${where}: source must be one of ${[...SOURCES].join('/')}`);
  if (o.basis !== undefined && (typeof o.basis !== 'string' || !o.basis)) throw new Error(`${where}: basis must be a non-empty string`);
}

/** A level's own source replaces the inherited pair; a basis alone refines the inherited basis under the inherited source. */
const inherit = (own, parent) => (own.source ? { source: own.source, basis: own.basis } : { source: parent.source, basis: own.basis ?? parent.basis });

/** Validate a request-rules/1 object and normalize it to { title, ops: Map<name, op> }. */
export function checkRulesFile(raw, where = 'rules') {
  if (!isObject(raw) || raw.format !== RULES_FORMAT) throw new Error(`${where}: format must be ${RULES_FORMAT}`);
  unknownKeys(raw, FILE_KEYS, where);
  checkSource(raw, where);
  if (!isObject(raw.operations)) throw new Error(`${where}: "operations" must be an object keyed by operation name`);
  const top = inherit(raw, {});
  const ops = new Map();
  for (const [name, o] of Object.entries(raw.operations)) {
    const w = `${where}: operation ${name}`;
    if (!isObject(o)) throw new Error(`${w}: must be an object`);
    unknownKeys(o, OP_KEYS, w);
    checkSource(o, w);
    if (o.kind !== undefined && o.kind !== 'read' && o.kind !== 'write') throw new Error(`${w}: kind must be read or write`);
    if (o.closed !== undefined && typeof o.closed !== 'boolean') throw new Error(`${w}: closed must be a boolean`);
    if (o.fields !== undefined && !isObject(o.fields)) throw new Error(`${w}: fields must be an object keyed by field path`);
    if (o.reference !== undefined && typeof o.reference !== 'boolean') throw new Error(`${w}: reference must be a boolean`);
    if (o.reference && (Object.keys(o.fields ?? {}).length || o.closed)) throw new Error(`${w}: a reference operation is not judged; drop its fields and closed, or the reference flag`);
    const opSrc = inherit(o, top);
    const fields = Object.entries(o.fields ?? {}).map(([p, f]) => {
      const fw = `${w} field ${p}`;
      if (!isObject(f)) throw new Error(`${fw}: must be an object`);
      unknownKeys(f, FIELD_KEYS, fw);
      checkSource(f, fw);
      let tokens;
      try { tokens = parsePath(p); } catch (e) { throw new Error(`${fw}: ${e.message}`); }
      const type = f.type === undefined ? null : [f.type].flat();
      if (type && (!type.length || type.some((t) => !TYPES.includes(t)))) throw new Error(`${fw}: type must be one or more of ${TYPES.join(', ')}`);
      if (f.enum !== undefined && (!Array.isArray(f.enum) || !f.enum.length)) throw new Error(`${fw}: enum must be a non-empty array`);
      if (f.required !== undefined && typeof f.required !== 'boolean') throw new Error(`${fw}: required must be a boolean`);
      for (const k of ['minimum', 'maximum']) if (f[k] !== undefined && typeof f[k] !== 'number') throw new Error(`${fw}: ${k} must be a number`);
      let pattern = null;
      if (f.pattern !== undefined) {
        try { pattern = new RegExp(f.pattern, 'u'); } catch (e) { throw new Error(`${fw}: pattern does not compile: ${e.message}`); }
      }
      return { path: p, tokens, type, pattern, patternText: f.pattern, enum: f.enum, required: !!f.required, minimum: f.minimum, maximum: f.maximum, ...inherit(f, opSrc) };
    });
    ops.set(name, { name, title: o.title ?? name, kind: o.kind, closed: !!o.closed, reference: !!o.reference, ...opSrc, fields });
  }
  return { title: raw.title, ops };
}

export const loadRules = (file) => checkRulesFile(JSON.parse(fs.readFileSync(file, 'utf8')), file);

// ---------- judging one value ----------

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const describeRule = (r) => [
  r.type && `type ${r.type.join('|')}`, r.required && 'required', r.enum && `enum ${r.enum.map((e) => JSON.stringify(e)).join('|')}`,
  r.pattern && `pattern /${r.patternText}/`, r.minimum !== undefined && `>= ${r.minimum}`, r.maximum !== undefined && `<= ${r.maximum}`,
].filter(Boolean).join(', ') || 'no constraint';

// The JSON types: a rule whose type lists all of them (`number` covers `integer`) accepts any present value.
const JSON_TYPES = ['string', 'number', 'boolean', 'null', 'array', 'object'];
/** Whether a field rule accepts every value and its absence: it is not required and constrains no type, value or range. */
export const acceptsAnything = (r) => !r.required && !r.enum && !r.pattern && r.minimum === undefined && r.maximum === undefined
  && (!r.type || JSON_TYPES.every((t) => r.type.includes(t)));

/** First rule a present value breaks: { kind, expected } or null. Null is exempt from value rules when the type lists it. */
export function checkValue(value, rule) {
  if (rule.type && !rule.type.some((t) => matchesType(value, t))) return { kind: 'type', expected: rule.type.join('|') };
  if (value === null && rule.type?.includes('null')) return null;
  if (rule.enum && !rule.enum.some((e) => same(e, value))) return { kind: 'enum', expected: rule.enum };
  if (rule.pattern && typeof value === 'string' && !rule.pattern.test(value)) return { kind: 'pattern', expected: `/${rule.patternText}/` };
  if (typeof value === 'number' && rule.minimum !== undefined && value < rule.minimum) return { kind: 'minimum', expected: rule.minimum };
  if (typeof value === 'number' && rule.maximum !== undefined && value > rule.maximum) return { kind: 'maximum', expected: rule.maximum };
  return null;
}

// ---------- analysis ----------

const pushRef = (list, ref) => { if (list.length < MAX_REFS) list.push(ref); };
const reachedOf = (r) => r.outcome === 'ok' || r.outcome === 'error';

/** Classify field patterns against an operation's rule paths: rule, ancestor of a rule, or neither. */
function ruleIndex(fields) {
  const paths = fields.map((f) => f.path);
  const below = (p, q) => q.startsWith(p + '.') || q.startsWith(p + '[');
  return (p) => (paths.includes(p) ? (paths.some((q) => below(p, q)) ? 'known' : 'opaque') : paths.some((q) => below(p, q)) ? 'known' : 'outside');
}

/** Visit every key and array element below the params root with its path pattern ("[]" for elements). */
function walkFields(node, pat, visit) {
  if (Array.isArray(node)) {
    for (const x of node) { const p = `${pat}[]`; if (visit(p, x) !== false) walkFields(x, p, visit); }
  } else if (isObject(node)) {
    for (const [k, x] of Object.entries(node)) { const p = pat ? `${pat}.${k}` : k; if (visit(p, x) !== false) walkFields(x, p, visit); }
  }
}

/**
 * Analyze one operation's requests against its rules (or none). `reference` marks the side that is only
 * compared with, never judged: a whole operation the rules mark, or the requests a capture marks.
 */
export function analyzeOperation(name, requests, op, reference = !!op?.reference) {
  const reached = requests.filter(reachedOf);
  const injected = requests.filter((r) => r.blocked && r.injected), gated = requests.filter((r) => r.blocked && !r.injected);
  const unanswered = requests.filter((r) => r.outcome === 'unavailable');
  const fields = op?.fields ?? [];
  const perRule = fields.map(() => ({ applied: 0, violations: 0, groups: new Map(), nonEmpty: 0, emptyOnly: 0, unreachedNonEmpty: 0, samples: [] }));
  const outside = new Map(), types = new Map(), errors = new Map();
  const classify = ruleIndex(fields);

  for (const r of requests) {
    const ref = refText(r.ref), isReached = reachedOf(r);
    fields.forEach((rule, i) => {
      const st = perRule[i];
      const { values, absent } = select(r.params, rule.tokens);
      const missing = rule.required ? absent : [];
      if (values.length || missing.length) st.applied++;
      const bad = [
        ...values.map((v) => { const m = checkValue(v.value, rule); return m && { ...m, path: v.path, actual: v.value, actualType: valueType(v.value) }; }).filter(Boolean),
        ...missing.map((p) => ({ kind: 'required', expected: 'present', path: p, actual: undefined, actualType: 'absent' })),
      ];
      for (const b of bad) {
        st.violations++;
        const key = `${b.kind}|${b.kind === 'type' || b.kind === 'required' ? b.actualType : JSON.stringify(b.actual)}`;
        const g = st.groups.get(key) ?? { field: rule.path, kind: b.kind, expected: b.expected, actual: b.actual, actualType: b.actualType, example: b.path, count: 0, refs: [] };
        g.count++;
        pushRef(g.refs, ref);
        st.groups.set(key, g);
      }
      const nonEmpty = values.filter((v) => !isEmpty(v.value));
      if (isReached) {
        if (nonEmpty.length) st.nonEmpty++;
        else if (values.length) st.emptyOnly++;
      } else if (nonEmpty.length) st.unreachedNonEmpty++;
      for (const v of nonEmpty) if (st.samples.length < 3 && !st.samples.some((s) => same(s, v.value))) st.samples.push(v.value);
    });

    const seenOutside = new Set();
    const stateOf = new Map([['', 'known']]);
    walkFields(r.params, '', (p, x) => {
      const t = types.get(p) ?? new Map();
      const tt = t.get(valueType(x)) ?? { count: 0, refs: [], sample: x };
      tt.count++;
      if (!tt.refs.includes(ref)) pushRef(tt.refs, ref);
      t.set(valueType(x), tt);
      types.set(p, t);
      const parent = p.endsWith('[]') ? p.slice(0, -2) : p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : '';
      const ps = stateOf.get(parent);
      const s = ps === 'known' ? classify(p) : ps === 'opaque' ? 'opaque' : 'inside-outside';
      stateOf.set(p, s);
      if (s === 'outside' && !seenOutside.has(p)) {
        seenOutside.add(p);
        const o = outside.get(p) ?? { field: p, requests: 0, samples: [], refs: [] };
        o.requests++;
        if (o.samples.length < 3 && !o.samples.some((v) => same(v, x))) o.samples.push(x);
        pushRef(o.refs, ref);
        outside.set(p, o);
      }
    });

    if (r.outcome === 'error') {
      const key = JSON.stringify([r.code, r.message ?? null]);
      const e = errors.get(key) ?? { code: r.code, message: r.message ?? null, count: 0, params: new Map() };
      e.count++;
      const pk = JSON.stringify(r.params);
      const pv = e.params.get(pk) ?? { params: r.params, count: 0, refs: [] };
      pv.count++;
      pushRef(pv.refs, ref);
      e.params.set(pk, pv);
      errors.set(key, e);
    }
  }

  const ts = requests.map((r) => Date.parse(r.ts)).filter(Number.isFinite);
  return {
    ...(requests.some((r) => r.entry) && { entries: [...new Map(requests.map((r) => [JSON.stringify(r.entry), r.entry ?? { entry: null }])).values()] }),
    name, op, reference, requests: requests.length, reached: reached.length, gated: gated.length, ...(injected.length && { injected: injected.length }), unanswered: unanswered.length,
    labels: [...new Set(requests.map((r) => r.label).filter(Boolean))].sort(),
    spanMs: ts.length ? Math.max(...ts) - Math.min(...ts) : 0,
    rules: fields.map((rule, i) => {
      const st = perRule[i];
      return {
        field: rule.path, rule: describeRule(rule), source: rule.source ?? null, basis: rule.basis ?? null, ...(acceptsAnything(rule) && { acceptsAnything: true }),
        applied: st.applied, violations: st.violations, mismatches: [...st.groups.values()].sort((a, b) => b.count - a.count),
        coverage: {
          state: st.nonEmpty ? 'non-empty' : st.emptyOnly ? 'empty-only' : 'never',
          nonEmpty: st.nonEmpty, emptyOnly: st.emptyOnly, absent: reached.length - st.nonEmpty - st.emptyOnly,
          unreachedNonEmpty: st.unreachedNonEmpty, samples: st.samples,
        },
      };
    }),
    outside: [...outside.values()].sort((a, b) => a.field.localeCompare(b.field)),
    multiType: [...types.entries()].filter(([, t]) => t.size > 1).sort(([a], [b]) => a.localeCompare(b))
      .map(([field, t]) => ({ field, types: [...t.entries()].map(([type, v]) => ({ type, count: v.count, sample: v.sample, refs: v.refs })).sort((a, b) => b.count - a.count) })),
    errors: [...errors.values()].sort((a, b) => b.count - a.count)
      .map((e) => ({ ...e, params: [...e.params.values()].sort((a, b) => b.count - a.count) })),
  };
}

// ---------- verdicts ----------

const noSource = (s) => (!s.source ? 'rule has no expectation source' : !s.basis ? (s.source === 'observed' ? 'first observation: no pinned prior observation to compare with' : `${s.source} rule has no basis`) : null);

const FAILED_REASON = {
  specified: 'contradicts the stated rule',
  derived: 'diverges from the derivation; confirm intent before calling it a product defect',
  observed: 'differs from the pinned observation; behavior changed, correctness open',
};

const showValue = (v, max = 80) => {
  const s = v === undefined ? 'absent' : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const mismatchText = (m) => `${m.example} ${m.kind}: expected ${typeof m.expected === 'string' ? m.expected : JSON.stringify(m.expected)}, actual ${m.kind === 'type' ? `${m.actualType} ${showValue(m.actual)}` : showValue(m.actual)} x${m.count}`;

/** Checks and status for one analyzed operation; status is failed > unverified > passed. */
export function judgeOperation(a) {
  if (!a.requests) return { status: 'unverified', reason: 'no request for this operation in the capture', checks: [] };
  if (!a.op) return { status: 'unverified', reason: 'no rules for this operation', checks: [] };
  const checks = [];
  for (const r of a.rules.filter((x) => x.applied)) {
    const gap = noSource(r);
    const diffs = r.mismatches.slice(0, MAX_DIFFS).map((m) => ({ path: m.example, field: m.field, kind: m.kind, expected: m.expected, actual: m.actual ?? null, actualType: m.actualType, count: m.count, refs: m.refs.slice(0, 3) }));
    const status = gap ? 'unverified' : r.violations ? 'failed' : 'passed';
    const reason = gap
      ? `${gap}${r.violations ? `; ${r.violations} mismatch(es) not judged as failures` : ''}`
      : r.violations ? `${FAILED_REASON[r.source]}: ${mismatchText(r.mismatches[0])}${r.mismatches.length > 1 ? ` (+${r.mismatches.length - 1} more kind(s))` : ''}` : undefined;
    // A rule that accepts every value cannot fail: its pass is marked, as an interface check that compared nothing is.
    const flags = status === 'passed' && r.acceptsAnything ? ['no-constraint'] : [];
    checks.push({ name: `params.${r.field}: ${r.rule}`, status, source: r.source, ...(r.basis && { basis: r.basis }), ...(reason && { reason }), diffs, onlyInExpected: [], onlyInActual: [], ...(flags.length && { flags }) });
  }
  if (a.op.closed) {
    const gap = noSource(a.op);
    const status = gap ? 'unverified' : a.outside.length ? 'unverified' : 'passed';
    const reason = [gap, a.outside.length && `${a.outside.length} field(s) outside the listed set; needs a decision`].filter(Boolean).join('; ');
    checks.push({ name: 'only the listed fields', status, source: a.op.source ?? null, ...(a.op.basis && { basis: a.op.basis }), ...(reason && { reason }), diffs: [], onlyInExpected: [], onlyInActual: a.outside.map((o) => o.field) });
  }
  const f = checks.find((c) => c.status === 'failed');
  if (f) return { status: 'failed', reason: `${f.name.split(':')[0]}: ${f.reason}`, checks };
  if (!checks.length) return { status: 'unverified', reason: 'no rule applied to any request', checks };
  const u = checks.find((c) => c.status === 'unverified');
  if (u) return { status: 'unverified', reason: `${u.name.split(':')[0]}: ${u.reason}`, checks };
  return { status: 'passed', checks };
}

// ---------- outputs ----------

const safeName = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');
/**
 * One evidence file name per ID. Operation names come from the system under test, so two that fold to one
 * file name (a replaced character, or letter case on some file systems) both stay: the later takes -2, -3, ….
 */
function evidenceNames(ids) {
  const taken = new Set(), out = new Map();
  for (const id of ids) {
    const base = safeName(id);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
    taken.add(name.toLowerCase());
    out.set(id, name);
  }
  return out;
}
export const scenarioId = (name) => `CAP/${name}`;
export const opItem = (name) => `op:${name}`;
/** The inventory items of an operation: those that name it as their `call`, else the item `op:<op>`. */
const itemsOf = (name, inventory) => { const by = (inventory?.items ?? []).filter((i) => i.kind === 'operation' && [].concat(i.call ?? []).includes(name)).map((i) => i.id); return by.length ? by : [opItem(name)]; };

/** Remarks for the results record: counts and the findings that need a human. */
function remarksOf(a) {
  const out = [`requests ${a.requests}: reached the system ${a.reached}, stopped by the gate ${a.gated}, no usable response ${a.unanswered}`];
  if (a.injected) out.push(`${a.injected} request(s) failed on purpose by the session: they did not leave, and are not counted as stopped by the gate`);
  if (a.gated) out.push(`${a.gated} request(s) stopped by the gate: shape checked, not counted as reaching the system`);
  for (const e of a.errors) out.push(`error response ${e.code}${e.message ? ` "${e.message}"` : ''} x${e.count}: whether the input was valid needs judgment`);
  const by = (s) => a.rules.filter((r) => r.coverage.state === s).map((r) => r.field);
  if (a.reached && by('never').length) out.push(`fields never present with a value: ${by('never').join(', ')}`);
  if (a.reached && by('empty-only').length) out.push(`fields present only empty: ${by('empty-only').join(', ')}`);
  if (a.outside.length) out.push(`fields outside the rules: ${a.outside.map((o) => o.field).join(', ')}`);
  if (a.multiType.length) out.push(`fields seen with more than one type: ${a.multiType.map((m) => `${m.field} (${m.types.map((t) => t.type).join('/')})`).join(', ')}`);
  return out;
}

/**
 * Requests counted for the target and for the reference side, per source: a request's `label`, else its capture
 * file. A reference page whose requests carry no mark shows here as target requests.
 */
export function sideCounts(requests, rules) {
  const by = new Map();
  for (const r of requests) {
    const source = r.label ?? r.at.slice(0, r.at.lastIndexOf(':'));
    const c = by.get(source) ?? { source, target: 0, reference: 0 };
    c[r.reference || rules?.ops.get(r.op)?.reference ? 'reference' : 'target']++;
    by.set(source, c);
  }
  return [...by.values()].sort((x, y) => x.source.localeCompare(y.source));
}

/** The side counts as lines: the totals, then one line per source when there is more than one. */
export function sideLines(sides) {
  const sum = (k) => sides.reduce((n, s) => n + s[k], 0);
  return [`requests by side: target ${sum('target')}, reference ${sum('reference')}`,
    ...(sides.length > 1 ? sides.map((s) => `  ${s.source}: target ${s.target}, reference ${s.reference}`) : [])];
}

/** Whether an analysis is judged: every one except an operation the rules mark `reference` and the requests a capture marks `reference`. */
export const isJudged = (a) => !a.reference;

/** Separator before a name's last part, so "pkg.Svc.list" ends with "Svc.list" but not with "c.list". */
const endsWithPart = (long, short) => long.length > short.length && long.endsWith(short) && /[./:#]/.test(long[long.length - short.length - 1]);

/**
 * Operation names that may be misspelt: rule operations no request carries, request operations no rule names, and
 * likely pairs between them (same name ignoring case, or one is the other with a qualifying prefix).
 * `noOverlap` is true when both sides are nonempty and share no name, which leaves every operation unverified.
 */
export function nameCheck(all) {
  // Requests a capture marks `reference` are not a side to name-match: the rules never judge them.
  const analyses = all.filter((a) => a.op || !a.reference);
  const rulesOnly = analyses.filter((a) => a.op && !a.requests).map((a) => a.name);
  const captureOnly = analyses.filter((a) => !a.op && a.requests).map((a) => a.name);
  const pairs = [];
  for (const r of rulesOnly) for (const c of captureOnly) {
    if (r.toLowerCase() === c.toLowerCase() || endsWithPart(r, c) || endsWithPart(c, r)) pairs.push({ rule: r, capture: c });
  }
  const both = analyses.some((a) => a.op && a.requests);
  const noOverlap = !both && analyses.some((a) => a.op) && analyses.some((a) => a.requests);
  return { rulesOnly, captureOnly, pairs, noOverlap };
}

/** Lines that warn about operation names, empty when every rule operation and every request operation match. */
export function nameWarnings(names) {
  const out = [];
  if (names.noOverlap) out.push('WARNING: no operation in the rules appears in the capture, so every operation is unverified for that reason alone. Compare the names on both sides, for example a qualified name in the rules against short names in the capture.');
  if (names.rulesOnly.length) out.push(`rule operations with no request in the capture (never sent, or named differently): ${names.rulesOnly.join(', ')}`);
  if (names.captureOnly.length) out.push(`capture operations with no rule (no rule written, or named differently; a reference page's requests carry "reference": true in the capture): ${names.captureOnly.join(', ')}`);
  for (const p of names.pairs) out.push(`possibly the same operation: rule "${p.rule}" and capture "${p.capture}"`);
  return out;
}

/** Build the scenario-results/1 object from analyses; the reference side is listed apart and never judged. */
export function toResults(analyses, { startedAt, target = null, inventory, layer = 'page', capture = [], rules = null, sides = [], entries = [] }) {
  // Requests by what became of them: a gated request shows what the page sends and never reached the backend.
  const tally = (list) => ({ total: list.reduce((n, a) => n + a.requests, 0), reached: list.reduce((n, a) => n + a.reached, 0), gated: list.reduce((n, a) => n + a.gated, 0), ...(list.some((a) => a.injected) && { injected: list.reduce((n, a) => n + (a.injected ?? 0), 0) }), unanswered: list.reduce((n, a) => n + a.unanswered, 0) });
  const judged = analyses.filter(isJudged);
  const files = evidenceNames(judged.map((a) => scenarioId(a.name)));
  const scenarios = judged.map((a) => {
    const v = judgeOperation(a);
    const id = scenarioId(a.name);
    return {
      ...(a.entries && { entries: a.entries }),
      id, title: a.op?.title ?? a.name, layer, kind: a.op?.kind ?? (a.gated ? 'write' : 'read'), status: v.status,
      ...(v.reason && { reason: v.reason }),
      expectationSources: [...new Set(v.checks.map((c) => c.source).filter(Boolean))],
      covers: itemsOf(a.name, inventory), triggered: a.reached > 0, durationMs: a.spanMs, evidence: `evidence/${files.get(id)}.json`,
      flags: [...(a.errors.length ? ['error-responses'] : []), ...(v.checks.some((c) => c.flags?.includes('no-constraint')) ? ['no-constraint'] : [])], remarks: remarksOf(a), checks: v.checks,
    };
  });
  const declared = [...new Set(judged.flatMap((a) => itemsOf(a.name, inventory)))].sort();
  const names = nameCheck(analyses);
  return {
    format: FORMAT,
    run: {
      startedAt, finishedAt: new Date().toISOString(), target, selection: 'operations in the rules or the capture, except reference operations and reference requests',
      allowWrites: false, declaredCovers: declared, tool: 'capture-check', capture, rules,
      reference: analyses.filter((a) => !isJudged(a)).map((a) => a.name), sides, ...(entries.length && { entries }),
      unmatched: { rulesOnly: names.rulesOnly, captureOnly: names.captureOnly, pairs: names.pairs },
      requests: { target: tally(judged), reference: tally(analyses.filter((a) => !isJudged(a))) },
      ...(inventory && { inventoryItems: inventory.items.length }),
    },
    counts: countStatuses(scenarios),
    coverage: coverage(scenarios, inventory, declared),
    scenarios,
  };
}

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const refsText = (refs, n = 3) => refs.slice(0, n).map((r) => `\`${r}\``).join(' ') + (refs.length > n ? ` +${refs.length - n}` : '');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)];

/** Inventory operation items no reached target request maps to; the reference side does not count. */
export function neverCalled(analyses, inventory) {
  if (!inventory) return [];
  const reached = new Set(analyses.filter((a) => isJudged(a) && a.reached).flatMap((a) => itemsOf(a.name, inventory)));
  return inventory.items.filter((i) => i.kind === 'operation' && !reached.has(i.id));
}

/** Markdown summary for people and agents. */
export function renderSummary(analyses, results, inventory) {
  const L = ['# Capture check', ''];
  const warnings = nameWarnings(nameCheck(analyses));
  if (warnings.length) {
    L.push('## Operation names to check', '', 'An operation on only one side is unverified or untested for that reason alone; check these names before reading the verdicts.', '');
    L.push(...warnings.map((w) => `- ${w.startsWith('WARNING') ? `**${w}**` : w}`), '');
  }
  const judged = analyses.filter(isJudged), reference = analyses.filter((a) => !isJudged(a));
  L.push(`Target: ${results.run.target ?? 'not given'}. Capture: ${results.run.capture.length} file(s). Rules: ${results.run.rules ?? 'none'}.`, '');
  for (const line of summaryLines(results)) L.push(`- ${line}`);
  if (results.run.sides.length) L.push(...sideLines(results.run.sides).map((l, i) => (i ? `  - ${l.trim()}` : `- ${l}`)));
  L.push('', '## Operations', '');
  const byId = new Map(results.scenarios.map((s) => [s.id, s]));
  L.push(...table(['Operation', 'Status', 'Requests', 'Reached', 'Gated', 'No response', 'Mismatches', 'Error responses'],
    judged.map((a) => [a.name, byId.get(scenarioId(a.name)).status, a.requests, a.reached, a.gated, a.unanswered,
      a.rules.reduce((n, r) => n + r.violations, 0), a.errors.reduce((n, e) => n + e.count, 0)])));
  if (reference.length) {
    L.push('', '## Reference operations (not judged)', '', 'Operations the rules mark `reference` and requests the capture marks `reference`: counted here only, outside the statuses, the coverage and the exit code.', '');
    L.push(...table(['Operation', 'Requests', 'Reached', 'Gated', 'No response', 'Error responses'],
      reference.map((a) => [a.name, a.requests, a.reached, a.gated, a.unanswered,
        a.errors.map((e) => `${e.code}${e.message ? ` "${e.message}"` : ''} x${e.count}`).join('; ') || 0])));
  }
  const never = neverCalled(analyses, inventory);
  if (inventory) {
    L.push('', '## Inventory operations never called', '');
    L.push(never.length ? never.map((i) => `- \`${i.id}\` ${i.name}`).join('\n') : 'None: every inventory operation reached the system at least once.');
  }
  for (const a of judged) {
    const s = byId.get(scenarioId(a.name));
    L.push('', `## ${a.name}`, '', `Status \`${s.status}\`${s.reason ? `: ${s.reason}` : ''}.`);
    L.push(`Requests ${a.requests}: reached ${a.reached}, gated ${a.gated}, no usable response ${a.unanswered}.${a.labels.length ? ` Labels: ${a.labels.join(', ')}.` : ''}`);
    if (!a.op) L.push('No rules for this operation: shape and field coverage are not judged.');
    const mm = a.rules.flatMap((r) => r.mismatches.map((m) => ({ ...m, source: r.source })));
    if (mm.length) {
      L.push('', '### Shape mismatches', '');
      L.push(...table(['Field', 'Rule', 'Expected', 'Actual', 'Count', 'Source', 'Evidence'],
        mm.map((m) => [m.example, m.kind, typeof m.expected === 'string' ? m.expected : JSON.stringify(m.expected),
          m.kind === 'type' ? `${m.actualType} ${showValue(m.actual)}` : showValue(m.actual), m.count, m.source ?? 'none', refsText(m.refs)])));
    } else if (a.op && a.requests) L.push('', 'No shape mismatches.');
    if (a.rules.length) {
      L.push('', '### Field coverage', '', 'Counted over requests that reached the system. `never` is a lead for a documented field with no control on the page.', '');
      L.push(...table(['Field', 'Rule', 'State', 'With value', 'Only empty', 'Absent', 'Sample values', 'Source'],
        a.rules.map((r) => [r.field, r.rule, r.coverage.state + (r.coverage.unreachedNonEmpty ? ` (with value in ${r.coverage.unreachedNonEmpty} gated/unanswered)` : ''),
          r.coverage.nonEmpty, r.coverage.emptyOnly, r.coverage.absent, r.coverage.samples.map((v) => showValue(v, 40)).join(', '),
          r.source ? `${r.source}${r.basis ? `: ${r.basis}` : ''}` : 'none'])));
    }
    if (a.outside.length) {
      L.push('', a.op?.closed ? '### Fields outside the rules' : '### Fields with no rule (operation not closed)', '');
      L.push(...table(['Field', 'Requests', 'Sample values', 'Evidence'], a.outside.map((o) => [o.field, o.requests, o.samples.map((v) => showValue(v, 40)).join(', '), refsText(o.refs)])));
    }
    if (a.multiType.length) {
      L.push('', '### Fields seen with more than one type', '');
      L.push(...table(['Field', 'Type', 'Count', 'Sample', 'Evidence'],
        a.multiType.flatMap((m) => m.types.map((t) => [m.field, t.type, t.count, showValue(t.sample, 40), refsText(t.refs)]))));
    }
    if (a.errors.length) {
      L.push('', '### Error responses', '', 'Not judged as failures: whether each input was valid needs a person.', '');
      L.push(...table(['Code', 'Message', 'Count', 'Params', 'Times', 'Evidence'],
        a.errors.flatMap((e) => e.params.map((p, i) => [i ? '' : e.code, i ? '' : (e.message ?? ''), i ? '' : e.count, showValue(p.params, 200), p.count, refsText(p.refs)]))));
    }
  }
  return L.join('\n') + '\n';
}

/**
 * Analyze every operation in the rules or the capture, sorted by name. Requests the capture marks `reference`
 * are analyzed apart from the target's requests of the same name, so they never enter its verdict or coverage.
 * A name that only such requests carry and no rule names has no target side.
 */
export function analyze(requests, rules) {
  const names = [...new Set([...(rules?.ops.keys() ?? []), ...requests.map((r) => r.op)])].sort();
  return names.flatMap((n) => {
    const op = rules?.ops.get(n), all = requests.filter((r) => r.op === n);
    if (op?.reference) return [analyzeOperation(n, all, op)];
    const own = all.filter((r) => !r.reference), ref = all.filter((r) => r.reference);
    return [...(op || own.length ? [analyzeOperation(n, own, op)] : []), ...(ref.length ? [analyzeOperation(n, ref, undefined, true)] : [])];
  });
}

/**
 * Run a check: load inputs, write results.json, summary.md and evidence/<id>.json into `out`, log the summary,
 * and return the exit code (0 only when every judged operation passed; reference operations do not count).
 */
export function runCheck({ capture, rules, inventory, out, target, layer = 'page', runId, log = console.log }) {
  if (!capture?.length) throw new Error('--capture is required');
  if (!rules) throw new Error('--rules is required');
  if (!out) throw new Error('--out is required');
  assertNotSealed(out);
  const startedAt = new Date().toISOString();
  const cap = loadCapture(capture), entries = entriesOf(cap.files);
  target ??= entries.length === cap.files.length && new Set(entries.map((e) => e.target)).size === 1 ? entries[0].target ?? undefined : undefined;
  const ruleSet = loadRules(rules);
  const inv = inventory ? loadInventory(inventory) : undefined;
  const analyses = analyze(cap.requests, ruleSet);
  const results = toResults(analyses, { startedAt, target: target ?? null, inventory: inv, layer, capture: cap.files, rules, sides: sideCounts(cap.requests, ruleSet), entries });
  fs.mkdirSync(path.join(out, 'evidence'), { recursive: true });
  for (const [i, a] of analyses.filter(isJudged).entries()) {
    const s = results.scenarios[i];
    const { op, ...rest } = a;
    fs.writeFileSync(path.join(out, s.evidence), JSON.stringify({ id: s.id, title: s.title, ...rest, closed: !!op?.closed, checks: s.checks }, null, 1) + '\n');
  }
  // With a run ID the results carry a receipt: the capture, the rules and the inventory that were read, and each evidence file, by hash.
  if (runId !== undefined) {
    results.receipt = buildReceipt({
      tool: toolIdentity('capture-check', fileURLToPath(import.meta.url)), runId, target: target ?? null,
      inputs: [...cap.files.map((f) => pinFile(f, out, { role: 'capture' })), pinFile(rules, out, { role: 'rules' }), ...(inventory ? [pinFile(inventory, out, { role: 'inventory' })] : [])],
      evidence: results.scenarios.map((s) => pinFile(path.join(out, s.evidence), out, { id: s.id })),
    });
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'summary.md'), renderSummary(analyses, results, inv));
  for (const w of nameWarnings(nameCheck(analyses))) log(w);
  if (results.run.reference.length) log(`reference operations, not judged: ${results.run.reference.join(', ')}`);
  for (const s of results.scenarios) log(`${s.status.toUpperCase().padEnd(10)} ${s.id}${s.flags.length ? ` [${s.flags.join(',')}]` : ''}${s.reason ? `  -- ${s.reason}` : ''}`);
  for (const line of summaryLines(results)) log(line);
  for (const line of sideLines(results.run.sides)) log(line);
  log(`summary: ${path.join(out, 'summary.md')}`);
  return results.scenarios.length && results.scenarios.every((s) => s.status === 'passed') ? 0 : 1;
}

/**
 * Judge a capture-check results file again from the files its receipt pins: the capture, the rules and the inventory.
 * Returns { problems: [{ code, id?, detail }] }: the receipt's own problems, then `record-unknown` (a record the capture
 * does not give), `record-missing` (a judged operation the file lacks) and `verdict-mismatch` (another status, or
 * another reach, than the capture gives). A file with no receipt, or with a changed input, is not judged again.
 */
export function recheckCapture(resultsFile, { runId } = {}) {
  const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  if (results.format !== FORMAT) throw new Error(`${resultsFile}: format is ${results.format}, expected ${FORMAT}`);
  const problems = checkReceipt(results, resultsFile, { runId });
  if (problems.some((p) => p.code === 'no-receipt' || p.code === 'receipt-format' || p.code.startsWith('input-'))) return { problems, vacuous: [] };
  const dir = path.dirname(path.resolve(resultsFile));
  const of = (role) => results.receipt.inputs.filter((i) => i.role === role).map((i) => path.resolve(dir, i.path));
  const [rulesFile] = of('rules'), [inventoryFile] = of('inventory');
  if (!rulesFile || !of('capture').length) return { problems: [...problems, { code: 'receipt-format', detail: 'the receipt pins no capture or no rules' }], vacuous: [] };
  const cap = loadCapture(of('capture')), ruleSet = loadRules(rulesFile);
  const again = toResults(analyze(cap.requests, ruleSet), { startedAt: results.run?.startedAt, target: results.run?.target ?? null, inventory: inventoryFile ? loadInventory(inventoryFile) : undefined, layer: results.scenarios?.[0]?.layer ?? 'page' });
  const now = new Map(again.scenarios.map((x) => [x.id, x]));
  const then = new Map((results.scenarios ?? []).filter((x) => !x.coverageOnly).map((x) => [x.id, x]));
  for (const [id, x] of then) {
    const y = now.get(id);
    if (!y) problems.push({ code: 'record-unknown', id, detail: 'the capture and the rules give no such record' });
    else if (x.status !== y.status || !!x.triggered !== !!y.triggered) problems.push({ code: 'verdict-mismatch', id, detail: `the file says ${x.status}${x.triggered ? '' : ', not reached'}; the capture and the rules give ${y.status}${y.triggered ? '' : ', not reached'}` });
  }
  for (const id of now.keys()) if (!then.has(id)) problems.push({ code: 'record-missing', id, detail: 'the capture and the rules give this record; the file lacks it' });
  // The passes that judged nothing, from the pinned capture and rules: a results file cannot hide them.
  const vacuous = again.scenarios.filter((x) => then.has(x.id)).flatMap((x) => (x.checks ?? []).filter((c) => c.flags?.includes('no-constraint')).map((c) => ({ id: x.id, check: c.name, flags: ['no-constraint'] })));
  return { problems, vacuous, entriesById: new Map([...now].map(([id, x]) => [id, x.entries ?? []])) };
}
