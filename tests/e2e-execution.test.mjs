import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs", import.meta.url));

function workspace(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "execution-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs = join(root, "team", "runs");
  function save(id, name, content) {
    const path = join(runs, id, name);
    fs.mkdirSync(join(path, ".."), { recursive: true });
    fs.writeFileSync(path, content);
    return path;
  }
  function run(id, outcomes, environment = "test") {
    const plan = JSON.stringify({ environment, scenarios: Object.keys(outcomes) });
    save(id, "plan.json", plan);
    for (const [key, result] of Object.entries(outcomes)) {
      if (result) save(id, "results/" + key + ".md", result + "\nObservation");
    }
  }
  function cli(...args) {
    return JSON.parse(execFileSync(process.execPath, [script, ...args, "--root", root, "--workspace", "team"],
      { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }));
  }
  return { run, save, cli };
}

test("compare keeps the original blocked set including omitted and unfinished scenarios", t => {
  const { run, cli } = workspace(t);
  run("original", { a:"BLOCKED", b:"BLOCKED", c:"BLOCKED", d:"BLOCKED", e:"BLOCKED", f:"BLOCKED", g:"BLOCKED",
    h:"PASS", i:"INCONCLUSIVE", k:null });
  run("fresh", { a:"PASS", b:"FAIL", c:"INCONCLUSIVE", d:"NOT_RUN", e:"BLOCKED", f:null,
    h:"FAIL", i:"PASS", j:"PASS", k:null }, "local");
  const diff = cli("compare", "--from", "original", "--to", "fresh");
  assert.deepEqual(diff.priorBlocked, {
    PASS:["a"], FAIL:["b"], BLOCKED:["e"], INCONCLUSIVE:["c"], NOT_RUN:["d"], unfinished:["f"], omitted:["g"],
  });
  assert.deepEqual(diff.environments, ["test", "local"]);
  assert.deepEqual(diff.added, ["j"]);
  assert.deepEqual(diff.otherChanges, {h:["PASS","FAIL"], i:["INCONCLUSIVE","PASS"]});
  assert.throws(() => cli("compare", "--from", "original", "--to", "fresh", "--status", "PASS"), /without selection filters/);
  assert.throws(() => cli("history", "--to", "fresh"), /Use --to only/);
  assert.equal(cli("history", "--from", "original").runs[0].results.a, "BLOCKED");
});

test("pending finds interrupted receipts across runs without exposing sensitive contents or closing on PASS", t => {
  const { run, save, cli } = workspace(t);
  run("previous", { A:"PASS" });
  run("legacy", { B:"FAIL" });
  run("confirmed", { A:"PASS" });
  save("confirmed", "effects.md", "CLOSED\r\nprivate");
  save("previous", "effects.md", "OPEN\nprivate");
  save("broken", "effects.md", "");
  save("unknown", "effects.md", "OPEN\nCLOSED\nprivate");
  const check = () => cli("pending");
  assert.deepEqual(check().runs, ["broken","previous","unknown"]);
  assert.ok(!JSON.stringify(check()).includes("private"));
  save("previous", "effects.md", "CLOSED\nprivate");
  assert.deepEqual(check().runs, ["broken","unknown"]);
  assert.throws(() => cli("pending", "--from", "confirmed"), /across the workspace/);
});
