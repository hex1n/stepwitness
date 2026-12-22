# Formal plan

A formal plan guards a write that needs care before it runs. Write one in two
cases:

- The run's authorization request approved an operation.
- The user asked for a formal plan or a handoff.

What must be tested is in the scenario plan of the feature. This plan points at it
and does not repeat it.

On one page, a plan went through an independent check. The check corrected six
wrong expected results before anything ran.

## Authorization and the plan

- If the run has no approval yet, write no plan for the write. SKILL.md's "Four
  properties" decides which operations go into the authorization request.
- If the request is approved, plan only the approved operation, before it runs.
  Cite the approval in the plan. Do not ask again for what the approval covers.
- If a supplementary request is approved, plan its operation in the same way
  before it runs. Such a request is for a write effect found during the run.

## What a plan holds

- The scope, pointing at its inventory file.
- A list of the checks, or a scenario tree when several steps carry state or depend
  on earlier steps. Write a tree in the scenario plan format. Give each check of a
  list an ID. Do not remove the format declaration from a tree to make it a list.
  `pin` refuses such a plan.
- A plan can change another plan. Such a plan names the other plan and states only
  the differences. The IDs of the other plan stay in force unless this plan
  restates them.
- For each class of data the run creates, its declared need: how many, which
  scenario needs them, and why.
- The four-property table: one row per state-changing operation, with each
  property's verdict and basis. Take where a write lands from code, configuration
  or a runtime response. While that is unknown, Contained has no basis and the
  scenario is `BLOCKED`.
- For each expected result, its expectation source. With no source, mark the
  result `NEEDS-DECISION`. Agreement with the current code does not settle it.
  Name where the value came from: `document`, `user`, `reference-system`,
  `store-query`, `invariant`, `calculation`, or `target-code` for a value read
  from the code under test. A threshold, limit, boundary or state change whose
  only source is `target-code` is `NEEDS-DECISION`: ask the user or the document
  for the value.
- Exceptions, gaps, and the decisions the user must make.

Leave out the facts that other places check, so the executor does not run a
second, flatter copy of them:

| Fact | Where it lives |
|---|---|
| Where an allowed write's identifier sits in the request | The driver's validation function |
| Which stores a write changes | The run's read-back by run marker |
| An expected result equal to the reference's | The reference's observation on the same input; the plan states only differences |
| Which inventory items were covered | The run's records against the inventory |

Save the plan as `.stepwitness/plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md`
unless the user names a path. Keep its receipt, its `resolve` output and the record
of its check beside it. Name them after the plan, with the endings
`.receipt.json`, `.resolved.json` and `.check.md`. A plan authorizes neither
execution nor changes to test code.

## Check the plan before delivery

Pin the plan, have it checked, and pin it again with the check. PLAN-CHECK.md
gives every option of `pin`.

1. If the plan has a scenario tree, run `node scripts/plan-check/cli.mjs lint <plan>`
   and repair its errors. A list plan does not take `lint`. For a list plan,
   `lint` reports `not-v1`, and that finding is not a failure of the plan.
2. Pin the plan: `node scripts/plan-check/cli.mjs pin <plan> --out <receipt>`. Keep
   the receipt beside the plan. The command prints the hash of this version.
   - For a scenario tree, add `--resolved <file>`.
   - For a list plan, add `--ids` with each ID of the list.
   - For a plan that changes another plan, add `--base` with that plan's receipt.
3. Have a fresh-context checker try to break the saved plan. A fork of the planning
   context does not qualify. It shares the blind spots that wrote the plan. Give
   the checker these items:
   - the plan path and the hash from step 2
   - the `resolve` output, or for a list plan the list and its inventory file
   - the request
   - the expectation sources
   - the pinned source revision
4. The checker reads these sources:
   - the driver's allow list and validation functions
   - the requests that a dry run captured
   - the property table

   It answers one question from the source: can an allowed write touch data that
   this run did not create? It returns each finding with the scenario it breaks
   and the source location that decides it.
5. Repair each supported finding in the field that owns it, or record it as a gap.
   Then have the checker confirm the repairs.
6. Save the record of the check beside the plan. The checker writes who checked,
   which version and what the check found. Add what you repaired.
7. Pin the plan again with the check. Run the command of step 2 again, with the
   same `--out` and the same plan options. Add `--checked <hash from step 2>`,
   `--check-record <file>` and `--independent`.
8. Run `node scripts/results/cli.mjs close --plan <receipt>`. If it reports a gap,
   supply what is missing, such as the check or a file. If the plan itself must
   change after step 7, start again at step 2 and have the new version checked.

Without subagents, run the check yourself. Then pass `--self-check` in step 7. Say
in the delivery that the check was not independent.

Deliver the plan, the record of its check, and each item that the close lists for
the delivery to state. Also give the record in the reply: who checked, what the
check found and what was repaired. A `plan` request needs no run directory and no
results.

Do not change the plan after step 7. A changed plan is another version. The
receipt and the check do not cover it. Pin and check the new version.

## Hand off to an executor

In `run` mode, hand the plan to a fresh-context executor. Without subagents,
execute it yourself. The brief carries these items:

- this skill's directory, naming SKILL.md's plan execution row as the files to
  follow
- the plan path, the mode `run`, and for a continuation the prior report path
- the scenario selection and each class of data's declared need
- every constraint and authorization the user stated, quoted word for word
- the scope: execution and diagnosis only (product fixes stay with you)
- the output path, when the user gave one
- the return below, written out

The executor returns these items, also when it is interrupted:

- the report path
- every nonzero status count, finding, blocker and open decision
- the quantity that it created per class of data
- retained data and pending cleanup
- harness drift

Relay the result unchanged.

### Parallel executors

Three executors once repeated the same build check and hit the same harness gaps,
and nobody merged the gaps back. Before you dispatch several executors:

- Confirm the deployed build once, and refresh the inventory from it.
- Run the harness's entry, identity, drive and evidence capture once. Fix any drift
  in the harness before dispatch.
- Give each executor its own run marker and, on a page, its own browser session.
- Executors return harness drift instead of writing the harness. Before delivery,
  merge it into `.stepwitness/harness/HARNESS.md` and name the merged recipes.

## Execute a plan

An existing plan does not authorize this run. An earlier approval does not show
that the environment, the target and the plan still agree. Check each of them
again.

Before you write `run.json`, find out which version of the plan you have:

- If the plan has a receipt, run `node scripts/results/cli.mjs close --plan <receipt>`.
  If the close says that the plan changed after the pin, stop and tell the user
  which version was checked. Do not pin over the receipt. A new pin without the
  check options drops the check.
- If the plan has no receipt, pin it as it is. The close then reports that no
  check is on record. Carry that gap into the report.
- If `pin` cannot run or refuses the plan, leave `plan` out of `run.json`. Pin the
  plan by path and content hash in the report's run context, and say why no
  receipt exists. Record the selection there too.

Then execute:

- For a scenario tree, take each scenario's facts from the pinned `resolve` output.
  If the tool cannot run, resolve them by hand with the plan format's inheritance
  rule. Say so in the report. For a list plan, take each check's facts from its
  row of the plan.
- A plan that the tool cannot read is not a reason to select less.
- Select by scenario and variant IDs. Before execution, record the selection in
  `run.json`: `plan.receipt` and `plan.selected`. Record each ID of the plan that
  is not selected, with its reason, in `scope.exclusions`. RESULTS-FORMAT.md gives
  the fields.
- Hold an ID that carries `NEEDS-DECISION` or `BLOCKED`, or needs a missing
  capability. Hold every ID whose path runs through such an ID. Do not trigger a
  held ID. If the user selected it, give it a reason in `plan.notRun`. The report
  names it with the token that holds it. The tool counts no record for it.
- Account for each selected ID once. An ID that ran has a record of the runner. An
  ID that did not run has a reason in `plan.notRun`. Do not give an ID both.
  `results close` names each ID that has neither, and each ID that has both.
- Cite the plan receipt in the report's run context. The receipt pins the plan and
  its `resolve` output. Also pin each inventory or expectation file there by path
  and content hash, unless a runner's receipt pins it.
- A missing expectation source, or a missing or contradictory anchor, is a plan
  gap. Never repair it from the current code. A missing command, credential or
  probe is an execution blocker.
- Change an expected value only for a new approved source or an explicit user
  override. Record the previous value, the new value, the source and the scenarios
  that it affects. For interface checks, record each change in the run file's
  `expectationChanges`; the close compares each check with the last delivered run.
