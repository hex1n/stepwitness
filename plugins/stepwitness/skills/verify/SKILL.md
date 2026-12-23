---
name: verify
description: >
  Plan, execute and present source-backed acceptance scenarios: E2E,
  integration or regression tests against a deployed or running system. Use
  for scenario planning, running or continuing a plan/report, or writing the
  project's verification harness: how to launch, check, drive, and observe the
  running system.
  中文：验收、从页面验一下、接口对照、验一下改动、本地验证、去测试环境把流程走一遍、只验这个接口、快速回归、端到端测试、重新跑一下端到端、业务回归、场景测全了没有、出验收计划、按报告续跑、本地怎么跑起来、验证环境说明。
---

# Verify

## Start

Choose the outcome first. An explicit unquoted leading `plan`, `run` or
`harness` selects the mode. Quoted names and paths are operands. Otherwise infer
the mode from the request. Script paths start at this skill's directory.
Run commands from the project with the resolved script path.

| Request | First step | Done when |
|---|---|---|
| Coverage question | Run `node scripts/results/cli.mjs status`. For one feature add `--feature NAME` to see its scenario table. Check the plan against the source. | Give the denominator, what the evidence proves and what is still open. |
| `plan` | Follow the Scenario plan row. Do not execute. | `results plan` left nothing open or you delivered the open items with the plan. A formal plan also needs a clean `results close --plan RECEIPT`. |
| `harness` | Follow the Harness row. | A fresh shell ran the recipe once with a real business call and evidence. |
| `run` | Run `node scripts/results/cli.mjs status` first, even on a later turn. List pending calls and cleanup before starting another run. | Deliver the report and evidence after `results close --final --report FILE` sealed the directory. |

For a new run, choose the entry, find its harness recipe and write
[run.json](RESULTS-FORMAT.md#run-file-verify-run1) before the first call. Keep
the request verbatim, scope, exclusions, targets, entries and stand-ins current.
One executor follows a direct run through delivery. No formal plan, pre-run
review or handoff is needed except in the Formal plan row.

## Authorization

- Production and restricted targets need explicit user direction even for reads.
  Never touch protected objects. Use entries named by the user, project or
  harness. Report how you found any other entry and ask before using it on a
  shared target. A local process reaching a shared store counts as shared.
- Trace each shared query down to its effects and put the trace into
  `effects.json` before sending. The interface runner sends nothing else to a
  shared target. Recheck when the entry, environment or stores change. Treat an
  unknown effect as a write. On discovering an untraced query stop before the
  next step and check its landings. Follow [Writes and recovery](WRITE.md) for any possible write.
- Keep cookies, tokens, passwords and headers out of records and replies. Scan
  before sharing and scan all run records before delivery, including scripts'
  output. Keep product code, tracked files, tests and commits untouched without
  authorization.

### Four properties

On shared targets, only the project's declared rule, or the scope of a delivered run
that the user asks to repeat, can allow a write without asking. Establish Own, Contained, Needed and Recoverable for each operation.
Follow [the decision table](WRITE.md#four-properties) before asking or sending.
A purely read-only test run needs no write authorization.

### The write boundary

No write without a trace, a valid scope and an attempt on the ledger. Apply the
[send checks](WRITE.md#the-write-boundary) and the [file contracts](RESULTS-FORMAT.md#write-boundary).
An unknown result stops replay. A negative read alone cannot exclude a late
effect. Register created IDs, clean up and read back. A new directory grants
no retries.

## The entry

Use the actor's actual entry. The target is the side under verification. A
reference is another implementation, version, entry, environment or executable
specification that the contract says should agree with the target.

| Scope of the request | Entry |
|---|---|
| Page, console or in-app web page | Use the Page row. Declare any replacement of the surrounding app. |
| Mini program, desktop or mobile client | Use a project driver. If absent, state the client is unverified and offer its interface. |
| Backend repository or explicit interface request | Use the Interface row with the real gateway and issued login. |
| Job or callback | Use the Interface row with the real caller's input. For a WeChat callback read [A message callback](CLIENT.md#a-message-callback). |

If the real path is unavailable, disclose any direct service call, synthetic
login, mock or local copy as a stand-in and state what it leaves unproven.

## What to read

Read only applicable rows and sections, at the step where they matter. Revisit
them as facts change. Load a format section before creating or interpreting
that artifact. Recover any needed section lost from context.

| Situation | Next step |
|---|---|
| Interruption or compaction | [After an interruption](CONTINUE.md#after-an-interruption). Read the run file, named files and latest records. Preview the same directory. Resolve [pending writes](WRITE.md#resume-before-sending) first. Keep completed work and use fresh output paths for remaining cases. |
| Repeat after delivery and status offers `rerun` | [RERUN.md](RERUN.md) replaces the ordinary layer and report instructions for the saved scope. It sends the saved writes again. Add `--affected` only for a requested incremental check. Use the relevant layer for additional work. |
| Other continuation of a delivered report | [CONTINUE.md](CONTINUE.md). Start a new directory, carry decisions and data obligations, then use Plan execution or the prior layer. |
| Scenario plan | For `plan`, a whole feature, a changed requirement or a coverage question, use [SCENARIOS.md](SCENARIOS.md) and [Inventory](RESULTS-FORMAT.md#inventory). Keep stable IDs, the source and its total. List the independently testable outcomes first, then bind [required checks](RESULTS-FORMAT.md#required-checks) to each. No review or handoff. A plan never replaces page exploration. |
| Harness | For `harness` or a missing recipe use [HARNESS.md](HARNESS.md). For a page add [Page driver](PAGE.md#3-page-driver) and [CLIENT.md](CLIENT.md). Apply the run and write rules to the proof. |
| Page | [PAGE.md](PAGE.md) sections 1–6, Journey rules and In the report. Use sections 7–8 for writes and saved scripts. In [CLIENT.md](CLIENT.md) read through Records, then only the applicable driver notes. Explore read-only first. Use [CAPTURE-CHECK.md](CAPTURE-CHECK.md) for rules, command and judgment. Use [Action records](RESULTS-FORMAT.md#action-records-control-actions1) for control counts. |
| Interface | [INTERFACE.md](INTERFACE.md) through Running cases. Add the comparison and changed-expectation sections as needed. For one-call cases read [Case table](INTERFACE-CHECK.md#case-table) and [Command line](INTERFACE-CHECK.md#command-line). For dependent steps use [Library](INTERFACE-CHECK.md#library). Read adapter, comparison, judged surface or write sections when applicable. |
| Page and backend | When required by the request, project or expectation, follow Page then Interface for the comparison or persisted effect. Reuse the page action. Do not repeat its write. |
| Formal plan | For a write approved in this run's authorization request, or an explicit formal plan or handoff. Save request and reply. Plan each approved operation alone before execution. Use [PLAN.md](PLAN.md), [PLAN-CHECK.md](PLAN-CHECK.md) and, for a scenario tree, [PLAN-FORMAT.md](PLAN-FORMAT.md). Pin and independently check the plan and guards before fixing scope. |
| Plan execution | For an existing plan or handoff, read [PLAN.md](PLAN.md), [PLAN-FORMAT.md](PLAN-FORMAT.md) and [PLAN-CHECK.md](PLAN-CHECK.md), then the applicable layer. |
| Local build | Apply [Local builds](#local-builds) in addition to the layer. |
| Output elsewhere | Before writing a user-named path outside the workspace use [Output outside the workspace](RESULTS-FORMAT.md#output-outside-the-workspace). |
| Delivery | Use [DELIVER.md](DELIVER.md) as the report grows. For merges, receipts and closing, read the relevant section of [RESULTS-FORMAT.md](RESULTS-FORMAT.md). |

## Workspace

Keep all verification artifacts local in `.stepwitness/` at the repository root,
even if other task files go in `.scratch/`. Never nest the workspace. On creation
write `*` into its own `.gitignore`. Leave project ignore files alone.

- Reuse committed recipes read-only. Keep local recipes in `harness/HARNESS.md`.
- Keep repeatable checks, inputs and expectations in `scenarios/{feature}/`.
  Pass target, sample and run marker as arguments. Keep run-specific IDs and
  times out of the code. Confirm project test discovery skips these files.
  Report each file and invocation. List scripts, and the cleanup above all, in
  [repeat.json](RESULTS-FORMAT.md#scripts-of-a-repeat) so that a repeat runs them.
- Keep formal plans in `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md`
  with receipts, resolution and check records beside them.
- Use `runs/{feature}/{yyyymmdd-hhmm}/` in local time. Add `-2`, `-3` on collision.
  Keep evidence and the report there. Leave `delivery/` to the tools. Never
  change a sealed run.

After creating or extending the workspace run `git rev-parse --is-inside-work-tree`
there. Outside Git, state that in the report. Resolve other Git errors and
recheck. In Git, run `git add --dry-run -A -- .stepwitness` from the root.
Name any path it would stage as a blocker in both report and reply.

## Verdicts

Give each expected result an observation and a source independent of this run.
Record the source of a stated value in `from`. Never take thresholds, limits,
boundaries or state changes from the code under test. Ask the user or use the
contract. A first observation is `unverified`.

| Expectation source | Agreement | Contradiction |
|---|---|---|
| `specified`: an approved requirement, contract or user direction at a named revision | Confirms the requirement | A defect at the observed point |
| `derived`: a named reference, invariant or independent calculation | Consistent with it | Diverges; confirm intent before you call it a product defect |
| `observed`: a pinned earlier observation | Behavior stayed the same | Behavior changed; correctness is open |

Keep the raw comparison status. Count only checks that could fail. Fix empty,
unconstrained or partially judged comparisons, or justify them in the report.
Keep `target-code`, baseline-only, stand-in and other limited results apart,
even when another check of the same case passed independently.
Compare the same case, environment, entry and dependencies. A substitute pass
cannot clear a real failure. Changed expectations require fresh evidence.

| Status | Meaning |
|---|---|
| `passed` | Every expected result of the ID has its own observation that agrees with an independent source; a change has reach evidence. |
| `failed` | At least one valid observation contradicts its expectation. |
| `blocked` | A required condition, capability, grant or probe is missing; say whether the trigger ran. |
| `unverified` | It ran, but the evidence, the independent expectation or the reach is not enough. |
| `skipped` | Left unexecuted on purpose; give the reason. |

For changes, confirm the sample meets the reach condition before triggering.
Keep an observation from this run that only the changed code produces,
independent of build identity.
For “only these records”, use stable selected and unselected IDs. Exercise the
real selection. For filters prove inclusion and exclusion. For writes read both
before and after. A quick regression keeps the main outcome and the highest-risk
edge. Name what it omits and why.

### Findings

Check each symptom against the contract and source and cite direct evidence.
A contradiction of an approved requirement is a defect. For a questionable
documented behavior, a conflicting document or a missing basis, preserve the
verdict against the governing source and report `NEEDS-DECISION`. Quote the
applicable basis. If the evidence cannot settle the finding, mark it `unverified`.
When asked whether anything changed, limit the claim to the effects observed.
A write fails only when it contradicts an expectation.

### Failures

Save the sanitized request, response, state, logs and reproducing IDs before
cleanup or retry. Retry an intermittent failure at most once for diagnosis,
subject to the write boundary. Keep both outcomes and the original failure.

## Local builds

Prove three facts separately in `run.json` under `build`. Show the checkout diff
or commit, the running artifact that loaded it, and an observation from this run
that only the changed code produces. Record every database, cache and object
store and whether each one is shared. If any is shared, mark the target shared.
Apply shared rules to operations that reach those stores. Clean up local data
created by this run and read the cleanup back.

Reuse a matching healthy instance or build only changed modules and dependents.
Follow this launch's application log and report confirmed startup failure at once.

## Finish a run

Run every intended case still pending. State deliberate omissions and pending
authorizations with reasons. Close client sessions. Run `results close --preview`,
address gaps, finish the report, then run `results close --final --report FILE`.
It writes the conclusion at the head of the report. Open the reply with it.
Report business results separately from delivery completeness. If close cannot
run, give the observations, analysis and unfinished work without claiming formal
delivery.
