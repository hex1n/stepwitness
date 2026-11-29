# Execution stage

Run the selected scenarios, establish their verdicts, and leave enough evidence to
understand and repeat them. Prefer the project's existing harness or adapter. Record
defects in local issue files linked from the report, never on a remote tracker.

For a stable business expectation or defect reproduction, reuse the project's check
or keep the smallest executable assertion as a scenario check, the template the
[artifact model](../SKILL.md#artifact-model) defines. Use that entry for the initial
verification and keep its invocation discoverable. Take sample-specific expectations
from the sample input, never from the check. A known defect fails its assertion
while independent IDs still run.
For current-state lookups, manual-only steps, or an explicit one-time or no-script
request, record the command or steps and observation.
On shared targets, assertions
about writes use only the run's identifiable records. Declare capabilities such
as restart on the target that owns them.

The report lists each check written and its invocation. Confirm the project's test
commands do not collect it (runner defaults, configuration, or a listing such as
`pytest --collect-only` or `jest --listTests`); most runners skip dot directories, a
bare `node --test` included. Rename only a check one would still collect: collection
adds it to the project's suites, a local write that needs a grant under the
[permission model](../SKILL.md#permission-model).

## 1. Select and pin the run

Read the upstream plan or report and the latest user constraints before touching the
system. A selected scenario with a compatible runner uses that runner on the
chosen target; where its entry or outcome differs from the plan, record a
plan gap before the run. Resolve an `execution-anchors/v1` plan's fields and variants with
[scenario-tree inheritance](../plan/PLAN-FORMAT.md#scenario-tree-inheritance), older localized labels included. For a continuation,
read [CONTINUE.md](CONTINUE.md).

Honor explicitly named IDs or a request for the full plan. Otherwise, for a
quick regression of a change, [choose the main outcome and changed edge](../SKILL.md#select-the-run)
from the plan, record their IDs and mark other cases unrun. For other requests, select the plan's obligations at the
requested execution boundary, begin with the first slice it names, and continue
ready scenarios by priority when the plan states one, otherwise in tree order. The
first slice sets execution order, not the completion boundary; keep unavailable
in-scope obligations visible as gaps. Record selected IDs and exclusions before
execution. Lower-layer mappings, operation-map rows and follow-ups are coverage
context, not E2E nodes. A subset keeps its shared prerequisites and safety gates.

Select by the plan's scenario and variant IDs, establishing each one's
Capabilities first (derived from its preconditions, observations and footprint
when the plan lacks that anchor). Hold an ID that carries a plan `BLOCKED` item or needs a missing capability or
permission, and every ID whose path runs through it, before running its trigger; a
base scenario and sibling variants whose own paths are complete stay selected. An
expectation's source never holds an ID. A held ID inside the selection (a request
for the whole plan selects every ID) is recorded `blocked` with no trigger run;
otherwise it is listed with the exclusions and what it is missing.
If the reachable evidence establishes only part of an expectation, narrow the
claim to that part and keep the rest as a gap. A narrowed claim does not pass
the whole scenario.

Resolve each selected scenario's starting state, trigger, completion predicate,
expected result with its source, and the resources it reads or changes.
`execution-anchors/v1` plans supply them as Preconditions (inputs, dependencies),
Actions (trigger), Observes (probe, wait), State Footprint (ownership, lifecycle)
and Capabilities. Derive missing mechanics from available sources before asking, and
mark them in the report. A missing or contradictory anchor is a plan gap, never
silently repaired from current code; missing live commands, credentials, probes or
fixtures is an execution blocker.

For a planned page journey, check the actual entry with
[BROWSER-FLOWS.md](BROWSER-FLOWS.md): a plan's entry is proposed mechanics.
Establish from caller or dispatch evidence how the actor and starting state reach
it; where several entries reach shared logic, compare the prerequisites each
enforces before the common path, since downstream effects cannot show equivalence.
An unresolved caller mapping leaves the journey `blocked`; a scoped lower-layer run
still establishes its own results. Choose an oracle that proves the requested
property: matching stored values does not establish the caller's response contract.
For migration equivalence, compare old and new observations at that boundary, or use
an independently specified contract.

**Preserve each expectation's source** under the [verdict model](../SKILL.md#verdict-model).
Pin expectations and completion predicates to their source and revision. Code
changes can refresh stale locators and commands, never approve their own changed
behavior. Change an expectation only from a new approved source or explicit user
override; record old/new values, source, and affected scenarios. If code is the
designated contract, its approved revision is `specified`.

Pin the upstream artifact, and each inventory file it names, by path and content
hash in the report's run context. Retain the consumed expectations in each
scenario's record in the report; the hash stands for the rest of the plan. Create
a fresh run directory under the user's output path or as the
[artifact model](../SKILL.md#artifact-model) names it, under its ignore rules.

Record these facts as work proceeds in its report, as [REPORTING.md](REPORTING.md) says.

## 2. Resolve the execution context

Use the project harness (`.stepwitness/harness/HARNESS.md`, plus any committed one the project keeps) or [write it first](../harness/AUTHORING.md)
if missing. Confirm the local or test target through effective configuration and
connectivity. Within the requested scope, choose the cheapest target where decisive
dependencies are real, at the levels the [permission model](../SKILL.md#permission-model) allows. Record the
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
to `.stepwitness/harness/HARNESS.md` as [AUTHORING.md](../harness/AUTHORING.md#2-write-stepwitnessharnessharnessmd)
writes them, linking this run's evidence; extend an existing target for a new
surface and preserve other entries. If an existing entry contradicts the observation, preserve it and report the
drift for an explicit harness refresh. Only exercised claims earn verification.

## 3. Execute, observe, and classify

Judge the completed contractual outcome against an independent expectation or a
recorded baseline: a synchronous query or calculation by its full response, a
persistent write by its committed state read before cleanup, an async effect by its
completion predicate; acceptance alone proves none of these. A rejection promising
unchanged state needs that invariant checked by a before/after or other independent
probe, even when the error response is correct. Asked whether an action writes,
report the observed effect; a write fails only against an established expectation.
For absence claims retain the probe, its reach and its result; equal fields before
and after establish equality at those observations, and statement tracing detects
same-value writes. Exercise a risky read with populated results on an authorized
target and hold it on a read-only one. Established read-only paths need no extra
datastore probe unless requested. For which records changed or matched, use the
[selection scope check](STATEFUL-EXECUTION.md#selection-scope).

For each executed scenario retain, together:

- exact trigger/probe commands or adapter invocations and concrete inputs;
- raw output, inline or in a linked attachment, with relevant entity/correlation IDs;
- expected versus actual, the expectation's source or independent derivation, and the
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

Each selected ID gets its own execution result and expectation source from the
[verdict model](../SKILL.md#verdict-model): a base scenario's covers its own Expected
Results, and each variant is judged separately. The result aggregates the ID's
Expected Results one by one: `passed` needs every result satisfied with its own
evidence; one violated result makes it `failed`; one result the evidence cannot
decide makes it `blocked` with the trigger recorded. A pass takes the weakest
source among its results, a failure the strongest violated one's. An expectation corrected under §1 is judged by its corrected value.

### Migration comparisons

Compare both sides on equivalent inputs at the requested boundary, including
the business error, payload or committed effect the contract covers. Normalize
only approved differences. A contractually expected rejection on both sides is
ordinary agreement. If both exhibit the same evidenced business fault, the
equivalence assertion passes; report that fault as a linked [issue](ISSUES.md)
and [count qualifying passes](REPORTING.md#conclusion-and-counts). Judge any
separate requirement for working behavior on its own evidence. A material
difference fails equivalence, even with identical HTTP statuses. An unavailable
reference leaves comparison `blocked`;
two failed probes alone cannot establish agreement.

Classify deficits as `product`, `plan`, `environment`, `tooling`, `permission`, or `unknown` and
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
