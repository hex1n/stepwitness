// Pure branch accounting. No artifact content is executed.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";

const schema = JSON.parse(fs.readFileSync(new URL("../branch-schema.json", import.meta.url))).$defs;
const outcomes = schema.result.properties.status.enum;
const refPattern = new RegExp(schema.key.pattern);
const text = s => typeof s === "string" && s.trim().length > 0;
const object = x => x && typeof x === "object" && !Array.isArray(x);
const scenario = key => key.split(".")[0];

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function fields(row, kind) {
  const { required, properties } = schema[kind];
  check(object(row) && required.every(k => Object.hasOwn(row, k)), "Missing " + kind + " fields");
  if (kind === "result") check(row.evidence || (row.status === "BLOCKED" && (row.tried || row.limit)), "Missing result evidence");
  for (const [k, v] of Object.entries(row)) {
    check(Object.hasOwn(properties, k), "Unexpected " + kind + " field " + k);
    const spec = properties[k];
    const valid = (type, value) => {
      if (type.$ref === "#/$defs/facts") return object(value) && Object.keys(value).length > 0 &&
        Object.entries(value).every(([field, x]) => text(field) && (text(x) || Number.isFinite(x) || typeof x === "boolean"));
      if (type.type === "integer") return Number.isSafeInteger(value) && value >= type.minimum;
      if (type.type === "object") return object(value);
      if (type.enum) return type.enum.includes(value);
      if (type.type === "boolean") return typeof value === "boolean";
      if (type.$ref === "#/$defs/entry") return schema.entry.enum.includes(value);
      return text(value) && (type.$ref !== "#/$defs/key" || refPattern.test(value));
    };
    const ok = spec.type === "array" ? Array.isArray(v) && new Set(v).size === v.length &&
      v.every(item => valid(spec.items, item)) : valid(spec, v);
    check(ok, "Invalid " + kind + " field " + k + " for " + (row.key ?? kind));
  }
}

function ordered(plan, keys) {
  const done = new Set();
  const visiting = new Set();
  function visit(key) {
    if (done.has(key)) return;
    check(plan.has(key), "Unknown prerequisite " + key);
    check(!visiting.has(key), "Cyclic prerequisite " + key);
    visiting.add(key);
    for (const dep of plan.get(key).after ?? []) visit(dep);
    visiting.delete(key);
    done.add(key);
  }
  for (const key of keys) visit(key);
  return [...done];
}

export function validatePlan(rows, scenarios) {
  check(Array.isArray(rows) && rows.length, "Expected a nonempty branch plan array");
  const plan = new Map();
  const uncovered = new Map(scenarios.map(s => [s.id, new Set(s.rules ?? [])]));
  const owners = new Map(scenarios.map(s => [s.id, s.rules ?? []]));
  const missing = new Set(owners.keys());
  for (const row of rows) {
    fields(row, "branch");
    check(!Object.keys(row.given ?? {}).some(k => Object.hasOwn(row.expect ?? {}, k)), "Conditions overlap for " + row.key);
    const owner = scenario(row.key);
    check(owners.has(owner) && !plan.has(row.key), "Unknown scenario or duplicate branch " + row.key);
    missing.delete(owner);
    for (const rule of row.rules ?? []) {
      check(owners.get(owner).includes(rule), row.key + " has unlinked rule " + rule);
      uncovered.get(owner).delete(rule);
    }
    plan.set(row.key, row);
  }
  check(!missing.size, "Missing scenarios " + [...missing]);
  for (const [name, rules] of uncovered) check(!rules.size, name + " missing rules " + [...rules]);
  ordered(plan, plan.keys());
  return plan;
}

// A revision keeps the original keys. Additional assertions can cite their parent.
export function checkRevision(plan, earlier, scenarios) {
  for (const old of earlier) {
    if (!scenarios.includes(scenario(old.key))) continue;
    const current = plan.get(old.key);
    check(current, "Review lost branch " + old.key);
    check(old.entry === current.entry || current.reason, "Explain entry change for " + old.key);
    for (const group of ["given", "expect"]) for (const [name, value] of Object.entries(old[group] ?? {})) {
      check(current[group]?.[name] === value || current.reason, "Explain changed condition " + old.key + "." + name);
    }
    check(!old.journey || current.journey, "Missing journey " + old.key);
    for (const dep of old.after ?? []) {
      check(current.after?.includes(dep), "Missing handoff " + dep + " to " + old.key);
    }
  }
  for (const row of plan.values()) if (row.splitFrom) {
    check(row.key !== row.splitFrom && plan.has(row.splitFrom) && scenario(row.key) === scenario(row.splitFrom),
      "Invalid split source for " + row.key);
  }
}

// Freeze only the resources used by the attempt. Later cleanup cannot rewrite its verdict.
export function appendBatch(plan, log, resources, rows, observe) {
  check(Array.isArray(rows) && rows.length, "Expected a nonempty array of attempts");
  let seq = log.split(/\r?\n/).filter(s => s.trim()).length;
  const batch = rows.map(row => {
    check(object(row) && !("seq" in row || "bindings" in row), "Submit raw attempts without seq or bindings");
    const branch = plan.get(row.key);
    const aliases = branch?.needs ?? [];
    const bindings = Object.fromEntries(aliases.filter(a => Object.hasOwn(resources, a)).map(a => [a, resources[a]]));
    const entry = { ...row, seq: ++seq, bindings };
    if (row.status === "BLOCKED" && (row.evidence === row.tried || row.evidence === row.limit)) delete entry.evidence;
    if ((branch?.given || branch?.expect) && ["PASS", "FAIL"].includes(row.status)) {
      entry.observed = observe(row.evidence, row.key);
    }
    return JSON.stringify(entry);
  });
  const separator = log && !log.endsWith("\n") ? "\n" : "";
  return separator + batch.join("\n") + "\n";
}

// A bad fixture cannot establish a product failure. Read the observations independently of the plan.
function verifyFacts(branch, record) {
  const { given, expect } = branch;
  if (!given && !expect) return;
  const { observed, key } = record;
  check(observed, "Missing observations for " + key);
  for (const [name, value] of Object.entries(given ?? {})) {
    check(Object.hasOwn(observed, name) && observed[name] === value, "Precondition unproven for " + key + "." + name);
  }
  let breach = false;
  for (const [name, value] of Object.entries(expect ?? {})) {
    if (record.status === "PASS") check(Object.hasOwn(observed, name) && observed[name] === value, "Expected result unproven for " + key + "." + name);
    else if (Object.hasOwn(observed, name) && observed[name] !== value) breach = true;
  }
  if (record.status === "FAIL" && expect) check(breach, "No measured breach for " + key);
}

function checkAttempt(row, branch, index, attempts, failures) {
  check(row.seq === index && row.bindings, "Invalid attempt sequence or bindings for " + row.key);
  for (const [alias, binding] of Object.entries(row.bindings)) {
    check(branch.needs?.includes(alias), "Unexpected binding " + alias);
    fields(binding, "binding");
  }
  if (row.status === "INCONCLUSIVE") check(row.actual, "Name the attempted entry for " + row.key);
  if (row.status !== "BLOCKED") return;
  const { cause, blockedBy, tried, limit } = row;
  check(cause, "Missing blocker cause for " + row.key);
  check(tried || limit, "Missing probe or explicit limit for " + row.key);
  if (cause === "DEPENDENCY") {
    check(branch.after?.includes(blockedBy), "Unrelated predecessor " + blockedBy);
    check(failures.has(blockedBy) || ["BLOCKED", "FAIL", "INCONCLUSIVE"].includes(attempts.get(blockedBy)?.status),
      "Unproven predecessor gap " + blockedBy);
  } else {
    check(branch.needs?.includes(blockedBy), "Unrelated resource " + blockedBy);
    check(row.bindings[blockedBy]?.state === "MISSING", "Expected a missing resource for " + blockedBy);
  }
}

function totals(values) {
  const result = { total: 0, ...Object.fromEntries(outcomes.map(s => [s, 0])) };
  for (const value of values) {
    result[value]++;
    result.total++;
  }
  return result;
}

function worst(statuses) {
  return ["FAIL", "BLOCKED", "INCONCLUSIVE", "NOT_RUN", "PASS"].find(s => statuses.includes(s));
}

export function inspect(plan, log, resources, filter = {}) {
  check(!filter.entry || schema.entry.enum.includes(filter.entry), "Invalid entry");
  check(object(resources), "Expected a context object");
  for (const binding of Object.values(resources)) fields(binding, "binding");
  const attempts = new Map();
  const failures = new Set();
  let count = 0;
  for (const line of log.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const record = JSON.parse(line);
    fields(record, "result");
    const { key, status, actual, flow } = record;
    const branch = plan.get(key);
    check(branch, "Unplanned branch " + key);
    if (filter.reviewed) checkAttempt(record, branch, count + 1, attempts, failures);
    const observed = filter.reviewed ? record.bindings : resources;
    if (status === "PASS" || status === "FAIL") {
      verifyFacts(branch, record);
      check(actual === branch.entry, "Wrong entry for " + key);
      if (["WEB", "COMBINED"].includes(actual)) check(record.ui, "Missing UI evidence for " + key);
      if (branch.journey || actual === "COMBINED") check(flow, "Missing flow for " + key);
      for (const need of branch.needs ?? []) {
        check(Object.hasOwn(observed, need) && observed[need].state === "READY", "Unverified resource " + need);
      }
      for (const dep of branch.after ?? []) {
        const prior = attempts.get(dep);
        check(prior?.status === "PASS" && !failures.has(dep), "Unproven prerequisite " + dep);
        check(flow && flow === prior.flow, "Different flow for " + key + " and " + dep);
      }
    }
    if (status === "BLOCKED") check(record.blockedBy && record.resume, "Missing blocker or recovery condition " + key);
    if (status === "FAIL") failures.add(key);
    attempts.set(key, record);
    count++;
  }
  const keys = [...plan.keys()].filter(k => !filter.scenarios || filter.scenarios.has(scenario(k)));
  const statuses = new Map();
  const blockers = new Map();
  const add = (reason, key) => {
    if (!blockers.has(reason)) blockers.set(reason, new Set());
    blockers.get(reason).add(key);
  };
  for (const key of ordered(plan, keys)) {
    const record = attempts.get(key);
    const branch = plan.get(key);
    let status = failures.has(key) ? "FAIL" : record?.status ?? "NOT_RUN";
    for (const dep of branch.after ?? []) {
      if (statuses.get(dep) !== "PASS" || record?.flow !== attempts.get(dep)?.flow) {
        if (status === "PASS") status = "INCONCLUSIVE";
        if (status !== "FAIL") add(dep, key);
      }
    }
    if (status === "BLOCKED") add(record.blockedBy, key);
    if (status !== "PASS" && status !== "FAIL") {
      for (const need of branch.needs ?? []) if (resources[need]?.state !== "READY") add(need, key);
    }
    statuses.set(key, status);
  }
  const aggregate = group => {
    const groups = new Map();
    for (const key of keys) for (const label of group(plan.get(key))) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(statuses.get(key));
    }
    return groups;
  };
  const by = (fn, reduce) => Object.fromEntries([...aggregate(fn)].map(([id, group]) => [id, reduce(group)]));
  const releasedEarly = Object.fromEntries(Object.keys(resources)
    .filter(alias => resources[alias].state === "RELEASED" && blockers.has(alias))
    .map(alias => [alias, [...blockers.get(alias)]]));
  const causes = by(b => statuses.get(b.key) === "BLOCKED" ? [attempts.get(b.key).cause ?? "UNCLASSIFIED"] : [], g => g.length);
  const impact = Object.fromEntries([...blockers].map(([k, v]) => [k, [...v]]));
  const targets = keys.filter(key => (filter.status ? statuses.get(key) === filter.status : statuses.get(key) !== "PASS")
    && (!filter.entry || plan.get(key).entry === filter.entry)
    && (!filter.need || plan.get(key).needs?.includes(filter.need) || blockers.get(filter.need)?.has(key)));
  const order = ordered(plan, targets);
  const runnable = (key, restored) => (plan.get(key).needs ?? []).every(n => n === restored || resources[n]?.state === "READY")
    && (plan.get(key).after ?? []).every(dep => statuses.get(dep) === "PASS");
  const ready = targets.filter(k => runnable(k));
  const ifRestored = filter.need ? targets.filter(k => !ready.includes(k) && runnable(k, filter.need)) : undefined;
  const summary = totals(keys.map(k => statuses.get(k)));
  const measured = keys.filter(k => (plan.get(k).given || plan.get(k).expect) && ["PASS","FAIL"].includes(statuses.get(k))).length;
  return {
    attempts: count, measured, totals: summary, decisive: summary.PASS + summary.FAIL, causes, releasedEarly,
    byEntry: by(b => [b.entry], totals), journeys: totals(keys.filter(k => plan.get(k).journey).map(k => statuses.get(k))),
    rules: by(b => (b.rules ?? []).filter(r => !filter.requirement || r.startsWith(filter.requirement + ".")), worst),
    scenarios: by(b => [scenario(b.key)], worst),
    statuses: Object.fromEntries(keys.map(k => [k, statuses.get(k)])),
    unrecorded: keys.filter(k => !attempts.has(k)), blockers: impact,
    resume: { targets, ready, ifRestored, prerequisites: order.filter(k => !targets.includes(k)), order },
  };
}

export function differences(first, second) {
  const changed = [], added = [], omitted = [], transitions = {};
  const replay = { total: 0, repeated: 0, open: [], review: [] };
  const decisive = status => status === "PASS" || status === "FAIL";
  for (const [key, row] of first.plan) {
    const before = first.report.statuses[key], after = second.report.statuses[key];
    const missing = !second.plan.has(key);
    const revised = !missing && !isDeepStrictEqual(row, second.plan.get(key));
    if (missing) omitted.push(key);
    else if (revised) changed.push(key);
    else if (before !== after) transitions[key] = [before, after];

    if (!decisive(before)) continue;
    replay.total++;
    if (missing || !decisive(after)) replay.open.push(key);
    else if (revised) replay.review.push(key);
    else replay.repeated++;
  }
  for (const key of second.plan.keys()) if (!first.plan.has(key)) added.push(key);
  return { changed, added, omitted, transitions, replay };
}
