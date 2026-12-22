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

## Modes

Arguments: `[plan | run | harness] [feature, plan, or report]`.

An explicit leading, unquoted `plan`, `run` or `harness` selects that mode. Quoted
names and paths are operands. Otherwise, infer the mode from the request.

- `plan`: write the scenario plan of a feature and deliver it without executing it.
- `harness`: write or refresh the project's harness and prove it once.
- `run`: verify the requested outcome, execute an existing plan, or continue a
  prior report.

## Start

| Mode | You deliver | First step | Done when |
|---|---|---|---|
| `run` | A report in the run directory, with the evidence behind each verdict | Run `results status`. Then find the harness recipe for the environment and entry. Then create the run directory and write `run.json`. | `results close --final --report FILE` sealed the run directory. |
| `plan` | The scenario plan of the feature | The Scenario plan row | `results plan` left nothing open, or you delivered each open item with the plan. If you also wrote a formal plan, `results close --plan RECEIPT` reported no gap. |
| `harness` | The project's harness | The Harness row | A fresh shell ran the recipe once, with a real business call. |

`node scripts/results/cli.mjs status`, run from the project, prints where each
feature stands. It works that out from the evidence of all runs: what passed, what
passed only with stand-ins, what failed, and what was never tested or listed. Start
each `run` from it, also in a later turn of the same session. It also answers a
question about coverage. One task left seven workspaces in one week. Its last
report counted against a list that the session had chosen itself.

For a `run`, the route is not fixed at the start. The table in "When the facts
change" names the facts that change it. Before the final close, run each case that
you meant to run and that has not run yet. A case that you leave out on purpose,
or that waits for a grant, stays out. Give its reason in the report.

If `results close` cannot run, give the observations and the analysis you have.
Name each part of the acceptance that you did not complete. Do not call that reply
a formal delivery.

## Terms

| Term | Meaning |
|---|---|
| target | The side under verification. |
| reference | A side the contract says behaves like the target: another implementation, a previous version, another entry or environment, or an executable specification. |
| environment | Where the target runs. A shared environment is one that other people also use. |
| run marker | A token in the names of the data this run creates, such as `E2E` plus the start time. |
| write gate | The driver's request-layer block on write requests. Its default state is read-only. |
| inventory | The list of operations, controls and scenarios in scope, with stable IDs. Its basis names the source of the scope and the total that the source gives. |
| scenario plan | The scenarios of the inventory: each condition that must hold for the feature, with its expected result. |
| stand-in | A stub, a mock or a local copy that replaces a dependency of the target. |

## The entry

Take the entry that the user of the feature takes. The request often names only
the feature, so decide it before you match the rows of "What to read".

| The request is about | Entry | Layer |
|---|---|---|
| A page, a console, or a web page inside an app or an official account | The page in a browser. A page that calls functions of the app around it needs them replaced: state that as a stand-in. | page |
| A mini program | The program itself, through the session of CLIENT.md. | page |
| A desktop client or a mobile app itself | That client, through a driver of the project. If there is none, say that the client is not verified, and offer the interface that it calls. | page |
| The back end of such a client, or a repository that holds only the back end | The gateway that the client calls, with a login that the system issued | interface |
| An operation that has no user-facing entry, such as a job or a message callback | The operation itself, with the input that its real caller sends. For the message callback of a WeChat account, read "A message callback" in [CLIENT.md](CLIENT.md). | interface |

A direct call of a service behind the gateway, or a login that the caller makes
up, skips what the gateway and the login service do. Use it when the real entry is
out of reach, state it as a stand-in, and name in the report what it leaves
unproven.

## What to read

A page or interface run is direct. One executor works from the first step to the
report. A direct run has no formal plan, no pre-run review and no handoff. On one
page, a run with a plan, a review and a handoff took 104 minutes. It found 2
problems. A direct run took 38 minutes and found 9.

A run that covers a whole feature starts from the feature's scenario plan (the
Scenario plan row). That plan is a list of what must hold. It needs no review and
no handoff, and it does not replace the exploration of a page.

One exception applies. If an authorization request of this run approved a write
operation, write a formal plan for that operation alone. Write the plan before the
operation runs (the Formal plan row). Direct runs in two sessions had approved
writes. They followed only the rule above and wrote no plan.

Read the files of every row that matches, in the listed order. Read each file
once, even if several rows list it. Match the rows again when a fact in "When the
facts change" occurs. If a file is no longer in your context, read it again.
Script paths start at this skill's directory, as in `scripts/plan-check/cli.mjs`.

| Situation | Files, in order |
|---|---|
| **Page**: "The entry" gives the page layer | [PAGE.md](PAGE.md), [CLIENT.md](CLIENT.md), [CAPTURE-CHECK.md](CAPTURE-CHECK.md), [DELIVER.md](DELIVER.md); [RESULTS-FORMAT.md](RESULTS-FORMAT.md) to count against an inventory, to merge results files, or when the run writes |
| **Interface**: "The entry" gives the interface layer, or the request names it | [INTERFACE.md](INTERFACE.md), [INTERFACE-CHECK.md](INTERFACE-CHECK.md), [RESULTS-FORMAT.md](RESULTS-FORMAT.md), [DELIVER.md](DELIVER.md) |
| **Page and backend**: a page run where the request, the project's instructions or the expectation source asks to compare the page's operations with a reference, or to check persisted effects at the interface layer | the page row, then [INTERFACE.md](INTERFACE.md) and [INTERFACE-CHECK.md](INTERFACE-CHECK.md) for those operations |
| **Scenario plan**: `plan` mode; the request covers a whole feature; a requirement changed after the plan was written; or the user asks what is covered | [SCENARIOS.md](SCENARIOS.md), and the "Inventory" section of [RESULTS-FORMAT.md](RESULTS-FORMAT.md); then the layer row when the scenarios run |
| **Formal plan**: a write operation that the run's authorization request approved (plan that operation alone); or the user asks for a formal plan or a handoff | [PLAN.md](PLAN.md), [PLAN-CHECK.md](PLAN-CHECK.md); [PLAN-FORMAT.md](PLAN-FORMAT.md) when the plan holds a scenario tree; [RESULTS-FORMAT.md](RESULTS-FORMAT.md) for the inventory and the close |
| **Plan execution**: `run` with an existing plan, or a handoff brief names you as its executor | [PLAN.md](PLAN.md), [PLAN-FORMAT.md](PLAN-FORMAT.md), [PLAN-CHECK.md](PLAN-CHECK.md), then the layer row of the plan's entry |
| **Repeat**: the user asks for a fresh verification of a feature with a delivered run, such as after a fix or a deployment, and `results status` prints a `rerun` command | [RERUN.md](RERUN.md) alone |
| **Continuation**: any other request continues a delivered report, or a run that stopped before its delivery | [CONTINUE.md](CONTINUE.md), then the plan execution row when the report cites a plan, otherwise the layer row of the prior run |
| **Harness**: `harness` mode; or no harness recipe covers the environment or entry this run uses | [HARNESS.md](HARNESS.md); for a page surface, also [CLIENT.md](CLIENT.md) and the "Page driver" section of [PAGE.md](PAGE.md) |
| **Local build**: the target is a build of the current checkout | the [Local builds](#local-builds) section of this file |
| **Output elsewhere**: the user names an output path outside `.stepwitness/` | the [Output outside the workspace](#output-outside-the-workspace) section of this file |

## When the facts change

The first reading of a request does not settle the route. When one of these facts
occurs, decide again.

| Fact | Decide again |
|---|---|
| You choose or change the environment or the entry. | Check the Harness row and the Local build row. Find the shared stores that the target reaches. For an operation that reaches a shared store, a local process counts as a shared environment. |
| On a shared environment, you meet a query that you have not traced. | Trace it to the data layer before the next step. The file of the layer states how. Check its landings against the protected objects. |
| You find an operation that writes. | Add it to `effects.json`. Judge it by the four properties. Decide whether to ask. |
| The user answers an authorization request. | Save the request and the reply as files in the run directory. Follow the Formal plan row for each approved write. Then fix a scope version, as "The write boundary" says. |
| You start to execute an existing plan. | Follow the Plan execution row. |
| Your context was compacted, or the run was interrupted. | Read `run.json`, the files it names and the newest files of the run directory. Run `node scripts/results/cli.mjs close --run RUN_DIR --preview`. It writes only `delivery/`. Read again the files of the rows that match. The results files and their evidence hold the calls on record. Do not run again a case that has a `passed` or `failed` verdict on record, unless its script or expectation changed. The diagnostic retry in "Failures" is the other exception. Run the cases that remain, in the same run directory. Give the runner a new `--out` directory inside it. |
| You are about to deliver. | Follow [DELIVER.md](DELIVER.md): `results close --preview`, the report, then `results close --final --report FILE`. |

After a compaction, this file can be the only one left in your context. The run
directory holds what happened. `results close --preview` lists what is missing.

## Authorization

- Do not touch a production or restricted environment without the user's explicit
  instruction. This rule covers reads. A read there can change state or expose
  data that no cleanup can undo.
- Keep cookies, tokens, passwords and request headers out of every artifact, reply
  and file that you carry out. Scan each file before it leaves the session. A
  session once printed a cookie and a token while it inspected requests.
- Before delivery, also scan every record that you or your own scripts wrote in the
  run directory. A script you run directly has no closing scan. One such record
  kept the tokens of a login response.
- Reach the system only through an entry that the project's files, its harness or
  the user name. You can find another entry by probing the host. Examples are a
  process list, a data file and a server log. If you find one, say in the report
  how you found it. On a shared environment, ask the user before you use it. One
  run read the command line of the environment's process and located its data
  files. Its report did not say so.
- Judge a read by its effects. A read that changes state is a state-changing
  operation. List queries on real pages have written status columns on read.
- When the user asks whether an action writes, report the observed effect. Equal
  fields before and after show equality only for those fields. Judge a write as a
  failure only when it violates an established expectation.
- Do not change product code, tracked files or the project's test suites without
  the user's authorization. Do not commit without it. A check kept in
  `.stepwitness/` needs no grant.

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

- If the project's instructions declare that they adopt this rule, run the
  operations whose four properties all hold, without asking. Put every operation
  where a property fails or lacks a basis into one authorization request. Treat
  an uncertain property as failed. Finish the work that does not depend on the
  answer.
- If the project has no such declaration and writes are in scope, list the in-scope
  reads and writes. Ask once.
- If the run is read-only, ask nothing.

A write effect can turn up after the request went out. It is a new place where an
operation lands, or a shared store that a job also writes. Then do these steps:

1. Stop the calls that the effect affects.
2. Add the effect to the table. Judge the operation again by the cases above.
3. If an operation then needs approval, put it into a supplementary request. List
   each changed operation as the table now states it. Trigger such an operation
   after the answer.

An approval covers the landings, the number of calls and the shared environments
that its request stated. It covers nothing else.

If you find an effect after a call went out, keep that call in the report. State
that no basis covered the effect for that call. A later approval covers only the
calls after it. Record what you did: the stop, the table, the request and the
recovery. One run learned after its approval that a job also wrote a shared cache.
It triggered the job and did not ask again.

Do not touch an object that the project declares protected. A cleanup recipe or a
disposable fixture is not a grant. Past runs changed other people's records and
wrote a file into a production store. The table exists to catch those effects
before they happen.

### The write boundary

A run that writes keeps three things in its run directory. RESULTS-FORMAT.md,
"Write boundary", gives their formats and the commands. A read-only run has none
of them.

| File | Holds |
|---|---|
| `effects.json` | Each operation that the run calls: its target, its entry and the verdict of its trace. A state-changing operation also has its landings, its four properties, its need, its limits and its cleanup. |
| `scope/A1.json`, `scope/A2.json` | The versions of the scope that the run may send. `results scope` writes each version once. Nothing rewrites a version. |
| `ledger.jsonl` | Each send attempt with its result, each created record, each read-back and each cleanup. |

Do these steps before the first state-changing call:

1. Write `effects.json` from your traces. Give a trace that you cannot finish the
   verdict `unknown`. It counts as a write.
2. Run `node scripts/results/cli.mjs effects --run RUN_DIR`. It prints the
   four-property table and the draft of the authorization request. Do not copy
   the table by hand. Put the request to the user in the user's language. Keep
   each ID, each landing and each number as the draft states it.
3. State each number as a cap or as an estimate. `maxAttempts` is a cap. It
   counts every send attempt, and a retry is an attempt.
4. Find the basis of each state-changing operation:
   - `local`: the target is not shared, and no landing is shared.
   - `rule`: the project adopts the four-property rule, and all four hold.
     `effects.json` names the project file and the sentence of that declaration.
   - `approval`: every other case. Save the request and the user's reply as
     files in the run directory.
5. For an approval on a shared landing, write the formal plan and get it checked.
   You can draft the plan while you wait for the answer.
6. Run `results scope` with the basis. It fixes one version.

Send every state-changing call through the send point:

- The interface runner does this when you give it `--boundary RUN_DIR`.
- Another driver runs `results admit` before each call. It sends the call only on
  exit code 0.

The send point compares the call with the newest version: the target, the
operation, the records and the attempts. It records the attempt before the call
goes out. It does not send a call that has no trace or no version. The scenario
of that call is `blocked`.

Some calls change or delete existing records on something shared. The project
gives a guard function for each such operation. The guard reads the record IDs
from the input. The guards lie in the project's harness, as `harness/guards.mjs`.
If the harness has no guard for the operation, write one before the plan check.
A guard sees only the input. It cannot read the system. An ID can belong to a
record of someone else. Then the script reads that record before the call. The
call may touch a record that this run created and
registered. It may also touch a record that the version names. It may touch no
other record. If the project has no guard, the write stays `blocked`. Finish the
work that does not depend on it. Name the missing control in the report.

The plan check reads the guards and the driver's validation functions. If you add
or change a guard after the check, get the plan checked again. One author built
the write gate after the check, and the checker never read it.

A version fixes the target, each shared flag, each landing, each limit and the
record rule. When one of them changes, the send point refuses the call. Fix a new
version on a basis that covers the change. The earlier attempts still count
against the cap.

When a call returns no business result, its outcome is unknown. A timeout does
not show that nothing happened. Do not send the call again. Read the actual state
back and record the read with `results ledger`. The attempt keeps its place in
the cap.

When you find an effect that `effects.json` lacks, record it with
`results ledger --run RUN_DIR discovery`. Then add it to `effects.json` and fix a new
version. `results close` keeps each earlier call in the report as not covered for
that effect.

### Data this run writes

- Name each created record with the run marker. Register its ID before any write
  uses it.
- Create exactly the declared quantity. Keep a ledger of created records across
  runs. While you debug, reuse the registered records. If a write scenario passed
  and its script and expectations are unchanged, do not run it again. One task
  created four times its approved quantity. Each debug run and each full run had
  built a new set.
- After each write, read back by the run marker what changed. The report lists
  that observed footprint.
- Delete own data after use and read the deletion back. Do this on a local
  environment as on a shared one. To keep a failure scene on a shared environment,
  include it in the authorization request.
- Put each created record and its cleanup on the ledger. Add the read-back after
  the cleanup, and one query by the run marker. `results close` reports a created
  record with no such trail as a gap.

## Workspace

Keep every artifact local and outside the project's Git, under `.stepwitness/` at
the repository root. The project does not track verification output.

Another rule can put task files elsewhere, such as in `.scratch/`. Verification
output is an exception to that rule:

- Do not nest the workspace in another directory.
- Do not put files of the run beside the workspace.

The next session looks for the harness and the scenarios in `.stepwitness/` at
the root. `results close` reports a nested workspace as a gap. One run put its
workspace in `.scratch/.stepwitness/` to satisfy both rules.

| Path | Use |
|---|---|
| `.stepwitness/.gitignore` | Write `*` when you create the workspace. |
| `harness/HARNESS.md` | The project's harness recipes. |
| `scenarios/{feature}/` | Repeatable checks, their synthetic inputs and expectation files. |
| `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md` | A formal plan. Its receipt, its `resolve` output and the record of its check lie beside it. |
| `runs/{feature}/{yyyymmdd-hhmm}/` | One run: the report, captures, logs, screenshots. If the directory exists, add `-2`, `-3`. Never change a delivered run. The tools refuse to write into it. |
| `runs/{feature}/{yyyymmdd-hhmm}/run.json` | The request, its layers, the path of the inventory, and each environment and entry used. Write it at the first step. |
| `runs/{feature}/{yyyymmdd-hhmm}/delivery/` | Written by `results close`. Do not edit it. |
| `runs/{feature}/{yyyymmdd-hhmm}/effects.json`, `scope/`, `ledger.jsonl` | Only in a run that writes: the effect facts, the scope versions and the ledger. "The write boundary" states their use. Do not edit a scope version or the ledger. |
| `runs/{feature}/{yyyymmdd-hhmm}/{yyyymmdd}-{feature}-e2e-test-report.md` | The run's report. |

A run that stopped before the delivery of its report is still one run. Finish it
in its own directory, from where it stopped. Its evidence and its partial report
then stay together. Give the interruption period in the report's run context. A
request on a delivered report is a continuation.

The `.gitignore` inside `.stepwitness/` is the deepest one on its path. A parent
rule cannot re-include the directory. Leave the project's own ignore files as they
are.

After you create or extend the workspace, check that Git ignores it:

1. Run `git rev-parse --is-inside-work-tree` in the workspace.
2. If Git answers that this is not a repository, skip the next two steps. Say so in
   one line of the report. Outside Git, the next command only errors. If Git fails
   for another reason, the check is not done. Repair the cause and check again.
3. Run `git add --dry-run -A -- .stepwitness` from the repository root.
4. If that command would add a path, treat the path as a blocker. Name it in the
   report and the reply.

Reuse the project's checks and recipes. These include a committed harness such as
`docs/verify/`. Read a committed harness. Do not change it.

### Repeatable checks

Keep a check for a stable business expectation or a defect reproduction in
`scenarios/{feature}/`. Pass the target, the sample and the run marker as
arguments. A new session can then rerun the check with new samples. `results close`
reports code that holds the ID or the time of a run as a gap. Keep its
inputs beside it, not in a run directory. A run directory gets deleted, and its
inputs go with it. The report gives each file written and its invocation. Confirm
that the project's own test commands do not collect the check. For example, use
`pytest --collect-only` or `jest --listTests`.

### Output outside the workspace

Judge a user-named path by the work tree that holds it. That tree can be another
repository. If `git -C <dir> rev-parse --is-inside-work-tree` fails, no check is
needed. Otherwise:

- For a directory that this run creates, make its first file a `.gitignore` that
  holds `*`.
- For a file in an existing directory, such as `docs/acceptance.md`, do not write a
  `.gitignore` there. A `.gitignore` there would hide the neighbours or change a
  tracked file. Instead, find the exclude file with
  `git -C <dir> rev-parse --path-format=absolute --git-path info/exclude`. Append
  the file's path to it, from the repository root, with a leading `/`. The report
  names that line.

Pass `--outside` to `results close` only for a run directory at such a path. The
close records the option. Quote in the report where the user named the path.

After you write, check each file with `git -C <dir> check-ignore -q <file>`. If
Git still does not ignore a file, name it in the report and the reply as a
blocker. The file would enter Git, and the user decides.

## Verdicts

Judge each expected result against a source independent of this run.

| Expectation source | Agreement | Contradiction |
|---|---|---|
| `specified`: an approved requirement, contract or user direction at a named revision | Confirms the requirement | A defect at the observed point |
| `derived`: a named reference, invariant or independent calculation | Consistent with it | Diverges; confirm intent before you call it a product defect |
| `observed`: a pinned earlier observation | Behavior stayed the same | Behavior changed; correctness is open |

- Record a first observation, with no earlier one to compare, as `unverified`. A
  response is never its own expected value.
- If an observation agrees with its expectation source, it keeps that verdict when
  it departs from another document. Record the departure as a finding with
  `NEEDS-DECISION`. A run once failed three scenarios on a document's request
  shape. The user then approved a backend change that was not needed.
- A stated value names where it came from (`from`). A value read from the code
  under test (`target-code`) catches a later change and says nothing about
  correctness: `results close` counts such a pass apart, as `target-code`, and the
  report calls its correctness open. Never read a threshold, limit, boundary or
  state change from the code under test; ask the user or the document.
- A pass counts only where the check could have failed. A check whose rules
  compared nothing, two empty answers that agree, an expectation path that no rule
  reads, or a capture rule that accepts any value pass without judging. The tools
  flag them (`empty-surface`, `empty-both`, `unjudged-expectation`,
  `rule-matches-nothing`, `no-constraint`), and `results close` lists them under
  `surface`. Fix the rule or the expectation, or state in the report why the check
  may stay.

### Findings

Before you report a finding, check it once against the contract and the source.
Cite the evidence that shows the symptom itself. Then give it one class:

- It contradicts its basis: a defect.
- It agrees with its basis but is unreasonable for the user: `NEEDS-DECISION`.
  Quote the basis.
- It has no basis: `NEEDS-DECISION`.

If the check cannot settle the finding, mark it `unverified`. Do the same if no
cited evidence shows the symptom itself. One run judged only against a document
and left a real problem unreported. Another run reported documented behavior as a
defect. Two runs cited a file that showed another view, such as a list for a claim
about a detail view.

### Failures

- Before a retry or a cleanup, save the failure scene. Keep the request and
  response, the page or stored state, the logs and the IDs that reproduce it.
  Remove secrets. A retry or a cleanup can destroy the only evidence.
- Retry an intermittent failure at most once, to diagnose it. Keep both outcomes.
  A later pass never erases the first failure. Reruns until a pass are the most
  common way a verdict becomes false.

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
the changed code. An unchanged result then proves nothing. Keep an observation
from this run that only the changed code produces, apart from the build identity.

### Selected and unselected records

When the claim is "only this record" or "only the matching rows", use a selected
and an unselected record with stable IDs. For a write, read both before the
action. Act through the real selection. Then read both back. The selected record
shows the change, and the unselected one keeps its value. For a filter, check
inclusion and exclusion. A quick regression keeps the main outcome and the
highest-risk edge of the change. That edge is often the unselected record. List
the cases that the quick regression did not run.

## Local builds

A local build is an added condition. The rules of the layer still apply. Keep
three facts apart. Each one needs its own evidence.

| Fact | Evidence |
|---|---|
| The workspace holds the change. | The diff or the commit of the checkout. A build that succeeded shows only that the workspace compiles. |
| The running artifact holds the change. | Build evidence, the loaded class, or a behavior that only the change produces. Builds can share a version label. |
| A request of this run reached the change. | An observation of this run that only the changed code produces. |

Record the evidence under `build` of the target in `run.json`. RESULTS-FORMAT.md,
"Run file", gives the fields. `results close` reports a missing fact as a gap.

List the stores that the local process connects to: each database, each cache and
each object store. Mark each one as shared or not shared. If a store is shared,
the target is `shared` in `run.json`. The rules of a shared environment then
apply to each operation that reaches that store. One local build connected to
the shared test database, the shared cache and the test bucket.

Register the data that a local run creates. Clean it and read the cleanup back,
as on a shared environment.

Reuse a healthy instance that matches, or build only the changed modules and their
dependents. A clean build of a large project measured eight times longer. While
the instance starts, follow the application log of this launch. Report a
confirmed startup failure at once, even if the process stays alive.
