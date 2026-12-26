import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../plugins/stepwitness/skills/verify/scripts/assets.mjs", import.meta.url));
const { join } = path;
const plan = [
  {key:"S.cancel", rules:["R.capacity"], entry:"WEB", check:"Cancel leaves inventory unchanged", needs:["clerk"]},
  {key:"S.issue", rules:["R.capacity"], entry:"SERVICE", check:"Issue one", needs:["clerk"]},
  {key:"S.claim", rules:["R.claim"], entry:"COMBINED", check:"Owner sees same issuance", journey:true,
    needs:["buyer"], after:["S.issue"]},
  {key:"F.host", rules:["R.claim"], entry:"ISOLATED", check:"Simulated error is reported"},
];
const ready = {state:"READY",detail:"Match verified in tenant T"};
const records = [
  {key:"S.cancel", status:"PASS", actual:"WEB", evidence:"view", ui:"Cancel and reopen show 1"},
  {key:"S.issue", status:"PASS", actual:"SERVICE", flow:"x", evidence:"readback in x"},
  {key:"S.claim", status:"BLOCKED", blockedBy:"buyer", resume:"recheck identity", evidence:"no matching account"},
];

function fixture(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "branches-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = join(root,"desk");
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const doc = meta => "---\n" + JSON.stringify(meta) + "\n---\n# Test";
  write(join(dir,"projects/shop.md"),doc({source:"example.invalid/team/shop",module:"."}));
  write(join(dir,"requirements/R.md"),"## Rules\n- [capacity] Reserve once\n- [claim] Verify delivery");
  for (const id of ["F","S"]) {
    const rules = [...new Set(plan.filter(b => b.key.startsWith(id+".")).flatMap(b => b.rules))];
    write(join(dir,"scenarios",id+".md"),doc({requirements:["R"],projects:["shop"],rules}));
  }
  const call = (args, error) => {
    const r = spawnSync(process.execPath,[script,...args,"--root",root,"--workspace","desk"],{encoding:"utf8"});
    assert.ifError(r.error);
    if(error) {
      assert.equal(r.status,1,r.stdout);
      assert.match(r.stderr,error);
    } else {
      assert.equal(r.status,0,r.stderr);
      return JSON.parse(r.stdout);
    }
  };
  const start = () => call(["start","--requirement","R","--env","test"]);
  const freeze = (run, rows, error) => call(["plan","--from",run,"--input",write(join(root,"draft.json"),rows)],error);
  const log = (out, rows) => write(join(out,"branches.jsonl"),rows.map(r=>JSON.stringify(r)).join("\n")+"\n");
  return { write, call, start, freeze, log };
}

test("partial work keeps the denominator, cohort, dependencies and live entry distinct", t => {
  const { write, call, start, freeze, log } = fixture(t);
  const {run,output} = start();
  assert.equal(call(["coverage","--from",run]).branches,undefined);
  freeze(run,plan);
  freeze(run,plan,/exist/i);
  write(join(output,"context.json"),{clerk:ready,buyer:{state:"MISSING",detail:"No authorized account"}});
  log(output,records);
  const view = call(["coverage","--from",run]).branches;
  assert.deepEqual(view.totals,{total:4,PASS:2,FAIL:0,BLOCKED:1,NOT_RUN:1,INCONCLUSIVE:0});
  assert.equal(view.byEntry.WEB.PASS,1);
  assert.equal(view.journeys.BLOCKED,1);
  assert.deepEqual(view.unrecorded,["F.host"]);
  assert.deepEqual(view.scenarios,{S:"BLOCKED",F:"NOT_RUN"});
  assert.deepEqual(view.rules,{"R.capacity":"PASS","R.claim":"BLOCKED"});
  assert.deepEqual(call(["blockers","--from",run]).blockers.buyer,["S.claim"]);
  const resume = call(["resume","--from",run,"--need","buyer"]);
  assert.deepEqual(resume.targets,["S.claim"]);
  assert.deepEqual(resume.prerequisites,["S.issue"]);
  assert.deepEqual(resume.order,["S.issue","S.claim"]);
  write(join(output,"results/S.md"),"PASS\nClaimed");
  call(["history","--from",run],/mismatch/);
});

test("invalid plans and ungrounded passes cannot erase missing obligations", t => {
  const { write, call, start, freeze, log } = fixture(t);
  const {run,output}=start();
  freeze(run,plan.slice(0,3),/Missing scenarios/);
  freeze(run,plan.filter(x=>x.key!=="S.claim"),/missing rules/);
  freeze(run,[...plan,plan[0]],/duplicate/);
  freeze(run,plan.map((b,i)=>i===1?{...b,after:["S.claim"]}:b),/Cyclic/);
  freeze(run,plan.map((b,i)=>i===1?{...b,after:["S.absent"]}:b),/Unknown prerequisite/);
  freeze(run,plan);
  const claim = {key:"S.claim",status:"PASS",actual:"COMBINED",ui:"Received after refresh",flow:"y",evidence:"receipt"};
  const reject = (rows,expected) => {
    log(output,rows);
    call(["coverage","--from",run],expected);
  };
  reject([records[0]],/Unverified resource/);
  write(join(output,"context.json"),{clerk:ready,buyer:ready});
  reject([{...records[0],actual:"SERVICE"}],/Wrong entry/);
  reject([{...records[0],ui:undefined}],/Missing UI/);
  reject([claim],/Unproven prerequisite/);
  reject([records[1],claim],/Different flow/);
  reject([{...claim,key:"S.fake"}],/Unplanned/);
});

test("fresh replay carries branch definitions only; failures remain visible on retry", t => {
  const {write,call,start,freeze,log}=fixture(t);
  const {run,output}=start();
  freeze(run,plan);
  write(join(output,"context.json"),{clerk:ready,buyer:ready});
  log(output,[...records,{key:"F.host",actual:"ISOLATED",status:"FAIL",evidence:"Wrong outcome"},
    {key:"F.host",actual:"ISOLATED",status:"PASS",evidence:"Later success"}]);
  const first=call(["coverage","--from",run]).branches;
  assert.equal(first.attempts,5);
  assert.equal(first.totals.total,4);
  assert.equal(first.statuses["F.host"],"FAIL");
  write(join(output,"results/S.md"),"BLOCKED");
  write(join(output,"results/F.md"),"FAIL");
  const next=call(["start","--from",run,"--env","test"]);
  assert.equal(call(["coverage","--from",next.run]).branches.unrecorded.length,4);
  assert(!fs.existsSync(join(next.output,"context.json")));
  write(join(next.output,"context.json"),{clerk:ready,buyer:ready});
  log(next.output,[...records,{key:"S.claim",status:"PASS",actual:"COMBINED",ui:"New receipt",flow:"x",evidence:"matching key"}]);
  write(join(next.output,"results/S.md"),"PASS");
  const delta=call(["compare","--from",run,"--to",next.run]);
  assert.deepEqual(delta.branches.transitions["S.claim"],["BLOCKED","PASS"]);
  assert.deepEqual(delta.priorBlocked.PASS,["S"]);
  assert.deepEqual(delta.branches.transitions["F.host"],["FAIL","NOT_RUN"]);
});
