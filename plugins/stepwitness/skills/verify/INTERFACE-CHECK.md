# Interface check core

Checks a running system's interfaces through project-supplied adapters, judges each
scenario against an independent expectation, and writes results with evidence.
Node 20 or later (tested on Node 26), ESM, no packages. It holds no project facts: login, transport, field
mapping and routing between target and reference live in the adapters.

| File | Role |
|---|---|
| `scripts/interface-check/core.mjs` | Library: adapter calls, comparison, verdicts, runs; results counts and coverage come from the shared results module, `scripts/results/results.mjs`. |
| `scripts/interface-check/cli.mjs` | Thin entry points: `run` executes a case table; `recheck` judges a results file again from its evidence; `merge` forwards to the results merge. |
| `scripts/interface-check/recheck.mjs` | Library: the recheck. |

## Two ways to use it

- **Case table** (`scripts/interface-check/cli.mjs run`): each case is one call and one expectation.
- **Script**: write a scenario whose steps depend on each other (create, read back
  by the returned id, delete, read again) as a small ESM script. The script imports
  `scripts/interface-check/core.mjs`, calls adapters step by step and checks each
  step. Scripts and case tables write the same results format.

A read-only journey can use a list result to select the detail to check.
Supply the run ID, target, scenario metadata and an independently sourced
expected name. For writes, follow “Write boundary” below and WRITE.md first.

```js
import { loadAdapters, loadInventory, openRun } from '<skill directory>/scripts/interface-check/core.mjs';
const inventory = loadInventory('inventory.json');
const run = openRun({
  outDir, runId, target, adapters: loadAdapters('adapters.json'),
  inputs: [{ role: 'adapters', path: 'adapters.json' }, { role: 'inventory', path: 'inventory.json' }],
});
await run.scenario({ id, title, kind: 'read', covers: ['OP-1', 'OP-2'] }, async (s) => {
  const list = await s.call('app', 'item.list', { name: expectedName });
  s.check('list includes sample', list, { type: 'specified', from: 'document', basis: 'contract v3 §2',
    value: { outcome: 'ok', data: { first: { name: expectedName } } }, compare: { paths: ['first.name'] } });
  if (list.data?.first?.id == null) throw new Error('no sample ID for the detail check');
  const detail = await s.call('app', 'item.get', { id: list.data.first.id });
  const expectedDetail = { name: expectedName };
  s.check('detail shows the name', detail, { type: 'specified', from: 'document', basis: 'contract v3 §2',
    value: { outcome: 'ok', data: expectedDetail }, compare: { paths: ['name'] } });
});
process.exitCode = run.finish(inventory).exitCode;
```

## Library

`openRun(options)` returns `{ scenario, finish }`. Options: `outDir` (required),
`adapters` (from `loadAdapters`), `target` (label recorded in the run header),
`grep` (RegExp on scenario ID), `selection` (a label that defaults to the grep),
`allowWrites`, `updateBaseline`, `baselineDir` (required for `observed`),
`layer` (default `interface`), `log` (default `console.log`), `runId` and `inputs`
(see "Receipt and recheck"). "Write boundary" gives two more, `boundary` and
`targets`.

`run.scenario(meta, body)`: `meta` is `{ id, title, kind: 'read'|'write', covers: [itemId],
remarks?: [text] }`; `remarks` start the record's remarks. IDs are unique within a run.
An ID names its evidence file and baseline directory, and an `observed` check name
names its baseline file. The file name is at most the first 40 characters of the name
with characters outside `[A-Za-z0-9._-]` replaced by `_`, then `-` and the first 16 hex
digits of the SHA-256 of the whole original name, as in `read.one_2-<hash>`: at most 57
characters whatever the name. The prefix is only for reading; the hash keeps names
apart, so IDs such as `read.one/2`, `read.one_2`, `READ.one/2` and two 240-character
IDs that share their first 40 characters each keep their own files, on any file
system. The full name is kept inside each baseline and evidence file, and
`baselines/index.json` maps each baseline file back to its scenario ID and check name.
`fileName(name)` is exported. A repeated ID stops the run. Only a hash collision could
still give two names one file; that stops the run too (an ID) or blocks the scenario
(`plan`, a check name), naming both.
No path a run writes may exceed 259 characters (`PATH_MAX`, Windows' limit), on every
platform so that a table that runs here also runs there. The case table CLI checks
every path before the run; `run.scenario` refuses a scenario whose evidence path is
longer, before its body runs.
A scenario not matching `grep` is not run and returns `null`; its `covers` still count
as mapped. A `write` scenario without `allowWrites`
is `skipped` and its body never runs. `body(s)` receives:

- `s.call(adapter, operation, input, { ids, rejection })` → the observation `{ outcome, code, message, data, ... }`
  for `ok` or `error`. An unusable call (tooling or environment) ends the scenario as
  `blocked`; an unknown adapter name blocks it with category `plan`. The options are
  for the write boundary: `ids` names the records that the call touches, and
  `rejection: true` says that the system must reject it.
- `s.check(name, observation, expectation)` → records one check. To judge a value
  that the code built, pass `{ ...observation, data: value }`. `expectation` is
  `{ type: 'specified'|'derived', basis, value, compare }` or `{ type: 'observed', compare }`.
  For `observed`, the baseline is `<baselineDir>/<file name of id>/<file name of name>.json`.
- `s.read(observation, path)` → what an earlier call of this scenario returned at
  `path` of its data, such as `rows[0].left`; without a path, all of its data. It goes
  as it is into the `value` of a check or the input of a call. See "A value that the
  run reads itself".
- `s.compare(name, target, reference, { compare, expectedErrors })` → calls both
  `{ adapter, operation, input }` concurrently and records an equivalence check (source `derived`).
- `s.remark(text)` → a remark on the scenario record.

### A value that the run reads itself

A check can compare an answer with what the store, a log or another interface holds at
that time. That value can differ in each run. Put it in with `s.read`:

```js
const row = await s.call('store', 'stock.bySku', { sku });
const page = await s.call('app', 'stock.get', { sku });
s.check('stock as in the store', page, { type: 'derived', from: 'store-query', basis: 'stock.left of the item',
  value: { outcome: 'ok', data: { left: s.read(row, 'rows[0].left'), unit: 'piece' } } });
```

The runner takes the value from its own record of the call. The evidence keeps which
call it was and where the value stood. `results close` then compares this part of the
expectation with the last delivered run by its source, not by its value. The source is
the adapter, its `target` label, the operation, the input, the path, and the calls that
changed the system before it in the scenario. In a write scenario with no ledger, each
operation called before it counts as such. A change in one of these is a change of
the expectation. So is a change in a stated part, such as `unit` here, in a rule or in
the `basis`. Keep the value itself out of the `basis`.

- Give each source an adapter of its own, and read it through `s.call`. A value that the
  script gets in another way is a stated value.
- Use the value as it is. The result of a calculation is a stated value, taken from the
  answer's `data`. Where only the form differs, project it in the adapter of the source.
  Stated values that are compared with that adapter's answers take the new form too, such
  as `5` for `"5"`. Each of these checks then needs its entry in `expectationChanges`
  once, like the checks that turn to `s.read`.
- When the input of the read comes from an earlier answer, put that in with `s.read`
  too: `s.call('store', 'row.byId', { id: s.read(first, 'items[0].id') })`. An ID on the
  ledger and the ID of the run are recognised without it. So is a run marker that holds
  the time of the run in full, as `20261201-0900` or `202612010900`, with no other digit
  right beside it: `{ no: 'job202612010900a' }`. A shortened time is not.
- The type is `derived`. The answer that a check judges cannot be read for its own
  expectation. A path that the answer does not hold blocks the scenario.
- A value read in another answer of the entry under test shows that two answers agree.
  The close lists each such pass. When nothing else is expected, the pass counts as
  `target-code`, unless `from` is `invariant` and `basis` names what links the answers.
- Such a check does not judge the value in the source. Check that against a stated
  value: the row holds the amount that was sent.
- A case table needs none of this: `expect.type` `reference` names the call that gives
  the expectation.

A scenario's status is the first that applies:

- `failed` if any check failed. A later blocked step becomes a remark.
- `blocked` if a step or check was blocked or the body threw.
- `unverified` if no check ran or any check is unverified.
- `passed` otherwise.

`run.finish(inventory?)` writes `results.json`, prints counts and coverage, and returns
`{ results, exitCode }`. With a `runId`, the file carries a receipt.

## Adapter contract

An adapter is a command. The core starts it once per call, writes one JSON object to
its stdin and reads one JSON value from its stdout. Both streams are UTF-8.

Input: `{ "caseId": string, "operation": string, "input": any }`.

Output, exactly one of:

| `outcome` | Fields | Meaning |
|---|---|---|
| `ok` | `data`, `raw` | The system answered with success. `data` is projected to the comparison shape. |
| `error` | `code` (string or number), `raw`, optional `message` | The system answered with a business rejection. |
| `unavailable` | `reason`, optional `raw`, optional `sent` | The system could not be observed: connection failure, a non-business response, failed sign-in. Give `"sent": false` only when the client shows that the request never left, such as a connection that was never made. |

- `raw` is the response as received, before projection. Truncate a large one and set
  `"truncated": true` inside it. It exists because the projection lives in the
  adapter. A field the projection drops from target and reference alike is
  invisible to the comparison, and only `raw` shows it.
- Project the target and the reference to the same shape and the same names. A
  difference the adapter normalizes away is a declared, approved difference.
- Exit 0 after writing the output. A non-zero exit, a timeout, output that is not one
  JSON value, or output that breaks this table makes the call `blocked` with category
  `tooling`. `unavailable` makes it `blocked` with category `environment`.
- Never write secrets, credentials, session identifiers or tokens to stdout, `raw`
  included: the core stores stdout verbatim as evidence. Mask personal data the
  project's rules require masked.
- stdout carries only that one JSON value; any other output from the adapter or a
  process it starts goes to stderr.
- The request goes in and the output comes back through pipes. A sandbox can refuse
  a process with pipes. The runner then uses files in a temporary directory, and
  removes them after the call.
- stderr passes through to the terminal and is never stored. The core stores no
  environment variables; pass targets and credentials to adapters through the
  environment or files the adapter reads.
- Integers beyond 2^53 lose precision in JSON parsing; emit such IDs as strings.
- Send only the one call that the request names. Give each helper call, such as an
  enumeration, its own case or `s.call`. The evidence then holds it. One adapter
  made two enumeration calls inside itself, and no evidence showed them.

Adapter config file: `{ "<name>": { "command": [exe, ...args], "cwd"?: dir, "timeoutMs"?: 60000, "target"?: label, "simulated"?: [text] } }`.
`cwd` is relative to the config file and defaults to its directory. The command runs
without a shell. `target` names the adapter's environment when it is not the run's
`--target` (see "Write boundary"). `simulated` lists what a stand-in replaces on the
way of this entry, such as `["login service"]` when the adapter makes up the login.
An empty list states that nothing is replaced. Each record carries it under
`called`, and `results status` counts by it.

From code, an adapter may also be `{ fn: async (request) => output, simulated }`: the same
request and the same output contract, checked the same way, without a process. A
throw is a `tooling` failure. Tests use it to run hundreds of cases.

### A minimal adapter

The first adapter of a project wraps the command-line client the project already
has, and keeps the response as received. It needs no mapping per operation:

```js
#!/usr/bin/env node
// Reads one request from stdin, calls the project's client once, prints one output.
import { spawnSync } from 'node:child_process';

const RAW_MAX = 20000;
let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
const request = JSON.parse(stdin);

// 1. The project's client: how it calls one operation with one input.
const done = spawnSync('project-client', ['call', request.operation, '--json', JSON.stringify(request.input)], { encoding: 'utf8' });
const text = done.stdout ?? '';
const raw = text.length <= RAW_MAX ? text : { head: text.slice(0, RAW_MAX), truncated: true };
let reply = null;
try { reply = JSON.parse(text); } catch { /* not a business response */ }

// 2. Where this client's reply says success, and 3. where it carries the business code.
const output = !reply ? { outcome: 'unavailable', reason: `client exit ${done.status}: its output is not JSON`, raw }
  : reply.success ? { outcome: 'ok', data: reply.data, raw }
    : { outcome: 'error', code: String(reply.code), message: reply.message, raw };
process.stdout.write(JSON.stringify(output));
```

The three numbered places belong to the project. The rest stays. `data` is the
reply's body as it is. Add a projection only when a comparison needs one. If a
client prints request headers or a session, cut them before you set `raw`.

For the message callback of a WeChat account, use the adapter that is ready:
`scripts/interface-check/adapters/wechat-callback.mjs`. The "WeChat" section of
CLIENT.md says what to check.

Keep the adapter and its config file under `adapters/` in the project's harness
directory. Write its recipe into the harness by environment, entry and capability.
After a real call has gone through the adapter, mark the recipe verified, with the
date. One such adapter was about 60 lines around an existing RPC client. It served
every read operation of a service, and a call through it took 7.8 seconds.

## Case table

`{ "cases": [case, ...] }`. Each case:

| Field | Rule |
|---|---|
| `id`, `title` | Required; `id` is the scenario ID, unique. |
| `kind` | Required: `read` or `write`. Write cases run only with `--allow-writes`, a switch for the whole run: it states that the run means to write and grants nothing. `--grep` narrows the selection. |
| `covers` | Inventory item IDs this case exercises. With `--inventory`, an ID the inventory lacks stops the run with exit code 2. |
| `target` | `{ adapter, operation, input }`: the call under test. |
| `expect` | One of the three sources below. |
| `compare` | Comparison rules, optional. |
| `remarks` | Strings, optional: basis, pending decisions, sample changes. Copied to the record's `remarks`. |

Expectation sources:

- `{ "type": "reference", "adapter", "operation"?, "input"?, "expectedErrors"?: [code] }`:
  the same business call on another adapter; operation and input default to the
  target's. The check records source `derived` and is judged as follows.
  - Target or reference unusable → `blocked`: two failed probes never establish
    agreement.
  - Outcomes, codes, messages or data differ → `failed`.
  - Equal → `passed`. Equal business errors pass with flag `both-failed`, because
    the shared fault needs its own issue record. A code listed in `expectedErrors`
    is a rejection the contract expects and gets no flag. Codes compare by type and
    value.
- `{ "type": "specified", "basis", "value" | "file" }`: a stated result
  `{ "outcome": "ok", "data" }` or `{ "outcome": "error", "code", "message"? }`,
  with no other keys; `code` is a string or number and `message` a string. Exactly
  one of `value` and `file` is given; `file` is a nonempty path relative to the case
  table, read and checked before the run. `null`, `{ "outcome": "ok" }` without
  `data`, or an empty `file` stop the run with exit code 2. `basis` names the
  document and its revision and is required. A message is compared only when the
  value gives one.
  `from`, optional, says where the value came from: `document`, `user`,
  `reference-system`, `store-query`, `invariant`, `calculation` or `target-code`.
  Any other word stops the run with exit code 2. A value read from the code under
  test (`target-code`) still passes or fails, and `results close` counts its pass
  apart: it shows that the code agrees with itself, not that it is right. A stated
  value without `from` is listed for the report to state. In a script, give `from`
  in the expectation of `s.check`.
- `{ "type": "derived", "basis", "value" | "file" }`: the same shape and checks as
  `specified`. Use it for a result worked out from a named source that is
  independent of the response. Such a source is a query on the data store, an
  invariant or a calculation. `basis` names the source and how the value follows
  from it. The check records source `derived`.
  - A value that an earlier call of the same run read from the system is `derived`
    too. `basis` then names that call and the invariant that links the two reads. Put it
    in with `s.read`.
- `{ "type": "observed" }`: the baseline `baselines/<file name of id>/<file name of result>.json`
  beside the case table (file names as under `run.scenario`), holding the scenario ID
  and check name it belongs to, when and against which target it was recorded, the
  request and the result. No baseline, or a baseline for a different request, →
  `unverified` and nothing is written. A baseline whose recorded scenario ID or check
  name differs from this one's → `blocked` (`tooling`); it is neither compared nor
  overwritten. `--update-baseline` writes the current observation (the verdict stays
  `unverified` when there was none to compare). A difference from the baseline →
  `failed`: behavior changed, correctness open.
  A baseline in the old layout (`baselines/<id>/result.json`, characters replaced
  but no hash) records no owner, and another ID may have shared its file, so it is
  never compared: the check is `unverified` and its reason says whether the old file
  matches. Check that reason, then run once with `--update-baseline` to record each
  baseline under its new name; the old files are left in place. A baseline under the
  earlier hashed name (whole name, 12 hex digits) records its owner, so it is read and
  owner-checked as usual, with a reason naming its file, until `--update-baseline`
  writes it under the current name.

## Comparison rules

Paths are dot paths relative to `data`; `[]` stands for every array element, as in
`items[].id`. Reported diff paths use indices: `items[0].id`.

In a comparison with a reference, every rule except `unordered` leaves some
differences unjudged. Use such a rule there only for an approved difference.
`commonKeysOnly` once hid that the reference also lacked a value, and the fault was
blamed on the target alone.

The tool counts what `ignore` and `paths` hide. A key either rule skips counts once
when its two sides differ: one side lacks it, or the values differ. Equal sides do
not count, and nothing below the skipped key is counted again.

- Each check records `hidden: [{ rule, path, count }]`, present only when nonempty.
  `path` is the `ignore` entry, or the pattern of the key outside `paths`.
- A scenario with any hidden difference gets flag `hidden-differences`; its verdict
  does not change.
- `run.finish` writes the totals to `run.hidden` as `[{ rule, path, count, scenarios }]`
  and prints one line each, as the merge does:
  `hidden by compare rules: ignore items[].code -- 668 difference(s) in 35 scenario(s)`.

Copy each of these lines into the report, with the source that approved its rule.
When you cannot name that source, delete the rule and run again. In one real run,
an unsupported `ignore` hid several hundred differences of one kind, so dozens of
cases read as equal.

| Rule | Effect |
|---|---|
| `paths: [path]` | Compare only these subtrees. |
| `ignore: [path]` | Skip these subtrees. Wins over `paths`. |
| `unordered: [path]` | Match these arrays' elements as a multiset under the other rules. The pairing pursues three goals in order: as few elements unmatched as the rules allow, then as many identical pairs as possible, then as few hidden differences as possible. Element order changes neither the verdict nor the number of hidden differences; among equally good pairings the earlier indices pair first, so the paths a count is filed under may differ. With `commonKeysOnly`, an element can fit several partners, so the one-sided keys listed for the other pairs depend on the pairing. |
| `keys: { path: [key] }` | At the object at each path, compare only the listed keys; a listed key on one side only still counts. |
| `commonKeysOnly: true` | Compare keys present in both expected and actual; list one-sided keys as patterns in `onlyInExpected` / `onlyInActual` instead of diffs. |

Diff kinds: `value` (different value or type), `missing` (only expected has the key),
`extra` (only actual has it), `length` (array lengths differ), `unmatched` (unordered
element without a partner). Unknown rule names are an error.

## Judged surface

A check that passes because its rules compared nothing reads the same as a check that
compared everything. The tool counts what each comparison could have caught.

- `surface` is the number of places where one change to the actual value would give a
  difference: each scalar, array length and type compared, and each key whose presence
  is compared. Surface 0 means no single change to the response can fail the check. A
  positive count says something was compared; with `unordered` and `commonKeysOnly`
  together, a change can move an element to another partner, so it is a strong sign,
  not a proof.
- `unjudged` lists the expected paths that no rule compares: outside `paths` or `keys`,
  under `ignore`, or one-sided under `commonKeysOnly`.
- `unmatchedRules` lists the rules that name nothing in either value, such as a
  misspelled `paths` entry: `paths:amuont`, `unordered:items`, `keys:page.size`.

A passed check gets flags from these counts. Flags never change a status, so an earlier
sealed run judges the same when checked again.

| Flag | When |
|---|---|
| `empty-surface` | Surface 0: the comparison could not fail on any single change. |
| `rule-matches-nothing` | A rule names no path of either value. |
| `unjudged-expectation` | A stated (`specified` or `derived`) value holds a path that no rule compares. A value that no rule reads is no expectation. |
| `empty-both` | A reference check whose two sides both returned empty data (`null`, `{}`, `[]`, `""`). Two empty answers agree on nothing. |

The scenario record carries the flags of its checks; a check entry in `results.json`
carries `flags`, and `unjudged` or `unmatchedRules` only with their flag. The evidence
file keeps the whole verdict, `surface` included. `recheck` and `results close` judge the
flags again from the evidence, so editing them out of `results.json` hides nothing.

To list such passes in finished runs, without running anything:

```
node scripts/interface-check/cli.mjs surface --dir DIR
```

It reads every interface-check `results.json` under `DIR` (merged files aside), judges
each passed check again from its evidence, and prints one line per flagged check:
`file: id / check: flags (surface N) -- reasons`. It writes nothing. It exits 0 when it
finds none, 1 when it lists any, 2 for usage errors. Each line needs a decision: a rule
to fix, an expectation to complete, or a reason the check may stay as it is.

## Inventory

The inventory is the shared inventory format.

## Command line

```
node scripts/interface-check/cli.mjs run --cases FILE --adapters FILE --out DIR [--inventory FILE] [--grep REGEX]
                 [--allow-writes] [--update-baseline] [--target LABEL] [--run-id ID]
                 [--boundary RUN_DIR [--guards FILE.mjs]]
node scripts/interface-check/cli.mjs recheck --results FILE [--run-id ID]
node scripts/interface-check/cli.mjs surface --dir DIR
node scripts/interface-check/cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...
```

`--grep` selects scenario IDs by regular expression. Use a fresh `--out` for each `run` command.
The tool does not remove evidence files that earlier runs left there. `merge` is
the results merge with the same arguments and output.
Exit codes: 0 when the selection is nonempty and every scenario passed, 1 otherwise,
2 for usage or configuration errors. `recheck` exits 0 when it finds no problem, 1
when it lists any, 2 for usage or input errors.

The whole case table is checked before the first adapter call and before any file is
written: IDs (missing, repeated, sharing a file name), kinds, targets, expectations
(the shape of a stated result, its file), compare rules (each rule's type), remarks,
adapter names against the adapters file, `covers` against `--inventory`, and the
length of every path the run will write. Every error found is printed, one line per
case, and the run exits 2 having called no adapter and written nothing.
`normalizeCase` (exported from `cli.mjs`) does this check and turns each case into
one complete object with every default filled in; `runCases` runs only such objects.
So a table that passes the check meets no configuration error while it runs: should
one appear anyway, the run stops with an internal error to report, never a verdict.

## Write boundary

The runner decides each call to a shared target at the send point, before the
adapter starts. It takes the run directory from `--out`: the nearest directory, at
or above it, with a `run.json`. That file says whether the target is shared. A
target that it does not name, a run with no `--target` and an output directory
outside any run count as shared, and so does a local build with a shared store. A
target with `"shared": false` needs no decision.

`effects.json` of the run directory settles the call. RESULTS-FORMAT.md, "Write
boundary", gives that file and the scope versions:

| The operation in `effects.json` | The runner |
|---|---|
| Traced `read-only` | Sends the call. It leaves no ledger record. |
| Traced `writes` or `unknown`, and a scope version covers it | Records the attempt on the ledger, sends the call and records the result. |
| Any other, or not listed | Does not send the call. The scenario is `blocked` with category `authorization`. The reason names what is missing, and the end of the output gives the rows to add. |

A run that writes names the run directory itself. Every call is then decided so,
whatever its target:

- Command line: `--boundary RUN_DIR`, and `--guards FILE.mjs` for the project's
  guards.
- Library: `openRun({ boundary: openBoundary(runDir, { guards, guardsFile }) })`.
  `scripts/results/boundary.mjs` exports `openBoundary`.

The gate is this send point. An adapter stays a transport and holds no gate.

The runner finds an operation by three values: the target, the adapter name and
the operation name. The target is the run's `--target`. An adapter that reaches
another environment names it as `target` in the adapter config file.

`--allow-writes` keeps its meaning. Without it, a `write` case is `skipped`,
because the run did not mean to write. With it, a call that the send point
refuses makes its scenario `blocked`.

Once the needed records exist, a further call of a creating operation goes out only
when the system must reject it. A case whose stated result is an `error` says so by
itself. A script passes `rejection: true`. RESULTS-FORMAT.md, "The send point", gives
the limits.

Both sides of a comparison are decided before either is sent. When the boundary
refuses one side, neither goes out.

The result of an attempt goes on the ledger:

| The call | Recorded outcome |
|---|---|
| Returned a business result | `answered`, with `rejected` for a business error. With `createdId` in the facts, each new ID in the answer is registered as created. |
| Timed out, exited with an error, or returned unusable output | `unknown`. Reconcile the attempt as in WRITE.md. A count alone permits no retry. |
| The adapter never started, or it answered `unavailable` with `"sent": false` | `not-sent`. The attempt does not count against the cap. |

A guards module has one default export, an object. Each key is
`"<adapter> <operation>"`. Each value is a function `(input, { created, ids })`.
It runs before the call and answers at once:

- `true`, or `{ ok: true, ids: [...] }` with the record IDs that the input names
- a string, or `{ ok: false, reason }`, to refuse the call

`created` lists the records that this run registered. A function
that throws or returns a promise refuses the call. When no guard names the
records, a script names them: `s.call(adapter, operation, input, { ids })`.

Scenario code reaches the ledger through `s.boundary`. It is `null` when the run
has neither a boundary nor a shared target with `effects.json`.

- `s.boundary.register(observation.callId, id)` registers a created record.
- `s.boundary.record(type, fields)` adds a `read-back`, `cleaned`, `kept`, `sweep`
  or `discovery` record.

The observation of an admitted write carries `callId`. The evidence file keeps
`callId` on that call. It keeps `notSent: true` on a call that was not sent.

## Results format (`scenario-results/1`)

`results.json` is the shared results format.

Evidence file `evidence/<file name of id>.json`: `{ id, title, calls: [{ adapter, operation, input,
exitCode, durationMs, reason?, stdout }], checks: [check with expected value] }`.
`stdout` is the adapter's parsed output (raw text when it was not one valid output).
Each check also keeps what a second judgment needs: `kind` (`value`, `reference` or
`observed`), `calls` (the indexes in `calls` of the observations it judged, target
then reference for a comparison), `compare` (its rules), `expectedErrors` for a
comparison, and `expected` (the stated value, or for `observed` the baseline's result
when one was compared). A check on a value that the scenario code derived, instead of
one call's observation, has empty `calls` and keeps the value as `actual`, with
`builtFrom` for the call it was built from. A check or a call with a value from
`s.read` keeps `reads`: `[{ at, call, path }]`, the keys of the value in the expected
value or the input, the index of the call and the keys in its data. `target` of a call
is the environment of its adapter when that is not the run's. The answer in `stdout` is
a copy: scenario code that changes the data it was given does not change the record.

The evidence file is written again after each call. A scenario that dies midway
therefore leaves the calls that went out. A record in `results.json` lists
`called`: the operations, as `{ adapter, operation }`, that the scenario called and
the system answered. Inputs, expectations and differences are recorded as they were at the call and at the check. Scenario code can reuse its objects afterwards. An entry also holds `target` when the adapter config names one. `covers` states which inventory items the scenario is meant
to exercise. `called` states what it reached.

## Receipt and recheck

Name the run to get a receipt: `--run-id ID` on the command line, or `runId` in
`openRun`. The run then pins its inputs when it opens and each evidence file when it
is written, and `results.json` carries the evidence receipt. The case table CLI pins
the case table, the adapters file and the inventory. A script passes
`inputs: [{ role, path }]` for the files it reads, such as the script itself and its
expectation files. Without a run ID the results carry no receipt.

`recheck` reads a results file and checks it against what the run kept:

- The receipt, with `--run-id` as the run the file is claimed for.
- Each check, judged again from its kept observation, expectation and rules.
- Each record against its evidence file: the check statuses, the record status, and
  whether a call reached the system.
- The status counts against the records, and the coverage section against the
  records and the pinned inventory.

It prints one line per problem and a summary line, and it writes nothing. Receipt
codes are those of the evidence receipt. Verdict codes:

| Code | Meaning |
|---|---|
| `evidence-unreadable`, `evidence-id-mismatch` | The record's evidence file cannot be read, or is another scenario's. |
| `check-not-rejudged` | The evidence lacks what a second judgment needs: a file from an earlier version, or a hand-made one. |
| `check-status-mismatch` | The evidence file states one status, and its own observation and expectation give another. |
| `read-mismatch` | A value kept as read in the run is not what the record of that call holds. |
| `record-check-mismatch`, `record-status-mismatch` | The record in `results.json` disagrees with its evidence on a check, or on the scenario status. |
| `no-observation` | A record says `passed` or `failed` and its evidence holds no call. |
| `triggered-mismatch`, `called-mismatch`, `counts-mismatch`, `coverage-mismatch` | `triggered`, the called operations, the status counts or the coverage section differ from what the records and evidence give. |
| `inventory-unpinned` | A receipted run counted coverage against an inventory that its receipt does not pin. Pass the inventory file in `inputs` with the role `inventory`. |

The summary counts the checks judged on a value derived in scenario code. They are
judged again from the kept value. No single call supports them.
`recheckResults(resultsFile, { runId })` (exported from `recheck.mjs`) returns
`{ problems, summary, vacuous }`; `vacuous` lists each passed check whose second
judgment carries a flag of "Judged surface", with its flags and surface.
