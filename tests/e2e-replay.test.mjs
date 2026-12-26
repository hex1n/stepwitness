import test from "node:test";
import assert from "node:assert/strict";
import { differences } from "../plugins/stepwitness/skills/verify/scripts/branches.mjs";

function run(rows) {
  const plan = new Map(rows.map(([key, , entry = "WEB"]) => [key, { key, entry }]));
  const statuses = Object.fromEntries(rows.map(([key, status]) => [key, status]));
  return { plan, report: { statuses } };
}

test("prior decisions stay visible before cleanup even when the plan changed", () => {
  const old = run([
    ["S.keep", "PASS"], ["S.fix", "FAIL"], ["S.breach", "PASS"],
    ["S.skip", "PASS"], ["S.changed", "PASS"], ["S.omit", "FAIL"],
    ["S.block", "PASS"], ["S.noProof", "FAIL"], ["S.new", "BLOCKED"],
  ]);
  const next = run([
    ["S.keep", "PASS"], ["S.fix", "PASS"], ["S.breach", "FAIL"],
    ["S.skip", "NOT_RUN"], ["S.changed", "PASS", "SERVICE"],
    ["S.block", "BLOCKED"], ["S.noProof", "INCONCLUSIVE"], ["S.new", "PASS"],
  ]);
  const result = differences(old, next);
  assert.deepEqual(result.replay, {
    total: 8, repeated: 3, open: ["S.skip", "S.omit", "S.block", "S.noProof"], review: ["S.changed"],
  });
  assert.deepEqual(result.transitions["S.breach"], ["PASS", "FAIL"]);
  assert.deepEqual(result.changed, ["S.changed"]);
  assert.deepEqual(result.omitted, ["S.omit"]);
});

test("changed and still missing proof counts once, new decisions do not inflate replay", () => {
  const old = run([["S.move", "PASS"]]);
  const next = run([["S.move", "NOT_RUN", "SERVICE"], ["S.fresh", "PASS"]]);
  assert.deepEqual(differences(old, next).replay, { total: 1, repeated: 0, open: ["S.move"], review: [] });
  assert.deepEqual(differences(run([]), next).replay, { total: 0, repeated: 0, open: [], review: [] });
});
