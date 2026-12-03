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

Judge assertions by their [expectation source and execution result](run/RUN.md#verdict-model).

## Permission model

Apply project rules and existing grants to the actions this scenario reaches. One
action can cross several boundaries. A missing grant blocks its dependent work;
continue independent checks and name the specific action and target needing consent.

| Action | When to proceed |
|---|---|
| Read locally | Inspect relevant files, logs and read-only probes. Keep credentials out of artifacts. |
| Write local files | Use the ignored verification workspace, temporary files or normal project build output. Tracked edits, test-suite additions, product fixes and commits need their own authority. |
| Install or download | Reuse available tools and cached dependencies. Fetch or install with a grant covering the dependency and source; keep private coordinates and data within approved destinations. |
| Reach a remote target | Read the requested test target. Production, restricted environments and other targets need explicit instructions. Judge reads by their effects, including writes triggered by a page view. |
| Start a service | Start against owned local state. Reuse a proven recipe; resolve uncertain destinations before startup if it could affect shared systems, and obtain authority for those effects. |
| Mutate business data | Use owned disposable data locally. A shared target needs authorization for target and effect plus an allowed [data lifecycle](run/STATEFUL-EXECUTION.md#business-data-and-ownership). |

## Artifact model

### Local workspace

Keep verification artifacts local and outside the project's Git, under
`.stepwitness/` at the repository root.

| Path | Lifetime and use |
|---|---|
| `.stepwitness/.gitignore` | Write `*` on creation; keep with the workspace. |
| `harness/HARNESS.md`, `harness/features/` | Reusable launch, drive and observation recipes. |
| `scenarios/{feature}/` | Replayable checks, synthetic fixtures, independent expectations and sanitized baselines needed for future comparisons. Keep each baseline's provenance with it. |
| `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md` | Keep while the plan governs verification. |
| `cache/` (when needed) | Rebuildable local dependencies or build products. |
| `runs/{feature}/{yyyymmdd-hhmm}/` | One run's report, raw observations, screenshots and logs. Keep unique evidence while a harness claim or open issue relies on it. |

The ignore file inside `.stepwitness/` is the deepest one on its path, so a parent
rule that re-includes the directory cannot override it, and the project's own
ignore files stay untouched. After creating or extending the workspace, run
`git add --dry-run -A -- .stepwitness` from the repository root; any path it would
add is a blocker the report and the reply name.

Reuse project checks and recipes, including a committed harness such as
`docs/verify/`. Record new recipes in the local harness. Earlier plans and reports
under `.scratch/{feature}/e2e/` stay readable at their paths.

A user-requested output path outside `.stepwitness/` is judged by the work tree
that holds it, which can be another repository; output outside every work tree
(`git -C <dir> rev-parse --is-inside-work-tree` fails) needs no check. Inside one:

- **A directory this run creates** (a fresh run directory): make its first file a
  `.gitignore` containing `*`.
- **A file in an existing directory** (for example a plan the user asked for at
  `docs/acceptance.md`): never write or overwrite a `.gitignore` there, since that
  would hide its neighbours or change a tracked file. Append the file's path,
  relative to that repository's root and starting with `/`, to its local exclude
  file, found with
  `git -C <dir> rev-parse --path-format=absolute --git-path info/exclude`. That
  file is never committed; the report names the line so the user can remove it.

After writing, check the report, the plan and each attachment with
`git -C <dir> check-ignore -q <file>`. A file still not ignored, for example one a
project rule re-includes, is a blocker the report and the reply name: tell the
user the file would enter Git and leave the choice to them. Never call that output
safe.

When cleaning runs, preserve still-referenced evidence and reusable scenario inputs.
`git clean -fdX` or `-fdx` removes the whole ignored workspace, including checks;
say so when the user asks how to clean the project.

## Choose the entry before choosing a script

When asked to choose a workflow, select a project user journey and explain why.
Establish the actor, action, expected outcome and its authority. For an explicit
HTTP/RPC contract use that interface. For a business feature, trace the user's
entry through the project harness, upstream clients, roles, menus and routes,
including separate front ends. For page interactions use [BROWSER-FLOWS.md](run/BROWSER-FLOWS.md).
Credit existing scripts for the steps they exercise. Keep outstanding page checks open.

Use the requested environment. If unspecified, choose the cheapest target exposing the required boundary.
Local services can verify backend outcomes. Local or deployed pages can verify
user journeys. For local runs, [reuse, start or build the intended target](run/RUN.md#local-builds).
Respect the user's permissions and data constraints through readbacks.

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
  and observation can be established from the request or project, run it in this
  context. Reuse a suitable runner if present. A first run needs neither a
  separate plan file nor a planning handoff.
- **Quick regression of a change:** keep the requested cases. Within that scope
  run the main business outcome and the highest-risk changed edge supported by
  the diff, contract or a known failure. One case may prove both. Choose a sample
  that runs the changed code and keep its [reach](run/RUN.md#reach-evidence)
  evidence. State why that edge matters and which relevant cases remain unrun.
  A narrowly specified check keeps its original boundary.
- **Formal coverage:** when a migration or whole-feature regression needs
  coverage reconciliation, dependent journeys need planning, or an execution
  handoff is requested, use [PLAN.md](plan/PLAN.md) and its run-mode handoff.
  Clarify unresolved business expectations or record a gap before judging them.

## Direct execution and result

Use the project's verification recipes. When the run first uses an undocumented
target or entry, [record its proven recipe](run/RUN.md#new-targets-and-entries)
in the project harness. For stateful setup, writes, async work or cleanup, follow
the applicable [execution rules](run/STATEFUL-EXECUTION.md). An unavailable entry
blocks its dependent claims.

For a stable business expectation or defect reproduction, [use a repeatable project
check on the first run](run/RUN.md#execution-stage). For a current-state lookup or
an explicit one-time or no-script request, keep the command or steps in the report.
Perform the authorized action and compare the actual outcome with the contract.
For old/new parity use the [comparison verdict and counts](run/RUN.md#migration-comparisons).
Read back committed effects or await the promised final state when appropriate. For possible
side effects, [match the probe to the claim](run/RUN.md#3-execute-observe-and-classify).
When correctness depends on which records are affected, [verify the selection](run/STATEFUL-EXECUTION.md#selection-scope).
For each claim keep the entry and target/build evidence, reach evidence for a
change, expected and actual result, status and invocation or steps. Record
findings using [ISSUES.md](run/ISSUES.md). Product fixes require separate authority.

Save one short `{yyyymmdd}-{feature}-e2e-test-report.md` in a fresh
`.stepwitness/runs/{feature}/{stamp}/` (or the requested location, under the
[same ignore rule](#local-workspace)). Include the
[basis and scope of the conclusion](run/REPORTING.md#conclusion-and-counts),
evidence, remaining work and any retained data.
Link the report in the user's
language with status counts, business impact and uncovered scope.
