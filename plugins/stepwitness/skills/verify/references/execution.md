# Make a business journey executable

## Find what prevents execution

Work back from each observation to the actors, objects, transitions and recovery owner.
Check [project methods](assets.md#reuse-verified-methods) first. Probe the hardest prerequisite early.
Share a diagnosis only across checks that require the same fact.

- For routing or version gaps, [verify the target](environments.md) and identify the last reached layer.
- For missing access or examples, [bind real actors](identities.md) and [prepare discriminating state](test-data.md).
- For unsafe or unobservable effects, seek a dedicated resource, verified readback or isolated experiment.
  Keep unproven integrations visible.

Apply current authority. Group unresolved approvals by target, impact and recovery. Continue independent actions.

## Choose the next executable action

Choose the next check from the current state. Could a broken rule still produce this observation?
Change one relevant condition while holding the others fixed. Verify the state before judging its effect.
A missing sample blocks only checks that require it. Try authorized alternatives.

Group compatible actions by actor and entry to reuse builds and connections. Overlap independent reads and setup when safe.
Confirm controls before using scarce data. Recheck mutable facts at each write.
Serialize writes unless testing their order. Reconcile uncertain effects before retrying.

Record observations as the state changes. Before reset or cleanup, check which remaining claims need
this object or interaction. [Compare prior coverage](replay.md#compare-results) while it can still be recovered.
Respect release deadlines and report lost checks.

## Move one subject through the path

Bind actual IDs and versions to named roles. At handoffs pass the returned key and recheck ownership and eligibility.
Capture intermediate effects before they change.
For ownership changes check both sides and an unrelated control. After rejection verify no partial writes.

When another actor changes a dependency, keep the first actor's interaction open. Observe the next decision there.

For delayed work, record the accepted operation and observe its terminal effect. For competing requests, establish a reproducible order
or barrier and inspect every response, committed record and side effect. Exercise alternate schedules when the order changes the outcome.
On an uncertain write, [reconcile the attempt](replay.md#resume) before any repetition or restoration that could race it.

## Recover useful evidence

When a path fails, actively test independent claims through authorized alternatives.
Inspect existing project tests, fixtures and doubles against the current version. Separate stale tests and build failures from product observations.

When the assertion permits isolation, construct the smallest discriminating experiment with the real decision logic.
Control only the unavailable boundary. Check the inputs, wire the actual component, exercise both outcomes and read back effects.
A passing neighboring test cannot replace this experiment. An untried experiment stays NOT_RUN unless a necessary limit is proven.

Record actual components, substituted boundaries, observations and unverified handoffs.
A local transaction test can support atomicity. It cannot establish a browser timeout or a deployed database's locking behavior.

For each unresolved branch, save the exact step, missing fact, decisive evidence or authority limit, alternatives tried and restart condition.
Share one recorded diagnosis across cases only when they have the same dependency. Identify which checks it prevented in each case.
Distinguish an explicit prohibition, observed absence, untested possibility and exhausted execution budget.
