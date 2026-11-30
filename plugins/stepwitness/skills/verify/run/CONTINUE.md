# Continue a prior run

Read for a continuation of an earlier run or an authorized repair loop. Selection,
inheritance, expected authority, source pinning, and run-directory rules live in
`RUN.md`.

Read the previous report. When it cites a plan, read that plan and follow
[RUN.md](RUN.md); a missing cited plan is a gap. For a report originally run
without a plan, recover its scope, approved expectation, IDs, steps, evidence
and remaining work from the report, original request or retained runner. Apply
the [direct run](../SKILL.md#direct-execution-and-result) when those facts suffice;
clarify missing business expectations before issuing a verdict. In both cases
create a fresh run directory, link the sources used and pin their revisions.
Preserve old evidence, user overrides, data ownership and cleanup obligations.

## Choose and validate the continuation

For a repeat or fresh verification, rerun the requested scope, including cases
that previously passed. When the user asks to finish remaining work, resume the
outstanding obligations, including in-scope cases never selected in the previous
slice. If none remain, report that fact. For focused fix verification, select previous
`failed`, `blocked`, and `unverified` scenarios plus dependents that consumed the
fixed behavior. Explain affected dependents excluded by the requested scope; do not
claim their regressions were checked. Expand to the entire plan only when impact or
the user requires it.

Re-derive only mechanics invalidated by changed code, environment, or evidence.
Resolve a never-executed dependent from the
same anchors as any other scenario, preserving the safety edges its plan records.

Prove the fix is loaded in the actual command/process before judging it. Use the
expected version, loaded source/build identity, or a discriminating behavioral
fingerprint. Reuse prior metadata only
when it still describes the effective target.

Before rerunning a retained check, inspect its invocation. If its only inputs or
expected values live in an earlier `runs/`, keep the reusable synthetic fixture
or its generator beside the check and run it from there. For a comparison, retain
the sanitized prior baseline with its provenance under the [artifact model](../SKILL.md#artifact-model).
A missing baseline leaves the comparison open; never rebuild it from the new response. Preserve historical evidence.
Read retained identifiers, ownership, TTL, cleanup commands, and do-not-clean items
before creating or reusing fixtures. A previous failure becomes passed
only with this run's fresh outcome and retained proof. Record the new disposition
and evidence here while preserving the original verdict.

## Authorized repair loops

For an explicit iterate-until-green request, retain each
iteration's report as an immutable handoff. Continue from actionable defects and
affected dependents; stop when no actionable defects remain, an external decision
blocks progress, or the user's cap is reached (default eight full E2E rerun cycles).
When a scenario still fails after two fixes that share one premise, write that
premise as one sentence. Before the next fix, test it with an observation that
comes out differently if the premise is false.
