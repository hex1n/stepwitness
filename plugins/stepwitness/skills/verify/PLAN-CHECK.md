# Plan check

Reads an `execution-anchors/v1` plan once, so that its commands read it the same
way:

- `lint` reports where the plan breaks the format contract.
- `resolve` writes every executable ID's facts with their origin.
- `coverage` (optional) reconciles declared `Covers` with an inventory.
- `pin` writes the receipt of one version of a plan. It also takes a list plan.

Node 20 or later (tested on Node 26), ESM, no packages. It
reads only the restricted layout the contract prescribes and never guesses. It
reports a fact label in a paragraph and skips other prose outside that layout
without a report.

| File | Role |
|---|---|
| `scripts/plan-check/core.mjs` | Library: parse, lint rules, resolve, coverage. |
| `scripts/plan-check/cli.mjs` | Thin entry points: `lint`, `resolve`, `coverage`, `pin`. |
| `scripts/plan-check/pin.mjs` | Library: write a plan receipt, and check one against the disk. |

## Command line

```
node scripts/plan-check/cli.mjs lint PLAN.md
node scripts/plan-check/cli.mjs resolve PLAN.md --out FILE
node scripts/plan-check/cli.mjs coverage PLAN.md --inventory FILE [--out FILE]
node scripts/plan-check/cli.mjs pin PLAN.md --out RECEIPT.json
     (--resolved FILE | --ids ID,ID... | --ids-file FILE) [--base RECEIPT.json]
     [--checked SHA256 --check-record FILE (--independent | --self-check) [--checker TEXT]]
```

A plan without `execution-anchors/v1` gets one `not-v1` finding from `lint` and
nothing else. `resolve` and `coverage` skip it. That finding does not mean that a
list plan fails. Pin a list plan with `pin --ids`. Exit codes:

- `lint`: 0 without errors, 1 with errors.
- `resolve`: writes its file; 1 when lint has errors, 0 otherwise.
- `coverage`: 1 when a declared ID is missing from the inventory, 0 otherwise; it
  does not run without `--inventory`.
- `pin`: 0 when it wrote the receipt.
- 2 for usage errors and skipped plans, and when `pin` refuses a plan.

## What the parser reads

The parser reads the scenario IDs, parent chain, variant table header, step wording,
grouping nodes and named-definition form that PLAN-FORMAT.md sets. Beyond those:

- **Scenario**: `NEEDS-DECISION` or `BLOCKED` in the heading is that ID's status.
- **Fact**: a list item labelled with one of the eight fact names or `Covers`,
  bold or plain, `:` or `：`. Its value runs to the next item at the same indent.
  A label written in a paragraph is still read, and reported.
- **Actions**: the numbered list in the Actions item. An inline value instead
  takes its steps from what it names: a named route defined with steps, or another
  scenario's steps (`same as SC-01 steps 1–2`, or the localized `同 SC-01 第 1–2 步`).
  Steps named after a route (`R-BUY(item=A) steps 1–2`) select from it the same way;
  without them the value takes every step. The value is read by this grammar, from
  its start:

  ```
  value     = [lead] name [args] [selection] [tail]
  lead      = "same as" | "as in" | "see" | "repeat" | "同" | "重复"
  name      = a route defined with steps, or a scenario ID; optionally in backticks
  args      = a bracketed group right after the name: ( ) or （ ）, nested, either width
              closing either; inside quotes (" ' ` “” ‘’ 「」 『』) brackets do not count
              and a backslash escapes the next character
  selection = "step N" | "steps N–M" | "第 N 步" | "第 N–M 步"
  tail      = free text after a space or a separator (, ， ; ； 。 . 、 : ：)
  ```

  The arguments are skipped whole, so nothing inside them selects a step or names
  the route: `R-BUY(note="retry \"close ) step 2\"")` takes every step of R-BUY,
  and `R-BUY(note="compare to R-OTHER") step 2` takes step 2 of R-BUY. The tail is
  only a remark (`, then reload`, `(with item B)`). A value that names a route or
  scenario but cannot be read this way takes no steps and is reported as
  `reference-unparsed`, with the reason: the name is not at the start (`open the
  shop, then R-BUY step 2`), a bracket or quote stays open, text follows the name or
  selection with no space or separator, or the tail names steps or another route or
  scenario (`R-BUY step 1, then R-OTHER step 2`). Write such an Actions as a
  numbered list. A value that names no route or scenario is free text and is
  reported as `actions-not-numbered`.
- **Named definition**: a footprint that names one also carries the lifecycle
  stated in its definition.
- **Pointer**: a fact whose whole value is `same as <ID>`, `as in <ID>`, `see <ID>`,
  `同 <ID>` or a bare ID, with optional steps and a parenthetical. A fact that holds
  only an ID is therefore a pointer. Pointing at an ancestor inherits, as if the
  fact were omitted; pointing elsewhere copies that ID's resolved fact.
- **Variant table**: a row starts from another variant when its condition names
  that variant's full ID or the suffix of an earlier row in the same table.

**Executable IDs.** A block is executable when it has Actions (its own, by
reference, or inherited from an ancestor) or when it has no child blocks. A leaf
without Actions is executable and reported as missing them. Every variant row is executable; its base is the block holding the
table.

## Lint rules

Errors are cases the executor would have to guess; warnings name content that may
have been lost and needs the author's confirmation.

| Rule | Level | Finding |
|---|---|---|
| `not-v1` | error | The plan does not declare `execution-anchors/v1`. |
| `missing-anchor` | error | An executable ID resolves without one of the five anchors or Expected Results, or a variant row varies a block with no Actions. |
| `field-not-list-item` | error | A fact label sits in a paragraph. |
| `actions-not-numbered` | error | Actions is neither a numbered list nor a reference with steps, or a step is written as a range (`6–13.`). |
| `duplicate-id` | error | An ID, or a fact in one block, is defined twice. |
| `variant-id-prefix` | error | A row or dotted child-block ID does not start with its scenario's ID and a dot. |
| `variant-step-range` | error | A row names a step its base lacks. |
| `reference-step-range` | error | An Actions reference names a step the scenario or route it points at lacks. The steps that exist are still taken. |
| `reference-unparsed` | error | An inline Actions value names a route or scenario but does not follow the reference grammar under Actions (the name is not at the start, a bracket or quote stays open, or the tail names steps or another route or scenario). It takes no steps. |
| `start-variant-missing` | error | A row starts from a variant that does not exist. |
| `variant-no-expected` | error | A row's Expected Results is empty or a dash. |
| `unknown-id` | error | A referenced ID, either end of a range (`SC-01.B1–B3`), or a wildcard (`SC-01.*`) matches nothing. |
| `footprint-lifecycle` | error | State Footprint names a write or external effect but neither it nor the named definitions it uses say `retain`, `restore` or `delete`. |
| `observes-threshold` | error | Observes has no time threshold and no `business threshold: none specified`. |
| `field-rewrite` | warning | A child block replaces an inherited fact; lists the parent's items (split at `;`, `。`, lines) the new value no longer contains. Actions, Expected Results, Implementation Evidence and Covers are exempt: a child block replaces those by design. |
| `marker-not-beside-id` | warning | `NEEDS-DECISION` or `BLOCKED` sits in a fact or a table cell other than the ID. |
| `variant-step-unclear` | warning | A row names no step, starts from no variant, and no earlier row gives a step. |

Write detection recognizes clauses labelled `writes`, `written` or `external`, or
`写`, `写入`, `外部效果`; `none`, `无` or a dash is empty. Lint does not judge
whether fixtures reach the branch, whether scenarios' states fit together,
whether expected values are right, or whether the expectation source holds.

## Resolved format (`plan-resolved/1`)

```
{
  "format": "plan-resolved/1",
  "plan": { "path", "sha256" },
  "handoff": "execution-anchors/v1",
  "ids": [record],
  "groups": [{ "id", "line", "title", "children": [id] }],
  "lint": { "errors", "warnings" }
}
```

Record:

| Field | Meaning |
|---|---|
| `id`, `kind`, `title`, `line` | `kind` is `scenario` or `variant`; a row has no title. |
| `parent` | Enclosing block ID; for a row, the block holding its table. |
| `status` | `[{ token, from }]`: markers on the ID, its ancestors, or its base and start variant. |
| `facts` | One entry per fact name, `null` when unresolved: `{ text, from, line, origin, via?, note?, steps?, stepsFrom? }`. `origin` is `own`, `inherited` (from the ancestor or base `from`), `reference` (copied through a pointer at `via`; `note` is the pointer's text) or `variant-row`. Actions carries `steps: [{ n, text, line, written?, changes? }]`; `stepsFrom` names the route or scenario an inline value took them from. A pointer that names steps (`same as SC-01 step 2`) resolves to those steps alone, in `steps` and in `text`. |
| `covers` | `{ ids, from: [id] }`. |
| `variant` | Rows only: `{ base, startsFrom, change, step: [n], stepSource, stepFrom?, expectedResults }`. `stepSource` is `row`, `previous-row` (with `stepFrom`, the row that names it) or `null`. The change, kept verbatim, is also attached to the named step as `changes: [{ variant, text }]`; a row that starts from a variant carries that variant's changes too. |

## Coverage

The inventory is the shared inventory format, loaded by its loader. An item is
planned once an executable ID covers it.
Output, per kind: planned/total and the items no ID covers. Then it lists declared
IDs the inventory lacks, items only held IDs cover, and executable IDs without
Covers (listed, not an error). `--out` writes the generated coverage map in
Markdown, one table per kind, naming for each item the IDs that cover it. A variant
row is left out where its base already covers the item.

## Plan receipt (`plan-receipt/1`)

`pin` records which version of a plan was resolved and checked. A later reader can
then tell whether the plan in front of it is that version.

| Plan | Options | The receipt holds |
|---|---|---|
| Scenario tree | `--resolved FILE` | The plan and its `resolve` output, each by hash. `pin` writes the `resolve` output to FILE. Lint errors stop the pin. |
| List | `--ids` or `--ids-file` | The plan by hash, and the IDs. Each ID must stand in the plan as a whole word. |
| Either, changing another plan | `--base RECEIPT.json` | Also the receipt of the other plan, by hash. A list plan that restates nothing needs no `--ids`. |

`pin` refuses a plan that has scenario blocks and no format declaration. Such a
plan is a tree that lost its declaration, not a list.

Each ID carries `held`: the `NEEDS-DECISION` and `BLOCKED` tokens that hold it. In
a tree, the tokens come from the ID and from each node above it. In a list, they
come from the lines that name the ID.

Record the check in a second pin, after the repairs:

| Option | Meaning |
|---|---|
| `--checked SHA256` | The hash of the version that the checker read. It must be the version pinned before at the same `--out`, or the current version. |
| `--check-record FILE` | The file that holds what the check found. The receipt pins it by hash. |
| `--independent` or `--self-check` | Whether a fresh context did the check, or the author. |
| `--checker TEXT` | Optional: who checked. |

```
{
  "format": "plan-receipt/1",
  "tool": { "name": "plan-check pin", "version": "...", "sha256": "..." },
  "pinnedAt": "...",
  "plan": { "path": "plan.md", "sha256": "..." },
  "kind": "tree",
  "resolved": { "path": "plan.resolved.json", "sha256": "..." },
  "ids": [{ "id": "SC-01", "held": [] }, { "id": "SC-02", "held": ["BLOCKED"] }],
  "base": { "path": "base.receipt.json", "sha256": "...", "plan": { "sha256": "..." } },
  "check": { "checked": "...", "record": { "path": "plan.check.md", "sha256": "..." }, "independent": true }
}
```

Paths are relative to the receipt. A list plan has no `resolved`. `base` is present
only with `--base`. `check` is `null` until the second pin.

`results close --plan RECEIPT.json` checks a receipt against the disk.
RESULTS-FORMAT.md gives what it reconciles. A file that changed after the pin is
another version than the pinned one. This holds for the plan, its `resolve` output,
its check record and its base. The IDs in force are the plan's own IDs, then the
IDs of its base that it does not restate.

## Limits

- Parsing follows the layout, not the meaning. A pointer followed by more text
  ("same as SC-01, plus …") is an own value; the reader still merges its `text`.
  A "same as above" inside an Expected Results cell stays verbatim.
- A row's change is attached to a step, never applied to its text.
- A row that changes the tab or page inherits its base's Covers even where it no
  longer exercises them. When that matters, declare such a row as a child block.
- `field-rewrite` compares items by substring and reports rewording as a drop.
