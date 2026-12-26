# Plan, record and resume branches

## Freeze before execution

For acceptance or multi-path replay, choose the [current scope](replay.md) and use
`node ASSETS start --review --from BASE --env ENV` or a [fresh selection](assets.md#record-the-run).
ASSETS is the absolute path to scripts/assets.mjs.

Before reusing a plan, identify what it would miss. Review each actor, entry, handoff and [source obligation](scenarios.md#challenge-the-design).
Include blocked checks. Keep comparable keys and journeys. Explain entry corrections and sources in `reason`.

For additional independent checks, assign new keys and cite the original key in `splitFrom`.
Keep the old comparison denominator even when branches split.

```json
[
  {"key":"S3.cancel","rules":["R8.count"],"entry":"WEB","check":"Cancel keeps the visible selection","needs":["authorSession"]},
  {"key":"S3.invalid","rules":["R8.count"],"entry":"SERVICE","check":"Reject impossible quantity without a write","needs":["draftOwned"]},
  {"key":"S3.send","rules":["R9.send"],"entry":"COMBINED","check":"Submit through the form and verify the receipt","needs":["authorSession","draftOwned"]},
  {"key":"S3.open","rules":["R9.read"],"entry":"WEB","check":"Reviewer sees this revision once","needs":["reviewerSession","sameTeam"],"after":["S3.send"],"journey":true}
]
```

Choose the entry per independent assertion. Use WEB for visible behavior, SERVICE for direct calls and COMBINED for correlated UI and service proof.
Use WORKER for jobs and ISOLATED for required controlled experiments. Separate invalid service inputs that the UI prevents.
Split outcomes that can fail or block independently, including a rejection and its visible recovery.

Use separate `needs` for facts that can change independently. Check that each alias means the same thing wherever used.
Distinguish session, ownership and operation-specific permission. Name successful causal predecessors in `after`.
An expected rejection can pass. Mark the terminal continuity check with `journey`, never cleanup alone.
Freeze with `node ASSETS plan --from NEW --input DRAFT.json`. Omit the input to read a frozen plan.

## Measure decisive conditions

When a decision depends on several facts, prove each one. If two causes hide each other,
hold one fixed and change the other. A combined sample alone cannot establish both independent effects.

For measurable claims put setup facts in `given` and outcomes in `expect` with distinct scalar names.
Revisit inherited checks that lack these facts. For qualitative distinctions specify the observation in `check`.
Keep simple checks simple.

```json
{"key":"S3.tie","entry":"SERVICE","rules":["R8.order"],"check":"Newest ID wins a tie","given":{"distinctTimes":1,"rows":2},"expect":{"newestFirst":true}}
```

Have the probe compute actual values independently from fresh readbacks, including any necessary control.
Put the map in a new JSON file at the run root, for example `probe1.json`. Many branches can share one file.

```json
{"S3.tie":{"rows":2,"distinctTimes":1,"newestFirst":true}}
```

For a measured PASS or FAIL, set `evidence` to that bare filename. Keep raw observations and how each comparison was derived.
The helper pins `observed` values at append time. Do not copy expectations into observations.

A failed precondition invalidates the test setup. Repair it or record the gap. A product failure needs an observed breach under valid conditions.

## Record observations

In context.json, bind each alias to a verified predicate or specific gap. Use READY, MISSING, UNKNOWN or RELEASED.
Include sanitized observations, scope and lifetime. Update the context before recording the next attempt.

```json
{"authorSession":{"state":"READY","detail":"Author verified in team A"},"sameTeam":{"state":"MISSING","detail":"Only an outside reviewer available"}}
```

After each action or coherent group, submit a fresh JSON array with `node ASSETS record --from NEW --input BATCH.json`.
Use one writer. The helper validates the batch before appending to branches.jsonl, adding sequence numbers and binding snapshots.
Never regenerate earlier rows from a status table. After interruption inspect the journal and [reconcile effects](replay.md#resume) before repeating work.

```json
[
  {"key":"S3.cancel","status":"PASS","actual":"WEB","ui":"Clicked Cancel and reopened the unchanged selection","evidence":"View 2"},
  {"key":"S3.open","status":"BLOCKED","cause":"IDENTITY","blockedBy":"sameTeam","tried":"Access probe 3 found only an outside reviewer","resume":"Bind reviewer in team A"}
]
```

- PASS and FAIL require the planned `actual` entry and verified resources. For WEB and COMBINED describe the gesture and visible outcome in `ui`.
  Include correlated request and readback evidence where applicable. Check the control and terminal state.
- Use the same `flow` for all connected attempts, including predecessors. COMBINED and journeys require it. Give a different history a fresh alias.
- BLOCKED needs a specific MISSING predicate in `blockedBy`, `resume` and a probe in `tried` or an explicit `limit`.
  Cite evidence there once. Use `evidence` only for additional support.
  Choose IDENTITY, AUTHORITY, DATA, ENVIRONMENT, TOOL, OBSERVATION or CONTRACT as `cause`.
  Use DEPENDENCY only for a named failed, blocked or inconclusive predecessor. Keep every other unresolved predicate visible.
- INCONCLUSIVE names the attempted entry and missing proof. Use NOT_RUN with a reason for unattempted work, including unexplored alternatives and exhausted time.
  A group label, a neighboring experiment or an unverified assumption alone cannot establish a blocker.

Without the helper, preserve the same [schema](../branch-schema.json), sequence and frozen facts manually.
Use `"reviewed":true` in plan.json for this format. Leave historical runs untouched.

## Audit

Before writing results, run `node ASSETS coverage --from NEW`. Reconcile each source outcome with actual evidence,
including skipped variants, early releases and retries in place versus restarts. Correct while open.
First failure persists, otherwise the latest attempt counts.

Use the computed scenario verdict in results/ID.md. Precedence is FAIL, BLOCKED, INCONCLUSIVE, NOT_RUN, then PASS.
Keep gaps visible even on failure. After closure preserve the journal and link any correction with its evidence
in the report. Reconcile it on replay before trusting stored totals.

Report source obligations, completed journeys and branch verdicts separately. For branches show planned, decisive
(PASS plus FAIL), blocked, inconclusive and unattempted totals. Missing rows count as NOT_RUN.
`measured` counts decisive structured checks. Give rates only for known, nonzero denominators.
Verify each [recovery condition](replay.md#resume-selected-branches) against the affected paths before reporting its reach.
