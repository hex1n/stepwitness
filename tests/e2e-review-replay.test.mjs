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

test("review preserves obligations and checks each attempt against its own resources", t => {
  const {call,start,freeze,write,log}=fixture(t);
  const old=start();
  freeze(old.run,plan);
  const fresh=call(["start","--from",old.run,"--review","--env","test"]);
  const {output,run}=fresh;
  const branch=(a,e)=>call(["record","--from",run,"--input",write(join(output,"draft.json"),a)],e);
  const context=ctx=>write(join(output,"context.json"),ctx);
  const view=()=>call(["coverage","--from",run]).branches;
  const missing={state:"MISSING",detail:"Buyer unable to open selected order"};
  const released={state:"RELEASED",detail:"Returned the reservation"};
  const revised=plan.map(x=>x.key==="S.claim"?{...x,needs:["clerk","buyer"]}:x);
  freeze(run,revised.filter(x=>x.key!=="S.cancel"),/lost branch/);
  freeze(run,revised.map(x=>x.key==="S.cancel"?{...x,entry:"SERVICE"}:x),/entry change/);
  freeze(run,revised);
  context({clerk:ready,buyer:missing});
  const hold={...records[2],cause:"IDENTITY",tried:"Business session reported a different owner"};
  branch([records[0],{...hold,blockedBy:"clerk"}],/unavailable|missing/i);
  assert.equal(view().attempts,0);
  branch([{...hold,blockedBy:"unknown"}],/unrelated/i);
  branch([records[2]],/cause|diagnos/i);
  branch([{...hold,tried:undefined}],/probe|attempt|limit/i);
  branch([records[0],records[1],hold]);
  const blocked=view();
  assert.equal(blocked.attempts,3);
  assert.equal(blocked.causes.IDENTITY,1);
  assert.deepEqual(blocked.blockers.buyer,["S.claim"]);
  assert.deepEqual(blocked.resume.ready,["F.host"]);
  const impact=call(["resume","--from",run,"--need","buyer"]);
  assert.deepEqual(impact.targets,["S.claim"]);
  assert.deepEqual(impact.ifRestored,["S.claim"]);
  context({clerk:released,buyer:ready});
  assert.equal(view().statuses["S.cancel"],"PASS");
  assert.deepEqual(view().releasedEarly.clerk,["S.claim"]);
  context({clerk:ready,buyer:ready});
  branch([{key:"S.claim",status:"PASS",actual:"COMBINED",ui:"Recipient sees one order",flow:"x",evidence:"Read back matching order"}]);
  assert.equal(view().scenarios.S,"PASS");
  assert.equal(view().attempts,4);
  assert.equal(view().totals.total,4);
  assert.equal(view().decisive,3);
  const journal=fs.readFileSync(join(output,"branches.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
  assert.deepEqual(journal.map(r=>r.seq),[1,2,3,4]);
  assert.equal(journal[2].bindings.buyer.state,"MISSING");
  log(output,journal.slice(1));
  call(["coverage","--from",run],/sequence/i);
});

test("reviewed plans retain valid service tests, mixed dependencies and authorization limits", t=>{
  const {call,freeze,write}=fixture(t);
  const {run,output}=call(["start","--requirement","R","--review","--env","local"]);
  freeze(run,plan);
  write(join(output,"context.json"),{clerk:{state:"MISSING",detail:"No write grant"},buyer:ready});
  const submit=rows=>call(["record","--from",run,"--input",write(join(output,"events.json"),rows)]);
  submit([{key:"S.issue",status:"BLOCKED",blockedBy:"clerk",cause:"AUTHORITY",limit:"No issuance in tenant T",resume:"Grant test issuance",evidence:"Project policy"},
    {key:"S.claim",status:"BLOCKED",blockedBy:"S.issue",cause:"DEPENDENCY",tried:"No receipt from issuance",resume:"Recreate same order",evidence:"S.issue unavailable"},
    {key:"F.host",status:"NOT_RUN",evidence:"No attempt before stopping"}]);
  const view=call(["coverage","--from",run]).branches;
  assert.equal(view.causes.AUTHORITY,1);
  assert.equal(view.causes.DEPENDENCY,1);
  assert.deepEqual(view.unrecorded,["S.cancel"]);
  assert.equal(view.totals.NOT_RUN,2);
  const next=call(["start","--from",run,"--env","local"]);
  assert.equal(call(["coverage","--from",next.run]).branches.attempts,0);
  assert(!fs.existsSync(join(next.output,"context.json")));
});

test("a reviewed run stays open through a pause and seals its journal independently of reports", t => {
  const {call,freeze,write}=fixture(t);
  const {run,output}=call(["start","--review","--requirement","R","--env","test"]);
  freeze(run,plan);
  const finish = error => call(["finish","--from",run],error);
  const append = (rows,error) => call(["record","--from",run,"--input",write(join(output,"batch.json"), rows)],error);
  const results = join(output,"results");
  const journal = join(output,"branches.jsonl");
  const read = file => fs.readFileSync(file,"utf8");
  const view = () => call(["coverage","--from",run]);
  write(join(output,"effects.md"),"OPEN\nCheck delivery");
  write(join(output,"context.json"),{clerk:ready,buyer:{state:"MISSING", detail:"Awaiting approval"}});
  append([records[0],records[1],{...records[2],cause:"AUTHORITY",limit:"Awaiting approval"}]);
  write(join(output,"run.md"),"Interim report. One decision pending.");
  finish(/unrecorded/i);
  assert.deepEqual(view().results,{F:null,S:null});
  write(join(output,"context.json"),{clerk:ready,buyer:ready});
  const host={key:"F.host",status:"FAIL",actual:"ISOLATED",evidence:"Failure visible"};
  append([{key:"S.claim",status:"PASS",actual:"COMBINED",ui:"Order received",flow:"x",evidence:"Matching delivery"},
    host,{...host,status:"PASS",evidence:"Retry succeeded"}]);
  const frozen=read(journal);
  const expected={F:"FAIL",S:"PASS"};
  assert.deepEqual(finish().results,expected);
  assert.deepEqual(view().results,expected);
  assert.deepEqual(call(["pending"]).runs,[run]);
  fs.renameSync(results,join(output,"saved"));
  append([host],/sealed/i);
  assert.equal(read(journal),frozen);
  assert.deepEqual(finish().results,expected);
  for (const name of ["F.md","S.md"]) assert.equal(read(join(results,name)),read(join(output,"saved",name)));
  write(join(results,"S.md"),"FAIL");
  finish(/conflict/i);
  assert.equal(read(join(results,"S.md")),"FAIL");
  write(join(results,"S.md"),read(join(output,"saved/S.md")));
  fs.appendFileSync(journal,"\n");
  for (const cmd of ["history","coverage","resume","finish"]) call([cmd,"--from",run],/seal/i);
  write(journal,frozen);
  fs.appendFileSync(join(output,"branch-plan.json"),"\n");
  call(["coverage","--from",run],/seal/i);
});
