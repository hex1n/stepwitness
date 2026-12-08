# Harness stage

Write the project's verification harness: the files that let an agent reading the
repository cold launch the system, judge whether a running instance is usable, drive
it the way its users do, capture evidence, and clean up. The harness is project fact,
kept on this machine in `.stepwitness/harness/` (see the
[local workspace](../SKILL.md#local-workspace)), and it is finished only after its
own instructions have run once end to end.

Use the repository's language for prose; keep commands, paths, selectors, and status
tokens verbatim. Secrets never enter the harness: name the configuration file or
environment variable that carries them.

## 1. Interview the repository

Establish the local start, profile, reachable dependencies and test target from
the repository and the request. Apply the [permission model](../SKILL.md#permission-model)
to the actions the recipe will exercise. Ask for an environment or identity fact when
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

A build the repository itself breaks is a product defect: record it with what
would lift it and ask before fixing it, since product fixes need their own
authorization. A recipe for a build that does not compile documents nothing, so
the proof run waits for that fix. A build that only the writing
environment cannot run (an unreachable artifact repository, a missing service) is a
blocker, not a reason to stop: record it with what would lift it, and continue. A
stand-in that lets the build or the start proceed (a stub artifact generated outside
the repository, a local service answering for an external one) and each effect
switched off for the run go into the target's row as behaviour it removes, so a run
on it never passes for a run on the real thing.

Read an existing `.stepwitness/harness/` and any harness the project commits (such
as `docs/verify/`) before writing. Replace each local entry the code or a newer run
has superseded with the current one and keep the entries that still hold: the
harness states how the system is verified now, while the proof runs keep its
history. A committed harness is read-only here: record its drift and the local
replacement, and change it only on the user's ask.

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
`.stepwitness/harness/`. Putting it in the project's own tooling changes a tracked
file and needs the user's authority. A command whose script exists only in a run
directory is a blocker, recorded with where the script needs to live.

Status belongs to claims, not to sections. Every statement that something works,
fails, or is required carries its own status: `verified YYYY-MM-DD` with the record
of the run that observed it on that date, or `derived from source` with the file
and line it rests on and, where one exists, the blocker that kept it from running.
A run in this task verifies with today's date; an entry kept from the earlier
harness keeps its date and record link while the recipe it describes is unchanged.
A section heading may
summarize the claims under it, but it never vouches for a sentence the run did not
exercise, and prose outside any section still needs a status: a reader trusts the
nearest label, so an unlabelled or broadly labelled sentence reads as checked.
Requirements and failures read from configuration (a JVM flag, a version pin, a
default value) are the claims most easily written as fact; they stay derived until a
run shows them.

| Section | Content |
|---|---|
| Launch | Project commands to assemble the required target, launch an existing build, start with empty data and tear down. Give the readiness signal that establishes it can serve. While waiting, follow the configured application logs from this launch. Skip earlier entries and recoverable component errors. Report a confirmed startup failure promptly even if the process stays alive. Identify each reached dependency as an owned service/container, a declared double, an authorized shared service or a blocker. Name the parts loaded by a slice. Share one start across scenarios with isolated data unless they need different assemblies. |
| Doctor | Read-only checks for target identity, profile, reachability and dependency health. For local changes, show how the project connects the relevant build inputs and artifact to the running instance. |
| Drive | One recipe per surface, the same on every target that has it: how to reach it and send a request, action, or command, with the operation and its input as parameters and identifiers from the repository (routes, selectors, test IDs, CLI flags), written so a scenario can load it as a library as well as call it from the command line. A page driver runs a whole scenario in one browser session. Scenario files call this recipe and the state read under Evidence, so one file runs on every target. Doubles only where the target's row lists them. |
| Evidence | What to capture for a claim on this surface and the command that produces each item: responses, state reads, logs, screenshots. A page's network capture records every request the session makes, not an allowlist; before a claim rests on a kind of call being absent, show that the capture records a known request of that kind. The state read takes its query as a parameter and is the same call on every target; a target's row names the state a run cannot read there. Evidence lands in the task's evidence directory, not in the repository. |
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

Executable checks that runs keep for stable business expectations live in
`.stepwitness/scenarios/{feature}/`; a check the project already keeps is called
where it is. `features/` describes how a feature is reached and judged;
`scenarios/` holds the files that replay it. Each check calls the Drive recipe and
the Evidence state read, takes its target and sample as arguments, and names the
scenario IDs it asserts. If the project's test commands would still collect it,
rename it under [RUN.md's authority rule](../run/RUN.md#execution-stage). The feature file lists its checks and their invocation.
Harness mode writes no checks of its own; runs add them.

## 4. Prove the harness

From a fresh shell, launch or connect, run Doctor and drive one feature for initial
setup. For maintenance, exercise each requested feature with data that distinguishes
its promised outcome. Record each observed result or gap. Clean up and confirm the
evidence survives. Prove the cheapest sufficient target and measure its cost.
When investigating delays, separate build, startup to readiness and business execution.
Unexercised targets stay `derived from source`.
On a shared target, drive a read-only
feature unless the user authorizes writes; authorized writes follow
[business data and ownership](../run/STATEFUL-EXECUTION.md#business-data-and-ownership).
Replay corrected instructions. Save the commands and output in
`.stepwitness/runs/{feature}/{yyyymmdd-hhmm}/`; the harness points to them.

A rejection path that ran is `verified` for that path and leaves the end state
`derived from source`. A feature left undriven names
the attempt that failed and where; a reason read from source alone is a guess, and
the first attempt often fails somewhere else. Anything run only against a
stand-in, or never run under either status rule above, stays `derived from source`. A harness whose Launch
could not run says so in its first line, with the blocker.

## 5. Deliver

Deliver the harness files, the proof run's result, which claims are `verified` and
which `derived from source`, and each blocker with what would lift it.
Name the conditions that call for harness mode again: a changed surface, startup,
or dependency.
