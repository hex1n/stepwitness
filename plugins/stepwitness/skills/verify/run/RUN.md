# Execution stage

Run the selected scenarios, establish their verdicts, and leave enough evidence to
understand and repeat them. Prefer the project's existing harness or adapter. Product
fixes require their own authorization. Record defects in local issue files linked
from the report; this workflow never creates issues on a remote tracker.

For a stable business expectation or defect reproduction, reuse the project's check
or keep the smallest executable assertion in `.stepwitness/scenarios/{feature}/`
in the [local workspace](../SKILL.md#local-workspace); for a page journey, once
interactive probing has settled the selectors, that assertion is a script named by
its scenario ID that runs the whole path in one browser session; for interface
calls, it can run on the bundled [interface-check runner](../scripts/interface-check/README.md)
through project adapters, with results in its `scenario-results/1` format. Use that entry for the initial verification.
Keep the invocation discoverable after old runs are removed. Supply the target,
sample and data marker through arguments or project fixtures, with independently sourced expectations.
Keep any required generated fixture beside the check, using synthetic data.
Keep run-specific observations with the report. The same scenario IDs
must accept new valid samples without editing the check.
A known defect fails its assertion while independent IDs still run.
For current-state lookups, manual-only steps, or an explicit one-time or no-script
request, record the command or steps and observation.
On shared targets, assertions
about writes use only the run's identifiable records. Declare capabilities such
as restart on the target that owns them.

A check kept in the workspace stays on this machine and needs no separate grant;
the report lists each file written and its invocation. As a backstop, confirm the
project's existing test commands do not collect it: the runner's defaults, its
configuration, or a listing such as `pytest --collect-only` or `jest --listTests`.
Most runners skip dot directories (a bare `node --test` does), so rename only a
check one would still collect. Adding to the project's suites, whether by
collection, its source test trees or its CI configuration, committing code and
fixing products each require the corresponding authority.

Use the user's requested language, otherwise the plan's language, then the prior
report's, then the user's prompt. Localize headings and prose; preserve IDs, commands,
status tokens, and raw evidence. Delegation-message language does not change the
intended audience.

## 1. Select and pin the run

Read the upstream plan or report and the latest user constraints before touching the
system. A selected scenario with a compatible runner uses that runner on the
chosen target; where its entry or outcome differs from the plan, record a
plan gap before the run. Take an `execution-anchors/v1` plan's fields and variants
from its [`plan-check resolve`](../scripts/plan-check/README.md) output; where the
tool cannot run, resolve them with [scenario-tree inheritance](#scenario-tree-inheritance) below. For a continuation,
read [CONTINUE.md](CONTINUE.md).

Honor explicitly named IDs or a request for the full plan. Otherwise, for a
quick regression of a change, [choose the main outcome and changed edge](../SKILL.md#select-the-run)
from the plan, record their IDs and mark other cases unrun. For other requests, select the plan's obligations at the
requested execution boundary, begin with the first slice it names, and continue
ready scenarios by priority when the plan states one, otherwise in tree order. The
first slice sets execution order; it is not the whole request's
completion boundary. Keep unavailable in-scope obligations visible as gaps.
Record selected IDs and exclusions before execution. Lower-layer test mappings,
operation-map rows, and unimplemented follow-ups are coverage context, not extra
E2E scenario nodes. Selecting
a subset preserves its shared prerequisites and safety gates.

Select by the plan's scenario and variant IDs. Establish each selected ID's
Capabilities before finalizing selection.
If the plan lacks that anchor, derive the capabilities from its preconditions,
observations, and footprint.
Hold an ID that carries a plan `NEEDS-DECISION` or `BLOCKED` item or needs a missing
capability, and every ID whose path runs through it, before running its trigger; a
base scenario and sibling variants whose own paths are complete stay selected. A
held ID the user selected is recorded `blocked` with no trigger run; otherwise it
is listed with the exclusions and what it is missing.
If the reachable evidence establishes only part of an expectation, narrow the
claim to that part and keep the rest as a gap. A narrowed claim does not pass
the whole scenario.

Resolve each selected scenario's starting inputs/state, legitimate trigger, final
observation/completion predicate, expected result and authority, and resources it
reads or changes. `execution-anchors/v1` plans supply these as Preconditions, Actions,
Observes, State Footprint, and Capabilities plus verdict facts: the trigger comes
from Actions, probe and wait from Observes, inputs and dependencies from
Preconditions, ownership and lifecycle from State Footprint. Mark derived mechanics
in the report. Missing business authority or a missing or contradictory marked
anchor is a plan gap, never repaired silently from current code; missing live
commands, credentials, probes, or fixtures is an execution blocker. Derive
mechanics from available sources before asking for facts; keep unresolved facts
explicit.

For a planned page journey, use [BROWSER-FLOWS.md](BROWSER-FLOWS.md) to check the actual entry.
An entry named in a plan is proposed mechanics, not proof of the caller's route.
For a user journey, establish how that actor and starting state reach the selected
entry from caller or dispatch evidence. When several entries reach shared business
logic, compare the prerequisites they enforce before that common path; tracing only
downstream effects cannot establish their equivalence. An unresolved caller mapping
leaves the journey unverified; a scoped lower-layer run can still establish its own
results. Choose an oracle that proves the requested property: matching stored values
does not establish the caller's response contract. For migration equivalence, compare
old and new observations at that boundary, or use an independently specified contract.

**Preserve expected-result authority.** Pin approved expectations and completion
predicates to their source/revision. Code changes can refresh stale locators and
commands, never approve their own changed behavior. Change an expectation only from
a new approved authority or explicit user override; record old/new values, source,
and affected scenarios. If code is the designated contract, use its approved revision.
Unknown authority permits characterization, not a business-correctness pass.

Pin the upstream artifact, its resolve output, and each inventory file it names, by
path and content hash in the report's run context. Retain the consumed expectations in each
scenario's record in the report; the hash stands for the rest of the plan. Create
a fresh run directory under the user's output path, or use
`.stepwitness/runs/{feature}/{yyyymmdd-hhmm}/` by default, with an optional short
`-{slug}` after the timestamp; if it exists, choose the next free `-2`, `-3`
suffix. Keep historical runs immutable.

Record these facts as work proceeds in
`{yyyymmdd}-{feature}-e2e-test-report.md` inside the run directory, in the format
[REPORTING.md](REPORTING.md) names.

### Keep run output out of git

Create the run directory under the [local workspace](../SKILL.md#local-workspace) ignore rule, including its
check for an output path in another repository.

### Scenario-tree inheritance

Resolve formal plan fields and variants using the [shared format](../plan/PLAN-FORMAT.md#scenario-tree-inheritance), including the older localized labels.

## 2. Resolve the execution context

Use the project harness (`.stepwitness/harness/HARNESS.md`, plus any committed one the project keeps) or [write it first](../harness/AUTHORING.md)
if missing. Confirm the local or test target through effective configuration and
connectivity. Within the requested scope, choose the cheapest target where decisive dependencies are real.
Restricted staging or production requires explicit instructions. Record the
entry, harness and runtime identity. For a named release, establish its identity
from the deployed version or distinguishing behavior. If unknown, report the observed outcome and release gap.

Name relevant dependencies and how doubles affect the verdict.
Read [STATEFUL-EXECUTION.md](STATEFUL-EXECUTION.md) for writes, asynchronous work, inter-scenario
dependencies, retained-state cleanup or environment repair. Run serially by
default. Independent reads need no scheduling or ownership records.

### Local builds

When verifying the current checkout, link relevant inputs (including uncommitted source, resources and
resolved dependencies) to the artifact and the code actually loaded. Builds can
share a version label. Use build evidence, loaded source or a business check distinguishing the change.

Reuse a healthy matching instance. If only the artifact matches, launch it.
Otherwise assemble the required target with the project's build, reusing valid
dependencies and outputs. A component test proves its own scope. For service E2E,
drive the assembled application.

### New targets and entries

When a run first uses a target or caller entry missing from the project harness,
add the proven connection or launch, actor/identity, drive and state-read recipes
to `.stepwitness/harness/HARNESS.md` and link this run's evidence. Extend an existing
target for a new surface; preserve other entries and refer to existing tools.
Record reusable commands with parameters for ports, fixtures and operations;
keep secrets and per-run values out of the recipe. For a shared service, describe
how to connect. For a local target you build, use project configuration, keep
needed scripts in the local harness and reuse one start for the scenarios it serves.
If an existing entry contradicts the observation, preserve it and report the
drift: a delegating parent merges it before delivery under [the return](HANDOFF.md#the-return);
otherwise it waits for an explicit harness refresh. Only exercised claims earn verification.

## 3. Execute, observe, and classify

Judge the completed contractual outcome. A synchronous query/calculation can finish
in its full response. Compare it with an independently computed approved expectation;
the response cannot supply its own expected value. For persistent writes, read the
required committed state before cleanup; for async effects, observe the completion
predicate. Acceptance alone cannot prove those outcomes. A rejection promising
unchanged state also requires that invariant checked by a before/after or other
independent probe, even when the error response is correct. When asked whether an action writes, report the observed effect. Treat a write as a
failure only when it violates an established expectation. For absence claims, retain
the probe, its reach and its result. Equal fields before and after establish equality
at those observations. Statement tracing can detect same-value writes. Exercise a risky read
with populated results on an authorized target and hold it on a read-only target.
Established read-only paths need no extra datastore probe unless requested.
For a claim about which records changed or matched, use the
[selection scope check](STATEFUL-EXECUTION.md#selection-scope).

For each executed scenario retain, together:

- exact trigger/probe commands or adapter invocations and concrete inputs;
- raw output, inline or in a linked attachment, with relevant entity/correlation IDs;
- expected versus actual, the governing authority or independent derivation, and the
  observed assertion result. Persistent-state proof includes the pre-cleanup read and
  output; response-only proof includes the independent calculation/reference context;
- for a scenario that verifies a code change, its [reach](#reach-evidence) evidence.

On a target the run owns and can start again, the rerun command stands in for
retained raw output: keep expected versus actual for each assertion, what the
driver records by itself, and failure scenes. Hashes, process and network
snapshots, and receipts are for what a rerun cannot reproduce: a shared
environment's state, asynchronous timing, an intermittent result.

Capture volatile failure scenes immediately, before retries or cleanup can destroy
them. Include the state, events, logs, and configuration needed to reproduce the
observed mismatch; redact secrets while preserving usable reproduction identifiers.
A batch command/output may serve several scenarios when each assertion points to its
own slice. A child exit code alone is not proof of all its scenario outcomes.

### Reach evidence

Build and source identity show that the changed code was loaded; reach shows that
this run executed it. A sample the entry accepts can still bypass the change: an
unchanged result then proves nothing about it. Before the trigger, check the
scenario's reach condition against the chosen sample, and replace a sample that
fails it or hold the scenario `blocked`. Retain, beside each such scenario's
assertions and apart from the build identity, an observation from this run that
only the changed code produces, and record where it comes from.

### Verdict model

Judge each expected result against a source independent of this execution.

| Source | Agreement | Contradiction |
|---|---|---|
| `specified` — approved requirement, contract or user direction at a named revision | Confirms the scoped requirement | Evidences a defect at the observed boundary |
| `derived` — named independent reference, invariant or calculation | Consistent with the derivation | Diverges from it; confirm intent before calling this a product defect |
| `observed` — a comparable, pinned prior observation | Behavior stayed the same | Behavior changed; correctness is open |

Record a first observation for future comparison. Until there is an independent
baseline, the comparison is `unverified`. A response used as its own oracle or
an older `implicit` no-error check also leaves business correctness unverified.
Where a dependency is a stand-in, scope the claim to the boundary actually reached.
An observation that agrees with the expectation's source keeps that verdict when it
departs from another document; record the departure as a finding with disposition
`NEEDS-DECISION`.

| Status | Meaning |
|---|---|
| `passed` | Every expected result for this ID has its own observation agreeing with an independent source, and a scenario that verifies a code change has [reach](#reach-evidence) evidence. |
| `failed` | At least one valid observation contradicts its expectation. Report that failure even when another assertion lacks a baseline, probe or grant; keep the gap visible. |
| `blocked` | A required starting condition, capability, grant or completion probe is unavailable; state whether the trigger ran. |
| `unverified` | Execution occurred but retained evidence, an independent expectation, or reach is insufficient, or the claim was [narrowed](#1-select-and-pin-the-run) to part of an expectation. |
| `skipped` | Deliberately left unexecuted; give the reason. |

Judge a base case and its variants as separate IDs. Use the corrected value when
an expectation was revised under §1.

### Migration comparisons

Compare both sides on equivalent inputs at the requested boundary, including
the business error, payload or committed effect the contract covers. Normalize
only approved differences. A contractually expected rejection on both sides is
ordinary agreement. If both exhibit the same evidenced business fault, the
equivalence assertion passes; report that fault as a linked [issue](ISSUES.md)
and [count qualifying passes](REPORTING.md#conclusion-and-counts). Judge any
separate requirement for working behavior on its own evidence. A material
difference fails equivalence, even with identical HTTP statuses. An unavailable
reference leaves comparison blocked or unverified according to the evidence;
two failed probes alone cannot establish agreement.

Classify deficits as `product`, `plan`, `environment`, `tooling`, or `unknown` and
retain their actionable cause once. A process failure or inaccessible dependency is
not automatically a product defect. Retry an intermittent result at most once for
diagnosis, preserving both outcomes; later success never erases the first failure.
When a supported finding needs correction or resolution, follow
[Defect Handoffs](ISSUES.md#defect-handoffs) to persist its local issue record.

## 4. Deliver the result

Read [REPORTING.md](REPORTING.md) when assembling the report and before cleanup: it
sets the report's contents and final reconciliation.

Completion means every selected ID has an honest terminal status and proof or an
explicit deficit; any retained data has an allowed lifecycle; evidence, current
source/build identity, and rerun instructions agree. State whether the requested
business outcome is covered and name remaining obligations; a completed slice with
gaps is a partial result.
