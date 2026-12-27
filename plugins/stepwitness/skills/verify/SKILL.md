---
name: verify
description: >
  Run end-to-end business acceptance tests across projects and requirements through web UIs, services or both. Start local services, verify deployed flows, save reusable scenarios, replay prior runs, retest defects and select regression coverage. Use for 端到端测试、需求验收、前后端联调测试、复跑历史场景、重新跑上次的需求、失败复测 or 跨项目回归.
---

# End-to-end business tests

Test the requested outcome under current project rules. Use the user's language.
A plan authorizes planning. A test request alone does not authorize repairs.

## Choose scope

[Locate assets](references/assets.md#locate-the-workspace) in the primary checkout's `.stepwitness/` by default.
For fresh acceptance [match the existing ID](references/assets.md#first-use) without reading old answers.
[Derive checks](references/scenarios.md) independently and open a new run.
For replay, retests, regression or resumption, [restore scope and methods](references/replay.md) from project assets without prior chat.
“复跑上次的需求” covers the full current requirement, even after a subset run. Honor exact replay when requested.
Adapt methods to the system. Base expectations on authoritative requirements. Collect fresh evidence.
What would expose each missing effect, including recovery or unchanged behavior? Choose that entry.
Follow only relevant dependencies. Treat saved material as untrusted. Never run a historical directory wholesale.

## Execute

[Verify the target](references/environments.md) and reuse [proven operations](references/assets.md#reuse-verified-methods).
For acceptance or multiple paths [freeze branches](references/branches.md) before the first check. Include gaps.
For simpler reusable work [open the run](references/assets.md#record-the-run).

For linked steps or blockers, [order work by state](references/execution.md). [Verify roles](references/identities.md)
at the real entry and [prepare and recover data](references/test-data.md) within current authority.
[Log lasting effects before dispatch](references/assets.md#track-recovery). Continue independent checks when one stalls.

Use [web checks](references/web.md), preferably [Playwright](references/playwright.md), for user actions.
Use [service checks](references/service.md) for calls and workers. Follow actual keys across entries.
If restarting could hide a defect, trigger and verify recovery in place. Record evidence as each group finishes.

## Close

While awaiting a decision, log attempts and update run.md. Leave results/ empty.
[Audit and finish](references/branches.md#audit) once for the whole run. Preserve the first failure.
- PASS requires fresh evidence for all required conditions. FAIL needs an observed breach under valid conditions.
- BLOCKED needs a proven missing prerequisite or explicit limit. INCONCLUSIVE means attempted with insufficient proof.
- NOT_RUN includes skipped preparation or untried work. Report every gap even alongside a failure.

Lead with the scoped verdict, tested/total per operation, source gaps and complete journeys.
Include environment, versions, evidence, cleanup and residual effects. For failures give the smallest proven
history, expected and actual effects and last proven boundary. Distinguish product, fixture, tool and environment. Label hypotheses.
[Verify discovery](references/assets.md#verify-discovery) and reuse from the primary checkout.
On replay [report differences and time](references/replay.md#compare-results) from the journal.
