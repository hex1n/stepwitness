#!/usr/bin/env node
// Local discovery and evidence snapshots only. This helper never runs saved commands.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { validatePlan, inspect, differences, checkRevision, appendBatch } from "./branches.mjs";

const schema = JSON.parse(fs.readFileSync(new URL("../asset-schema.json", import.meta.url)));
const idPattern = new RegExp(schema.$defs.id.pattern);
const rulePattern = new RegExp(schema.$defs.rule.pattern);
const statuses = ["PASS", "FAIL", "BLOCKED", "INCONCLUSIVE", "NOT_RUN"];
const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: { review: { type: "boolean" }, ...Object.fromEntries(["root", "workspace", "repo", "source", "module", "project", "requirement", "scenario", "from", "to", "status", "env", "input", "entry", "need"]
    .map(key => [key, { type: "string", multiple: key === "scenario" }])) },
});
const [command] = positionals;
const configured = opts.root || process.env.STEPWITNESS_ASSETS;

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function id(value) {
  requireThat(typeof value === "string" && idPattern.test(value), "Invalid asset ID: " + value);
  return value;
}

function child(parent, name) {
  const file = path.join(parent, name);
  requireThat(!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink(), "Linked asset: " + file);
  return file;
}

function directories(parent) {
  if (!fs.existsSync(parent)) return [];
  return fs.readdirSync(parent, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith(".")).map(d => id(d.name)).sort();
}

function identity() {
  if (opts.source || opts.module) {
    requireThat(opts.source && opts.module && !opts.repo && !/[@?#]/.test(opts.source),
      "Supply a credential-free --source and --module together, without --repo.");
    return { source: opts.source, module: opts.module };
  }
  const git = (...args) => execFileSync("git", ["-C", opts.repo || ".", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let prefix, remote;
  try {
    prefix = git("rev-parse", "--show-prefix").replace(/\/$/, "");
    remote = git("config", "--get", "remote.origin.url");
  } catch (error) {
    throw new Error("Cannot read Git origin (" + (error.code ?? error.status) +
      "). Verify with git directly and supply --source and --module.");
  }
  const scp = remote.match(/^(?:[^/@:]+@)?([^/:]+):([^/].*)$/);
  if (scp) remote = "ssh://" + scp[1] + "/" + scp[2];
  let url;
  try { url = new URL(remote); } catch { throw new Error("Cannot normalize Git origin. Verify the workspace."); }
  requireThat(url.host && !url.search && !url.hash, "Use a stable repository identity or select the workspace explicitly.");
  if (url.protocol === "ssh:" && url.port === "22") url.port = "";
  const source = url.host.toLowerCase() + url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  return { source, module: prefix || "." };
}

function read(file) {
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

function metadata(file, text, type) {
  const match = /^---\r?\n([^\r\n]+)\r?\n---\r?\n/.exec(text);
  requireThat(match && text.slice(match[0].length).trim(), "Missing metadata or body: " + file);
  const meta = JSON.parse(match[1]);
  const shape = schema.oneOf.find(s => s.title === type);
  requireThat(meta && shape.required.every(k => Object.hasOwn(meta, k)), "Missing " + type + " fields: " + file);
  for (const [key, value] of Object.entries(meta)) {
    const spec = shape.properties[key];
    requireThat(Object.hasOwn(shape.properties, key), "Unexpected field " + key + " in " + file);
    if (spec.type === "string") {
      requireThat(typeof value === "string" && value.trim(), "Missing " + key + " in " + file);
    } else {
      requireThat(Array.isArray(value) && value.length >= (spec.minItems ?? 0) &&
        value.every(v => key === "rules" ? typeof v === "string" && rulePattern.test(v) : id(v)) &&
        new Set(value).size === value.length, "Invalid " + key + " in " + file);
    }
  }
  return meta;
}

function files(dir, group) {
  const folder = child(dir, group);
  const entries = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  return new Map(entries.filter(f => f.endsWith(".md")).sort().map(name =>
    [id(name.slice(0, -3)), child(folder, name)]));
}

// Only inventory workspace methods. Selection and execution stay with the authorized caller.
function sharedMethods(dir) {
  const folder = child(dir, "shared");
  if (!fs.existsSync(folder)) return;
  const names = fs.readdirSync(folder, { withFileTypes: true })
    .filter(f => f.isFile() && !f.name.startsWith(".") && /\.(?:md|[cm]?js|ts|py|java|ps1|sh)$/.test(f.name))
    .map(f => f.name).sort();
  if (names.length) return Object.fromEntries(names.map(name => [
    "shared/" + name, createHash("sha256").update(fs.readFileSync(child(folder, name))).digest("hex"),
  ]));
}

function localStore() {
  // Git worktrees have a .git file. This lookup also works when Node cannot spawn Git.
  let dir = fs.realpathSync(opts.repo || ".");
  while (true) {
    if (fs.existsSync(path.join(dir, ".git"))) return child(dir, ".stepwitness");
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

function resolveWorkspace() {
  const root = configured ? path.resolve(configured) : localStore();
  requireThat(root, "Run in the primary checkout or specify an asset root.");
  if (opts.workspace) {
    const dir = child(root, id(opts.workspace));
    requireThat(fs.statSync(dir).isDirectory(), "Missing workspace");
    return { dir };
  }
  const here = identity();
  const hits = [];
  for (const name of directories(root)) {
    const dir = child(root, name);
    for (const [key, file] of files(dir, "projects")) {
      const { source, module } = metadata(file, read(file), "Project");
      if (source === here.source && (module === "." || here.module === module || here.module.startsWith(module + "/"))) {
        hits.push({ dir, key, module });
      }
    }
  }
  const best = hits.filter(h => !hits.some(other => h.module !== other.module &&
    (h.module === "." || other.module.startsWith(h.module + "/"))));
  requireThat(best.length === 1, "Expected one project for " + JSON.stringify(here) +
    ". Candidates: " + JSON.stringify(best) + ". Verify --workspace before selection.");
  return best[0];
}

// The receipt commits a single writer's run. Reports can be regenerated after interruption.
function sealDigest(base) {
  const hash = createHash("sha256");
  for (const name of ["plan.json", "branch-plan.json", "branches.jsonl"]) {
    hash.update(createHash("sha256").update(fs.readFileSync(child(base, name))).digest());
  }
  return hash.digest("hex");
}

function publish(file, content) {
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(tmp, content, { flag: "wx" });
  fs.renameSync(tmp, file);
}

function finish(dir, run, report) {
  const { base, plan } = runInfo(dir, run);
  requireThat(plan.finish, "Only new reviewed runs support finish.");
  requireThat(!report.unrecorded.length, "Unrecorded branches: " + report.unrecorded.join(", "));
  const receipt = child(base, "seal.sha256");
  const results = child(base, "results");
  const summaries = new Map();
  for (const [key, verdict] of Object.entries(report.scenarios)) {
    const file = child(results, id(key) + ".md");
    const text = verdict + "\n\n[Attempts](../branches.jsonl) | [Run](../run.md)\n";
    if (fs.existsSync(file)) requireThat(read(file) === text, "Report conflict: " + file);
    else summaries.set(file, text);
  }
  if (!fs.existsSync(receipt)) publish(receipt, sealDigest(base) + "\n");
  fs.mkdirSync(results, { recursive: true });
  for (const [file, text] of summaries) publish(file, text);
  return previous(dir, run);
}

function runInfo(dir, run) {
  const base = child(child(dir, "runs"), id(run));
  const plan = JSON.parse(read(child(base, "plan.json")));
  requireThat(Array.isArray(plan?.scenarios) && plan.scenarios.length &&
    new Set(plan.scenarios).size === plan.scenarios.length && plan.environment?.trim(),
    "Invalid run plan: " + run);
  return { base, plan };
}

function branchData(dir, run, filter = {}, input, batch) {
  const { base, plan: scope } = runInfo(dir, run);
  const receipt = child(base, "seal.sha256");
  const sealed = fs.existsSync(receipt);
  if (sealed) requireThat(scope.finish && read(receipt).trim() === sealDigest(base), "Seal mismatch: " + run);
  requireThat(!sealed || !(batch || input), "Run sealed. Start a linked run for new evidence.");
  const file = child(base, "branch-plan.json");
  if (!input && !fs.existsSync(file)) {
    requireThat(!fs.existsSync(child(base, "branches.jsonl")), "Branch results without a frozen plan");
    return;
  }
  const definitions = files(child(base, "definitions"), "scenarios");
  const scenarios = scope.scenarios.map(name => {
    const f = definitions.get(id(name));
    requireThat(f, "Missing frozen scenario " + name);
    return { id: name, ...metadata(f, read(f), "Scenario") };
  });
  const rows = JSON.parse(read(input || file));
  const plan = validatePlan(rows, scenarios);
  if (scope.reviewed && scope.from && !sealed) {
    const source = child(child(child(dir, "runs"), id(scope.from)), "branch-plan.json");
    if (fs.existsSync(source)) checkRevision(plan, JSON.parse(read(source)), scope.scenarios);
  }
  const log = child(base, "branches.jsonl");
  const context = child(base, "context.json");
  if (input) {
    requireThat(!fs.existsSync(log) && !files(base, "results").size, "Freeze branches before execution");
    fs.writeFileSync(file, JSON.stringify(rows, null, 2) + "\n", { flag: "wx" });
  }
  const bindings = fs.existsSync(context) ? JSON.parse(read(context)) : {};
  const prior = fs.existsSync(log) ? read(log) : "";
  if (batch) requireThat(scope.reviewed && !files(base, "results").size,
    "Record attempts in an open reviewed run before writing scenario results.");
  const sources = new Map();
  const observe = (name, key) => {
    requireThat(typeof name === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.json$/.test(name),
      "Use a run-local JSON evidence path for " + key);
    if (!sources.has(name)) sources.set(name, JSON.parse(read(child(base, name))));
    const data = sources.get(name);
    requireThat(data && Object.hasOwn(data, key), "Missing observation for " + key);
    return data[key];
  };
  const suffix = batch ? appendBatch(plan, prior, bindings, JSON.parse(read(batch)), observe) : "";
  const report = inspect(plan, prior + suffix, bindings, { ...filter, reviewed: scope.reviewed });
  if (batch) fs.appendFileSync(log, suffix);
  return { plan, report, sealed: scope.finish ? sealed : undefined };
}

function previous(dir, run) {
  const { base, plan } = runInfo(dir, run);
  const branches = branchData(dir, run);
  const sealed = branches?.sealed;
  const results = {};
  for (const key of plan.scenarios) {
    const file = child(child(base, "results"), id(key) + ".md");
    const result = fs.existsSync(file) ? read(file).split(/\r?\n/, 1)[0].trim() : null;
    requireThat(result === null || statuses.includes(result), "Invalid outcome: " + file);
    requireThat(!plan.finish || sealed || result === null, "Unsealed report. Use run.md for progress and finish to close.");
    results[key] = result;
  }
  if (branches) {
    for (const [name, verdict] of Object.entries(branches.report.scenarios)) {
      requireThat(!results[name] || results[name] === verdict, "Branch verdict mismatch " + name + ", expected " + verdict);
    }
  }
  const verdicts = Object.values(results);
  const outcomes = branches ? Object.values(branches.report.statuses) : verdicts;
  let progress = outcomes.includes("BLOCKED") ? "blocked" : "unobserved";
  if (outcomes.some(s => ["PASS", "FAIL", "INCONCLUSIVE"].includes(s))) {
    progress = verdicts.includes(null) || outcomes.includes("NOT_RUN") ? "partial" : "complete";
  }
  return { run, progress, sealed, project: plan.project, requirement: plan.requirement, environment: plan.environment,
    from: plan.from, scenarios: plan.scenarios, results };
}

function matchesProject(base, plan, key) {
  return plan.project ? plan.project === key : files(child(base, "definitions"), "projects").has(key);
}

function lastRun(dir, key) {
  const runs = child(dir, "runs");
  let last;
  for (const name of directories(runs).reverse()) {
    const { base, plan } = runInfo(dir, name);
    if (!matchesProject(base, plan, key)) continue;
    const prior = previous(dir, name);
    const { run, environment, progress } = prior;
    const requirementIds = frozenRequirements(dir, prior);
    last ??= { ...prior, requirementIds, activity: null };
    if (progress !== "unobserved") {
      last.activity = { run, environment, requirementIds, progress };
      return last;
    }
  }
  if (last) return last;
  throw new Error("No prior run for this project. Check history and project identity.");
}

function frozenRequirements(dir, run) {
  if (run.requirement) return [run.requirement];
  const frozen = child(child(child(dir, "runs"), run.run), "definitions");
  return [...files(frozen, "requirements").keys()];
}

// Plan membership and execution evidence can come from different runs. Review changes and corrections separately.
function requirementScope(dir, key, requirement, environment, scenarios) {
  const current = new Set(scenarios.map(s => s.id));
  const scope = { plan: null, baseline: null, later: [] };
  for (const run of directories(child(dir, "runs")).reverse()) {
    const { base, plan } = runInfo(dir, run);
    if (plan.environment !== environment) continue;
    if (!matchesProject(base, plan, key)) continue;
    const ids = frozenRequirements(dir, { ...plan, run });
    if (!ids.includes(requirement)) continue;
    if (ids.length > 1) {
      if (plan.scenarios.some(id => current.has(id)) && previous(dir, run).progress !== "unobserved")
        (scope.related ??= []).push(run);
      continue;
    }
    if (current.size === plan.scenarios.length && plan.scenarios.every(id => current.has(id))) {
      scope.plan ??= run;
      if (previous(dir, run).progress === "complete") {
        scope.baseline = run;
        break;
      }
    }
    scope.later.push(run);
  }
  return scope;
}

function ruleIndex(text, file) {
  const blocks = text.split(/^## Rules[ \t]*\r?$/m);
  const section = blocks[1]?.split(/^#{1,2} /m, 1)[0];
  if (!section || !/^- \[[A-Za-z0-9_-]+\][ \t]/m.test(section)) return null;
  requireThat(blocks.length === 2, "Duplicate Rules section in " + file);
  const index = new Map();
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^- \[([^\]]+)\]\s+\S/.exec(line);
    requireThat(match, "Expected - [ID] condition and outcome in " + file);
    const key = id(match[1]);
    requireThat(!index.has(key), "Duplicate rule " + key + " in " + file);
    index.set(key, []);
  }
  return index;
}

function coverage(indexes, scenarios, filter) {
  const entries = [];
  for (const [name, index] of indexes) {
    if (filter && name !== filter) continue;
    const unmapped = scenarios.filter(s => s.requirements.includes(name) &&
      !s.rules?.some(r => r.startsWith(name + "."))).map(s => s.id);
    const rules = index && Object.fromEntries(index);
    const unlinked = rules && Object.keys(rules).filter(k => !rules[k].length);
    entries.push([name, { rules, unlinked, unmapped }]);
  }
  requireThat(!filter || entries.length, "Unknown requirement: " + filter);
  return Object.fromEntries(entries);
}

function pendingEffects(dir) {
  const runs = child(dir, "runs");
  return directories(runs).filter(name => {
    const receipt = child(child(runs, name), "effects.md");
    return fs.existsSync(receipt) && read(receipt).split(/\r?\n/, 1)[0].trim() !== "CLOSED";
  });
}

function compareRuns(before, after) {
  const priorBlocked = Object.fromEntries([...statuses, "unfinished", "omitted"].map(s => [s, []]));
  const otherChanges = {};
  for (const [name, prior] of Object.entries(before.results)) {
    const next = Object.hasOwn(after.results, name) ? after.results[name] ?? "unfinished" : "omitted";
    if (prior === "BLOCKED") priorBlocked[next].push(name);
    else if ((prior ?? "unfinished") !== next) otherChanges[name] = [prior ?? "unfinished", next];
  }
  const added = after.scenarios.filter(name => !Object.hasOwn(before.results, name));
  return { from: before.run, to: after.run, environments: [before.environment, after.environment],
    priorBlocked, otherChanges, added };
}

function main() {
  requireThat(positionals.length === 1 &&
    ["identity", "init", "find", "start", "history", "last", "coverage", "pending", "compare", "plan", "record", "finish", "blockers", "resume"].includes(command),
    "Use identity, init, find, start, history, last, coverage, pending, compare, plan, record, finish, blockers or resume. See references/assets.md.");
  for (const [key, value] of Object.entries(opts)) {
    if (key === "review") continue;
    requireThat([value].flat().every(item => item.trim()), "Empty --" + key);
  }
  requireThat(!opts.to || command === "compare", "Use --to only with compare.");
  requireThat(!opts.review || command === "start", "Use --review only with start.");
  requireThat(!opts.input || ["plan","record"].includes(command), "Use --input only with plan or record.");
  requireThat(command !== "record" || opts.input, "Supply record --input attempts.json");
  requireThat(!(opts.entry || opts.need) || command === "resume", "Use --entry or --need only with resume.");
  if (command === "identity") return identity();
  if (command === "init") {
    requireThat(!configured && Object.keys(opts).every(k => k === "repo"), "Use init only for a new local store.");
    const root = localStore();
    requireThat(root, "Run init in the primary checkout.");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, ".gitignore"), "*\n", { flag: "wx" });
    return { root };
  }
  requireThat(!opts.workspace || !(opts.repo || opts.source || opts.module),
    "Choose either the workspace or a repository identity.");
  const { dir, key } = resolveWorkspace();
  const workspace = path.basename(dir);
  if (["plan", "record", "finish", "blockers", "resume"].includes(command)) {
    requireThat(opts.from && !opts.project && !opts.requirement && !opts.scenario && !opts.env &&
      (!opts.status || command === "resume" && statuses.includes(opts.status)), "Use " + command + " --from RUN_ID.");
    const state = branchData(dir, opts.from, { status: opts.status, entry: opts.entry, need: opts.need },
      command === "plan" ? opts.input : undefined, command === "record" ? opts.input : undefined);
    requireThat(state, "No branch plan. Preserve legacy history and plan branches in a new run.");
    const { plan, report } = state;
    if (command === "finish") return finish(dir, opts.from, report);
    if (command === "record") return { run: opts.from, attempts: report.attempts, totals: report.totals, releasedEarly: report.releasedEarly };
    if (command === "plan") return { run: opts.from, branches: [...plan.values()] };
    if (command === "resume") return { run: opts.from, sealed: state.sealed, ...report.resume, pending: pendingEffects(dir) };
    return { run: opts.from, blockers: report.blockers, causes: report.causes, releasedEarly: report.releasedEarly, unrecorded: report.unrecorded };
  }
  if (command === "pending" || command === "compare") {
    requireThat(!opts.project && !opts.scenario && !opts.requirement && !opts.status && !opts.env,
      "Use " + command + " without selection filters.");
    if (command === "pending") {
      requireThat(!opts.from, "Use pending across the workspace.");
      return { workspace, runs: pendingEffects(dir) };
    }
    requireThat(opts.from && opts.to && opts.from !== opts.to, "Use compare --from BASE --to NEW.");
    const comparison = compareRuns(previous(dir, opts.from), previous(dir, opts.to));
    const before = branchData(dir, opts.from), after = branchData(dir, opts.to);
    return { workspace, ...comparison, branches: before && after ? differences(before, after) : undefined };
  }
  if (command === "last") {
    requireThat(key && !opts.from && !opts.project && !opts.requirement && !opts.scenario && !opts.status && !opts.env,
      "Use last from the primary project without selectors.");
    return { workspace, dir, ...lastRun(dir, key), project: key };
  }
  if (command === "history") {
    requireThat(!opts.project && !opts.scenario && !opts.requirement && !opts.status && !opts.env,
      "Use history with --from or without filters.");
    if (opts.from) return { workspace, runs: [previous(dir, opts.from)] };
    const runs = directories(child(dir, "runs")).reverse().map(run => {
      try { return previous(dir, run); }
      catch (error) { return { run, error: error.message }; }
    });
    return { workspace, runs };
  }

  const report = command === "coverage";
  if (report) requireThat(!opts.project && !opts.scenario && !opts.status && !opts.env,
    "Use coverage with optional --requirement and --from.");
  const historical = report && opts.from ? previous(dir, opts.from) : undefined;
  const definitions = historical ? child(child(child(dir, "runs"), historical.run), "definitions") : dir;
  const requested = new Set(opts.scenario?.map(id));
  let requirement = opts.requirement;
  if (opts.status) requireThat(opts.from && statuses.includes(opts.status), "Use --status with --from and a valid result.");
  if (opts.from && !report) {
    requireThat(!requested.size && !opts.project && !opts.requirement, "Use --from without other selectors.");
    const prior = previous(dir, opts.from);
    requirement = prior.requirement;
    for (const [name, result] of Object.entries(prior.results)) {
      if (!opts.status || result === opts.status) requested.add(name);
    }
    requireThat(requested.size, "No matching prior scenarios.");
  }
  if (command === "start") requireThat(opts.env?.trim() && (requested.size || opts.requirement),
    "Specify --env and one of --requirement, --scenario or --from.");
  const scenarioFiles = files(definitions, "scenarios");
  const dependencies = Object.fromEntries(["projects", "requirements", "shared"].map(g => [g, files(definitions, g)]));
  const indexes = new Map();
  if (report) {
    for (const [ref, file] of dependencies.requirements) indexes.set(ref, ruleIndex(read(file), file));
    for (const name of historical?.scenarios ?? []) requireThat(scenarioFiles.has(name), "Missing frozen scenario: " + name);
  }
  const snapshot = new Map();
  const scenarios = [];
  for (const [name, file] of scenarioFiles) {
    if (historical && !historical.scenarios.includes(name)) continue;
    if (requested.size && !requested.has(name)) continue;
    const body = read(file);
    const links = metadata(file, body, "Scenario");
    if (opts.project && !links.projects.includes(opts.project)) continue;
    if (opts.requirement && !links.requirements.includes(opts.requirement)) continue;
    if (!report && key && !requested.size && !opts.project && !opts.requirement && !links.projects.includes(key)) continue;
    for (const [group, assets] of Object.entries(dependencies)) {
      for (const ref of links[group] ?? []) {
        const target = assets.get(ref);
        requireThat(target, name + " references missing " + group + "/" + ref);
        if (snapshot.has(target)) continue;
        const text = read(target);
        requireThat(text.trim(), "Empty asset: " + target);
        if (group === "projects") metadata(target, text, "Project");
        if (group === "requirements" && command === "start") indexes.set(ref, ruleIndex(text, target));
        snapshot.set(target, text);
      }
    }
    if (report || command === "start") {
      for (const rule of links.rules ?? []) {
        const [owner, key] = rule.split(".");
        const matches = indexes.get(owner)?.get(key);
        requireThat(links.requirements.includes(owner) && matches, name + " references unknown rule " + rule);
        matches.push(name);
      }
    }
    snapshot.set(file, body);
    scenarios.push({ id: name, title: /^# (.+)$/m.exec(body)?.[1], ...links });
  }
  requireThat(!requested.size || requested.size === scenarios.length, "Requested scenario missing or excluded. Check the original run.");
  if (report) {
    const requirements = coverage(indexes, scenarios, opts.requirement);
    const results = historical && Object.fromEntries(scenarios.map(s => [s.id, historical.results[s.id]]));
    const branches = historical && branchData(dir, opts.from, {
      scenarios: new Set(scenarios.map(s => s.id)), requirement: opts.requirement,
    })?.report;
    return { workspace, from: opts.from, sealed: historical?.sealed, requirements, results, branches };
  }
  const selection = { workspace, dir, project: key, scenarios, methods: sharedMethods(dir) };
  if (command === "find") {
    if (key && opts.requirement && opts.env && !opts.scenario && !opts.project)
      selection.scope = requirementScope(dir, key, opts.requirement, opts.env, scenarios);
    return selection;
  }

  requireThat(scenarios.length, "No scenarios match the request. Check coverage before starting a run.");
  const priorPlan = opts.from && branchData(dir, opts.from);
  const reuse = priorPlan && [...priorPlan.plan.values()].filter(b => requested.has(b.key.split(".")[0]));
  if (reuse && !opts.review) validatePlan(reuse, scenarios);
  const base = child(dir, "runs");
  fs.mkdirSync(base, { recursive: true });
  const run = new Date().toISOString().replace(/[.:-]/g, "") + "-" + randomUUID().slice(0, 8);
  const output = child(base, run);
  fs.mkdirSync(output);
  for (const [source, content] of snapshot) {
    const target = path.join(output, "definitions", path.relative(dir, source));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { flag: "wx" });
  }
  fs.mkdirSync(path.join(output, "results"));
  if (reuse) fs.writeFileSync(path.join(output, opts.review ? "draft.json" : "branch-plan.json"), JSON.stringify(reuse, null, 2) + "\n", { flag: "wx" });
  const plan = { project: key, requirement, environment: opts.env, from: opts.from, scenarios: scenarios.map(s => s.id) };
  if (selection.methods) plan.methods = selection.methods;
  if (opts.review || (opts.from && runInfo(dir, opts.from).plan.reviewed)) {
    plan.reviewed = true;
    plan.finish = true;
  }
  fs.writeFileSync(path.join(output, "plan.json"), JSON.stringify(plan, null, 2) + "\n", { flag: "wx" });
  return { ...selection, run, output };
}

try {
  console.log(JSON.stringify(main(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
