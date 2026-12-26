const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, execFileSync } = require("node:child_process");

const helper = path.resolve(__dirname, "../plugins/stepwitness/skills/verify/scripts/assets.mjs");
const { join } = path;

function fixture(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "e2e-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = join(home, "assets");
  const workspace = join(root, "actual");
  function write(base, file, content) {
    const full = join(base, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  }
  function asset(group, key, meta, body = key, base = workspace) {
    return write(base, group + "/" + key + ".md", "---\n" + JSON.stringify(meta) + "\n---\n# " + body + "\n");
  }
  const a = { source: "example.invalid/team/first", module: "." };
  const b = { source: "example.invalid/team/second", module: "app" };
  asset("projects", "A", a);
  asset("projects", "B", b);
  const other = join(root, "other");
  asset("projects", "B", { ...b, source: "example.invalid/other/second" }, "B", other);
  asset("scenarios", "S", { projects: ["B"], requirements: [] }, "Unrelated", other);
  write(workspace, "requirements/R1.md", "First rule");
  write(workspace, "requirements/R2.md", "Second rule");
  write(workspace, "shared/open.md", "Open a batch");
  asset("scenarios", "S", { projects: ["A","B"], requirements: ["R1","R2"], shared: ["open"] }, "Related");
  asset("scenarios", "X", { projects: ["A"], requirements: ["R1"] });
  function invoke(args, success = true) {
    const result = spawnSync(process.execPath, [helper, ...args], {
      cwd: home, encoding: "utf8", env: { ...process.env, STEPWITNESS_ASSETS: root },
    });
    assert.ifError(result.error);
    assert.equal(result.status, success ? 0 : 1, result.stderr + result.stdout);
    return success ? JSON.parse(result.stdout) : result.stderr;
  }
  return { home, root, workspace, a, b, asset, write, invoke };
}

test("relocated Git projects share a scenario, unrelated origins and modules stay separate", t => {
  const { home, invoke, asset, b, root } = fixture(t);
  const repo = join(home, "other-name");
  execFileSync("git", ["init", "-q", repo]);
  const remote = url => execFileSync("git", ["-C", repo, "config", "remote.origin.url", url]);
  remote("https://user:secret@EXAMPLE.invalid/team/first.git");
  const select = ["find", "--repo", repo];
  assert.deepEqual(invoke(["identity", "--repo", repo]), { source: "example.invalid/team/first", module: "." });
  assert.deepEqual(invoke(select).scenarios.map(s => s.id), ["S","X"]);
  remote("ssh://git@example.invalid:22/team/second.git");
  invoke(select, false);
  const mod = join(repo, "app", "src");
  fs.mkdirSync(mod, { recursive: true });
  const matches = ["find", "--repo", mod];
  const found = invoke(matches);
  assert.equal(found.workspace, "actual");
  remote("git@example.invalid:team/second.git");
  assert.deepEqual(found.scenarios.map(s => [s.title, s.requirements]), [["Related",["R1","R2"]]]);
  assert.deepEqual(invoke([...matches,"--requirement","R1"]).scenarios.map(s => s.id), ["S","X"]);
  asset("projects", "duplicate", b, "Duplicate", join(root, "duplicate"));
  invoke(matches, false);
});

test("replay freezes selected definitions, filters failed cases and never assumes a missing verdict", t => {
  const { workspace, invoke, write } = fixture(t);
  const args = ["--workspace","actual"];
  const first = invoke(["start", ...args, "--scenario","S","--scenario","X","--scenario","S","--env","local"]);
  assert.deepEqual(first.scenarios.map(s => s.id), ["S","X"]);
  const saved = path => fs.readFileSync(join(first.output, "definitions", path), "utf8");
  assert.equal(saved("requirements/R2.md"), "Second rule");
  assert.equal(saved("shared/open.md"), "Open a batch");
  assert.match(saved("projects/B.md"), /team\/second/);
  write(first.output, "results/S.md", "FAIL\nBefore change");
  write(workspace, "requirements/R2.md", "New rule");
  const prior = [...args,"--from",first.run];
  const history = invoke(["history", ...prior]).runs[0];
  assert.deepEqual(history.results, {S:"FAIL",X:null});
  invoke(["start", ...prior,"--status","PASS","--env","test"], false);
  invoke(["start", ...prior,"--status","","--env","test"], false);
  invoke(["find", ...args,"--requirement",""], false);
  const next = invoke(["start", ...prior,"--status","FAIL","--env","test"]);
  assert.notEqual(next.run, first.run);
  assert.deepEqual(next.scenarios.map(s => s.id), ["S"]);
  assert.equal(saved("requirements/R2.md"), "Second rule");
  assert.equal(fs.readFileSync(join(next.output,"definitions/requirements/R2.md"), "utf8"), "New rule");
  assert.equal(invoke(["history", ...args,"--from",next.run]).runs[0].from, first.run);
  write(workspace, "runs/wrong/plan.json", '{"environment":"local","scenarios":"SX"}');
  invoke(["start", ...args, "--from", "wrong", "--env", "test"], false);
  fs.unlinkSync(join(workspace,"scenarios/X.md"));
  invoke(["start", ...prior,"--env","test"], false);
  assert.equal(fs.readdirSync(join(workspace,"runs")).length, 3);
  write(workspace, "runs/incomplete/run.md", "Interrupted before saving the plan");
  write(workspace, "runs/broken/plan.json", '{"environment":"local","scenarios":["S"]}');
  write(workspace, "runs/broken/results/S.md", "");
  const list = invoke(["history", ...args]).runs;
  assert.deepEqual(list.filter(r => r.error).map(r => r.run).sort(), ["broken", "incomplete", "wrong"]);
  assert.deepEqual(list.find(r => r.run === first.run), history);
});

test("missing targets and mixed selectors cannot silently create a partial run", t => {
  const { workspace, invoke, a, write } = fixture(t);
  const start = ["start","--source",a.source,"--module",".","--env","local"];
  invoke(start, false);
  invoke([...start,"--from","../bad"], false);
  invoke([...start,"--scenario","X","--requirement","R2"], false);
  write(workspace,"scenarios/X.md",'---\n{"projects":["A"],"requirements":["missing"]}\n---\n# Bad');
  invoke([...start,"--scenario","X"], false);
  assert.equal(fs.existsSync(join(workspace,"runs")), false);
});
