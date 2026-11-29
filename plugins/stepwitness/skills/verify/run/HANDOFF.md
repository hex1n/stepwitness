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
  verbatim: target environment, retained-data preferences, grants by [permission level](../SKILL.md#permission-model).
- The agent's scope: execution and diagnosis only. Product fixes stay
  with the parent whatever the user authorized; the agent writes local issue files
  per [Defect Handoffs](ISSUES.md#defect-handoffs) and stops there.
- The user's output path when one was given, and the user's language.
- The return contract below, spelled out.

## While the agent runs

Forward later user constraints and any interruption request to the agent as they
arrive, and relay its permission requests and progress. An interrupted agent returns
the durable report or receipt path it reached and every outstanding state obligation:
retained data, pending cleanup, unfinished evidence capture.

## The return

The agent returns:

- report and issue paths;
- every nonzero result count by source, actionable finding, blocker, retained-data fact,
  harness drift, and unresolved decision;
- outstanding state obligations.

Relay this result unchanged. The parent need not reread the report to deliver it.

## Repair loops

Before the first product fix, read [Authorized repair loops](CONTINUE.md#authorized-repair-loops):
the parent owns the cumulative rerun count and the stopping conditions, the default
cap included. Each continuation brief names the prior report, the count so far and the
remaining cap, and the intended fixed build identity the agent must prove loaded
before judging the fix.
