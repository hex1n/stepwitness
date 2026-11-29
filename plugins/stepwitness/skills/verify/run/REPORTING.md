# Report and delivery

Keep one canonical report in the run directory, named as the
[artifact model](../SKILL.md#artifact-model) says; it is the default home for the run's facts.
Write it in the [skill's language](../SKILL.md).

Give each selected scenario or variant ID one heading carrying its ID and execution result.
Keep the business conclusion and full evidence in this Markdown, without a second
data model.

## Canonical report

### Conclusion and counts

Lead with the observed business outcome: what works, fails, or remains unknown,
the affected object and material impact, then the next action or decision, readable
without the test's formulas or assertion vocabulary. Then say what the passes rest on, by source under the
[verdict model](../SKILL.md#verdict-model): a pass on a `derived` or `observed`
source characterizes behavior and does not confirm it. When later evidence reveals a defect, lead with it while preserving
the earlier check results and their original expectations.

Count each execution result from the selected-scenario records, split each
count by source, and state them in the opening. In a migration
report, give passes with a failing reference as a subset of `passed` (for example,
“3 passed, including 1 where both sides failed the business operation”). Name
the affected outcome and link its issue. An all-pass conclusion requires a
nonempty selection with every selected scenario passed; zero selected scenarios and
all-skipped runs are never successful runs. Scope that conclusion to the selection.
State which requested business outcomes remain untested or blocked, even when every
executed case passed; scenario counts do not establish feature coverage.

### Contents

Group these required facts into a short report as you see fit, leaving out what
does not apply.

| Information | Content |
|---|---|
| Run context | Selected IDs and exclusions, local/test target and actual build/source identity, relevant harness/runtime and real/double boundary, timing, and any consumed plan or previous report with its path/hash and overrides. |
| Scenario results | One record per selected scenario or variant ID: ID, execution result, source, expected, actual, evidence link, and diagnosis when there is a deficit. Distinct assertions within a bundled case remain distinguishable. |
| Evidence and findings | Per-scenario proof from `RUN.md`, raw output or its attachment unless `RUN.md` lets the rerun command stand in, and each root cause once with affected IDs, disposition, and next step. Shared command output is retained once and referenced by assertion. |
| Continuation and state | Exact rerun command or recorded adapter sequence, next actionable work, and actual cleanup/retention state. A read-only run can state that no business data changed; writes name owner, retained IDs/TTL, recovery/cleanup invocation, and observed cleanup receipt. |

Link artifacts inside the [workspace](../SKILL.md#artifact-model). Cite outside artifacts as path
text, including the recorded hash when consumed.

A verdict row explains the expected/actual difference on its own and links its
detail. Source and deployment facts have one home, reused for provenance and
resumption rather than copied. If an existing downstream consumer requires a named schema, retain that
schema for this handoff and name the consumer.

Before delivery, recheck hashes of upstream artifacts used. If one changed, keep the consumed revision
and expectations explicit; reconcile changed source facts without rewriting the
observed result.

## Rerun of kept scenarios

When every selected scenario ran from its kept runner and passed, the report is
short, in the previous report's language: counts, source revision, rerun command,
one line per scenario linking the runner's output, differences from the previous
run, and data left behind. A passing attempt on the same effective target leaves an applicable
intermittent failure open. State its unresolved impact and next distinguishing
check in the opening, and link the earlier failure receipt.
A scenario that failed, was blocked, or ran against a
changed expectation gets its full record as above.

## Issue records

Link each [issue file](ISSUES.md#defect-handoffs) from the finding summary and
affected results, and back to its run and evidence. The report stays readable
without opening issues; finding counts differ from scenario counts.

## Additional artifacts

Create only artifacts with a concrete consumer or payload need:

- `attachments/` for large raw output, screenshots, or binary evidence that would
  obscure the proof chain; retain an inline summary and precise pointer.
- `plan-snapshot.md` for otherwise unavailable source facts or complex derived mechanics
  that must be reused. Ordinary resolved commands and inputs fit in the report.
- Machine-readable metadata/results only for a named machine consumer; they project
  the canonical facts, not a second independent verdict.

Rerun instructions are the project's
existing commands or the recorded adapter sequence, replayed step by step with each
result inspected before dependent actions or cleanup.

## Final reconciliation

Check selection against results both ways and resolve every cited scenario,
root-cause, issue or evidence reference, marking upstream-only scenarios. Keep
earlier failures and blockers when later attempts passed. Every finding needing
resolution has an issue file with matching ID, cases and disposition, linked both
ways. Cleanup claims need their receipt and an independent absence or restoration
proof; open evidence or lifecycle obligations stay visible.

Read the opening on its own: it must state the business outcome, impact and
material uncertainty, agreeing with the results and findings; counts alone do not.

In the reply, in the user's language, link the report and useful raw attachments,
and state every nonzero result count with its sources, each problem found, each difference normalized or excluded from a
comparison, blockers, retained data, and where long-lived artifacts were backed up.
