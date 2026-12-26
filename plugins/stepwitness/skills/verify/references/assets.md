# Portable assets

## Locate the workspace

Keep related projects and requirements together under the primary checkout's `.stepwitness/`.
Honor an explicit user or team store, then `STEPWITNESS_ASSETS`. Reserve `--root` for a designated store.
On a fresh start isolate historical results but keep the same store and reconcile pending effects.
Keep temporary probes in scratch. If persistence is forbidden or unavailable, test safely and report the handoff gap.
Stay inside the chosen store.

Match the caller's Git origin and most specific module. Remove credentials, transport, trailing slash and `.git`.
Keep host, owner, repository path and nonstandard port. A branch or checkout path locates a version.

For another identity scheme, confirm the mapping from project evidence or the user.
If ambiguous, resolve the identity before touching business data. A similar name only suggests a candidate.

## Discover before deriving

The optional [local helper](../scripts/assets.mjs) uses Node's standard library.
Run it from the caller's directory with the absolute script path. Examples use `ASSETS` for that path.
`--repo DIR` selects the primary checkout or a subdirectory. `--root DIR` overrides the parent of the workspaces.

```text
node ASSETS identity
node ASSETS find
node ASSETS last
node ASSETS find --requirement R8
node ASSETS find --project dispatch
node ASSETS find --scenario S3
node ASSETS history --from RUN_ID
```

If Git subprocesses fail, switch to the primary checkout and verify the origin and module directly with Git.
Run there with normalized `--source example.invalid/team/app --module .` instead of `--repo`.
Never put a credential-bearing URL on the command line.

- `find` lists project scenarios. Selectors search the workspace. For [requirement replay](replay.md), include `--env`.
- `--workspace NAME` selects a verified workspace directly. Without filters it lists all scenarios and has no initiating project.
- `history` lists workspace runs. `last` returns the newest run for this project, even if incomplete, and the
  explicit requirement or its frozen requirement IDs. Missing results stay unknown.

## First use

Identify the project before adding assets. Reuse matching definitions when permitted. Replay never initializes a store.
For new tests, `node ASSETS init` creates a missing `.stepwitness/` at the Git root with a private `.gitignore` containing `*`.
Preserve existing files. Verify Git ignores local assets. Sanitize evidence.
Use a stable workspace such as `.stepwitness/main/` with the primary root module in `projects/`.
Without Node, follow the same lookup, link checks and snapshot procedure. Use a unique ID and a JSON plan,
for example `{"environment":"local","scenarios":["S3"]}`.

## Four durable assets

The filename without `.md` is the stable ID within its kind and workspace.
Use letters, digits, hyphens and underscores, starting with an ASCII letter or digit.
Keep distinct requirement systems qualified. Keep business names in the Markdown title.
Project and scenario files start with one JSON line between `---` delimiters. See the [metadata schema](../asset-schema.json).

Keep stable discovery steps in `projects/dispatch.md` or link existing project guidance. Use `identity` at the module root.
Include how to confirm application ownership, environment, entry and data source. Keep changing addresses and live sessions in the run.
Describe how to obtain roles, create or find related data and restore it. Keep current availability and credentials out of definitions.

```markdown
---
{"source":"example.invalid/team/app","module":"services/dispatch"}
---
# Dispatch
Use the module's local test profile. Check the instance tag on the status response.
```

`requirements/R8.md` records the authoritative source, applicable revision, related requirements and unresolved decisions.
For acceptance, give each independently testable rule a stable local ID. Under `## Rules` write one line per rule.
Keep conditions, independent expectations and source anchors together. Retain IDs for unchanged obligations.

```markdown
## Rules
- [retry] A second release leaves a successor's reservation intact (§4).
- [count] A repeated release cannot increase availability (§4).
```

`scenarios/S3.md` owns the links. List the requirements and qualify each tested rule as `requirementID.ruleID`.
Use `requirements: []` for a standalone test. Share one scenario across all applicable requirements.

```markdown
---
{"projects":["dispatch","catalog"],"requirements":["R8","R9"],"rules":["R8.retry","R8.count","R9.handoff"]}
---
# Redeliver an old release after reassignment
```

Complete the body with the facts a new caller cannot infer:

- Identify the distinguishing failure, applicable rules and independent expected relation.
- Give repeatable setup, discriminating values, roles and exact entry points. Include usable commands or locators with placeholders.
- Map returned identifiers to later inputs. Specify mandatory order, forbidden effects, waits and checks at decisive transitions.
- Explain how to reconcile uncertain writes, clean owned data and verify absence.

Save recipes here. Keep generated IDs, live endpoints and observations in the run.

## Reuse verified methods

Search by operation and observer across requirements. Prefer existing project utilities, shared methods,
then proven steps in historical runs. `find` and `start` inventory top-level shared files by digest in `methods`.

Verify the target, dependencies, authority, effects and recovery of the selected operation.
Pass current inputs and a live page or client. Keep assertions and resource lifetime with the caller.
Adapt only incompatible steps. Never replay a historical directory wholesale.

Keep reusable steps in scenarios or link a stable project utility. Share fragile or repeated operations in `shared/`
when permitted. Include inputs, keys, effects, cleanup and proof. Exclude credentials.
In run.md distinguish discovery, adaptation and actual calls by source, revision and fresh evidence.

## Check coverage

Compare the source criteria with the rule inventory first. A missing rule cannot appear in a link report.
Run `node ASSETS coverage` for the workspace, optionally with `--requirement R8`.
For a past run add `--from RUN_ID` to inspect only its frozen definitions and scenario results.

- `unlinked` lists rules without scenarios in the inspected scope. `unmapped` lists scenarios without rule links for that requirement.
- A null inventory means unknown coverage. Preserve legacy runs and map current assets when revisiting that requirement.
- Inspect the actual checks behind every link. Report rule gaps, partial branches, exclusions and reasons separately from scenario verdicts.
  A link proves association only. Avoid percentages when the denominator is uncertain.

## Record the run

For acceptance or multi-path replay, use [reviewed branch planning](branches.md) with `start --review`.
For an exact unchanged selection or simple reusable scenarios, freeze the selected definitions.

```text
node ASSETS start --requirement R8 --env test
node ASSETS start --scenario S3 --scenario S4 --env test
node ASSETS start --from RUN_ID --status FAIL --env local
```

`start` only creates a new run directory. It never executes tests.
Use `--requirement` with `--env` for all linked scenarios. Add explicit `--scenario` IDs for a reviewed subset.

Under `runs/ID/`, `plan.json` records scope, environment and any initiating project, requirement, prior run and reviewed mode.
`definitions/` holds copies of the selected Markdown and linked assets. Verify that they match the reviewed inputs.

Pin other decisive inputs, including scripts, dirty changes and external rules, by recoverable revision or sanitized snapshot.

In `run.md`, identify the baseline, versions and assumptions. Record shared prerequisites once with the probe, result and affected cases.

For multi-path work record wall time, preparation, browser launches and logins, operation and wait intervals, retries and shared resource occupancy.
Note approval delays separately. Use timestamps or measured durations. Mark unknowns and avoid adding overlapping intervals.
Keep role aliases, safe entity references, unfinished steps and handoffs current. Use `evidence/` for larger sanitized observations.

Include planned cases that cannot run. For each selected scenario, write `results/ID.md` once with the verdict alone on line one.
For mixed outcomes, name the rules and variants actually observed, the evidence layer and the gaps that prevent a pass.
Follow with distinguishing inputs, expected and observed effects, missing conditions, attempted remedies and cleanup counts.
Preserve previous results. A one-off check without reuse or recovery needs can stay inline.

## Verify discovery

From the primary checkout run `node ASSETS last` with only the next session's defaults. Check the expected run,
requirement and environment, then resolve the scope with `find`. Account for concurrent runs.
Check that recipes and evidence resolve without the scratch directory. Restore missing links or report the exact gap.
A lookup with a private path cannot prove discovery.

## Track recovery

Before a persistent effect, inspect relevant prior attempts. `node ASSETS pending` lists runs with unclosed `effects.md` across the workspace.
Also check legacy run notes and outstanding work at the target. An empty list cannot establish safe replay.

For effects that could outlive the session, start `effects.md` inside the run with `OPEN` alone on line one.
Before dispatch, add the attempt key, scenario, actor alias, target, subject, baseline, permitted reach and recovery plan.
Append acceptance, actual IDs, terminal observations and restoration or retention evidence as they become known.
Keep uncertain attempts open with the next observation and responsible owner, even after a passing test.

After accounting for every attempt and meeting recovery obligations, set line one of the original record to `CLOSED`.
Preserve its history. Rerun `pending` and reconcile discrepancies before reporting cleanup.
