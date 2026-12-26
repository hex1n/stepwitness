import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validatePlan, checkRevision, inspect, appendBatch } from "../plugins/stepwitness/skills/verify/scripts/branches.mjs";

const old = { key:"S.lookup", entry:"SERVICE", rules:["R.order"], check:"Stable order through two batches" };
const timed = { ...old, given:{ rows:9, distinctTimes:1 }, expect:{ complete:true, batches:2 } };
const observation = {rows:9, distinctTimes:1, complete:true, batches:2};
const pass = {key:old.key, status:"PASS", actual:"SERVICE", evidence:"probe.json"};
const scope = [{id:"S", rules:["R.order"]}];
const read = (plan, row) => inspect(plan, JSON.stringify({ ...row, seq:1, bindings:{} }), {}, {reviewed:true});

test("data readiness is independent from a business failure and incomplete claims stay open", () => {
  const plan=validatePlan([timed],scope);
  assert.throws(()=>read(plan,pass),/Missing observation/);
  assert.throws(()=>read(plan,{...pass,observed:{ ...observation,distinctTimes:2 }}),/Precondition/);
  assert.throws(()=>read(plan,{...pass,observed:{ ...observation,batches:3 }}),/Expected/);
  assert.throws(()=>read(plan,{...pass,status:"FAIL",observed:observation}),/breach/);
  assert.throws(()=>read(plan,{...pass,status:"FAIL",observed:{...observation,distinctTimes:2,complete:false}}),/Precondition/);
  assert.equal(read(plan,{...pass,status:"FAIL",observed:{...observation,batches:3}}).totals.FAIL,1);
  assert.equal(read(plan,{...pass,observed:observation}).totals.PASS,1);
  assert.equal(read(plan,{...pass,status:"INCONCLUSIVE"}).totals.INCONCLUSIVE,1);
  assert.throws(()=>validatePlan([{...timed,given:{complete:true}}],scope),/overlap/);
  assert.throws(()=>checkRevision(validatePlan([old],scope),[timed],["S"]),/condition/);
  assert.equal(read(validatePlan([old],scope),pass).totals.PASS,1);
});

test("a missing fact can be reported once without treating uncertainty as a probe", () => {
  const plan=validatePlan([{...old,needs:["authorizedReader","rightAccount"]}],scope);
  const resources={authorizedReader:{state:"READY",detail:"Reader signed in"},rightAccount:{state:"MISSING",detail:"Different account"}};
  const gap={key:old.key,status:"BLOCKED",tried:"Reader cannot open selected account",cause:"IDENTITY",blockedBy:"rightAccount",resume:"Bind matching reader"};
  const s=appendBatch(plan,"",resources,[{...gap,evidence:gap.tried}]);
  assert.equal(JSON.parse(s).evidence,undefined);
  assert.equal(inspect(plan,s,resources,{reviewed:true}).totals.BLOCKED,1);
  assert.throws(()=>inspect(plan,appendBatch(plan,"",resources,[{...gap,blockedBy:"authorizedReader"}]),resources,{reviewed:true}),/missing resource/);
  assert.throws(()=>inspect(plan,appendBatch(plan,"",resources,[{...gap,tried:undefined}]),resources,{reviewed:true}),/evidence|probe|fields/);
});

test("real CLI discovers reusable methods without running them and pins fresh measurements", t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"e2e-claims-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=(name,data)=>{
    fs.mkdirSync(path.dirname(name),{recursive:true});
    fs.writeFileSync(name,typeof data==="string"?data:JSON.stringify(data));
    return name;
  };
  const base=path.join(root,"app");
  const method=file(path.join(base,"shared","read.cjs"),"throw Error('discovery executed this')");
  file(path.join(base,"projects","shop.md"),'---\n{"source":"sample.invalid/shop","module":"."}\n---\nShop');
  file(path.join(base,"requirements","R.md"),'## Rules\n- [order] Stable selection');
  file(path.join(base,"scenarios","S.md"),'---\n{"projects":["shop"],"requirements":["R"],"rules":["R.order"]}\n---\nCheck ordering');
  const script=fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs",import.meta.url));
  const cli=(args,err)=>{
    const r=spawnSync(process.execPath,[script,...args,"--workspace","app","--root",root],{encoding:"utf8"});
    assert.ifError(r.error);
    if(err){assert.equal(r.status,1);assert.match(r.stderr,err);return}
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  const {output,run,methods}=cli(["start","--review","--requirement","R","--env","local"]);
  assert.equal(methods["shared/read.cjs"].length,64);
  const doc=(n,obj)=>file(path.join(output,n),obj);
  cli(["plan","--from",run,"--input",doc("plan-input.json",[timed])]);
  const record=(row,err)=>cli(["record","--from",run,"--input",doc("input.json",[row])],err);
  record({...pass,evidence:"../outside.json"},/evidence path/i);
  doc("probe.json",{[old.key]:{...observation,distinctTimes:2}});
  record(pass,/Precondition/);
  assert.equal(fs.existsSync(path.join(output,"branches.jsonl")),false);
  doc("probe.json",{[old.key]:observation});
  record(pass);
  doc("probe.json",{});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output,"branches.jsonl"),"utf8")).observed,observation);
  assert.equal(cli(["coverage","--from",run]).branches.measured,1);
  file(method,"// changed method");
  const next=cli(["start","--from",run,"--env","test"]);
  assert.notEqual(next.methods["shared/read.cjs"],methods["shared/read.cjs"]);
  assert.equal(fs.existsSync(path.join(next.output,"probe.json")),false);
});
