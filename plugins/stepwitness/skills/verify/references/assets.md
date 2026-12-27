# Portable assets

## Locate the workspace

Use the primary checkout's `.stepwitness/` unless the user or team designates a store or sets `STEPWITNESS_ASSETS`.
For independent design consult only project bindings, requirement identity and pending effects from history.
Use scratch only for disposable work.
If storage is unavailable, test safely and report the handoff gap.

Match the caller's Git origin and most specific module. Remove credentials, transport, trailing slash and `.git`.
Keep host, owner, repository path and nonstandard port. A branch or checkout path locates a version.

For another identity scheme, confirm the mapping from project evidence or the user.
If ambiguous, resolve the identity before touching business data. A similar name only suggests a candidate.

## Discover before deriving

The optional [local helper](../scripts/assets.mjs) uses Node's standard library.
Run it from the caller's directory with the absolute script path. Examples use `ASSETS` for that path.
`--repo DIR` selects the primary checkout or a subdirectory. Reserve `--root DIR` for an explicitly designated store.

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

Reuse the matching workspace. Match a requirement by its qualified reference or unique source and scope.
Keep its ID across edits and independent runs. Dates and test revisions belong to runs.
Create an ID for a new requirement only. Resolve competing matches before linking. Titles alone can collide.
Replay never initializes a store. For new tests `node ASSETS init` creates a missing local store with `*` in its `.gitignore`.
Verify Git ignores local assets. Sanitize evidence. Bind the primary root module in `projects/`, e.g. under `.stepwitness/main/`.
Without Node use file tools for the same lookup, checks and snapshots. Use unique run IDs and JSON plans.

## Four durable assets

The filename stem is the stable ID within each kind and workspace. Use ASCII letters, digits, hyphens and underscores, starting with a letter or digit.
Keep business names in Markdown titles.
Project and scenario files start with one JSON line between `---` delimiters. See the [metadata schema](../asset-schema.json).

In `projects/dispatch.md` link project guidance or record how to verify application, entry, environment and data source.
Describe how to acquire roles, prepare data and restore it. Keep live values out of definitions.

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

Describe the distinguishing failure, roles, setup and entry. Link usable commands or locators with placeholders.
Map returned keys to later inputs in order. Specify independent expectations, forbidden effects, waits, reconciliation
and verified cleanup. Keep generated IDs and observations in the run.

## Reuse verified methods

Search by operation and observer in project tools, `shared/` and verified runs, in that order.
`find` and `start` list top-level shared file digests in `methods`. Check dependencies, effects and authority.
Keep simple steps inline. Link costly sequences from scenarios to a stable tool or `shared/`.
Include setup, browser actions, handoffs, checks and recovery. Pin the version used and note adaptations in the run.
Pass current clients, data and file paths. Describe how to obtain them through authorized providers.
Exclude fixed cache paths, captured credentials and old runtime IDs. Derive expectations from rules and fresh baselines,
including every valid concurrent outcome. Reuse checks only when they evaluate new observations.

## Check coverage

Check the source inventory first. Missing rules are invisible to link checks.
Run `node ASSETS coverage`, optionally with `--requirement R8`. Add `--from RUN_ID` for frozen definitions and results.
`unlinked` means rules without scenarios. `unmapped` means scenarios without rule links for that requirement.
A null inventory means unknown coverage. Inspect actual evidence behind links and preserve legacy results.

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

Check the scope, environment, project and lineage in `runs/ID/plan.json` and snapshots in `definitions/`.
Pin decisive scripts, dirty changes and external rules by recoverable revision or sanitized snapshot.
Record the source sections and behavior that govern the checks so later callers can isolate changes.

In `run.md` give the baseline, versions, assumptions and shared probes once. Keep safe references, handoffs and gaps current.
Use `evidence/` for sanitized observations. Time preparation, execution and close separately. Note approvals, waits,
launches, retries and scarce resource use. Use timestamps or measured intervals. Mark unknowns and avoid double counting.

After [audit](branches.md#audit), write each `results/ID.md` once with the verdict alone on line one.
Link distinguishing inputs, expected and actual effects, attempts, gaps and cleanup counts. Preserve previous results.
A one-off check without reuse or recovery needs can stay inline.

## Verify discovery

Use `last` and `find` with the next session's defaults. Match run, requirement and environment, allowing for concurrency.
Could a clean checkout with the store and authorized tools repeat the steps without prior scratch files or login caches?
Trace the actual inputs, including browser state. Repair hidden dependencies or report the gap.

## Track recovery

Before a persistent effect, inspect relevant prior attempts. `node ASSETS pending` lists runs with unclosed `effects.md` across the workspace.
Also check legacy run notes and outstanding work at the target. An empty list cannot establish safe replay.

For effects that could outlive the session, start `effects.md` inside the run with `OPEN` alone on line one.
Before dispatch, add the attempt key, scenario, actor alias, target, subject, baseline, permitted reach and recovery plan.
Append acceptance, actual IDs, terminal observations and restoration or retention evidence as they become known.
Keep uncertain attempts open with the next observation and responsible owner, even after a passing test.

After accounting for every attempt and meeting recovery obligations, set line one of the original record to `CLOSED`.
Preserve its history. Rerun `pending` and reconcile discrepancies before reporting cleanup.
