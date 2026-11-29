# Harness stage

Write the project's verification harness: the files that let an agent reading the
repository cold launch the system, judge whether a running instance is usable, drive
it the way its users do, capture evidence, and clean up. The harness is project fact,
a long-lived artifact in `.stepwitness/harness/` (see the
[artifact model](../SKILL.md#artifact-model)), and it is finished only after its
own instructions have run once end to end. Every launch, install, download and
network step in it passes the [permission model](../SKILL.md#permission-model) first.

Write in an existing harness's language, else the repository's. Secrets never enter the harness: name the configuration file or
environment variable that carries them.

## 1. Interview the repository

Establish the local start, profile, reachable dependencies and test target from
the repository and the request. Ask for an environment or identity fact when
its absence prevents the requested proof. Cite the source of each recipe:

- the actor's in-scope entries: web UI, HTTP/RPC, CLI, desktop, mobile or worker.
  Include the upstream user-facing client when the project itself exposes an API.
  Write recipes for the entries needed by this outcome; list other known targets;
- the targets verification can run against, cheapest first: the project's own
  test suites, a local slice holding only the parts under change, a local run of
  the whole system, a shared deployed environment;
- how the system starts: build and run commands, the configuration profile a local
  run needs, ports, and every dependency the local run reaches (databases, caches,
  registries, brokers, third-party services, private artifact repositories);
- how an agent can drive it: the project's own harness first (test clients, scripts,
  fixtures, seed and migration tools), then generic recipes (HTTP client, browser
  automation, PTY, direct invocation);
- what evidence the surface yields: responses, stored state, logs, files,
  screenshots, exit codes;
- whether several instances can run side by side: ports, data directories,
  namespaces.

A build the repository itself breaks is a product defect: record what would lift
it and ask before fixing it; the proof run waits for that fix. A build only this
environment cannot run (an unreachable artifact repository, a missing service, a
toolchain not yet granted) is a blocker to record with what would lift it, and
work continues. A stand-in that lets the build or start proceed (a generated stub
artifact, a local service answering for an external one) and each effect switched
off go into the target's row as behaviour it removes, so a run on it never passes
for a run on the real thing. Stand-ins and fetched dependencies go to a
repository the run owns, never a shared one such as `~/.m2`, unless granted.

Read an existing `.stepwitness/harness/` and any harness the project commits (such
as `docs/verify/`) before writing. Replace each local entry the code or a newer run
has superseded with the current one and keep the entries that still hold: the
harness states how the system is verified now, while the proof runs keep its
history. A committed harness is read-only here: record its drift and the local
replacement, and change it only on the user's ask. An entry, committed or local,
whose script or evidence lies outside the repository and the workspace is drift
and is labelled as the [verdict model](../SKILL.md#verdict-model) says.

## 2. Write `.stepwitness/harness/HARNESS.md`

A targets table, then five sections in this order, each giving a command or
predicate an agent can execute as written. The table has one row per target,
cheapest first: its entry address, how a caller authenticates, the identity and
tenant that login maps to, what runs as in production, what is replaced or left
out, what it touches that the run does not own, and what it costs (one start, and
each further scenario on that start). Plans cite these rows; a claim is checked
on the cheapest target where everything deciding its outcome is real. A target
serves every module when its parts come from the application's own configuration,
with the module to load as a parameter; one that lists parts by hand serves the
change it was cut for, and its row says so.

The reader is an agent looking up what to run next. Write each entry as the
command or predicate, the output that shows it worked, then its status, and place
it in the section whose question it answers. A section holds one current recipe
per target: Launch covers the targets an agent starts; Doctor, Drive, Evidence,
and Cleanup cover every target. What one run observed (process IDs, run
directories, timestamps, trace IDs, the diagnosis that led to the recipe) stays in
that run's record, linked from the entry's status.

A script a harness command runs is part of the harness: keep it under
`.stepwitness/harness/`, or in the project's tooling with a local-write grant. A
script found anywhere else (a run directory, `/opt`) is copied there with its
original path and hash and proved again; an unreadable one is a blocker.

Status belongs to claims, not to sections. Every statement that something works,
fails, or is required carries its own status: `verified YYYY-MM-DD` with the record
of the run that observed it on that date, or `derived from source` with the file
and line it rests on and, where one exists, the blocker that kept it from running.
A run in this task verifies with today's date; a kept entry keeps its date and
record while the recipe is unchanged and the [record still opens](../SKILL.md#verdict-model).
A heading never vouches for a sentence the run did not exercise, and prose outside
any section needs a status too: a reader trusts the nearest label. Requirements
read from configuration (a JVM flag, a version pin, a default) stay derived until a
run shows them.

| Section | Content |
|---|---|
| Launch | Project commands to assemble the required target, launch an existing build, start with empty data and tear down. Give the readiness signal that establishes it can serve. While waiting, follow the configured application logs from this launch. Skip earlier entries and recoverable component errors. Report a confirmed startup failure promptly even if the process stays alive. Identify each reached dependency as an owned service/container, a declared double, an authorized shared service or a blocker. Name the parts loaded by a slice. Share one start across scenarios with isolated data unless they need different assemblies. |
| Doctor | Read-only checks for target identity, profile, reachability and dependency health. For local changes, show how the project connects the relevant build inputs and artifact to the running instance. |
| Drive | One recipe per surface, the same on every target that has it: how to reach it and send a request, action, or command, with the operation and its input as parameters and identifiers from the repository (routes, selectors, test IDs, CLI flags), written so a scenario can load it as a library as well as call it from the command line. Scenario files call this recipe and the state read under Evidence, so one file runs on every target. Doubles only where the target's row lists them. |
| Evidence | What to capture for a claim on this surface and the command that produces each item: responses, state reads, logs, screenshots. The state read takes its query as a parameter and is the same call on every target; a target's row names the state a run cannot read there. Evidence lands in the task's evidence directory, not in the repository. |
| Cleanup | What a run leaves behind and the command that removes only what the run created. Evidence survives cleanup. |

## 3. Write `.stepwitness/harness/features/`

`index.md` names each feature and its outcome. Seed it from the proof run, then add
features as they are driven. When maintaining an existing map, use its in-scope
entries as the checklist. Each feature file covers the following points.

- **Reach:** the entry and preconditions, including the data the feature needs;
- **Drive:** the exact actions or requests, in order;
- **End state:** the observable result that shows the feature worked, read from
  where the system stores or reports it, never from the request alone;
- **Gotchas:** timing, ordering, environment, and data traps that make a correct run
  look wrong or a wrong run look right.

Correct stale routes or controls after observing the replacement. Retain the approved
outcome when the product fails it and record the mismatch.

### Scenario checks in `.stepwitness/scenarios/`

Scenario checks are the templates the [artifact model](../SKILL.md#artifact-model)
defines; a check the project already keeps is called where it is. `features/`
describes how a feature is reached and judged; `scenarios/` holds the files that
replay it. Each check calls the Drive recipe and the Evidence state read, names
the scenario IDs it asserts and avoids collection as [RUN.md](../run/RUN.md#execution-stage)
says. The feature file lists its checks and invocation; runs add checks, harness
mode none.

## 4. Prove the harness

From a fresh shell, launch or connect, run Doctor and drive one feature for initial
setup. For maintenance, exercise each requested feature with data that distinguishes
its promised outcome. Record each observed result or gap. Clean up and confirm the
evidence survives. Prove the cheapest sufficient target and measure its cost.
When investigating delays, separate build, startup to readiness and business execution.
Unexercised targets stay `derived from source`.
On a shared target, drive a read-only feature unless writes are
[granted](../run/STATEFUL-EXECUTION.md#business-data-and-ownership).
Replay corrected instructions. Save the commands and output in a run directory
the [artifact model](../SKILL.md#artifact-model) names, a launch that failed
before any feature included; the harness points to them.

A rejection path that ran is `verified` for that path and leaves the end state
`derived from source`. A feature left undriven names
the attempt that failed and where; a reason read from source alone is a guess, and
the first attempt often fails somewhere else. Anything run only against a
stand-in, or never run under either status rule above, stays `derived from source`. A harness whose Launch
could not run says so in its first line, with the blocker.

## 5. Deliver

Deliver the harness files, the proof run's result, which claims are `verified` and
which `derived from source`, each blocker with what would lift it, and where the
harness is backed up, or that it exists only on this machine.
Name the conditions that call for harness mode again: a changed surface, startup,
or dependency.
