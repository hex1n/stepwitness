import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const cli = fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs", import.meta.url));
const source = "example.invalid/team/store";
const project = ["--source", source, "--module", "."];
const { join } = path;

function fixture(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "e2e-local-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = join(home, "check out");
  const nested = join(repo, "app", "src");
  const local = join(repo, ".stepwitness");
  const legacy = join(home, "e2e-assets");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.STEPWITNESS_ASSETS;
  fs.mkdirSync(nested, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }).trim();
  git("init", "-q");
  git("remote", "add", "origin", "https://" + source + ".git");
  function invoke(args, ok = true, cwd = nested) {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8" });
    assert.ifError(r.error);
    assert.equal(r.status, ok ? 0 : 1, r.stderr + r.stdout);
    return ok ? JSON.parse(r.stdout) : r.stderr;
  }
  function seed(root, name) {
    const base = join(root, name);
    for (const group of ["projects", "requirements", "scenarios"]) fs.mkdirSync(join(base,group), { recursive: true });
    const record = meta => "---\n" + JSON.stringify(meta) + "\n---\n# Example";
    fs.writeFileSync(join(base, "projects/main.md"), record({source, module: "."}));
    fs.writeFileSync(join(base, "projects/side.md"), record({source: source + "2", module: "."}));
    fs.writeFileSync(join(base, "requirements/A.md"), "A");
    fs.writeFileSync(join(base, "requirements/B.md"), "B");
    fs.writeFileSync(join(base, "scenarios/shared.md"), record({projects:["main","side"], requirements:["A","B"]}));
    fs.writeFileSync(join(base, "scenarios/extra.md"), record({projects:["main"], requirements:["A"]}));
    return base;
  }
  return { home, repo, nested, local, legacy, env, invoke, git, seed };
}

test("only the primary StepWitness store or an explicit override supplies a workspace", t => {
  const {repo, local, legacy, env, invoke, git, seed} = fixture(t);
  invoke(["last", ...project], false);
  assert.equal(fs.existsSync(local), false);
  seed(legacy, "legacy");
  seed(join(repo, ".e2e-test"), "unrelated");
  env.E2E_ASSETS = legacy;
  invoke(["find", ...project], false);
  assert.equal(fs.existsSync(local), false);
  assert.equal(invoke(["init"]).root, fs.realpathSync(local));
  fs.mkdirSync(join(local, "runs", "old"), {recursive:true});
  const report = join(local, "runs", "old", "report.md");
  fs.writeFileSync(report, "keep");
  seed(local, "local");
  assert.equal(invoke(["find"]).workspace, "local");
  assert.equal(invoke(["find", "--repo", repo]).workspace, "local");
  assert.equal(invoke(["find", ...project]).workspace, "local");
  assert.equal(git("status","--porcelain","-uall","--",".stepwitness"), "");
  assert.equal(fs.readFileSync(report,"utf8"), "keep");
  invoke(["init"], false);
  assert.equal(fs.readFileSync(join(local, ".gitignore"), "utf8"), "*\n");
  env.STEPWITNESS_ASSETS = legacy;
  assert.equal(invoke(["find", ...project]).workspace, "legacy");
  assert.equal(invoke(["find", ...project,"--root",local]).workspace, "local");
});

test("a fresh process can replay the initiating project's last blocked run across shared requirements", t => {
  const {repo, local, invoke, seed} = fixture(t);
  const base = seed(local,"actual");
  const first = invoke(["start", ...project,"--env","test","--requirement","B","--scenario","shared"]);
  const result = join(first.output, "results/shared.md");
  fs.writeFileSync(result, "BLOCKED\nMissing sample");
  invoke(["start","--source",source+"2","--module",".","--env","local","--scenario","shared"]);
  const last = invoke(["last"], true, repo);
  assert.equal(last.run, first.run);
  assert.deepEqual([last.project,last.requirement,last.environment], ["main","B","test"]);
  assert.deepEqual(last.results,{ shared:"BLOCKED" });
  const next = invoke(["start",...project,"--from",last.run,"--env",last.environment]);
  const plan = JSON.parse(fs.readFileSync(join(next.output,"plan.json")));
  assert.deepEqual(plan,{project:"main",requirement:"B",from:first.run,environment:"test",scenarios:["shared"]});
  assert.equal(fs.readFileSync(result,"utf8"),"BLOCKED\nMissing sample");
  assert.equal(invoke(["last",...project]).results.shared,null);
  fs.writeFileSync(join(next.output,"plan.json"),JSON.stringify({environment:"test",scenarios:["shared"]}));
  assert.equal(invoke(["last",...project]).run,next.run);
  fs.mkdirSync(join(base,"runs","99991231T235959000Z-invalid"));
  invoke(["last",...project],false);
});
