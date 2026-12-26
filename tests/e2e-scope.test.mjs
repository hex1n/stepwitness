import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs", import.meta.url));
const source = "example.invalid/team/dispatch";

test("last run stays exact while a requirement finds its full baseline and later evidence", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, "desk");
  const write = (name, value) => {
    const f = path.join(base, name);
    fs.mkdirSync(path.dirname(f), { recursive:true });
    fs.writeFileSync(f, typeof value === "string" ? value : "---\n" + JSON.stringify(value) + "\n---\n# Example");
  };
  const call = (...args) => JSON.parse(execFileSync(process.execPath,
    [script,...args,"--root",root,"--source",source,"--module","."], { encoding:"utf8" }));
  const find = () => call("find","--requirement","R","--env","test").scope;
  const save = (run, scenarios, extra = {}) => {
    write("runs/" + run + "/plan.json", JSON.stringify({ scenarios, project:"desk", environment:"test", ...extra }));
    for (const key of new Set(scenarios.flatMap(id => id === "shared" ? ["R","S"] : ["R"]))) {
      write("runs/" + run + "/definitions/requirements/" + key + ".md", key);
    }
  };
  write("projects/desk.md", {source,module:"."});
  write("requirements/R.md","R");
  write("requirements/S.md","S");
  write("scenarios/shared.md", {projects:["desk"],requirements:["R","S"]});
  write("scenarios/send.md", {projects:["desk"],requirements:["R"]});
  save("0",["send"],{requirement:"R"});
  assert.equal(find().baseline,null);
  save("a",["shared","send"],{requirement:"R"});
  write("runs/a/results/shared.md","PASS");
  write("runs/a/results/send.md","FAIL");
  save("b",["shared","send"],{project:"other",requirement:"R"});
  save("c",["shared","send"],{environment:"local",requirement:"R"});
  save("d",["shared"],{requirement:"S"});
  save("e",["shared"],{requirement:"R",from:"a"});
  save("f",["send"]);
  const last = call("last");
  assert.equal(last.run,"f");
  assert.deepEqual(last.scenarios,["send"]);
  assert.deepEqual(last.requirementIds,["R"]);
  assert.deepEqual(find().later,["f","e"]);
  assert.deepEqual(call("find","--from","f").scenarios.map(s => s.id),["send"]);
  save("g",["shared"]);
  assert.deepEqual(call("last").requirementIds,["R","S"]);
  assert.deepEqual(find().later,["f","e"]);
  save("h",["send","shared"],{requirement:"R"});
  assert.equal(find().baseline,"a");
  assert.equal(call("last").run,"h");
  assert.equal(call("last").activity.run,"a");
  assert.deepEqual(find(),{plan:"h",baseline:"a",later:["h","f","e"]});
  write("runs/h/results/send.md","PASS");
  assert.equal(call("last").activity.run,"h");
  assert.equal(find().baseline,"a");
  write("runs/h/results/shared.md","NOT_RUN");
  assert.equal(find().baseline,"a");
  save("i",["shared","send"],{requirement:"R"});
  for (const id of ["shared","send"]) write("runs/i/results/"+id+".md","BLOCKED");
  assert.deepEqual(find(),{plan:"i",baseline:"a",later:["i","h","f","e"]});
  assert.equal(call("last").progress,"blocked");
  save("j",["send","shared"],{requirement:"R"});
  write("runs/j/results/send.md","BLOCKED");
  write("runs/j/results/shared.md","INCONCLUSIVE");
  assert.deepEqual(find(),{plan:"j",baseline:"j",later:[]});
  save("k",["shared","send"],{requirement:"R"});
  for (const id of ["shared","send"]) {
    write("runs/k/definitions/scenarios/"+id+".md",{projects:["desk"],requirements:["R"]});
  }
  const checks = ["shared.start","send.first","send.other"].map(key => ({key,entry:"SERVICE",check:"Compare results"}));
  write("runs/k/branch-plan.json",JSON.stringify(checks));
  write("runs/k/branches.jsonl", checks.slice(0,2).map(({key}) =>
    JSON.stringify({key,status:key==="send.first"?"FAIL":"PASS",actual:"SERVICE",evidence:"receipt"})).join("\n"));
  write("runs/k/results/shared.md","PASS");
  write("runs/k/results/send.md","FAIL");
  assert.equal(call("last").progress,"partial");
  assert.deepEqual(find(),{plan:"k",baseline:"j",later:["k"]});
  write("runs/k/effects.md","OPEN");
  assert.deepEqual(call("pending").runs,["k"]);
  save("l",["shared","send"]);
  write("runs/l/results/shared.md","FAIL");
  assert.deepEqual(find(),{plan:"k",baseline:"j",later:["k"],related:["l"]});
  write("scenarios/added.md", {projects:["desk"],requirements:["R"]});
  assert.deepEqual(find(),{plan:null,baseline:null,later:["k","j","i","h","f","e","a","0"],related:["l"]});
});
