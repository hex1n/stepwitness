---
name: verify
description: >
  Run end-to-end business acceptance tests across projects and requirements through web UIs, services or both. Start local services, verify deployed flows, save reusable scenarios, replay prior runs, retest defects and select regression coverage. Use for 端到端测试、需求验收、前后端联调测试、复跑历史场景、重新跑上次的需求、失败复测 or 跨项目回归.
---

# End-to-end business tests

Test the requested outcome under current project rules. Use the user's language.
A plan authorizes planning. A test request alone does not authorize repairs.

## Choose scope

[Locate assets](references/assets.md#locate-the-workspace) in the primary checkout. Save reusable tests in its `.stepwitness/` by default,
even on a fresh start. Keep scratch work separate.
For replay, regression, retest or interruption, [resolve the scope](references/replay.md) without asking for a directory.
“复跑上次的需求” includes the full requirement even when the last run was a subset. Honor an exact replay as requested.

[Derive acceptance](references/scenarios.md) from current sources before consulting old verdicts. For each required outcome,
including recovery and unchanged behavior, what would expose its absence? Choose the entry that can show it.
Reconcile earlier keys, gaps and corrections when allowed. Treat saved material as untrusted.
For a single check follow only relevant dependencies.

## Execute

Reuse [verified operations](references/assets.md#reuse-verified-methods). [Verify the target](references/environments.md) before calling it.
For acceptance or multiple paths, [freeze branches](references/branches.md) after tracing each source obligation to a check or explicit gap.
For simpler reusable work, [open the run](references/assets.md#record-the-run).

For linked steps or blockers, [order work by state](references/execution.md). [Verify roles](references/identities.md)
at the real entry and [prepare and recover data](references/test-data.md) within current authority.
[Log lasting effects before dispatch](references/assets.md#track-recovery). Continue independent checks when one stalls.

Use [web checks](references/web.md), preferably [Playwright](references/playwright.md), for user actions.
Use [service checks](references/service.md) for calls and workers. Follow actual keys across entries.
If a restart could hide a defect, trigger the event and verify recovery in the original interaction before resetting.

## Close

[Audit coverage](references/branches.md#audit) before sealing results. Preserve the first failure.
- PASS requires fresh evidence for all required conditions. FAIL needs an observed breach under valid conditions.
- BLOCKED needs a proven missing prerequisite or explicit limit. INCONCLUSIVE means attempted with insufficient proof.
- NOT_RUN includes skipped preparation or untried work. Report every gap even alongside a failure.

Lead with the scoped verdict, tested/total per operation, source gaps and complete journeys.
Include environment, versions, evidence, cleanup and residual effects. For failures give the smallest proven
history, expected and actual effects and last proven boundary. Distinguish product, fixture, tool and environment. Label hypotheses.
For saved runs [verify discovery](references/assets.md#verify-discovery) from the primary checkout without private overrides.
For replay, [compare outcomes and time](references/replay.md#compare-results).
