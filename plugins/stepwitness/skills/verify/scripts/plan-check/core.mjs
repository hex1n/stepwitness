// Plan-check core: parse an execution-anchors/v1 plan once, then lint it, resolve every executable ID's facts, and reconcile its Covers with an inventory.
import crypto from 'node:crypto';

export const HANDOFF = 'execution-anchors/v1';
export const RESOLVED_FORMAT = 'plan-resolved/1';
export const FACTS = ['Preconditions', 'Actions', 'Observes', 'State Footprint', 'Capabilities', 'Expected Results', 'Oracle / Expected Authority', 'Implementation Evidence'];
export const ANCHORS = FACTS.slice(0, 5);
const REQUIRED = [...ANCHORS, 'Expected Results'];
const FIELDS = [...FACTS, 'Covers'];
// A child block replaces these by design (Implementation Evidence narrows to its own locators), so a rewrite of them is not reported.
const REWRITE_EXEMPT = new Set(['Actions', 'Expected Results', 'Implementation Evidence', 'Covers']);

export const RULES = {
  'not-v1': ['error', 'the plan does not declare execution-anchors/v1'],
  'missing-anchor': ['error', 'an executable ID lacks an execution anchor or Expected Results after inheritance'],
  'field-not-list-item': ['error', 'a fact label sits outside a list item'],
  'actions-not-numbered': ['error', 'Actions is neither a numbered list nor a reference with resolvable steps'],
  'duplicate-id': ['error', 'a scenario or variant ID is defined twice'],
  'variant-id-prefix': ['error', 'a variant ID does not start with its scenario ID'],
  'variant-step-range': ['error', 'a variant row names a step its scenario does not have'],
  'reference-step-range': ['error', 'an Actions reference names a step the scenario or route it points at does not have'],
  'reference-unparsed': ['error', 'an inline Actions value names a route or scenario but does not follow the reference grammar'],
  'start-variant-missing': ['error', 'a variant row starts from a variant that does not exist'],
  'variant-no-expected': ['error', 'a variant row has empty Expected Results'],
  'unknown-id': ['error', 'a referenced scenario ID does not exist, or a wildcard matches none'],
  'footprint-lifecycle': ['error', 'State Footprint names a write but no retain, restore or delete'],
  'observes-threshold': ['error', 'Observes has neither a time threshold nor "business threshold: none specified"'],
  'field-rewrite': ['warning', 'a child block rewrites an inherited fact and drops items of the parent value'],
  'marker-not-beside-id': ['warning', 'NEEDS-DECISION or BLOCKED sits in a field instead of beside an ID'],
  'variant-step-unclear': ['warning', 'a variant row names no step and has no earlier row to take one from'],
  'oracle-target-code': ['warning', 'an expectation is read from the code under test, so its check shows only that the code agrees with itself'],
};

// ---------- parse ----------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const FIELD_ALT = FIELDS.map(esc).join('|');
const ID_CORE = '[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+(?:\\.[A-Za-z0-9]+)*';
const HEADING_ID_RE = new RegExp(`^[\`*]*(${ID_CORE})[\`*]*(?=[\\s(（:：\`]|$)`);
const ROW_ID_RE = new RegExp(`^(${ID_CORE})$`);
const LIST_RE = /^(\s*)[-*+]\s+(.*)$/;
const LABEL_RE = new RegExp(`^(${FIELD_ALT})\\s*[:：]\\s*(.*)$`);
const PARA_LABEL_RE = new RegExp(`\\*\\*(${FIELD_ALT})(?:\\*\\*\\s*[:：]|\\s*[:：]\\s*\\*\\*)\\s*(.*)$|^(${FIELD_ALT})\\s*[:：]\\s*(.*)$`);
const STEP_RE = /^(\s*)(\d+)(?:\s*[–~～-]\s*(\d+))?[.)]\s+(.*)$/;
// A named fixture, route, footprint or assertion set: **F1(sync)**, **R-BUY**; a plain capitalized word needs a digit, hyphen or parameters.
const NAMED_DEF_RE = /\*\*([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)(\([^*]*\))?\*\*/;
const STATUS_TOKENS = new Set(['NEEDS-DECISION', 'BLOCKED', 'OUT-OF-SCOPE', 'ASSUMED']);
const MARKER_RE = /(?<![\w-])(NEEDS-DECISION|BLOCKED)(?![\w-])/g;
const STEP_REF_RES = [/第\s*(\d+)(?:\s*[–~～-]\s*(\d+))?\s*步/g, /\bsteps?\s+(\d+)(?:\s*[–~-]\s*(\d+))?/gi];
const POINTER_RE = new RegExp(`^(?:同|same as|as in|see)?\\s*\`?(${ID_CORE})\`?\\s*((?:第\\s*\\d+(?:\\s*[–~～-]\\s*\\d+)?\\s*步|steps?\\s+\\d+(?:\\s*[–~-]\\s*\\d+)?))?\\s*(?:[（(][^）)]*[）)])?\\s*[。.]?$`, 'i');

const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
const isBlank = (l) => !l.trim();
const isTable = (l) => l.trim().startsWith('|');
const unbold = (s) => s.replace(/^\*\*(.+?)\*\*/, '$1');

const OPEN = { '(': ')', '（': '）' };
const QUOTES = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’', '「': '」', '『': '』' };
/**
 * Where a bracketed group ends: `i` itself when no group opens at `i`, the index after its closing bracket when one
 * does, or -1 when it does not close. Brackets nest, either width closes either, brackets inside quotes do not
 * count, and inside quotes a backslash escapes the next character (`"a \" b"` is one string).
 */
export function argsEnd(text, i) {
  if (!OPEN[text[i]]) return i;
  let depth = 0, quote = null;
  for (let k = i; k < text.length; k++) {
    const ch = text[k];
    if (quote) {
      if (ch === '\\') k++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (QUOTES[ch]) quote = QUOTES[ch];
    else if (OPEN[ch]) depth++;
    else if (ch === ')' || ch === '）') { if (--depth === 0) return k + 1; }
  }
  return -1;
}

// The inline reference grammar (PLAN-CHECK.md, "Actions"):
//   value     = [lead] name [args] [selection] [tail]
//   lead      = "same as" | "as in" | "see" | "repeat" | "同" | "重复"
//   name      = a route defined with steps, or a scenario ID; optionally in backticks
//   args      = a bracketed group right after the name (see argsEnd)
//   selection = "step N" | "steps N–M" | "第 N[–M] 步"
//   tail      = free text after a space or separator, naming no step and no other route or scenario
const REF_LEAD_RE = /^\s*(?:(?:same as|as in|see|repeat)\s+|同\s*|重复\s*)?/i;
const REF_NAME_RE = /^(`)?([A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)*(?:\.[A-Za-z0-9]+)*)(?![A-Za-z0-9-])/;
const SELECTION_RE = /^\s*(?:第\s*(\d+)(?:\s*[–~～-]\s*(\d+))?\s*步|steps?\s+(\d+)(?:\s*[–~-]\s*(\d+))?)/i;
const NAME_TOKEN_RE = /(?<![A-Za-z0-9-])[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)*(?:\.[A-Za-z0-9]+)*(?![A-Za-z0-9-])/g;

/**
 * Parse an inline Actions value by the reference grammar. `known(name)` says whether a name is a route with steps
 * or a scenario. Returns null when the value names nothing known (it is not a reference), { name, wanted } for a
 * reference (`wanted` null for every step), or { name?, error } when it names something but cannot be read.
 */
export function parseRef(text, known) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const others = (s, except) => [...s.matchAll(NAME_TOKEN_RE)].map((m) => m[0]).filter((n) => n !== except && known(n));
  let i = flat.match(REF_LEAD_RE)[0].length;
  const nm = flat.slice(i).match(REF_NAME_RE);
  if (!nm || !known(nm[2])) {
    const named = others(flat);
    return named.length ? { name: named[0], error: `names ${named[0]} but does not start with it; a reference must open the value` } : null;
  }
  const name = nm[2];
  i += nm[0].length;
  if (nm[1]) { if (!flat.startsWith(nm[1], i)) return { name, error: `opens ${nm[1]} before ${name} and does not close it there` }; i += nm[1].length; }
  const close = argsEnd(flat, i);
  if (close < 0) return { name, error: `opens a parameter list after ${name} that does not close (a bracket or quote is left open)` };
  i = close;
  let wanted = null;
  const sel = flat.slice(i).match(SELECTION_RE);
  if (sel) {
    const a = +(sel[1] ?? sel[3]), b = +(sel[2] ?? sel[4] ?? a);
    wanted = Array.from({ length: Math.max(a, b) - a + 1 }, (_, k) => a + k);
    i += sel[0].length;
  }
  const tail = flat.slice(i);
  if (tail && !/^[\s,，;；。.、:：]/.test(tail)) return { name, error: `has "${tail.slice(0, 20)}" right after ${name}${sel ? ' and its steps' : ''}` };
  for (let k = 0; k < tail.length; k++) {
    if (!OPEN[tail[k]]) continue;
    const end = argsEnd(tail, k);
    if (end < 0) return { name, error: `leaves a bracket or quote open after ${name}` };
    k = end - 1;
  }
  if (stepRefs(tail).length) return { name, error: `names steps again after ${name}${sel ? ' and its selection' : ''} ("${tail.trim().slice(0, 30)}"); name them once, right after the reference` };
  const extra = others(tail, name);
  if (extra.length) return { name, error: `names ${extra[0]} after ${name}; a value takes steps from one reference` };
  return { name, wanted };
}

/** Step numbers a piece of text names ("step 3", "steps 2–4", or the localized form), expanded. */
export function stepRefs(text) {
  const out = [];
  for (const re of STEP_REF_RES) {
    for (const m of text.matchAll(re)) {
      const a = +m[1], b = m[2] ? +m[2] : a;
      for (let n = a; n <= Math.max(a, b); n++) out.push(n);
    }
  }
  return [...new Set(out)].sort((x, y) => x - y);
}

function splitCells(line) {
  const s = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|\s*$/, '');
  const out = [];
  let cur = '', tick = false;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch === '\\' && s[k + 1] === '|') { cur += '|'; k++; continue; }
    if (ch === '`') tick = !tick;
    if (ch === '|' && !tick) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const markersIn = (s) => [...s.matchAll(MARKER_RE)].map((m) => m[1]);
const coversList = (s) => s.replace(/[`*]/g, '').split(/[\s,，、;；]+/).filter((x) => x && !/^[—–-]+$/.test(x));

/** Parse Actions body lines into steps; a "6–13." line is not a list item and is flagged. */
function parseSteps(body) {
  const steps = [];
  let stepIndent = null, rangeLines = [];
  for (const { text, line } of body) {
    const m = text.match(STEP_RE);
    if (m && (stepIndent === null || indentOf(text) === stepIndent)) {
      stepIndent = indentOf(text);
      const a = +m[2], b = m[3] ? +m[3] : null;
      if (b !== null) rangeLines.push(line);
      const count = b !== null && b >= a ? b - a + 1 : 1;
      for (let k = 0; k < count; k++) steps.push({ text: m[4].trim(), line, ...(b !== null && { written: `${a}–${b}` }) });
    } else if (steps.length && !isBlank(text)) {
      steps[steps.length - 1].text += '\n' + text.trim();
    }
  }
  return { steps: steps.map((s, i) => ({ n: i + 1, ...s })), rangeLines };
}

/**
 * Parse plan text into { handoff, nodes, byId, rows, named, refs, findings }. Nodes are scenario blocks
 * (headings whose text starts with an ID); rows are variant-table rows. Only the restricted layout of
 * PLAN-FORMAT.md is read: list-item fact labels, a numbered Actions list, and a Variant table.
 */
export function parsePlan(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const findings = [];
  const add = (rule, line, id, message) => findings.push({ rule, level: RULES[rule][0], line, id, message });

  const code = [];
  let fence = null;
  lines.forEach((l, i) => {
    const m = l.match(/^\s*(```+|~~~+)/);
    if (m) { code[i] = true; if (!fence) fence = m[1]; else if (m[1].startsWith(fence)) fence = null; return; }
    code[i] = !!fence;
  });

  const handoff = lines.some((l, i) => !code[i] && l.includes(HANDOFF));

  // Headings and the scenario tree.
  const headings = [];
  lines.forEach((l, i) => {
    if (code[i]) return;
    const m = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (m) headings.push({ level: m[1].length, text: m[2], line: i + 1, idx: i });
  });
  const nodes = [], stack = [];
  headings.forEach((h, k) => {
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
    const idm = h.text.match(HEADING_ID_RE);
    const end = k + 1 < headings.length ? headings[k + 1].idx : lines.length;
    if (idm) {
      const top = stack[stack.length - 1];
      const node = {
        id: idm[1], title: h.text.slice(idm[0].length).trim(), level: h.level, line: h.line,
        parent: top?.node ?? null, children: [], fields: {}, rows: [], markers: markersIn(h.text.slice(idm[0].length)),
        start: h.idx + 1, end,
      };
      if (node.parent) node.parent.children.push(node);
      nodes.push(node);
      stack.push({ level: h.level, node });
    } else stack.push({ level: h.level, node: null });
  });

  // Named definitions: **NAME** or **NAME(params)** outside fact labels; a numbered list right after it gives steps.
  const named = new Map();
  lines.forEach((l, i) => {
    if (code[i]) return;
    const m = l.match(NAMED_DEF_RE);
    if (!m || named.has(m[1]) || STATUS_TOKENS.has(m[1]) || !(/[-\d]/.test(m[1]) || m[2])) return;
    const def = { name: m[1], line: i + 1, text: l.trim(), steps: [] };
    let j = i + 1;
    while (j < lines.length && isBlank(lines[j])) j++;
    if (j < lines.length && !LIST_RE.test(lines[j]) && STEP_RE.test(lines[j]) && indentOf(lines[j]) === 0) {
      const body = [];
      while (j < lines.length && !/^#{1,6}\s/.test(lines[j]) && (STEP_RE.test(lines[j]) || (indentOf(lines[j]) > 0 && !isBlank(lines[j])))) body.push({ text: lines[j], line: ++j });
      def.steps = parseSteps(body).steps;
    }
    named.set(m[1], def);
  });

  // Block contents: fields, variant tables, stray markers.
  for (const node of nodes) {
    const ownEnd = node.children.length ? Math.min(node.end, node.children[0].line - 1) : node.end;
    let i = node.start;
    const setField = (name, value) => {
      if (node.fields[name]) return add('duplicate-id', value.line, node.id, `${node.id} defines ${name} twice; the first is used`);
      node.fields[name] = value;
    };
    while (i < node.end) {
      const l = lines[i];
      if (code[i] || isBlank(l)) { i++; continue; }
      if (isTable(l)) {
        const tl = [];
        while (i < node.end && isTable(lines[i])) tl.push({ text: lines[i], line: ++i });
        parseTable(node, tl);
        continue;
      }
      const lm = l.match(LIST_RE);
      const label = lm && unbold(lm[2]).match(LABEL_RE);
      if (label) {
        const ind = lm[1].length, body = [];
        let j = i + 1;
        while (j < node.end) {
          const t = lines[j];
          if (isBlank(t)) {
            let k = j; while (k < node.end && isBlank(lines[k])) k++;
            if (k < node.end && indentOf(lines[k]) > ind) { j = k; continue; }
            break;
          }
          const lazy = !LIST_RE.test(t) && !isTable(t) && !STEP_RE.test(t) && !isBlank(lines[j - 1]);
          if (indentOf(t) > ind || (lazy && indentOf(t) <= ind && !LIST_RE.test(t))) { body.push({ text: t, line: j + 1 }); j++; continue; }
          break;
        }
        setField(label[1], makeField(label[1], label[2].replace(/^\*\*\s*/, ''), body, i + 1));
        i = j;
        continue;
      }
      if (!lm && !STEP_RE.test(l)) {
        const pm = l.match(PARA_LABEL_RE);
        if (pm) {
          const name = pm[1] ?? pm[3];
          const body = [];
          let j = i + 1;
          while (j < node.end && !isBlank(lines[j]) && !LIST_RE.test(lines[j]) && !isTable(lines[j])) body.push({ text: lines[j], line: ++j });
          add('field-not-list-item', i + 1, node.id, `${name} is written as a paragraph, not a list item`);
          setField(name, makeField(name, pm[2] ?? pm[4], body, i + 1));
          i = j;
          continue;
        }
      }
      i++;
    }
    // Stray markers anywhere in the block's own text except the heading and variant ID cells.
    for (let k = node.start; k < ownEnd; k++) {
      if (code[k]) continue;
      const t = isTable(lines[k]) ? splitCells(lines[k]).slice(1).join(' | ') : lines[k];
      for (const mk of markersIn(t)) add('marker-not-beside-id', k + 1, node.id, `${mk} in the body of ${node.id}; put it beside the ID it holds`);
    }
  }

  function makeField(name, inline, body, line) {
    const f = { name, line, inline: inline.trim(), text: [inline.trim(), ...body.map((b) => b.text.trim())].filter(Boolean).join('\n') };
    if (name === 'Actions') {
      const { steps, rangeLines } = parseSteps(body);
      f.steps = steps;
      f.rangeLines = rangeLines;
    }
    if (name === 'Covers') f.ids = coversList(f.text);
    return f;
  }

  function parseTable(node, tl) {
    const head = splitCells(tl[0].text).map((c) => c.replace(/[*`]/g, ''));
    if (head[0] !== 'Variant') return;
    const hasCovers = head[3] === 'Covers';
    for (const r of tl.slice(1)) {
      const c = splitCells(r.text);
      if (c.every((x) => /^:?-+:?$/.test(x))) continue;
      const idCell = c[0] ?? '';
      const token = idCell.replace(/[*`]/g, '').trim().split(/\s+/)[0] ?? '';
      node.rows.push({
        id: token, idValid: ROW_ID_RE.test(token), base: node, line: r.line, markers: markersIn(idCell),
        condition: c[1] ?? '', expected: c[2] ?? '', covers: hasCovers ? coversList(c[3] ?? '') : [],
      });
    }
  }

  const byId = new Map();
  const allIds = [...nodes.map((n) => ({ id: n.id, line: n.line })), ...nodes.flatMap((n) => n.rows.filter((r) => r.idValid).map((r) => ({ id: r.id, line: r.line })))];
  for (const { id, line } of allIds) {
    if (byId.has(id)) add('duplicate-id', line, id, `${id} is already defined at line ${byId.get(id).line}`);
    else byId.set(id, { id, line });
  }
  for (const n of nodes) byId.set(n.id, n);
  for (const n of nodes) for (const r of n.rows) if (r.idValid && !byId.get(r.id)?.children) byId.set(r.id, r);

  // References to IDs anywhere in the plan, with their positions.
  const prefixes = [...new Set(nodes.map((n) => n.id.split('-')[0]))];
  const refs = [];
  if (prefixes.length) {
    const re = new RegExp(`(?<![A-Za-z0-9_.-])((?:${prefixes.map(esc).join('|')})-[A-Za-z0-9*]+(?:-[A-Za-z0-9*]+)*(?:\\.[A-Za-z0-9*]+)?)(?:\\s*[–~～]\\s*([A-Za-z0-9]+))?`, 'g');
    const headingAt = new Map(nodes.map((n) => [n.line, n]));
    const rowAt = new Map(nodes.flatMap((n) => n.rows.map((r) => [r.line, r])));
    lines.forEach((l, i) => {
      if (code[i]) return;
      let t = l;
      const h = headingAt.get(i + 1), r = rowAt.get(i + 1);
      if (h) t = h.title;
      if (r) t = splitCells(l).slice(1).join(' | ');
      for (const m of t.matchAll(re)) refs.push({ token: m[1], rangeEnd: m[2] ?? null, line: i + 1, row: r ?? null });
    });
  }

  return { handoff, nodes, byId, named, refs, findings, lines };
}

// ---------- resolve ----------

const ancestors = (n) => { const out = []; for (let p = n.parent; p; p = p.parent) out.push(p); return out; };

/** Build the resolver over a parsed plan: effective facts per node and per variant row, with their origin. */
function resolver(plan) {
  const memo = new Map(), busy = new Set();
  const actionRefs = new Map();

  function pointer(field) {
    if (field.name === 'Actions') {
      const ref = actionRef(field);
      return ref?.copy ? { id: ref.name, steps: ref.wanted } : null;
    }
    if (field.text.includes('\n')) return null;
    const m = field.text.match(POINTER_RE);
    if (!m || !plan.byId.has(m[1])) return null;
    return { id: m[1], steps: m[2] ? stepRefs(m[2]) : null };
  }

  /** Effective value of one fact for a node: { text, from, origin, via?, steps? } or null. */
  function fact(node, name) {
    const key = `${node.id}|${name}`;
    if (memo.has(key)) return memo.get(key);
    if (busy.has(key)) return null;
    busy.add(key);
    let v = null;
    const f = node.fields[name];
    const ptr = f && pointer(f);
    if (f && ptr && ancestors(node).some((a) => a.id === ptr.id) && !ptr.steps) {
      v = inherited(node, name);
    } else if (f && ptr) {
      const target = plan.byId.get(ptr.id);
      const tv = target.children ? fact(target, name) : variantFacts(target)?.facts[name];
      if (tv) v = { ...tv, origin: 'reference', via: ptr.id, note: f.text, from: tv.from, line: tv.line };
      if (tv && name === 'Actions') {
        v.steps = subset(tv.steps, ptr.steps);
        // A pointer that names steps takes only those, so the text holds those steps and no others.
        if (tv.steps && ptr.steps) v.text = v.steps.map((s) => `${s.n}. ${s.text}`).join('\n');
      }
    } else if (f) {
      v = { text: f.text, from: node.id, line: f.line, origin: 'own' };
      if (name === 'Actions' && f.steps.length) v.steps = f.steps;
      else if (name === 'Actions') { const r = referencedSteps(f); v.steps = r?.steps ?? null; if (r) v.stepsFrom = r.via; }
    } else v = inherited(node, name);
    busy.delete(key);
    memo.set(key, v);
    return v;
  }

  function inherited(node, name) {
    if (!node.parent) return null;
    const pv = fact(node.parent, name);
    return pv && { ...pv, origin: pv.origin === 'own' ? 'inherited' : pv.origin };
  }

  const subset = (steps, wanted) => (steps && wanted ? steps.filter((s) => wanted.includes(s.n)) : steps);
  const lacking = (steps, wanted) => (wanted ?? []).filter((n) => !steps.some((s) => s.n === n));
  const actionsOf = (target) => (target.children ? fact(target, 'Actions') : variantFacts(target)?.facts.Actions);

  /** Steps the node's own Actions reference names that the scenario or route it points at lacks: { via, missing: [n], has } or null. */
  function stepGaps(node) {
    const ref = inlineRef(node.fields.Actions);
    const missing = ref?.steps ? lacking(ref.steps, ref.wanted) : [];
    return missing.length ? { via: ref.via, missing, has: ref.steps.length } : null;
  }

  const knownRef = (name) => !!(plan.named.get(name)?.steps.length || plan.byId.has(name));

  function actionRef(field) {
    if (!field || field.steps.length) return null;
    if (!actionRefs.has(field)) {
      const ref = parseRef(field.text, knownRef);
      // The pointer form selects fact-copy semantics only after the Actions grammar validates it.
      const copy = ref && !ref.error && plan.byId.has(ref.name)
        && !field.text.includes('\n') && POINTER_RE.test(field.text);
      actionRefs.set(field, copy ? { ...ref, copy } : ref);
    }
    return actionRefs.get(field);
  }

  /**
   * The route or scenario a valid inline Actions value names: { via, steps, wanted }.
   * `steps` are the source's (null when it has none), `wanted` the step numbers selected, or null for all of them.
   */
  function inlineRef(field) {
    const r = actionRef(field);
    if (!r || r.error) return null;
    const def = r.copy ? null : plan.named.get(r.name);
    const steps = def?.steps.length ? def.steps : actionsOf(plan.byId.get(r.name))?.steps ?? null;
    return { via: r.name, steps, wanted: r.wanted };
  }

  /** Why the node's own inline Actions reference cannot be read. */
  function refProblem(node) {
    return actionRef(node.fields.Actions)?.error;
  }

  /** { steps, via } of an inline Actions value that names a route or another scenario; null when there are none to take. */
  function referencedSteps(field) {
    const ref = inlineRef(field);
    return ref?.steps ? { steps: subset(ref.steps, ref.wanted), via: ref.via } : null;
  }

  const executable = (node) => !!fact(node, 'Actions') || !node.children.length;

  function statusOf(node) {
    return [node, ...ancestors(node)].flatMap((n) => n.markers.map((token) => ({ token, from: n.id })));
  }

  function coversOf(node) {
    for (const n of [node, ...ancestors(node)]) if (n.fields.Covers) return { ids: n.fields.Covers.ids, from: n.id };
    return { ids: [], from: null };
  }

  // Rows take their step from the row, else from the previous row of the same table.
  const rowSteps = new Map();
  for (const n of plan.nodes) {
    let prev = null;
    for (const r of n.rows) {
      const own = stepRefs(r.condition);
      if (own.length) rowSteps.set(r, { steps: own, source: 'row' });
      else if (prev) rowSteps.set(r, { steps: prev.steps, source: 'previous-row', from: prev.from ?? prev.id });
      else rowSteps.set(r, { steps: [], source: null });
      const s = rowSteps.get(r);
      prev = { steps: s.steps, id: r.id, from: s.source === 'previous-row' ? s.from : r.id };
    }
  }

  /** The variant a row starts from: a full sibling ID in its condition, or a sibling's bare suffix. */
  function startOf(row) {
    const base = row.base;
    const full = [...row.condition.matchAll(new RegExp(`(?<![A-Za-z0-9_.-])${esc(base.id)}\\.[A-Za-z0-9]+`, 'g'))].map((m) => m[0]).filter((x) => x !== row.id);
    if (full.length) return { id: full[0], exists: plan.byId.has(full[0]) };
    const sibs = base.rows.filter((s) => s !== row && s.idValid && s.id.startsWith(base.id + '.') && base.rows.indexOf(s) < base.rows.indexOf(row));
    for (const s of sibs) {
      const sfx = s.id.slice(base.id.length + 1);
      if (new RegExp(`(?<![A-Za-z0-9])${esc(sfx)}(?![A-Za-z0-9])`).test(row.condition)) return { id: s.id, exists: true, bySuffix: true };
    }
    return null;
  }

  const vmemo = new Map();
  /** Resolved facts of a variant row: the base's (or start variant's) facts with this row's change and Expected Results. */
  function variantFacts(row) {
    if (vmemo.has(row)) return vmemo.get(row);
    vmemo.set(row, null);
    const start = startOf(row);
    const startRow = start?.exists ? plan.byId.get(start.id) : null;
    const from = startRow && !startRow.children ? variantFacts(startRow) : null;
    const baseFacts = from ? from.facts : Object.fromEntries(FACTS.map((f) => [f, fact(row.base, f)]));
    const facts = {};
    for (const f of FACTS) {
      const v = baseFacts[f];
      facts[f] = v && { ...v, origin: v.from === row.id ? 'own' : 'inherited' };
    }
    const st = rowSteps.get(row);
    if (facts.Actions?.steps) {
      facts.Actions.steps = facts.Actions.steps.map((s) => (st.steps.includes(s.n)
        ? { ...s, changes: [...(s.changes ?? []), { variant: row.id, text: row.condition }] }
        : s));
    }
    facts['Expected Results'] = row.expected.trim() ? { text: row.expected.trim(), from: row.id, line: row.line, origin: 'variant-row' } : null;
    const baseCovers = from ? from.covers : coversOf(row.base);
    const covers = { ids: [...new Set([...baseCovers.ids, ...row.covers])], from: [...new Set([...(from ? from.covers.from : baseCovers.from ? [baseCovers.from] : []), ...(row.covers.length ? [row.id] : [])])] };
    const status = [...(from ? from.status : statusOf(row.base)), ...row.markers.map((token) => ({ token, from: row.id }))];
    const out = { facts, covers, status, start, steps: st };
    vmemo.set(row, out);
    return out;
  }

  return { fact, executable, statusOf, coversOf, variantFacts, startOf, rowSteps, pointer, stepGaps, refProblem };
}

/** Every executable ID with its resolved facts, status and covers. */
export function resolvePlan(plan, { planPath = null, planText = null } = {}) {
  const R = resolver(plan);
  const ids = [], groups = [];
  for (const n of plan.nodes) {
    if (!R.executable(n)) { groups.push({ id: n.id, line: n.line, title: n.title, children: n.children.map((c) => c.id) }); }
    else {
      const facts = Object.fromEntries(FACTS.map((f) => [f, R.fact(n, f)]));
      const cov = R.coversOf(n);
      ids.push({ id: n.id, kind: 'scenario', title: n.title, line: n.line, parent: n.parent?.id ?? null, status: R.statusOf(n), facts, covers: { ids: cov.ids, from: cov.from ? [cov.from] : [] } });
    }
    for (const r of n.rows) {
      if (!r.idValid) continue;
      const v = R.variantFacts(r);
      ids.push({
        id: r.id, kind: 'variant', title: null, line: r.line, parent: n.id, status: v.status, facts: v.facts, covers: v.covers,
        variant: {
          base: n.id, startsFrom: v.start?.exists ? v.start.id : null, change: r.condition, step: v.steps.steps,
          stepSource: v.steps.source, ...(v.steps.source === 'previous-row' && { stepFrom: v.steps.from }), expectedResults: r.expected,
        },
      });
    }
  }
  return {
    format: RESOLVED_FORMAT,
    plan: { path: planPath, sha256: planText === null ? null : crypto.createHash('sha256').update(planText).digest('hex') },
    handoff: HANDOFF,
    ids,
    groups,
  };
}

// ---------- lint ----------

const THRESHOLD_RE = /business threshold:\s*none specified|\d+(?:\.\d+)?\s*(?:ms|毫秒|秒|分钟|小时|sec(?:ond)?s?|min(?:ute)?s?|hours?|[smh])(?![A-Za-z])/i;
const LIFECYCLE_RE = /(?<![A-Za-z])(retain|restore|delete)(?![A-Za-z])/;
const WRITE_CLAUSE_RE = /^(?:写入?|writes?|written|外部效果|external(?:\s+effects?)?)\s*(?:[（(][^）)]*[）)])?\s*[:：]?\s*(.*)$/i;
const NONE_RE = /^(?:`?none`?|无|n\/a|[—–-])(?:$|[\s（(。.,，;；])/i;

/** Clauses of a footprint that name a write or external effect. */
function writeClauses(text) {
  return text.split(/[；;。\n]/).map((c) => c.trim().replace(/^[-*+]\s+/, '').replace(/\*\*/g, ''))
    .map((c) => c.match(WRITE_CLAUSE_RE)).filter((m) => m && m[1].trim() && !NONE_RE.test(m[1].trim())).map((m) => m[0]);
}

/** Items of a value for the rewrite comparison: list entries and clauses. */
function items(text) {
  return text.split(/[；;。\n]+/).map((s) => s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()).filter((s) => s.replace(/\s/g, '').length >= 2);
}
const norm = (s) => s.replace(/[\s*`。.]/g, '');
// An item counts as kept when the new value contains it, or its text before a trailing parenthetical.
const kept = (now, item) => now.includes(norm(item)) || now.includes(norm(item.replace(/\s*[（(][^（()）]*[）)]\s*$/, '')));

/** Lint a parsed plan. Returns findings sorted by line; errors exit non-zero in the CLI. */
export function lintPlan(plan) {
  if (!plan.handoff) return [{ rule: 'not-v1', level: 'error', line: 1, id: null, message: `no "${HANDOFF}" declaration; this tool reads only v1 plans, nothing else was checked` }];
  const out = [...plan.findings];
  const add = (rule, line, id, message) => out.push({ rule, level: RULES[rule][0], line, id, message });
  const R = resolver(plan);

  for (const n of plan.nodes) {
    const exe = R.executable(n);
    if (exe) {
      const missing = REQUIRED.filter((f) => !R.fact(n, f)?.text?.trim());
      if (missing.length) add('missing-anchor', n.line, n.id, `${n.id} resolves without ${missing.join(', ')}`);
    }
    const a = n.fields.Actions;
    if (a) {
      for (const l of a.rangeLines) add('actions-not-numbered', l, n.id, `a step written as a range ("N–M.") is not a list item; write each step`);
      const problem = R.refProblem(n);
      if (problem) add('reference-unparsed', a.line, n.id, `Actions of ${n.id} ${problem}, so which steps it takes cannot be read`);
      else if (!a.steps.length && !R.pointer(a) && !R.fact(n, 'Actions')?.steps) add('actions-not-numbered', a.line, n.id, `Actions of ${n.id} is not a numbered list and names no route or scenario whose steps it takes`);
      const gap = R.stepGaps(n);
      if (gap) add('reference-step-range', a.line, n.id, `Actions of ${n.id} names step ${gap.missing.join(', ')} of ${gap.via}, which has ${gap.has} steps`);
    }
    const oracle = n.fields['Oracle / Expected Authority'];
    if (oracle && /(?<![\w-])target-code(?![\w-])/.test(oracle.text)) add('oracle-target-code', oracle.line, n.id, `Oracle of ${n.id} names target-code: a threshold, limit, boundary or state change needs its value from a document or the user; mark it NEEDS-DECISION until one gives it`);
    const o = n.fields.Observes;
    if (o && !R.pointer(o) && !THRESHOLD_RE.test(o.text)) add('observes-threshold', o.line, n.id, `Observes of ${n.id} states no time threshold and not "business threshold: none specified"`);
    const fp = n.fields['State Footprint'];
    if (fp && !R.pointer(fp)) {
      const writes = writeClauses(fp.text);
      const refText = [...plan.named.values()].filter((d) => new RegExp(`(?<![A-Za-z0-9-])${esc(d.name)}(?![A-Za-z0-9-])`).test(fp.text)).map((d) => d.text).join('\n');
      if (writes.length && !LIFECYCLE_RE.test(fp.text) && !LIFECYCLE_RE.test(refText)) add('footprint-lifecycle', fp.line, n.id, `State Footprint of ${n.id} writes ("${writes[0].slice(0, 40)}") but names no retain, restore or delete`);
    }
    if (n.parent && n.id.includes('.') && !n.id.startsWith(n.parent.id + '.')) add('variant-id-prefix', n.line, n.id, `${n.id} sits under ${n.parent.id} but does not start with "${n.parent.id}."`);
    for (const [name, f] of Object.entries(n.fields)) {
      if (REWRITE_EXEMPT.has(name) || !n.parent) continue;
      const ptr = R.pointer(f);
      if (ptr && ancestors(n).some((x) => x.id === ptr.id)) continue;
      const pv = R.fact(n.parent, name);
      if (!pv?.text) continue;
      const now = norm(ptr ? R.fact(n, name)?.text ?? '' : f.text);
      const dropped = items(pv.text).filter((it) => !kept(now, it));
      if (dropped.length) add('field-rewrite', f.line, n.id, `${n.id} rewrites ${name} from ${pv.from}; dropped: ${dropped.map((d) => `"${d.length > 60 ? d.slice(0, 57) + '...' : d}"`).join('; ')}`);
    }

    const baseSteps = R.fact(n, 'Actions')?.steps;
    for (const r of n.rows) {
      const shown = r.idValid ? r.id : (r.id || '(empty)');
      if (!r.idValid || !r.id.startsWith(n.id + '.')) add('variant-id-prefix', r.line, n.id, `variant "${shown}" does not start with "${n.id}."`);
      if (!r.expected.trim() || /^[—–-]+$/.test(r.expected.trim())) add('variant-no-expected', r.line, shown, `variant ${shown} has empty Expected Results`);
      if (!exe) add('missing-anchor', r.line, shown, `variant ${shown} varies ${n.id}, which has no Actions`);
      const st = R.rowSteps.get(r);
      if (st.source === 'row' && baseSteps) {
        const over = st.steps.filter((s) => s > baseSteps.length);
        if (over.length) add('variant-step-range', r.line, shown, `variant ${shown} names step ${over.join(', ')}, but ${n.id} has ${baseSteps.length} steps`);
      }
      const start = R.startOf(r);
      if (start && !start.exists) add('start-variant-missing', r.line, shown, `variant ${shown} starts from ${start.id}, which does not exist`);
      if (st.source === null && !start) add('variant-step-unclear', r.line, shown, `variant ${shown} names no step and no earlier row gives one`);
    }
  }

  // ID references.
  const known = [...plan.byId.keys()];
  const startRefs = new Set(plan.nodes.flatMap((n) => n.rows.map((r) => R.startOf(r)).filter(Boolean).map((s) => s.id)));
  for (const ref of plan.refs) {
    const ends = [ref.token];
    if (ref.rangeEnd) {
      const cut = ref.token.includes('.') ? ref.token.lastIndexOf('.') : ref.token.lastIndexOf('-');
      const last = ref.token.slice(cut + 1);
      const end = /^\d+$/.test(ref.rangeEnd) && /\D\d+$/.test(last) ? last.replace(/\d+$/, ref.rangeEnd) : ref.rangeEnd;
      ends.push(ref.token.slice(0, cut + 1) + end);
    }
    for (const t of ends) {
      if (ref.row && startRefs.has(t)) continue;
      if (t.includes('*')) {
        const re = new RegExp('^' + esc(t).replace(/\\\*/g, '[A-Za-z0-9-]*') + '$');
        if (!known.some((k) => re.test(k))) add('unknown-id', ref.line, null, `wildcard ${t} matches no scenario or variant`);
      } else if (!plan.byId.has(t)) add('unknown-id', ref.line, null, `${t} is referenced but not defined`);
    }
  }
  return out.sort((x, y) => x.line - y.line || x.rule.localeCompare(y.rule));
}

// ---------- coverage ----------

/**
 * Reconcile resolved Covers with an inventory ({ items: [{ id, kind, name }] }). An item is planned once an
 * executable ID covers it; a variant row is not listed for an item its base already covers.
 */
export function planCoverage(resolved, inventory) {
  const items = inventory.items;
  const known = new Set(items.map((i) => i.id));
  const byId = new Map(resolved.ids.map((r) => [r.id, r]));
  const coveredBy = new Map(items.map((i) => [i.id, []]));
  const unknown = new Map();
  for (const r of resolved.ids) {
    const base = r.kind === 'variant' ? byId.get(r.variant.startsFrom ?? r.variant.base) : null;
    for (const c of r.covers.ids) {
      if (!known.has(c)) { if (!unknown.has(c)) unknown.set(c, []); if (!base?.covers.ids.includes(c)) unknown.get(c).push(r.id); continue; }
      if (base?.covers.ids.includes(c)) continue;
      coveredBy.get(c).push(r.id);
    }
  }
  const held = (id) => byId.get(id).status.length > 0;
  const kinds = {};
  for (const kind of ['operation', 'control']) {
    const ofKind = items.filter((i) => i.kind === kind);
    if (!ofKind.length) continue;
    const planned = ofKind.filter((i) => coveredBy.get(i.id).length);
    kinds[kind] = { planned: planned.length, total: ofKind.length, uncovered: ofKind.filter((i) => !coveredBy.get(i.id).length).map((i) => i.id) };
  }
  return {
    ...kinds,
    uncovered: items.filter((i) => !coveredBy.get(i.id).length).map((i) => i.id),
    unknownCovers: [...unknown].map(([id, declaredBy]) => ({ id, declaredBy })),
    withoutCovers: resolved.ids.filter((r) => !r.covers.ids.length).map((r) => r.id),
    heldOnly: items.filter((i) => coveredBy.get(i.id).length && coveredBy.get(i.id).every(held)).map((i) => i.id),
    coveredBy: Object.fromEntries(coveredBy),
  };
}

const mdCell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The generated coverage map in Markdown: one table per kind, uncovered rows marked. */
export function coverageMarkdown(cov, inventory, resolved) {
  const out = [`<!-- generated by plan-check coverage from ${resolved.plan.path ?? 'plan'} sha256 ${resolved.plan.sha256 ?? '?'}; do not edit -->`];
  for (const kind of ['operation', 'control']) {
    const ofKind = inventory.items.filter((i) => i.kind === kind);
    if (!ofKind.length) continue;
    out.push('', `${kind}s: ${cov[kind].planned}/${cov[kind].total} planned`, '', '| Item | Name | Covered by |', '|---|---|---|');
    for (const i of ofKind) out.push(`| \`${mdCell(i.id)}\` | ${mdCell(i.name)} | ${cov.coveredBy[i.id].length ? cov.coveredBy[i.id].join(', ') : '**no scenario**'} |`);
  }
  if (cov.unknownCovers.length) out.push('', `Covers not in the inventory: ${cov.unknownCovers.map((u) => `\`${u.id}\` (${u.declaredBy.join(', ')})`).join('; ')}`);
  return out.join('\n') + '\n';
}

export function coverageLines(cov) {
  const lines = [];
  for (const kind of ['operation', 'control']) if (cov[kind]) lines.push(`${kind}s ${cov[kind].planned}/${cov[kind].total} planned${cov[kind].uncovered.length ? `; no scenario covers: ${cov[kind].uncovered.join(', ')}` : ''}`);
  if (cov.unknownCovers.length) lines.push(`covers not in inventory: ${cov.unknownCovers.map((u) => `${u.id} (${u.declaredBy.join(', ')})`).join('; ')}`);
  if (cov.heldOnly.length) lines.push(`covered only by held (NEEDS-DECISION/BLOCKED) IDs: ${cov.heldOnly.join(', ')}`);
  if (cov.withoutCovers.length) lines.push(`executable IDs without Covers (listed, not an error): ${cov.withoutCovers.join(', ')}`);
  return lines;
}
