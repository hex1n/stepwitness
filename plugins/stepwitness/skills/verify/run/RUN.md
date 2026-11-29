# Execution stage

Run the selected scenarios, establish their verdicts, and leave enough evidence to
understand and repeat them. Prefer the project's existing harness or adapter. Product
fixes require their own authorization. Record defects in local issue files linked
from the report; this workflow never creates issues on a remote tracker.

For a stable business expectation or defect reproduction, reuse the project's check
or keep the smallest executable assertion in its established location (default
`docs/verify/scenarios/{feature}/`, the harness's
[scenario directory](../harness/AUTHORING.md#scenario-checks-in-docsverifyscenarios)).
Use that entry for the initial verification.
Keep the invocation discoverable in the project. Supply the target and sample through
arguments or project fixtures so the same scenario IDs accept new valid samples without
editing the check. Take sample-specific expectations from that independent input.
A known defect fails its assertion while independent IDs still run.
For current-state lookups, manual-only steps, or an explicit one-time or no-script
request, record the command or steps and observation.
On shared targets, assertions
about writes use only the run's identifiable records. Declare capabilities such
as restart on the target that owns them.

Name and place a kept check so the project's existing test commands do not
collect it. Read their collection rules before writing: the runner's defaults (a
bare `node --test`, for example, collects `*.test.mjs`, `*_test.js` and files under
a `test/` directory anywhere outside `node_modules`), its configuration, or a
listing such as `pytest --collect-only` or `jest --listTests`. A check outside every
collection is part of the requested verification and needs no separate grant; it
stays an uncommitted working-tree change, and the report lists each file written
and its invocation. A check those commands would collect joins the project's
suite. Adding to a suite, whether by collection, its source test trees or its CI
configuration, committing code and fixing products each require the corresponding
authority.

Use the user's requested language, otherwise the plan's language, then the prior
report's, then the user's prompt. Localize headings and prose; preserve IDs, commands,
status tokens, and raw evidence. Delegation-message language does not change the
intended audience.

## 1. Select and pin the run

Read the upstream plan or report and the latest user constraints before touching the
system. A selected scenario with a compatible runner uses that runner on the
chosen target; where its entry or outcome differs from the plan, record a
plan gap before the run. Resolve an `execution-anchors/v1` plan's fields and variants with
[scenario-tree inheritance](#scenario-tree-inheritance) below. For a continuation,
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

Pin the upstream artifact, and each inventory file it names, by path and content
hash in the report's run context. Retain the consumed expectations in each
scenario's record in the report; the hash stands for the rest of the plan. Create
a fresh run directory under the user's output path, or use
`.scratch/{feature}/e2e/runs/{yyyymmdd-hhmm}/` by default, with an optional short
`-{slug}` after the timestamp; if it exists, choose the next free `-2`, `-3`
suffix. Keep historical runs immutable.

Record these facts as work proceeds in
`{yyyymmdd}-{feature}-e2e-test-report.md` inside the run directory, in the format
[REPORTING.md](REPORTING.md) names.

### Keep run output out of git

Reports and attachments carry environment addresses, record identifiers and raw
output that do not belong in any repository's history. Judge by the work tree that
holds the run directory, not by the project under test: an output path can sit in
another repository. Create the directory, then run
`git -C <run-dir> rev-parse --is-inside-work-tree`. Inside any work tree, make the
directory's first file a `.gitignore` containing `*`. It is the deepest ignore file
on the path, so a parent rule that re-includes the directory or the report cannot
override it, and that repository's own ignore files and the rest of the output root
stay untouched. After writing the report, run
`git -C <run-dir> check-ignore -q <file>` on the report and each attachment, so the
check runs in the repository that holds them. A file still not ignored is a blocker
the report and the reply name; never call that output safe. Output outside every
work tree needs no check.

Skip the ignore file only when the user says the repository holding the output is
meant to keep reports. Record that instruction and the repository in the report.

### Scenario-tree inheritance

Resolve formal plan fields and variants using the [shared format](../plan/PLAN-FORMAT.md#scenario-tree-inheritance), including the older localized labels.

## 2. Resolve the execution context

Use the project harness (`docs/verify/HARNESS.md`) or [write it first](../harness/AUTHORING.md)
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
to `docs/verify/HARNESS.md` and link this run's evidence. Extend an existing
target for a new surface; preserve other entries and refer to existing tools.
Record reusable commands with parameters for ports, fixtures and operations;
keep secrets and per-run values out of the recipe. For a shared service, describe
how to connect. For a local target you build, use project configuration, keep
needed scripts with the project and reuse one start for the scenarios it serves.
If an existing entry contradicts the observation, preserve it and report the
drift for an explicit harness refresh. Only exercised claims earn verification.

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
  output; response-only proof includes the independent calculation/reference context.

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

| Status | Meaning |
|---|---|
| `passed` | The established expected outcome and required evidence are satisfied. |
| `failed` | Valid observation proves a violation of an established expectation. |
| `blocked` | A required starting condition, capability, authority, or completion observation prevents a verdict; say whether a trigger occurred. |
| `skipped` | A selected scenario deliberately not executed, with a reason. |
| `unverified` | Execution occurred but retained evidence or a valid oracle is insufficient. Never use for an unexecuted case. |

Each selected ID has its own record and status: a base scenario's covers its own
Expected Results, and each variant is judged separately. A status aggregates its
ID's Expected Results one by one: `passed` needs every
result satisfied with its own evidence; one violated result makes the scenario
`failed`; one result lacking a valid observation or oracle caps it at `unverified`.
An expectation corrected under §1 is judged by its corrected value.

Name the oracle `specified` (approved expected value), `derived` (independent
reference, invariant, differential, or metamorphic calculation), or `implicit`
(only no-crash/no-error). An implicit or circular oracle is at most `unverified`.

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
