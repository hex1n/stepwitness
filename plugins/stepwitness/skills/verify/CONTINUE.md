# Continue a prior run

This file covers two cases. They differ in where the work goes.

| Case | Where the work goes |
|---|---|
| The prior run delivered its report. | A new run directory. The delivered directory stays as it is. |
| The run stopped before it delivered a report. | The same run directory, from where it stopped. |

## After a delivered report

Read the delivered report. Its run directory is sealed. The tools refuse to write
into it.

- If the report cites a plan, read that plan and execute it. A cited plan that is
  missing is a gap.
- If the run had no plan, read three sources: the report, the original request
  and the repeatable checks. Recover the scope, the expectation sources, the IDs,
  the steps, the evidence and the remaining work from them.

Create a new run directory. Link each source that you use in the report, with
its SHA-256. Record the prior run in `run.json`, under `prior`. RESULTS-FORMAT.md,
"Run file", gives the fields:

- `run`: the path of the prior run directory
- `intent`: the intent, from "Choose the scope"
- `decisions`: the user's overrides, made in the prior run or since
- `obligations`: each open data obligation of the prior run
- `notJudged`: each earlier ID that this run does not judge, with the reason
- `fix`: for the intent `fix`, the evidence that "Judge the fix" asks for

An override changes the scope, a verdict, the environment, the entry, an
authorization or an exclusion. Follow each override in this run too.

Keep the earlier IDs. A finding or a scenario then keeps its number across runs.
Do not change the earlier evidence or the earlier report.

Before you create or reuse data, read the prior run's ledger and its report. Find
the retained IDs, the cleanup commands and the do-not-clean items. An open data
obligation is one of two things:

- a record that the prior run created and did not remove
- a write attempt whose outcome is not known

Carry each one into `prior.obligations`. `results close` names an obligation that
the new run does not carry.

### Choose the scope

State one intent in `prior.intent`:

- `repeat`: a repeat or fresh verification. Run the requested scope again. Include
  what passed before.
- `remaining`: finish the remaining work. Resume the outstanding items. Include
  the in-scope items that the earlier run never selected. If none remain, say so.
- `fix`: verify a fix. Select the earlier `failed`, `blocked` and `unverified`
  items. Add the dependents that use the fixed behavior. Name the affected
  dependents that the requested scope leaves out. Do not claim them as checked.

A request can ask for two of these. Then select the items of both. State `repeat`
if it is one of the two, otherwise `remaining`. Give the evidence of a fix in
`prior.fix` all the same.

### Judge the fix

Three things together verify a fix:

1. The fix is loaded where the run executes. Show the expected version, the
   loaded source or build, or a behavior that only the fix produces.
2. This run's execution reached the fixed code.
3. This run has its own new result, with its evidence.

Show the first two before you judge the fix. Name their evidence in `prior.fix`.
On a local build, also record them under `build` of the target, as the Local
builds section of SKILL.md says.

- Do not copy an earlier result into this run. An earlier failure becomes `passed`
  only by this run's own outcome and evidence. Changed source code alone changes
  no verdict. A success in another scenario changes none.
- Record the new status beside the earlier one. `results close` lists each earlier
  verdict that this run judged again. It lists each of the others as unfinished,
  with its earlier status.
- Run a repeatable check again from its own directory. If its inputs or expected
  values lie only in an earlier run directory, copy them beside the check first.
- A missing baseline leaves a comparison open. Never build a baseline from a new
  response.

## After an interruption

A run that stopped before it delivered its report is still one run. Continue it in
its own directory:

1. Read `run.json`, the files that it names and the newest files of the directory.
2. Run `results close --preview`. It lists what is missing.
3. Read again the files of the routing rows that match.
4. List unresolved attempts and uncleaned records first. Apply “Resume before
   sending” in WRITE.md before any further write. A count alone never authorizes
   a retry. Keep each remaining obligation in the report.
5. Add the interruption to `run.json`, under `interruptions`. Give the time of the
   stop, the time of the resumption and the reason.
6. Keep the steps that are done. A case can have a `passed` or `failed` verdict
   on record. Do not run it again, unless its script or expectation changed. The
   diagnostic retry in "Failures" of SKILL.md is the other exception.
7. Never replay a confirmed write. A changed script and input need a separate
   assessment of the new operation and its remaining scope.
8. Run the cases that remain. Give the runner a new `--out` directory inside the
   run directory.

Give each interruption period in the report's run context.
