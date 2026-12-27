# Replay without prior chat

[Resolve the workspace and inspect assets](assets.md#locate-the-workspace) from the consuming project.
Use the current request to select one scope. A shared prerequisite does not expand the user's target.

| Request | Selection and evidence |
| --- | --- |
| Repeat a requirement | Compare current sources with [rule coverage](assets.md#check-coverage), keep valid cases and [design missing paths](scenarios.md) across affected projects. |
| Repeat a run | Start from that run's frozen membership and expectations. Disclose missing, retired or incompatible cases. |
| Retest a failure | Recreate the original distinguishing conditions and failing entry. Check adjacent risks as authorized. |
| Reproduce a defect | Match the original inputs, history, timing and version as closely as possible. Explain differences. |
| Regress a change | Combine known links with current changes. Look for new consumers, effects or conditions missing from saved assets. |
| Continue interrupted work | Reconcile the original attempts before choosing where to resume. |

Use the [asset helper](assets.md#discover-before-deriving) in the primary checkout.

- For “复跑上次的需求”, use `node ASSETS last` and its `activity` environment and unique `requirementIds` entry.
  Check frozen links when ambiguous. With no activity, identify the plan as untested.
- For a named requirement, match identity and environment. `node ASSETS find --requirement R8 --env test`
  returns current membership. For that project and environment, `scope.plan` is the latest matching full plan.
  `scope.baseline` requires the same membership, recorded results for every scenario, no unattempted
  branches and at least one observed outcome (including INCONCLUSIVE). It does not certify acceptance.
- Review `scope.later` newest first for drafts, corrections, limits and partial evidence.
  Check overlapping keys in `scope.related` when present. Mixed requirements cannot set the baseline.
  With no baseline, assess all candidates against current obligations.
- For exact replay use `last.run` or the specified ID. `find --from RUN_ID` selects those IDs against
  current definitions. Retain the frozen originals. Add `--status FAIL` only for a failure subset.

Without the helper apply the same checks to plans, frozen links, results and journals.
Resolve ambiguity before writes. Reconcile pending effects even on runs omitted from comparison.

## Check only material differences

Restore checks and [methods](assets.md#reuse-verified-methods) without prior scratch files. Check current rules,
working changes, interfaces, consumers, prior failures and omissions against the recorded basis.

- Keep valid checks. Adapt changed calls and locators. Verify changed expectations against authoritative sources. Flag unexplained divergence.
- For changed requirements [revise affected paths](scenarios.md), add missing cases and unlink superseded rules
  and scenarios from current scope only. Preserve other requirements' links and frozen history.
- For exact replay keep original conditions and report later requirements separately.

Widen analysis where impact is unclear. Once scope, methods and authority are clear, run the full selection.
Rebind roles, environment and data. [Recheck blockers](execution.md). Add probes when they can settle an
open obligation, distinguish a cause or change the next decision.

For compatible plans [review](branches.md) with `start --review --from BASE --env ENV`.
If membership changed or a key or handoff retired, select the current requirement afresh and compare with BASE.
Exact unchanged runs can use `start --from BASE --env ENV`.

## Compare results

Before releasing scarce state, inspect `node ASSETS compare --from BASE --to NEW`. Repeat at close if results changed.
`branches.replay.open` lists missing or unresolved prior decisions. Retry available paths or explain the loss.
Check changed definitions in `review` against source, entry, conditions and corrections. `repeated` includes failures.

Separate changed expectations, additions and retirements across splits and merges. Never close a gap through a substitute entry.
Report actual reuse and elapsed time once. Separate adaptation, calls, approvals and waits. Account for scope changes.

## Resume selected branches

Run `node ASSETS blockers --from BASE` for shared constraints and affected checks.
Run `node ASSETS resume --from BASE` for unresolved targets and their ordered prerequisites.
Narrow with `--need ALIAS`, `--entry WEB` or `--status FAIL`. A shared condition can unlock only part of a scenario.

Compare affected targets with `ready`. With `--need`, `ifRestored` estimates additional targets if that one resource becomes available.
Both use recorded bindings and predecessors only. Inspect any missing relationship or sample before claiming an action is ready.

For cross-scenario dependencies keep full membership and follow the returned order. Do not omit a prerequisite through a status filter.

These are read-only selections. Inspect outstanding operations first, then use a fresh run for new attempts.

Recheck active bindings, environment, versions and prior effects. Repeat invalidated setup and necessary causal predecessors.
Keep untargeted cases explicitly unattempted. Never inherit an old pass or count setup as another resolved target.
Report changed, added and omitted checks separately.

## Resume

Read the original plan, progress, [effect record](assets.md#track-recovery) and actual identifiers before any new write.
Verify current authority and the original environment. Reconcile the last attempted effect against its business key.
If completed, verify the outcome and continue from the next valid prerequisite.
If pending, observe that attempt within bounds. A missing reply or one empty read cannot rule out late completion.

For a verified unsent attempt, recheck the original preconditions before sending.
Resume from the earliest invalidated prerequisite. Rebuild changed inputs and repeat dependent observations.
Retain the first failure and the reason for each retry. Record the outcome against the original attempt.

Repeat a write only with receiver-enforced deduplication covering the full retry interval or authoritative exclusion of earlier and pending effects.
Otherwise suspend that write. Record the unknown effect, evidence needed, reconciliation owner and cleanup risk.
A separate fresh test cannot resolve the original attempt.
