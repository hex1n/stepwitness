# Execution hand-off

Read when planning continues to execution. Hand the plan to a fresh-context agent;
a fork of the planning context does not qualify. If subagents are unavailable,
read [RUN.md](RUN.md) and execute here.

The parent composes the brief, keeps control while the agent runs, and owns every
repair loop; the agent executes and diagnoses.

## The brief

Carry, in this order:

- This skill's directory, naming [RUN.md](RUN.md) as the rules to follow; it ends
  with the report.
- The plan path and the mode `run`; for a continuation, the prior report path too.
- The scenario selection.
- Every constraint and authorization the user stated in this conversation, quoted
  verbatim: target environment, retained-data preferences, test-code authority.
- The agent's scope: execution and diagnosis only. Product fixes stay
  with the parent whatever the user authorized; the agent writes local issue files
  per [Defect Handoffs](ISSUES.md#defect-handoffs) and stops there.
- The user's output path when one was given; otherwise RUN.md's default location
  applies.
- The return contract below, spelled out.

## Parallel executors

Before dispatching several executors, the parent preflights once: confirm the
deployed build and refresh the scope inventory from it, then run the harness's
entry, identity, navigation and evidence capture once, fixing any drift in the
harness before dispatch. Group scenarios only as
[parallel execution](STATEFUL-EXECUTION.md#order-waits-and-interference) allows,
each executor with its own browser session and data marker. Executors return
harness drift and recipes for new entries instead of writing the harness; the
parent merges both under [the return](#the-return).

## While the agent runs

Forward later user constraints and any interruption request to the agent as they
arrive, and relay its permission requests and progress. An interrupted agent returns
the durable report or receipt path it reached and every outstanding state obligation:
retained data, pending cleanup, unfinished evidence capture.

## The return

The agent returns:

- report and issue paths;
- every nonzero status count, actionable finding, blocker, retained-data fact,
  harness drift, and unresolved decision;
- outstanding state obligations.

Relay this result unchanged. Before delivery, merge each reported harness drift
and new-entry recipe into `.stepwitness/harness/HARNESS.md`, citing the executor's run as its status
record, and name the merged entries in the delivery. The parent need not reread
the report to deliver it.

## Repair loops

Before the first product fix, read [Authorized repair loops](CONTINUE.md#authorized-repair-loops):
the parent owns the cumulative rerun count and the stopping conditions, the default
cap included. Each continuation brief names the prior report, the count so far and the
remaining cap, and the intended fixed build identity the agent must prove loaded
before judging the fix.
