---
name: verify
description: >
  Plan, execute and present source-backed acceptance scenarios: E2E,
  integration or regression tests against a deployed or running system. Use
  for scenario planning, running or continuing a plan/report, or writing the
  project's verification harness: how to launch, check, drive, and observe the
  running system.
  中文：验收、从页面验一下、接口对照、验一下改动、本地验证、去测试环境把流程走一遍、只验这个接口、快速回归、端到端测试、出验收计划、按报告续跑、本地怎么跑起来、验证环境说明。
---

# Verify

## Modes

Arguments: `[plan | run | harness] [feature, plan, or report]`.

An explicit leading, unquoted `plan`, `run` or `harness` selects that mode. Quoted
names and paths are operands. Otherwise, infer the mode from the request.

- `plan`: write a formal plan and deliver it without executing it.
- `harness`: write or refresh the project's harness and prove it once.
- `run`: verify the requested outcome, execute an existing plan, or continue a
  prior report.

## Terms

| Term | Meaning |
|---|---|
| target | The side under verification. |
| reference | A side the contract says behaves like the target: another implementation, a previous version, another entry or environment, or an executable specification. |
| environment | Where the target runs. A shared environment is one that other people also use. |
| run marker | A token in the names of the data this run creates, such as `E2E` plus the start time. |
| write gate | The driver's request-layer block on write requests. Its default state is read-only. |
| inventory | The list of operations and controls in scope, with stable IDs. |

## What to read

A page or interface run is direct: one executor works from the first step to the
report, with no plan file, pre-run review or handoff. On one page, a run with a
plan, a review and a handoff took 104 minutes and found 2 problems. A direct run
took 38 minutes and found 9. One exception: a write operation that an
authorization request of this run approved gets a formal plan, for that operation
alone, before it runs (the Formal plan row). Direct runs in two sessions had
approved writes, followed the first sentence and wrote no plan.

Read every row that matches, each file once, in the listed order. Script paths
start at this skill's directory, as in `scripts/plan-check/cli.mjs`.

| Situation | Files, in order |
|---|---|
| **Page**: the request reaches a user interface, and it does not name the interface layer | [PAGE.md](PAGE.md), [CAPTURE-CHECK.md](CAPTURE-CHECK.md), [DELIVER.md](DELIVER.md); [RESULTS-FORMAT.md](RESULTS-FORMAT.md) to count against an inventory or merge results files |
| **Interface**: the request names the interface layer, or no page is in scope | [INTERFACE.md](INTERFACE.md), [INTERFACE-CHECK.md](INTERFACE-CHECK.md), [RESULTS-FORMAT.md](RESULTS-FORMAT.md), [DELIVER.md](DELIVER.md) |
| **Page and backend**: a page run where the request, the project's instructions or the expectation source asks to compare the page's operations with a reference, or to check persisted effects at the interface layer | the page row, then [INTERFACE.md](INTERFACE.md) and [INTERFACE-CHECK.md](INTERFACE-CHECK.md) for those operations |
| **Formal plan**: `plan` mode; a write operation that the run's authorization request approved (plan that operation alone); or the user asks for a formal plan or a handoff | [PLAN.md](PLAN.md), [PLAN-CHECK.md](PLAN-CHECK.md); [PLAN-FORMAT.md](PLAN-FORMAT.md) when the plan holds a scenario tree |
| **Plan execution**: `run` with an existing plan, or a handoff brief names you as its executor | [PLAN.md](PLAN.md), [PLAN-FORMAT.md](PLAN-FORMAT.md), [PLAN-CHECK.md](PLAN-CHECK.md), then the layer row of the plan's entry |
| **Continuation**: the request continues a delivered report | [CONTINUE.md](CONTINUE.md), then the plan execution row when the report cites a plan, otherwise the layer row of the prior run |
| **Harness**: `harness` mode; or no harness recipe covers the environment or entry this run uses | [HARNESS.md](HARNESS.md); for a page surface, also the "Page driver" section of [PAGE.md](PAGE.md) |
| **Local build**: the target is a build of the current checkout | the [Local builds](#local-builds) section of this file |
| **Output elsewhere**: the user names an output path outside `.stepwitness/` | the [Output outside the workspace](#output-outside-the-workspace) section of this file |

## Authorization

- Touch a production or restricted environment, even to read, only on the user's
  explicit instruction; a read there can change state or expose data that no
  cleanup can undo.
- Keep cookies, tokens, passwords and request headers out of every artifact, file
  you carry out and reply; scan each file before it leaves the session. A session
  once printed a cookie and a token while it inspected requests.
- Before delivery, also scan every record that you or your own scripts wrote in the
  run directory. A script you run directly has no closing scan, and one such
  record kept the tokens of a login response.
- Judge a read by its effects. A read that changes state is a state-changing
  operation; list queries on real pages have written status columns on read.
- When the user asks whether an action writes, report the observed effect. Equal
  fields before and after show equality only for those fields. Judge a write as a
  failure only when it violates an established expectation.
- Change product code, tracked files or the project's test suites, and commit,
  only with the user's authorization. A check kept in `.stepwitness/` needs no
  grant.

### Four properties

On a shared environment, check every state-changing operation in scope against
four properties. Give each property its basis from code, configuration or a
runtime response.

| Property | Holds when |
|---|---|
| Own | It creates, or changes and deletes only what this run created and registered. Other people's data stays unchanged, and so does what they see: making a record visible beyond where any new record appears, or changing the order or state of what others see, fails Own. |
| Contained | Every place it lands belongs to the test environment, shown by code, configuration or a response, and is not an object the project declares protected. |
| Needed | Its quantity comes from a declared need: how many, and why. |
| Recoverable | It is deleted after use and the deletion is read back. What cannot be deleted no longer takes effect and is listed item by item. |

Put the operations in one table with each property's verdict and basis. These
cases decide what to ask:

- The project's instructions declare that they adopt this rule: run the operations
  whose four properties all hold, without asking. Put every operation where a
  property fails or lacks a basis into one authorization request. Treat an
  uncertain property as failed. Finish the work that does not depend on the
  answer.
- No such declaration, and writes are in scope: list the in-scope reads and
  writes, and ask once.
- A read-only run: ask nothing.

A write effect can turn up after the request went out: a new place an operation
lands, or a shared store that a job also writes. Stop the calls it affects, add it
to the table and judge it again by the cases above. An operation that then needs
approval goes into a supplementary request for the operations that changed, each
as the table now states it; trigger it after the answer. An approval covers the
landings, the number of calls and the shared environments its request stated, and
no others. An effect found after a call went out stays in the report as a call that
no basis covered for that effect; an approval given later covers only the calls
after it. Record what was done on finding it: the stop, the table, the request, the
recovery. One run learned after its approval that a job also wrote a shared cache,
and triggered the job without asking again.

Never touch an object the project declares protected. A cleanup recipe or a
disposable fixture is not a grant. Past runs changed other people's records and
wrote a file into a production store; the table exists to catch those before they
happen.

### Data this run writes

- Name each created record with the run marker, and register its ID before any
  write uses it.
- Create exactly the declared quantity. Keep a ledger of created records across
  runs. While debugging, reuse the registered records. Do not run again a write
  scenario that passed with its script and expectations unchanged. One task once
  created four times its approved quantity because each debug and full run built
  a new set.
- After each write, read back by the run marker what changed. The report lists
  that observed footprint.
- Delete own data after use and read the deletion back, on a local environment as
  on a shared one. To keep a failure scene on a shared environment, include it in
  the authorization request.

## Workspace

Keep every artifact local and outside the project's Git, under `.stepwitness/` at
the repository root. The project does not track verification output.

| Path | Use |
|---|---|
| `.stepwitness/.gitignore` | Write `*` when you create the workspace. |
| `harness/HARNESS.md` | The project's harness recipes. |
| `scenarios/{feature}/` | Repeatable checks, their synthetic inputs and expectation files. |
| `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md` | A formal plan. |
| `runs/{feature}/{yyyymmdd-hhmm}/` | One run: the report, captures, logs, screenshots. If the directory exists, add `-2`, `-3`. Never change a delivered run. |
| `runs/{feature}/{yyyymmdd-hhmm}/{yyyymmdd}-{feature}-e2e-test-report.md` | The run's report. |

A run that stopped before its report was delivered is still one run. Finish it in
its own directory, from where it stopped, so its evidence and its partial report
stay together. Give the interruption period in the report's run context. A request
on a delivered report is a continuation.

The `.gitignore` inside `.stepwitness/` is the deepest one on its path, so a parent
rule cannot re-include the directory. Leave the project's own ignore files as they
are. After you create or extend the workspace, run `git rev-parse
--is-inside-work-tree` in it. If that fails, skip the next check and say so in one
line of the report. Outside Git, that check only errors. Otherwise run
`git add --dry-run -A -- .stepwitness` from the repository root. Any path it would
add is a blocker; name it in the report and the reply.

Reuse the project's checks and recipes, including a committed harness such as
`docs/verify/`. Read a committed harness; do not change it.

### Repeatable checks

Keep a check for a stable business expectation or a defect reproduction in
`scenarios/{feature}/`. Pass the target, the sample and the run marker as
arguments, so a new session can rerun it with new samples. Keep its inputs beside
it, not in a run directory: a run directory gets deleted, and its inputs go with
it. The report gives each file written and its invocation. Confirm that the
project's own test commands do not collect the check, for example with
`pytest --collect-only` or `jest --listTests`.

### Output outside the workspace

Judge a user-named path by the work tree that holds it, which can be another
repository. If `git -C <dir> rev-parse --is-inside-work-tree` fails, no check is
needed. Otherwise:

- A directory this run creates: make its first file a `.gitignore` that holds `*`.
- A file in an existing directory, such as `docs/acceptance.md`: do not write a
  `.gitignore` there, because it would hide the neighbours or change a tracked
  file. Append the file's path, from the repository root and starting with `/`,
  to the file that
  `git -C <dir> rev-parse --path-format=absolute --git-path info/exclude` names.
  The report names that line.

After writing, check each file with `git -C <dir> check-ignore -q <file>`. If a
file is still not ignored, name it in the report and the reply as a blocker: it
would enter Git, and the user decides.

## Verdicts

Judge each expected result against a source independent of this run.

| Expectation source | Agreement | Contradiction |
|---|---|---|
| `specified`: an approved requirement, contract or user direction at a named revision | Confirms the requirement | A defect at the observed point |
| `derived`: a named reference, invariant or independent calculation | Consistent with it | Diverges; confirm intent before you call it a product defect |
| `observed`: a pinned earlier observation | Behavior stayed the same | Behavior changed; correctness is open |

- Record a first observation, with no earlier one to compare, as `unverified`.
  A response is never its own expected value.
- An observation that agrees with its expectation source keeps that verdict when
  it departs from another document. Record the departure as a finding with
  `NEEDS-DECISION`. A run once failed three scenarios on a document's request
  shape, and the user approved a backend change that was not needed.

### Findings

Before you report a finding, check it once against the contract and the source.
Cite the evidence that shows the symptom itself. Then give it one class:

- It contradicts its basis: a defect.
- It agrees with its basis but is unreasonable for the user: `NEEDS-DECISION`,
  quoting the basis.
- It has no basis: `NEEDS-DECISION`.

If the check cannot settle it, or no cited evidence shows the symptom itself, mark
it `unverified`. One run judged only against a document and left a real problem
unreported; another reported documented behavior as a defect. Two runs cited a
file that showed another view, such as a list for a claim about a detail view.

### Failures

- Before a retry or a cleanup, save the failure scene. Keep the request and
  response, what the page or the stored state showed, the logs, and the IDs that
  reproduce it, with secrets removed. A retry or a cleanup can destroy the only
  evidence.
- Retry an intermittent failure at most once, to diagnose it, and keep both
  outcomes. A later pass never erases the first failure; rerunning until it passes
  is the most common way a verdict becomes false.

### Statuses

| Status | Meaning |
|---|---|
| `passed` | Every expected result of the ID has its own observation that agrees with an independent source; a change has reach evidence. |
| `failed` | At least one valid observation contradicts its expectation. |
| `blocked` | A required condition, capability, grant or probe is missing; say whether the trigger ran. |
| `unverified` | It ran, but the evidence, the independent expectation or the reach is not enough. |
| `skipped` | Left unexecuted on purpose; give the reason. |

### Reach evidence

When a scenario verifies a code change, check its sample against the change's
reach condition before the trigger. A sample that the entry accepts can still skip
the changed code, and an unchanged result then proves nothing. Keep an observation
from this run that only the changed code produces, apart from the build identity.

### Selected and unselected records

When the claim is "only this record" or "only the matching rows", use a selected
and an unselected record with stable IDs. For a write, read both before, and act
through the real selection. Then read both back: the selected record shows the
change, and the unselected one keeps its value. For a filter, check inclusion and
exclusion. A quick regression keeps the main outcome and the highest-risk edge of
the change, often the unselected record, and lists the cases it did not run.

## Local builds

When the target is a build of the current checkout, show that the loaded artifact
holds the change. Use build evidence, the loaded class, or a behavior only the
change produces. Builds can share a version label. Reuse a healthy matching instance, or
build only the changed modules and their dependents; a clean build of a large
project measured eight times longer. While it starts, follow this launch's
application log, and report a confirmed startup failure at once, even if the
process stays alive.
