# Capture check

Judges the requests a page exploration recorded, offline, against field rules. It
reports the shape of every request, which documented fields ever carried a value,
and which requests got an error response. It writes the shared results format
(`scenario-results/1`) and a Markdown summary. Node 20 or later (tested on Node 26), ESM, no packages. It holds no project facts: a project-owned
capture adapter converts the project's network log into the capture format below.

| File | Role |
|---|---|
| `scripts/capture-check/core.mjs` | Library; its exports are the API. |
| `scripts/capture-check/cli.mjs` | Entry points: `check` and `recheck`. |

## Capture format (`request-capture/1`)

JSONL. The first non-empty line of each file is the header
`{"format": "request-capture/1"}`; every other line is one request. The header can
name the `client` that recorded the file, its `target` and its `simulated`, the list
of what a stand-in replaces. Without `--target`, the check takes a target that all
headers share. Other header keys are free.

| Field | Rule |
|---|---|
| `op` | Required string: the operation name. The inventory items for it are those that name it in `call`, else `op:<op>`. |
| `params` | Required object: the request parameters as sent. |
| `ts` | Required string: when it was sent, ISO 8601. |
| `ref` | Required `{ file, line?, entry? }`: where the raw evidence is, as a file and line or entry. `line` is a positive integer. |
| `outcome` | `ok` (business success), `error` (business rejection) or `unavailable` (no usable response: network failure, non-business reply). Required unless `blocked`. |
| `code`, `message` | For `error`: `code` (string or number) is required, `message` optional. |
| `reason` | Optional text for `unavailable`. |
| `blocked` | Optional `true`: the run's write gate stopped the request before it left. Such a record has no `outcome`. |
| `injected` | Optional, with `blocked`: the session failed the request on purpose. It is counted apart from the gate. |
| `label` | Optional page or step label. |
| `reference` | Optional `true`: a reference page or entry sent the request, not the target. Such requests are counted apart and never judged, even when the target sends the same `op`. |

Other keys are ignored. Only `ok` and `error` requests reached the system. Write no
cookies, tokens or response bodies into a capture; parameters, error codes and
messages are enough. Integers beyond 2^53 lose precision in JSON parsing; emit such
IDs as strings.

## Rules format (`request-rules/1`)

```
{
  "format": "request-rules/1",
  "source"?, "basis"?, "title"?, "note"?,
  "operations": {
    "<op>": {
      "title"?, "kind"?: "read"|"write", "closed"?: true, "reference"?: true, "source"?, "basis"?, "note"?,
      "fields": { "<path>": { "type"?, "pattern"?, "enum"?, "required"?, "minimum"?, "maximum"?, "source"?, "basis"?, "note"? } }
    }
  }
}
```

- **Paths** are relative to `params`: dot paths, `[]` for every array element, as
  in `filter.range.start` or `orderList[].orderType`. A rule on `orderList[]` judges
  each element itself.
- **`type`**: one name or a list; a value passes when it matches any. Names:
  `string`, `integer`, `number` (any number), `boolean`, `null`, `array`, `object`,
  `integer-string` (`^-?\d+$`), `number-string` (`^-?\d+(\.\d+)?$`).
- **`enum`**: allowed values, compared as JSON. **`pattern`**: a regular expression
  (`u` flag) tested on string values only. **`minimum`/`maximum`**: on numbers only.
  A `null` value skips `enum`, `pattern` and the bounds when `type` lists `null`.
- **`required`**: the key must be present in every parent object that exists. A
  nested path is required only where its parent is present; mark the parent
  required to require the whole chain. For `orderList[].orderType`, every element
  must have the key; an element that is not an object, `null` included, lacks it.
- **`closed: true`** declares that the listed fields are all the operation takes.
  Keys a request carries that are neither a rule path nor an ancestor of one are
  then *fields outside the rules*. A rule with no rules below it covers its whole
  subtree.
- **`reference: true`** marks an operation that only a reference sends. The tool
  counts it and lists its error responses apart from the judged operations. It
  never enters the statuses, the coverage or the exit code. It takes no `fields`
  and no `closed`. The mark covers every request of that name, so use it only when
  the target never sends the operation. When both sides send one name, leave the
  rule unmarked and have the capture adapter mark the reference's requests
  (`"reference": true` on the record): the target's requests are then judged and
  counted alone. An unmarked request of an operation the rules do not name stays
  judged (`unverified`, no rules). So nothing drops out of the counts unless the
  rules or the capture say so.
- **Expectation source**: `source` is `specified`, `derived` or `observed`
  (verdict model); `basis` names the document
  section, derivation or pinned observation. A level with its own `source` replaces
  the inherited pair; a `basis` alone refines the inherited basis under the
  inherited source. File → operation → field.
- Unknown keys, type names, sources, malformed paths and patterns that do not
  compile are errors.

## Judging

The tool writes one results record per operation that appears in the rules or the
capture, except `reference` operations. It builds the record from the target's
requests only: requests the capture marks `reference` are left out. A name that
only such requests carry and no rule names gets no record. Each record has:

- id `CAP/<op>` and `covers: ["op:<op>"]`, or the items that name the operation in `call`.
- `triggered` when at least one of its requests reached the system.
- `layer` from `--layer` (default `page`).
- `kind` from the rules, else `write` when any request was gated, else `read`.

1. Every request, gated and unanswered ones included, is checked against every rule
   of its operation: a gated request is evidence of what the page sends.
2. One check per rule that applied (its path held a value, or a required key was
   missing), plus `only the listed fields` for a closed operation. Mismatches are
   grouped by field, rule kind and actual value (actual type for `type`). The
   check's `diffs` hold at most 20 groups, each with its count and up to three
   evidence references. The evidence file keeps up to ten references per group.
3. A rule check is `failed` when it has a mismatch and a source with a basis.
   It is `unverified` when it lacks a source or a basis; its mismatches are then
   listed but not judged. An `observed` rule without a basis is a first
   observation. Otherwise the check is `passed`. A failure's reason follows its
   source: contradiction for `specified`, divergence to confirm for `derived`,
   changed behavior for `observed`.
4. `only the listed fields` is `unverified` when fields outside the rules appeared,
   or when the operation has no source with a basis. Each outside field needs a
   decision and is listed in `onlyInActual`. Otherwise the check is `passed`.
5. The operation's status is `failed` if any check failed. It is `unverified` if
   the operation has no request in the capture or no rules, if no rule applied, or
   if any check is unverified. Otherwise it is `passed`.
6. Error responses never change the status. They add flag `error-responses` and a
   remark per code and message. The summary lists each with the parameters it was
   sent with, because a person must decide whether the input was valid.
   A passed rule check whose rule accepts any value (not required, no `enum`,
   `pattern`, `minimum` or `maximum`, and no `type` or one naming every JSON type)
   gets flag `no-constraint`, and so does its operation: such a rule cannot fail.
   `recheck` returns these checks as `vacuous`.
7. `run.declaredCovers` holds `op:<op>` for every judged operation; `run.reference`
   names the reference operations and the operations with reference requests, so
   a name both sides sent appears in both. With `--inventory` the shared coverage
   counts against it; an inventory operation no reached target request maps to is
   listed as never called.
8. `run.sides` holds `[{ source, target, reference }]`: how many requests each
   source contributed to each side. A source is the request's `label`, or its
   capture file when it has none. The console and the summary print the totals as
   `requests by side`, with one line per source when there are several. Read it
   before the verdicts: a reference page whose requests carry no mark shows there
   as target requests.
9. `run.requests` holds `{ target, reference }`, each `{ total, reached, gated,
   unanswered }`. A gated request shows what the page sends. It is not a call that
   reached the backend, and its operation is not `triggered` by it.
10. With `--inventory`, `run.inventoryItems` holds the number of items that the
    inventory had when the check ran.

Field coverage counts only requests that reached the system. For each rule path:
`non-empty` (held a value other than `null`, `""`, `[]`, `{}` at least once),
`empty-only`, or `never` (absent from every reached request). A field never present
with a value is a lead for a documented field the page has no control for. The
summary also lists every field seen with more than one value type across all
requests, even when the rule allows each type. `integer` and `number` count as
different types.

## Outputs

When a rule operation has no request in the capture, or a request operation has no
rule, the summary and the console output open with **operation names to check**.
They show:

- Both lists.
- The pairs that are likely one operation under two names: equal ignoring case, or
  one is the other with a qualifying prefix such as a package or class name.
- A warning when the two sides share no name at all. That alone leaves every
  operation `unverified`.

`run.unmatched` holds the same lists.

`--out` receives:

- `results.json` (`scenario-results/1`, readable by the results merge).
- `summary.md`.
- `evidence/CAP_<op>.json` with the full analysis of one operation. Characters
  outside `[A-Za-z0-9._-]` in the name become `_`. When two operation names give
  one file name this way, or differ only in letter case, the later one in name
  order takes `-2`, `-3` and so on. Each record's `evidence` holds its path.

The summary has, per operation: request counts, shape mismatches, field coverage,
fields outside the rules, fields with more than one type, and error responses. When
the operation is not closed, it lists fields without a rule instead of fields
outside the rules. It also lists inventory operations never called and a table of
reference operations and reference requests. Neither gets an evidence file.

## Receipt and recheck

Give `check` the run's ID with `--run-id`, and the `environment` of the run's
target with `--target`. The results file then carries an
`evidence-receipt/1` receipt, as RESULTS-FORMAT.md describes. The receipt pins
these files by hash:

- each capture file (role `capture`)
- the rules (role `rules`)
- the inventory, when one was given (role `inventory`)
- the evidence file of each record

`recheck RESULTS.json` judges the file again from the pinned capture and rules. It
prints one line per problem and exits 0 when there is none, 1 otherwise.
`results close` runs the same check on each capture-check results file.

| Code | Meaning |
|---|---|
| `no-receipt` | The file has no receipt. It ran without `--run-id`, or no tool wrote it. |
| `run-id-mismatch` | The receipt is of another run than `--run-id` names. |
| `input-missing`, `input-changed` | A pinned capture, rules or inventory file is gone or changed. The file is then not judged again. |
| `evidence-missing`, `evidence-changed`, `evidence-unpinned` | An evidence file is gone or changed, or a record has none pinned. |
| `verdict-mismatch` | The file gives another status or another reach than the capture and the rules give. |
| `record-unknown` | The file holds a record that the capture and the rules do not give. |
| `record-missing` | The capture and the rules give a record that the file lacks. |

After the inventory or the rules change, run `check` again. First remove the
earlier output directory from the run directory. `results close` reads every
results file there, and an earlier file would count as a second attempt. The
exploration does not run again for that.

## Command line

```
node scripts/capture-check/cli.mjs check --capture FILE|DIR [--capture ...] --rules FILE [--inventory FILE] --out DIR
                   [--target LABEL] [--layer page|interface] [--run-id ID]
node scripts/capture-check/cli.mjs recheck RESULTS.json [--run-id ID]
```

A directory contributes its `*.jsonl` files, not recursively. Use a fresh `--out`
per run; the tool does not remove files an earlier run left there. Exit codes: 0 when at least one operation is judged and every judged operation
passed, 1 otherwise, 2 for usage, input or configuration errors.

## Minimal example

`capture.jsonl`:

```
{"format":"request-capture/1"}
{"op":"Item.list","params":{"page":0,"channelId":"42"},"ts":"2026-01-01T00:00:00Z","ref":{"file":"net/list.jsonl","line":3},"outcome":"ok"}
{"op":"Item.list","params":{"page":1,"channelId":42},"ts":"2026-01-01T00:00:05Z","ref":{"file":"net/list.jsonl","line":7},"outcome":"error","code":"E500","message":"system error"}
```

`rules.json`:

```
{
  "format": "request-rules/1",
  "source": "specified", "basis": "item API doc rev 3 §list",
  "operations": {
    "Item.list": { "closed": true, "fields": {
      "page": { "type": "integer", "minimum": 0 },
      "channelId": { "type": ["integer", "integer-string", "null"] },
      "keyword": { "type": "string" }
    } }
  }
}
```

`node scripts/capture-check/cli.mjs check --capture capture.jsonl --rules rules.json --out out` exits 0.
`CAP/Item.list` passes with flag `error-responses`. The summary shows `keyword` as
`never`, `channelId` seen as both `string` and `integer`, and the `E500` response
with its parameters and `net/list.jsonl:7`.
