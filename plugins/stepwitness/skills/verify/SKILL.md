---
name: verify
description: >
  Plan, execute and present source-backed acceptance scenarios: E2E,
  integration or regression tests against a deployed or running system. Use
  for scenario planning, running or continuing a plan/report, or writing the
  project's verification harness: how to launch, check, drive, and observe the
  running system.
  中文：验收、验一下改动、本地验证、去测试环境把流程走一遍、只验这个接口、快速回归、端到端测试、出验收计划、按报告续跑、本地怎么跑起来、验证环境说明。
---

# StepWitness · 端到端业务验证

Arguments: `[plan | run | harness] [feature, plan, or report]`.

An explicit leading, unquoted `plan`, `run` or `harness` selects that mode
even if later prose suggests another. Quoted names and paths are operands.
Otherwise infer the mode from the request. State the mode and starting point.

- **Plan** — design scenarios and coverage in [PLAN.md](plan/PLAN.md). Deliver the plan without executing it.
- **Harness** — write or refresh the project's verification recipes and prove them using [AUTHORING.md](harness/AUTHORING.md).
- **Run** — verify the requested outcome or continue an earlier run, as below.

Three models define what a verdict means, which actions need consent, and where
artifacts live; the other documents cite them instead of restating them. Write in
the user's requested language, else the plan's, prior report's or harness's, else
the prompt's, and pass it to any delegate; keep IDs, commands, paths, status
tokens and raw evidence verbatim.

## Verdict model

A verdict has two independent axes: the expectation's source and the execution
result. A scenario with no approving document still runs; its source caps what
its result means.

| Expectation source | Meaning |
|---|---|
| `specified` | An approved requirement, decision, contract or user direction, at a pinned revision. |
| `derived` | Unapproved but independent of the path under test: a constant, other module or older revision read as intent, a reference, invariant or calculation, named. |
| `observed` | Only current behavior, or a baseline recorded with the check on its first run; no-error included. |

| Execution result | Meaning |
|---|---|
| `passed` | Triggered and observed; every expected result held. |
| `failed` | A valid observation contradicts an expected result. |
| `blocked` | A capability, grant, fixture or deciding observation was missing; say whether the trigger ran. |
| `skipped` | Deliberately not run, with the reason. |

| Conclusion | `specified` | `derived` | `observed` |
|---|---|---|---|
| `passed` | Outcome confirmed | Consistent with the derivation; correctness unconfirmed | Behavior characterized; correctness unknown |
| `failed` | Defect | Deviation for the owner to confirm | Changed from the recorded behavior |

`blocked` and `skipped` conclude nothing. The response under test never supplies
its own expected value, and agreement with current code never raises a source. An
open business question sits beside the source with the owner who can answer it;
it never holds a scenario. In older plans, ledgers and reports, `NEEDS-DECISION`
on a scenario or row reads as such a question, Oracle `implicit` as `observed`, and
result `unverified` as `blocked`. Likewise a harness claim is `verified YYYY-MM-DD` only
while its run record opens on this machine and its scripts live in the repository
or workspace; otherwise it reads `derived from source`, naming what is missing.

## Permission model

Every side effect passes one gate. Before a level's first action, read the
project's instructions (AGENTS.md, CLAUDE.md, CONTRIBUTING, a committed harness):
they can only tighten a default; only the user's own words loosen one, for the
levels and targets named. Without a grant the dependent scenarios are `blocked`,
cause `permission`; ask once, naming level, action and target.

| Level | Covers | Default |
|---|---|---|
| Read | This machine's files, logs and local read-only probes | Allowed |
| Local write | `.stepwitness/`, temporary files, what the run owns | Allowed; tracked files, suites, CI, commits and product fixes need a grant |
| Install / download | Toolchains, packages, images, project dependencies | Grant |
| External network | Remote probes, shared environments, third-party services | Reads on the user's named target allowed; else a grant; restricted staging or production needs explicit instructions |
| Start services | Application, databases, containers, local migrations | Allowed on data the run owns, else a grant; a migration on a shared schema is a business data write |
| Business data write | Creating or changing records | Allowed on owned data; a shared target needs a grant for target and effect ([ownership](run/STATEFUL-EXECUTION.md#business-data-and-ownership)) |

No grant sends private coordinates (internal artifact names, hosts, credentials)
or company data outside the organization (public mirrors, registries, third-party
services): before downloading, read the resolver configuration (Maven mirrors,
`.npmrc`, pip index), then build offline or keep private groups off public mirrors. An unreachable private artifact is a blocker; a stand-in for it is
recorded as [AUTHORING.md](harness/AUTHORING.md#1-interview-the-repository) says.

## Artifact model

Everything this skill creates stays out of Git, in `.stepwitness/` at the
repository root.

| Artifact | Path under `.stepwitness/` | Lifetime |
|---|---|---|
| Ignore file | `.gitignore`, one line `*`, written with the directory | As long as the workspace |
| Harness | `harness/HARNESS.md`, `harness/features/`, the scripts they run | Long-lived; refreshed by harness mode |
| Scenario checks | `scenarios/{feature}/` | Long-lived templates: target and sample are arguments; requests and fixture eligibility are referenced separately |
| Plans | `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md` | Long-lived until superseded |
| Runs | `runs/{feature}/{yyyymmdd-hhmm}/` in local time, optional `-{slug}`, next free `-2`; featureless harness proofs under `runs/_harness/{yyyymmdd-hhmm}/` | Disposable: report `{yyyymmdd}-{feature}-e2e-test-report.md`, issues, logs; immutable, deletable any time unless a harness claim links it |

A lost machine or recycled container loses long-lived artifacts and linked
proofs. Unless `.stepwitness/backup.txt` names a location, ask once for one inside
the organization (or none) and record it there; an empty workspace first asks
whether one holds a copy to restore. Copy there on delivery. Artifacts depend
only on files in the repository or workspace.

The deepest ignore file wins, so no parent rule re-includes the workspace and the
project's ignore files stay untouched. After creating or extending it, run
`git add --dry-run -A -- .stepwitness` at the repository root; any path listed is
a blocker the report and reply name. A committed harness (such as `docs/verify/`)
is project fact; recipes it lacks go to the local harness. Earlier versions' files
under `.scratch/{feature}/e2e/` stay readable.

A user-requested output path outside `.stepwitness/` is judged by the work tree
that holds it, which can be another repository; output outside every work tree
(`git -C <dir> rev-parse --is-inside-work-tree` fails) needs no check. Inside one:

- **A directory this run creates** (a fresh run directory): make its first file a
  `.gitignore` containing `*`.
- **A file in an existing directory** (for example a plan the user asked for at
  `docs/acceptance.md`): never write or overwrite a `.gitignore` there. Append the
  file's path, relative to that repository's root and starting with `/`, to the
  exclude file `git -C <dir> rev-parse --path-format=absolute --git-path info/exclude`
  names; the report names the line so the user can remove it.

Then check each written file with `git -C <dir> check-ignore -q <file>`. One still
not ignored (a project rule re-includes it) is a blocker the report and reply
name; never call it safe. Cleaning old runs deletes only unlinked ones inside
`runs/`; `git clean -fdX` or `-fdx` removes the whole workspace, checks included.

## Choose the entry before choosing a script

When asked to choose a workflow, select a project user journey and explain why.
Establish the actor, action, expected outcome and its source. For an explicit
HTTP/RPC contract use that interface. For a business feature, trace the user's
entry through the project harness, upstream clients, roles, menus and routes,
including separate front ends. For page interactions use [BROWSER-FLOWS.md](run/BROWSER-FLOWS.md).
Credit existing scripts for the steps they exercise. Keep outstanding page checks open.

Use the requested environment, else the cheapest target exposing the required
boundary: local services verify backend outcomes, local or deployed pages verify
user journeys. For local runs, [reuse, start or build the intended target](run/RUN.md#local-builds).

## Select the run

A named plan or report takes precedence; report a missing named file. Otherwise
resolve the feature from the request and conversation and use the newest applicable
plan or report under `.stepwitness/plans/{feature}/` or `.stepwitness/runs/{feature}/`. Check its outcome, entry and scope
before reuse. For an unspecified continuation, select the newest across features,
name it and ask about a tie.

- **Existing plan:** execute the selected cases using [RUN.md](run/RUN.md).
  **Prior report:** start with [CONTINUE.md](run/CONTINUE.md), preserving IDs,
  historical evidence and still-open obligations.
- **Direct run:** when the scope is bounded and the entry, expected result, sample
  and observation can be established from the request or project, run it here,
  reusing a suitable runner; a first run needs no plan file or handoff.
- **Quick regression of a change:** keep the requested cases. Within that scope
  run the main business outcome and the highest-risk changed edge supported by
  the diff, contract or a known failure. One case may prove both. State why that
  edge matters and which relevant cases remain unrun. A narrowly specified
  check keeps its original boundary.
- **Formal coverage:** when a migration or whole-feature regression needs
  coverage reconciliation, dependent journeys need planning, or an execution
  handoff is requested, use [PLAN.md](plan/PLAN.md) and its run-mode handoff.

## Direct execution and result

Use the project's verification recipes; [record a proven recipe](run/RUN.md#new-targets-and-entries)
for a target or entry the harness lacks. Before writes, stateful setup, async work
or cleanup, apply the [permission model](#permission-model) and the
[execution rules](run/STATEFUL-EXECUTION.md). An unavailable entry blocks only its
dependent claims.

For a stable business expectation or defect reproduction, [use a repeatable
check on the first run](run/RUN.md#execution-stage); for a current-state lookup or
an explicit one-time request, keep the command or steps in the report.
For old/new parity use the [comparison verdict and counts](run/RUN.md#migration-comparisons).
Read back committed effects or await the promised final state. For possible
side effects, [match the probe to the claim](run/RUN.md#3-execute-observe-and-classify).
When correctness depends on which records are affected, [verify the selection](run/STATEFUL-EXECUTION.md#selection-scope).
Keep per claim the entry, target/build evidence, expected and actual result,
source, execution result and invocation. Record findings using
[ISSUES.md](run/ISSUES.md), and write and deliver the report as
[REPORTING.md](run/REPORTING.md) says.
