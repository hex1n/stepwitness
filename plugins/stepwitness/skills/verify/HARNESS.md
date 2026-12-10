# Harness

Write the project's verification harness: the files that let an agent with no
history launch the system, judge whether a running instance is usable, drive it as
its users do, capture evidence, and clean up. The harness lives on this machine in
`.stepwitness/harness/`. It is finished only after its own instructions have run
once from start to end.

Keep commands, paths, selectors and status tokens verbatim. Keep secrets out of the
harness: name the configuration file or environment variable that carries each one.

## 1. Establish the facts

Find these from the repository and the request, and cite the source of each:

- the actor's entries in scope: web page, HTTP/RPC, CLI, desktop, mobile or worker,
  including the user-facing client upstream of an API;
- the environments verification can run on, cheapest first: the project's test
  suites, a local slice of the changed parts, a local run of the whole system, a
  shared environment;
- how the system starts: build and run commands, the configuration profile, ports,
  and each dependency a local run reaches;
- how an agent drives it: the project's own test clients, scripts, fixtures and
  seed tools first, then generic recipes.

Read an existing `.stepwitness/harness/` and any harness the project commits (such
as `docs/verify/`) before writing. Replace a local recipe that the code or a newer
run has superseded. A committed harness stays as it is: record its drift and the
local replacement.

## 2. Write `.stepwitness/harness/HARNESS.md`

First an environments table, one row per environment, cheapest first, with these
columns:

- the entry address;
- how a caller authenticates, and the identity that login maps to;
- what runs as in production, and what is replaced or left out;
- what it touches that the run does not own;
- its cost: one start, and each further scenario on that start.

Then five sections in this order. Each entry gives the command or predicate, the
output that shows it worked, and its status.

| Section | Content |
|---|---|
| Launch | Commands to assemble the target, launch an existing build, start with empty data, and stop. The readiness signal. While waiting, follow this launch's application log, and report a confirmed startup failure at once, even if the process stays alive. Each reached dependency as an owned service, a declared stand-in, an authorized shared service, or a blocker. |
| Doctor | Read-only checks of target identity, profile, reachability and dependency health. For a local change, how the build inputs reach the running instance. |
| Drive | One recipe per surface, the same on every environment that has it, with the operation and its input as parameters. Scenario checks call it as a library or from the command line. |
| Evidence | What to capture for a claim on this surface, and the command for each item: responses, state reads, logs, screenshots. The state read takes its query as a parameter. Evidence lands in the run directory, not in the repository. |
| Cleanup | What a run leaves behind, and the command that removes only what the run created. Evidence survives cleanup. |

Keep a script that a harness command runs under `.stepwitness/harness/`. A command
whose script exists only in a run directory is a blocker: a run directory gets
deleted.

### Status on each claim

Every statement that something works, fails or is required carries its own status:

- `verified YYYY-MM-DD`, with the record of the run that observed it on that date;
- `derived from source`, with the file and line it rests on, and the blocker that
  kept it from running, where there is one.

A section heading never vouches for a sentence the run did not exercise. A claim
run only against a stand-in stays `derived from source`. A harness whose Launch
could not run says so in its first line, with the blocker. One recorded start
wasted 75 seconds after the log already said the start had failed; a recipe is
reusable only after a business check passed on it.

## 3. Prove the harness

From a fresh shell, launch or connect, run Doctor, drive one feature, and clean up.
Confirm the evidence survives cleanup. Prove the cheapest sufficient environment and
measure its cost. On a shared environment, judge each write of the proof by the four
properties, like any other write. Save the commands and output in
`.stepwitness/runs/{feature}/{yyyymmdd-hhmm}/`; the harness points to them.

Deliver the harness files, the proof run's result, which claims are `verified` and
which are `derived from source`, and each blocker with what would lift it.

## New environments and entries during a run

When a run first uses an environment or entry that the harness lacks, add the proven
connection or launch, identity, drive and state-read recipes to
`.stepwitness/harness/HARNESS.md`, and link this run's evidence. Keep secrets and
per-run values out of the recipe. When a local recipe contradicts what the run
observed, replace it with the observed recipe and its status, and name the change
in the report. A dispatched executor returns the drift instead, and the session that
dispatched it merges the drift before delivery.
