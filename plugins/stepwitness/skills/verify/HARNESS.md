# Harness

The harness is the set of files that lets an agent with no history verify this
project. With it, the agent can do five things:

- launch the system
- judge whether a running instance is usable
- drive the system as its users do
- capture evidence
- clean up

The harness lives on this machine in `.stepwitness/harness/`.

Keep commands, paths, selectors and status tokens verbatim. Keep secrets out of
the harness. Name the configuration file or the environment variable that carries
each secret.

This file covers two jobs:

| Job | When | Read |
|---|---|---|
| The full harness | The user asks for `harness` mode. | "Entries" and sections 1 to 3 |
| One recipe | A run first uses an environment or an entry that the harness lacks. | "Entries", "Status on each claim" and "A new entry during a run" |

The full harness is finished only after its own instructions ran once from start
to end.

## Entries

An entry is one way to reach the system, such as HTTP, RPC or a page. HTTP and
RPC on the same environment are two entries.

Write a recipe once per entry. Prove it per environment and per step:

- A status proves the recipe only on the environment of its record. When one
  recipe serves two environments, give one status line per environment.
- A local service on a shared store and a local service on its own store are two
  environments. They touch different things.
- A status proves only its own step. A proven call does not prove the cleanup.

An entry is given when the project's files, its harness or the user name it. An
entry that you found by probing the host follows the Authorization rules of
SKILL.md.

## 1. Establish the facts

Find these facts from the repository and the request. Cite the source of each:

- The actor's entries in scope: web page, HTTP/RPC, CLI, desktop, mobile or
  worker. Include the user-facing client upstream of an API.
- The environments that verification can run on. List the cheapest first:
  1. the project's test suites
  2. a local slice of the changed parts
  3. a local run of the whole system
  4. a shared environment
- How the system starts: the build and run commands, the configuration profile
  and the ports. Include each dependency that a local run reaches.
- How an agent drives it: first the project's own test clients, scripts, fixtures
  and seed tools, then generic recipes.

Before you write, read the existing `.stepwitness/harness/`. Also read any harness
that the project commits, such as `docs/verify/`. If the code or a newer run has
superseded a local recipe, replace that recipe. Do not change a committed harness.
Record its drift and the local replacement.

## 2. Write `.stepwitness/harness/HARNESS.md`

Start with an environments table. Give one row per environment, cheapest first,
with these columns:

- the entry address
- how a caller authenticates, and the identity that the login maps to
- what runs as in production, and what is replaced or left out
- what it touches that the run does not own
- its cost: one start, and each further scenario on that start

Then write five sections in this order. Each recipe gives the command or the
predicate, the output that shows it worked, and its status.

| Section | Content |
|---|---|
| Launch | Commands to assemble the target, launch an existing build, start with empty data, and stop. The readiness signal. While you wait, follow the application log of this launch. Report a confirmed startup failure at once, even if the process stays alive. Classify each reached dependency as an owned service, a declared stand-in, an authorized shared service, or a blocker. |
| Doctor | Read-only checks of target identity, profile, reachability and dependency health. For a local change, how the build inputs reach the running instance. |
| Drive | One recipe per entry. The recipe is the same on every environment that has the entry. The operation and its input are parameters. Scenario checks call it as a library or from the command line. |
| Evidence | What to capture for a claim on this entry, and the command for each item: responses, state reads, logs, screenshots. The state read takes its query as a parameter. Evidence lands in the run directory, not in the repository. |
| Cleanup | What a run leaves behind, and the command that removes only what the run created. Evidence survives cleanup. |

For a page, the Drive recipe is a client in `.stepwitness/harness/clients.json`
and the commands of CLIENT.md. State for each entry what a stand-in replaces on
its way, as `simulated` of its client or its adapter. A login that the caller
makes up is a stand-in. One run called a service with a made-up login and stated
that everything was real. Ten of its passes then counted for the real path.

Keep a script that a harness command runs under `.stepwitness/harness/`. A command
whose script exists only in a run directory is a blocker. A run directory gets
deleted.

A recipe can run a tool of this skill, such as `scripts/interface-check/cli.mjs`.
Write the tool's path from the skill directory. Say once in the harness that the
skill directory is the one that holds the loaded `SKILL.md`. The path of a plugin
cache changes with each version. If a command exits with a code other than 0 when
it worked, give the code and its meaning. One reader of a harness searched the
whole machine for the skill. The same reader took exit code 1 of an `unverified`
case for a failure.

### Status on each claim

Every statement that something works, fails or is required carries its own
status:

- `verified YYYY-MM-DD`, with the record of the run that observed it on that
  date. Put the status and the path of the record on one line. The record is a
  file in a run directory. A directory is not a record.
  - For a call, cite its results file or an evidence file beside it.
  - Launch and Cleanup are steps with no runner call. For such a step, cite the
    file that holds its command and output.
- `derived from source`, with the file and line it rests on. If a blocker kept it
  from running, name the blocker.

A status proves only the entry, the environment and the step of its own line.

- A section heading does not vouch for a sentence that the run did not exercise.
- One status in a table does not prove the other entries of the table.
- A claim that ran only against a stand-in stays `derived from source`.
- If Launch could not run, say so in the first line of the harness, with the
  blocker.

One recorded start wasted 75 seconds after the log already said the start had
failed. A recipe is reusable only after a business check passed on it.

## 3. Prove the harness

Prove the cheapest sufficient environment, and measure its cost. From a fresh
shell, follow the harness as written:

1. Launch or connect.
2. Run Doctor, and check the identity.
3. Drive one feature with a real business call.
4. Capture the evidence.
5. Clean up.
6. Confirm that the evidence is still readable after the cleanup.

On a shared environment, trace the call first. Judge each write of the proof by
the four properties, like any other write. A recipe for an environment that the
proof did not use stays `derived from source`.

The proof is a run like any other:

1. Write `run.json` first, with the mode `harness`. If the request names no
   feature, use `harness` as the feature.
2. Save the commands and the output in
   `.stepwitness/runs/{feature}/{yyyymmdd-hhmm}/`. The harness cites them.
3. Close the run as DELIVER.md says.

Deliver these items:

- the harness files
- the result of the proof run
- which claims are `verified` and which are `derived from source`
- each blocker, with what would lift it

## A new entry during a run

When a run first uses an environment or an entry that the harness lacks, add the
recipes for it. Add only the recipes that this run proved. These can be connection
or launch, identity, drive and state read. Write them in
`.stepwitness/harness/HARNESS.md`.

- The calls and the read-backs of this run are the proof. Do not repeat a write
  only to update the harness.
- On the line of each proven recipe, write `verified YYYY-MM-DD` and cite this
  run's results file for that entry. A recipe that the run used and did not prove
  stays `derived from source`.
- Keep secrets and per-run values out of the recipe.
- If the harness has an adapter for the entry and you write another, give the
  reason in the recipe.
- When a local recipe contradicts what the run observed, replace it with the
  observed recipe and its status. Name the change in the report.
- A dispatched executor is a session that another session sent with a handoff
  brief. It does not edit the harness. It returns the drift, and its
  close reports the entry as a gap. The session that dispatched it merges the
  drift before delivery. A later `results close --check` then finds the line.

`results close` checks this. It reads which adapter answered on which target in
the run. For each such pair, it looks for a line of `HARNESS.md` with two
properties:

- The line holds `verified YYYY-MM-DD`.
- The line cites a results or evidence file in which that adapter answered on
  that target.

A pair without such a line is a gap. The gap names the pair and the record of this
run that can support the line. The close does not judge what the recipe says.
