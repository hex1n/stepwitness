# Writes and recovery

Read this before a possible write, including setup, a harness proof, a retry,
a cleanup or a query whose effects are unknown. For file shapes and commands
use “Write boundary” in RESULTS-FORMAT.md.

## Resume before sending

Start with `run.json`, `effects.json`, `scope/`, `ledger.jsonl` and any
`prior.obligations`. Check which records already exist, who owns them and what
is still in flight. Resume an interrupted run in its own directory. Never
edit a delivered run, a scope version or the ledger by hand.

| Last observation | Next action |
|---|---|
| Proven never sent | Record `not-sent`. Recheck authority and the current scope before a new attempt. |
| Business answer | Record `answered`, including `rejected` for a business rejection. Verify the stored or asynchronous effect separately. |
| Attempt with no result, timeout, missing or conflicting business answer | Treat as `unknown`. The attempt still counts. Stop replay and read the actual state through the harness. |
| Read found zero but the call could still complete | Record the count and evidence without a resolution. Continue independent work and report the pending call. |
| Effect confirmed | For a creation, register each distinct ID under the call first. Record `resolution=applied`. Do not send the write again. Finish verification and cleanup. |
| Receiver confirms the effect never happened and cannot arrive later | Record `resolution=absent-final` with zero found and the terminal evidence. Recheck the scope, remaining attempts and need. |

Use `results ledger` for each missing fact. Supply the call ID, count and
evidence for a read-back. The executor verifies what the evidence proves.
A new run, an expired lock or a negative query alone grants no retry. Keep a
successful write when its script and expectation are unchanged. Reuse its data
while debugging. Only a repeat that the user asked for sends it again. Carry unsettled calls and outstanding cleanup across runs.

## Four properties

For each operation trace the target, entry and every landing through the data
layer. Include indirect effects such as jobs and shared stores. Give each
property a basis in code, configuration or a runtime response.

| Property | Holds when |
|---|---|
| Own | It creates, or changes and deletes only what this run created and registered. Other people's data stays unchanged, and so does what they see: making a record visible beyond where any new record appears, or changing the order or state of what others see, fails Own. |
| Contained | Every place it lands belongs to the test environment, shown by code, configuration or a response, and is not an object the project declares protected. |
| Needed | Its quantity comes from a declared need: how many, and why. |
| Recoverable | It is deleted after use and the deletion is read back. What cannot be deleted no longer takes effect and is listed item by item. |

Never touch protected objects, even with a cleanup recipe. Prepare `effects.json`
with the traces of all calls, including reads. Treat an unfinished trace as
`unknown`, which counts as a write. For each write give its landings, need,
limits and cleanup. Run `node scripts/results/cli.mjs effects --run RUN_DIR`.
Use the generated table and draft. Keep each ID, landing and quantity. State
which numbers are caps and which are estimates. Every send, including a retry,
counts against `maxAttempts`.

| Basis | When to use it |
|---|---|
| `local` | Neither the target nor any landing is shared. |
| `rule` | The project declares this rule and all four properties hold. Cite its file and exact sentence. Proceed without asking. |
| `repeat` | Made by `results rerun` alone. A delivered run of the feature fixed a scope for the operation on something shared, the operation is still what that scope covered, and `run.json` states `"restricted": false` for the target. Proceed without asking. RERUN.md, "Writes", gives the conditions. |
| `approval` | On a shared target, ask once for all other writes, including any uncertain property. Without a project declaration include every in-scope read and write in that request. Pure reads need no write grant. |

Ask in the user's language. Continue work independent of the answer. Save the
request and reply in the run directory. Approval covers only the stated
environments, landings and numbers, and each repeat sends within them again: say in
the request how many records a repeat creates before its cleanup. For each approved operation follow the
Formal plan row of SKILL.md before executing it. Prepare the guards before the
independent check. Recheck the plan if its guards or validation functions change.

## The write boundary

1. For every page write, including creates, supply a guard for that operation.
   Check the actual objects and quantity. For any change or deletion of existing
   shared records, supply a project guard in `harness/guards.mjs`. A guard can
   inspect only input. When ownership needs a read, the script reads the record
   before sending. Permit only registered records of this run or the exact IDs
   of its approved scope. A missing required guard leaves the operation
   `blocked`. Name the missing control.
2. Run `results scope` with the basis and applicable guards and plan receipt.
   It fixes the target, shared flags, landings, limits and record rule. A change
   requires a new version on a valid basis. Prior attempts still count.
3. Use the interface runner with `--boundary RUN_DIR --allow-writes` and the
   applicable guards, or a scripted page session
   with `--allow-writes --guards FILE --scenario ID`. Other drivers run
   `results admit` before each call. Only exit 0 of actual admission permits
   a send. A dry run grants nothing. An untraced or unscoped write stays
   `blocked`. The attempt belongs on the ledger before dispatch.
4. If a new effect appears, stop affected calls. Use
   `results ledger --run RUN_DIR discovery` to record it, update `effects.json`, reassess all four properties
   and ask for any extra approval in one request. Repeat the plan and scope
   steps as applicable. Report the earlier uncovered calls, stop, updated
   table, approval and recovery. Later approval has no retroactive effect.

## Data this run writes

- Give each new record a run marker. Hold the time of the run in it in full, from the
  run ID: `job-20261201-0900-a` or `job202612010900a` in the run
  `orders/20261201-0900`. The close knows this time for the run's own, so a query by the
  marker is the same question in a repeat. A shortened time such as `12010900`, or a
  digit right beside it, makes each repeat ask for a reason. Create exactly the declared quantity. A call
  that the case expects to be rejected can go out after it, within
  `limits.expectedRejections`. If the system accepts one, remove that record too and
  report that the limit was passed.
- Register each ID before another write uses it. With `createdId` in `effects.json`
  the runner registers it from the answer. An accepted creation with no registered
  record is a gap. After each write read back the footprint by marker and report it.
- Preserve a sanitized failure scene before cleanup. Delete this run's records
  after use on local and shared targets. Read the deletion back by ID. Include
  any retention of shared failure data in the authorization request.
- Record each creation, cleanup and subsequent read-back on the ledger.
  Finish with a query by marker after the last cleanup. Report residual data,
  what no longer takes effect, retained objects, pending calls and their owners.
