# Verify a user journey

Start at the actor's normal entry on the intended target. Map requested actions,
and the page controls an [operation coverage map](../plan/COVERAGE.md#operation-coverage-map)
lists, to outcomes or gaps. On an open-ended check, follow a consequential next action or
view when it changes the outcome of the same business task. Use the page or
contract to verify what the actor can then do or see. Exercise the menu when
entry or visibility matters.
Reuse a project test that drives those controls and exposes the required evidence.
Otherwise use an available browser tool. After navigation or a dialog change, locate
controls on the live page or a fresh accessibility snapshot.

Use the actor’s controls, gestures and relevant page state. Capture any needed starting
values as observations. Gate the action only on the controls and inputs it needs. Drive
it once and assert the resulting view first; an error response to valid input fails
that step. For a filter, keep waits and assertions
about the unfiltered rows in a separate check whenever the filter can still be submitted.
For asynchronously rendered fields, retry the live UI read and business comparison
together until the expected record appears or the bound expires. On failure
capture the last visible identity and matching traffic.
When users can change the selection while an earlier read is pending, exercise
that sequence. After earlier reads settle or are cancelled, check that the visible
content still belongs to the final selection. Keep the ordinary sequence as a control.
Read back persisted changes after processing. For targeted edits or filters,
[check a non-target too](STATEFUL-EXECUTION.md#selection-scope).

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
