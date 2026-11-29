# Stateful and dependent execution

Read only the applicable sections before setup, writes, async work, shared-state
scheduling, or cleanup. Record each fact once in the report or a linked existing
harness receipt; a named table is unnecessary unless it clarifies the run.

## Environment and dependency readiness

Use effective targets for the reached stores, queues, services, and external effects.
Verify the schema/fields actually used and the tool paths/versions the run's shell
loads. Omit irrelevant capabilities. After changing configuration, services, fixtures, or deployment, recheck readiness and prove
the next response or state reflects the new setup.

In local scope, repair reversible setup issues at the levels the
[permission model](../SKILL.md#permission-model) allows: start declared
services/workers/stubs, resolve ports and declared dependencies, use temporary
configuration, and run required migrations/seeds. Retain the actual commands and changes. Downloads/cache failures
remain setup problems unless product code ran and violated an expectation. Preserve
business logic and existing authorization/validation boundaries.

Resolve invocation details through declared harnesses' safe describe/probe surfaces;
record only the target, operation, inputs, options and permissions used. Localize blockers
from evidence (credentials, tooling, network, routing, dependency readiness), never
as a generic failure.

A required real dependency that is unreachable blocks its dependent scenarios unless
the plan already permits a declared double. Keep real/double coverage explicit; do
not silently replace a real integration boundary. An intentionally unavailable
upstream is valid input only for a scenario whose expectation states the fallback,
timeout, or recovery result. Time and randomness are dependencies too: control them
or observe them independently; inferring an expected clock/random value from the
response under test is circular.

## Business data and ownership

A business mutation on a shared target needs the grant the permission model
names, or one that already covers it; a disposable fixture or cleanup recipe establishes none. Before a business mutation, resolve the footprint's target provenance, owner or
run namespace, permitted effects, and terminal lifecycle (`retain`, `restore`, or
`delete`). Unknown ownership, or no restoration or retention grant for shared data, blocks it.
Create fixtures through legitimate business entries or declared test tools. Reused
read-only data needs its source, identifier, and reproducibility limits; it needs no
invented owner marker, TTL, or cleanup. Direct database mutation is a test-environment hook only,
with the affected records and commands retained.

For created/mutated data, record the owner, identifiers, original state when restoring,
cleanup command, retention scope/TTL, and allowed lifecycle. Preserve diagnostic
traces by default when the lifecycle permits it; honor a user's clean/retain override.
A retention override requires reconsidering destructive, configuration, scope-changing,
and external-effect scenarios. Use an owned fixture or an authorized read-only
alternative when the original route would violate it. Failure injection and replay
use dedicated fixtures, never an already-succeeded business state.

Existing seed/cleanup commands are valid reproducible handoffs. Preserve enough
inputs and exact invocations to reconstruct the fixture and restore/delete only the
authorized targets; the recorded sequence is the handoff.

### Selection scope

When the claim is “only this record” or “only matching rows,” use distinguishable
target and non-target records with stable IDs. For a write, capture the relevant
values of both, perform the real selection and action, then read both back:
the target must show the change and the control must keep its original value.
For a filter, check inclusion and exclusion at the affected step, including
after paging or sorting when in scope. Use authorized fixtures. If a suitable
control is unavailable, identify what remains unproven.

## Order, waits, and interference

Keep a short ordered list for a linear dependent run. Build a DAG when branching
prerequisites, shared mutable state, or cleanup dependencies make that list ambiguous.
Retain source-backed prerequisite edges and explicitly pass produced values. Parallel
execution requires evidence of disjoint mutable targets and effects across records,
readers/receivers, and external targets/stubs; different isolation keys alone are not
proof. Serialize unresolved overlap. Isolate disruptive recovery or concurrency work.

Wait on bounded observable completion predicates, not fixed sleeps alone. Use an
approved business threshold when present; with `business threshold: none specified`,
record a finite execution-safety bound, which is no product oracle. A missing
completion probe is `blocked`. Exceeding a contractual threshold is `failed` once
trigger and observation are valid; exceeding only a safety bound is `blocked`,
keeping any more specific environment or tooling cause.

Finish dependent chains with the contractual cross-store/event/external consistency
checks.

## Preserve and clean up

Before cleanup, persist and verify the diagnostic evidence, owned identifiers and verdict in
the report or its linked receipts. If capture fails or diagnosis still needs the
scene, keep owned state under its permitted lifecycle, record the failure and
recovery path, and report any unmet lifecycle obligation. Never trade lost evidence
for an apparently clean run.

Delete or restore only the recorded owned targets under the authorized lifecycle.
For filesystem cleanup, resolve the target inside the authorized run namespace,
reject traversal/symlink escape, and verify the matching owner before deletion.
After cleanup, perform an independent absence/restoration check and record its exact
invocation and output. Distinguish not attempted, retained, pending, and verified
completed cleanup. Remove empty ownership scaffolding only after its owned data is
settled.
