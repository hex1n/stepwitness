# Formal plan

A formal plan guards a write that needs care before it runs: an operation that the
run's authorization request approved, or the plan or handoff the user asked for. On
one page a plan went through an independent check, and the check corrected six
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
  on earlier steps. Write a tree in the scenario plan format.
- For each class of data the run creates, its declared need: how many, which
  scenario needs them, and why.
- The four-property table: one row per state-changing operation, with each
  property's verdict and basis. Take where a write lands from code, configuration
  or a runtime response. While that is unknown, Contained has no basis and the
  scenario is `BLOCKED`.
- For each expected result, its expectation source. With no source, mark the
  result `NEEDS-DECISION`; agreement with the current code does not settle it.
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
unless the user names a path. A plan authorizes neither execution nor changes to
test code.

## Check the plan before delivery

1. Run `node scripts/plan-check/cli.mjs lint <plan>` on a plan with a scenario
   tree, and repair its errors. A plan that holds only a list does not take `lint`;
   it reports `not-v1`.
2. Have a fresh-context checker try to break the saved plan. A fork of the planning
   context does not qualify: it shares the blind spots that wrote the plan. Brief
   it with the plan path, the `resolve` output (or, for a list, the list and its
   inventory file), the request, the expectation sources and the pinned source
   revision.
3. The checker reads the driver's allow list and validation functions, the
   requests a dry run captured, and the property table. It answers one question
   from the source: can an allowed write touch data this run did not create? It
   returns each finding with the scenario it breaks and the source location that
   decides it.
4. Repair each supported finding in the field that owns it, or record it as a gap.
   Then have the checker confirm the repairs.

Without subagents, run the check yourself and say that it was not independent. Put
the check's record (who checked, what it found, what was repaired) in the reply.

## Hand off to an executor

In `run` mode, hand the plan to a fresh-context executor; without subagents,
execute it yourself. The brief carries:

- this skill's directory, naming SKILL.md's plan execution row as the files to
  follow;
- the plan path, the mode `run`, and for a continuation the prior report path;
- the scenario selection and each class of data's declared need;
- every constraint and authorization the user stated, quoted word for word;
- the scope: execution and diagnosis only; product fixes stay with you;
- the output path, when the user gave one;
- the return below, written out.

The executor returns, also when it is interrupted: the report path; every nonzero
status count, finding, blocker and open decision; the quantity it created per class
of data; retained data and pending cleanup; and harness drift. Relay the result
unchanged.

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

- Take each scenario's facts from `node scripts/plan-check/cli.mjs resolve <plan>`.
  If the tool cannot run, resolve them by hand with the plan format's inheritance
  rule.
- Select by scenario and variant IDs. Record the selection and the exclusions
  before execution.
- Hold an ID that carries `NEEDS-DECISION` or `BLOCKED`, or needs a missing
  capability, and every ID whose path runs through it. Record a held ID that the
  user selected as `blocked`, with no trigger run.
- Pin the plan, its `resolve` output, and each inventory or expectation file by path
  and content hash in the report's run context.
- A missing expectation source, or a missing or contradictory anchor, is a plan
  gap. Never repair it from the current code. A missing command, credential or
  probe is an execution blocker.
- Change an expected value only for a new approved source or an explicit user
  override. Record the previous value, the new value, the source and the scenarios
  it affects.
