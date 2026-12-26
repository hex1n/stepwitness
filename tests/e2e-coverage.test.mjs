import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs", import.meta.url));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-rules-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "ops");
  function write(name, text) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  function invoke(args, ok = true) {
    const r = spawnSync(process.execPath, [helper, ...args, "--root", root, "--workspace", "ops"], { encoding: "utf8" });
    assert.ifError(r.error);
    assert.equal(r.status, ok ? 0 : 1, r.stdout + r.stderr);
    return ok ? JSON.parse(r.stdout) : r.stderr;
  }
  function scenario(name, requirements, rules) {
    const meta = { projects: ["one", "two"], requirements, rules };
    write("scenarios/" + name + ".md", "---\n" + JSON.stringify(meta) + "\n---\n# " + name);
  }
  for (const key of ["one", "two"]) {
    write("projects/" + key + ".md", '---\n{"source":"example.invalid/team/' + key + '","module":"."}\n---\n# ' + key);
  }
  write("requirements/A.md", "# Dispatch\r\n## Rules\r\n- [open] Enqueue once\r\n- [deny] No change\r\n## Sources\r\n- Contract");
  write("requirements/B.md", "# Receiving\n## Rules\n- [open] One delivery");
  write("requirements/C.md", "# Old format\n## Rules\n- [Reference](source.md)");
  write("requirements/D.md", "# Retirement\n## Rules\n- [end] No pending work");
  scenario("handoff", ["A", "B"], ["A.open", "B.open"]);
  scenario("retry", ["A"], ["A.open"]);
  scenario("old", ["A", "C"]);
  return { dir, invoke, scenario, write };
}

test("coverage exposes missing rules, missing inventories and unlinked legacy scenarios separately", t => {
  const { dir, invoke } = fixture(t);
  const { requirements, results } = invoke(["coverage"]);
  assert.deepEqual(requirements.A, { rules: { open: ["handoff", "retry"], deny: [] }, unlinked: ["deny"], unmapped: ["old"] });
  assert.deepEqual(requirements.B.rules, { open: ["handoff"] });
  assert.deepEqual(requirements.C, { rules: null, unlinked: null, unmapped: ["old"] });
  assert.deepEqual(requirements.D.unlinked, ["end"]);
  assert.equal(results, undefined);
  assert.equal(fs.existsSync(path.join(dir, "runs")), false);
  assert.deepEqual(Object.keys(invoke(["coverage", "--requirement", "A"]).requirements), ["A"]);
  invoke(["coverage", "--requirement", "unknown"], false);
});

test("a frozen partial run does not inherit new coverage or turn missing observations into a pass", t => {
  const { invoke, write, scenario } = fixture(t);
  const { run } = invoke(["start", "--scenario", "handoff", "--scenario", "old", "--env", "test"]);
  write("runs/" + run + "/results/handoff.md", "BLOCKED\nMissing second account.");
  scenario("refusal", ["A"], ["A.deny"]);
  assert.deepEqual(invoke(["coverage"]).requirements.A.unlinked, []);
  const historic = invoke(["coverage", "--from", run]);
  assert.deepEqual(historic.requirements.A.rules, { open: ["handoff"], deny: [] });
  assert.deepEqual(historic.results, { handoff: "BLOCKED", old: null });
  assert.deepEqual(invoke(["coverage", "--from", run, "--requirement", "B"]).results, { handoff: "BLOCKED" });
  assert.equal(historic.requirements.D, undefined);
  assert.deepEqual(invoke(["find", "--from", run]).scenarios.map(s => s.id), ["handoff", "old"]);
});

test("an invalid owner, a missing rule and a duplicate declaration cannot create a run", t => {
  const { dir, write, scenario, invoke } = fixture(t);
  const start = ["start", "--scenario", "handoff", "--env", "test"];
  scenario("handoff", ["A"], ["B.open"]);
  assert.match(invoke(start, false), /B\.open/);
  scenario("handoff", ["A"], ["A.missing"]);
  assert.match(invoke(start, false), /A\.missing/);
  scenario("handoff", ["A"], ["A.open"]);
  write("requirements/A.md", "## Rules\n- [open] One\n- [open] Another");
  assert.match(invoke(start, false), /uplicate/);
  assert.equal(fs.existsSync(path.join(dir, "runs")), false);
});

test("a requirement run selects every linked scenario once and rejects an empty match before writing", t => {
  const { dir, invoke, scenario } = fixture(t);
  const start = ["start", "--env", "test", "--requirement"];
  assert.match(invoke([...start, "D"], false), /No scenarios/);
  invoke([...start, "missing"], false);
  assert.equal(fs.existsSync(path.join(dir, "runs")), false);
  const { run } = invoke([...start, "A"]);
  scenario("late", ["A"], ["A.deny"]);
  const prior = invoke(["history", "--from", run]).runs[0];
  assert.equal(prior.requirement, "A");
  assert.deepEqual(prior.scenarios, ["handoff", "old", "retry"]);
  assert.deepEqual(invoke(["find", "--from", run]).scenarios.map(s => s.id), prior.scenarios);
  assert.deepEqual(invoke([...start, "A"]).scenarios.map(s => s.id), ["handoff", "late", "old", "retry"]);
  assert.deepEqual(invoke([...start, "A", "--scenario", "handoff"]).scenarios.map(s => s.id), ["handoff"]);
});
