# Interface check core

Checks a running system's interfaces through project-supplied adapters, judges each
scenario against an independent expectation, and writes results with evidence.
Node 20+, ESM, no packages. It holds no project facts: login, transport, field
mapping and old/new routing live in the adapters.

| File | Role |
|---|---|
| `core.mjs` | Library: adapter calls, comparison, verdicts, runs, results, coverage. |
| `cli.mjs` | Thin entry points: `run` executes a case table; `merge` combines results files. |
| `core.test.mjs` | `node --test core.test.mjs` |

## Two ways to use it

- **Case table** (`cli.mjs run`): each case is one call and one expectation.
- **Script**: a scenario whose steps depend on each other (create, read back by the
  returned id, delete, read again) is a small ESM script that imports `core.mjs`,
  calls adapters step by step and checks each step. Do not encode such chains in
  the case table. Scripts and tables write the same results format.

```js
import { loadAdapters, openRun } from './core.mjs';
const run = openRun({ outDir, adapters: loadAdapters('adapters.json'), allowWrites, grep, target });
await run.scenario({ id, title, kind: 'write', covers: ['OP-1', 'OP-2'] }, async (s) => {
  const created = await s.call('app', 'item.create', { name });
  s.check('create echoes name', created, { type: 'specified', basis: 'contract v3 §2', value: { outcome: 'ok', data: { name } }, compare: { paths: ['name'] } });
  const read = await s.call('app', 'item.get', { id: created.data.id });
  s.check('read back equals created', read, { type: 'derived', basis: 'read-after-write invariant', value: { outcome: 'ok', data: created.data } });
});
process.exitCode = run.finish(inventory).exitCode;
```

## Library

`openRun(options)` returns `{ scenario, finish }`. Options: `outDir` (required),
`adapters` (from `loadAdapters`), `target` (label recorded in the run header),
`grep` (RegExp on scenario ID), `selection` (label; defaults to the grep),
`allowWrites`, `updateBaseline`, `baselineDir` (required for `observed`),
`layer` (default `interface`), `log` (default `console.log`).

`run.scenario(meta, body)`: `meta` is `{ id, title, kind: 'read'|'write', covers: [itemId],
remarks?: [text] }`; `remarks` start the record's remarks. IDs are unique within a run.
A scenario not matching `grep` is not run and returns `null`; its `covers` still count
as mapped. A `write` scenario without `allowWrites`
is `skipped` and its body never runs. `body(s)` receives:

- `s.call(adapter, operation, input)` → the observation `{ outcome, code, message, data, ... }`
  for `ok` or `error`. An unusable call (tooling or environment) ends the scenario as `blocked`.
- `s.check(name, observation, expectation)` → records one check. `expectation` is
  `{ type: 'specified'|'derived', basis, value, compare }` or `{ type: 'observed', compare }`.
- `s.compare(name, target, reference, { compare, expectedErrors })` → calls both
  `{ adapter, operation, input }` concurrently and records an equivalence check (source `derived`).
- `s.remark(text)` → a remark on the scenario record.

A scenario's status: `failed` if any check failed (a later blocked step becomes a
remark); otherwise `blocked` if a step or check was blocked or the body threw;
otherwise `unverified` if no check ran or any check is unverified; otherwise `passed`.

`run.finish(inventory?)` writes `results.json`, prints counts and coverage, and returns
`{ results, exitCode }`. Also exported: `callAdapter`, `diff`, `compareResults`,
`judgeReference`, `judgeValue`, `judgeObserved`, `aggregate`, `coverage`,
`countStatuses`, `loadAdapters`, `loadInventory`, `summaryLines`.

## Adapter contract

An adapter is a command. The core starts it once per call, writes one JSON object to
its stdin and reads one JSON value from its stdout. Both streams are UTF-8.

Input: `{ "caseId": string, "operation": string, "input": any }`.

Output, exactly one of:

| `outcome` | Fields | Meaning |
|---|---|---|
| `ok` | `data`, `raw` | The system answered with success. `data` is projected to the comparison shape. |
| `error` | `code` (string or number), `message`, `raw` | The system answered with a business rejection. |
| `unavailable` | `reason`, optional `raw` | The system could not be observed: connection failure, a non-business response, failed sign-in. |

- `raw` is the response as received, before projection. Truncate a large one and set
  `"truncated": true` inside it. It exists because the projection lives in the
  adapter: a field the projection drops on both sides is invisible to the comparison
  and only `raw` shows it.
- Project both sides of a comparison to the same shape and the same names; a
  difference the adapter normalizes away is a declared, approved difference.
- Exit 0 after writing the output. A non-zero exit, a timeout, output that is not one
  JSON value, or output that breaks this table makes the call `blocked` with category
  `tooling`. `unavailable` makes it `blocked` with category `environment`.
- Never write secrets, credentials, session identifiers or tokens to stdout, `raw`
  included: the core stores stdout verbatim as evidence. Mask personal data the
  project's rules require masked.
- stdout carries only that one JSON value; any other output from the adapter or a
  process it starts goes to stderr.
- stderr passes through to the terminal and is never stored. The core stores no
  environment variables; pass targets and credentials to adapters through the
  environment or files the adapter reads.
- Integers beyond 2^53 lose precision in JSON parsing; emit such IDs as strings.

Adapter config file: `{ "<name>": { "command": [exe, ...args], "cwd"?: dir, "timeoutMs"?: 60000 } }`.
`cwd` is relative to the config file and defaults to its directory. The command runs
without a shell.

## Case table

`{ "cases": [case, ...] }`. Each case:

| Field | Rule |
|---|---|
| `id`, `title` | Required; `id` is the scenario ID, unique. |
| `kind` | `read` or `write`. Writes run only with `--allow-writes`. |
| `covers` | Inventory item IDs this case exercises. |
| `target` | `{ adapter, operation, input }`: the call under test. |
| `expect` | One of the three sources below. |
| `compare` | Comparison rules, optional. |
| `remarks` | Strings, optional: basis, pending decisions, sample changes. Copied to the record's `remarks`. |

Expectation sources:

- `{ "type": "reference", "adapter", "operation"?, "input"?, "expectedErrors"?: [code] }`:
  the same business call on another adapter; operation and input default to the
  target's. Recorded as source `derived`. Judged as: either side unusable → `blocked`
  (two failed probes never establish agreement); outcomes, codes, messages or data
  differ → `failed`; equal → `passed`. Equal business errors pass with flag
  `both-failed` (the shared fault needs its own issue) unless the code is listed
  in `expectedErrors`, which marks a rejection the contract expects.
- `{ "type": "specified", "basis", "value" | "file" }`: a stated result
  `{ "outcome": "ok", "data" }` or `{ "outcome": "error", "code", "message"? }`.
  `basis` names the document and its revision and is required. `file` is relative
  to the case table. A message is compared only when the value gives one.
- `{ "type": "observed" }`: the baseline `baselines/<id>/result.json` beside the case
  table, holding when and against which target it was recorded, the request and the result. No baseline, or a baseline for a different
  request, → `unverified` and nothing is written. `--update-baseline` writes the
  current observation (the verdict stays `unverified` when there was none to compare).
  A difference from the baseline → `failed`: behavior changed, correctness open.

## Comparison rules

Paths are dot paths relative to `data`; `[]` stands for every array element, as in
`items[].id`. Reported diff paths use indices: `items[0].id`.

| Rule | Effect |
|---|---|
| `paths: [path]` | Compare only these subtrees. |
| `ignore: [path]` | Skip these subtrees. Wins over `paths`. |
| `unordered: [path]` | Match these arrays' elements as a multiset under the other rules. |
| `keys: { path: [key] }` | At the object at each path, compare only the listed keys; a listed key on one side only still counts. |
| `commonKeysOnly: true` | Compare keys present on both sides; list one-sided keys as patterns in `onlyInExpected` / `onlyInActual` instead of diffs. |

Diff kinds: `value` (different value or type), `missing` (only expected has the key),
`extra` (only actual has it), `length` (array lengths differ), `unmatched` (unordered
element without a partner). Unknown rule names are an error.

## Inventory

`{ "items": [{ "id", "kind": "operation"|"control", "name", "triggers"?: [operationId] }] }`,
generated by the project. With an inventory, totals per kind come from it; an item is
tested once a scenario covering it reached the system (`triggered`); `uncovered`
lists items no scenario maps to; `unknownCovers` lists covered IDs the inventory
lacks; when controls declare `triggers`, `operationsWithoutControl` lists operations
no control triggers. Without an inventory the total counts only the IDs scenarios
declare, and `coverage.basis` says so.

## Command line

```
node cli.mjs run --cases FILE --adapters FILE --out DIR [--inventory FILE] [--grep REGEX]
                 [--allow-writes] [--update-baseline] [--target LABEL]
node cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...
```

`--grep` selects scenario IDs by regular expression. Use a fresh `--out` per run;
evidence files from earlier runs in the same directory are not removed. `merge`
combines results files from any layer and prints tested/total per kind, overall and
per layer, plus status counts per layer. Exit codes: 0 when the selection is
nonempty and every scenario passed, 1 otherwise, 2 for usage or configuration errors.

## Results format (`scenario-results/1`)

Shared by every layer; a page-level runner converts its results to this shape.

```
{
  "format": "scenario-results/1",
  "run": { "startedAt", "finishedAt", "target", "selection", "allowWrites", "declaredCovers": [id] },
  "counts": { "passed", "failed", "blocked", "unverified", "skipped", "passedBothFailed", "selected" },
  "coverage": { "basis", "operation"?: { "tested", "total", "untested" }, "control"?: {...},
                "byLayer": { "<layer>": {...} }, "uncovered", "unknownCovers", "operationsWithoutControl"? },
  "scenarios": [scenario]
}
```

Scenario record:

| Field | Meaning |
|---|---|
| `id`, `title` | Scenario ID and title. |
| `layer` | `interface` or `page`. |
| `kind` | `read` or `write`. |
| `status` | `passed`, `failed`, `blocked`, `unverified` or `skipped`. |
| `category`, `reason` | For non-passing records: `tooling`, `environment`, `plan`, `product` or `unknown`, and the cause. |
| `expectationSources` | Distinct sources of its checks: `specified`, `derived`, `observed`. |
| `covers` | Inventory item IDs. |
| `triggered` | Whether any step reached the system; coverage counts only triggered records. |
| `durationMs` | Wall time. |
| `evidence` | Path of its evidence file, relative to the results file. |
| `flags` | `both-failed` when a comparison passed on equal business errors. |
| `remarks` | Free-text remarks. |
| `checks` | `[{ name, status, source, basis?, reason?, diffs, onlyInExpected, onlyInActual }]`. |

Evidence file `evidence/<id>.json`: `{ id, title, calls: [{ adapter, operation, input,
exitCode, durationMs, reason?, stdout }], checks: [check with expected value] }`.
`stdout` is the adapter's parsed output (raw text when it was not JSON).
