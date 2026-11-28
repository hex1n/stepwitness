# Verify a user journey

Start at the actor's normal entry on the intended target. Map in-scope navigation,
controls and outcomes to scenarios or gaps. Exercise the menu when entry or visibility matters.
Reuse a project test that drives those controls and exposes the required evidence.
Otherwise use an available browser tool. After navigation or a dialog change, locate
controls on the live page or a fresh accessibility snapshot.

Use the controls and gestures the actor uses, with the filter or page state the workflow requires.
For fields rendered after an action, drive it once. Assert on a live locator in the active
view, e.g. `await expect(detailCode).toHaveText(selectedCode)`. With a polling driver,
put both the UI read and the business comparison inside each attempt, on local and deployed
targets alike. A successful response or visible heading can precede the record's arrival.
Bound the wait and capture the last visible identity and matching traffic on failure.
For persistence, read back the same record after processing.
For a targeted edit or filter, [check a non-target too](STATEFUL-EXECUTION.md#selection-scope).

When the result depends on who sees it, follow the same record across roles.
Use a separate signed-in browser context per role or verify the identity after
an explicit switch. Observe the effective actor at each role-sensitive step
from an account indicator or authorized identity read. Read the outcome as the role
whose access is being checked. Record the actor and record ID while keeping session secrets out of evidence.

When cutover, a particular operation or its inputs are part of acceptance,
start request capture before the user action. Match the action to its actual
request and response using the business method and relevant inputs (including
the record ID), even if both routes return success through the same gateway.
Judge the visible or persisted outcome separately from the required route.
If fallback to the old path is forbidden, cover the interaction through completion
and account for any legacy calls. Incomplete capture leaves that claim unverified.

Keep the action, outcome and relevant traffic together. Use a screenshot for a visual claim,
a trace or short recording for a sequence. If required traffic is missing, use another
capture of the same action or leave the route unverified. Attribute evidence to its driver.

An API can seed data, read the final state, or isolate a failure. Record a direct
API probe separately, with a distinct fixture if it mutates state. An HTTP
replay, invocation of a page-internal action, or programmatic dispatch of a
synthetic event covers only that path. If the real control, role or front end
is unavailable, record the missing step and finish the independently reachable
checks within scope.
