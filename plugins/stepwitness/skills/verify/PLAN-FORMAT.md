# Scenario plan format

Use this format for a scenario tree: several steps that carry state or depend on
earlier steps. `plan-check` parses a plan by these rules: `lint` checks it, and
`resolve` gives the executor each ID's facts. A layout it does not read is a fact
the executor never receives, and some layouts fail without any message. Each such
rule below says so.

A plan without a scenario tree is a list plan. It holds a table or a list of
checks, each with an ID. A list plan does not declare the format, and `lint` and
`resolve` skip it. A plan that holds scenario blocks declares the format. `pin` refuses scenario
blocks without the declaration.

## Effective scenario facts

Declare `Execution handoff: execution-anchors/v1` in the overview. You may localize
the label; keep the token. The parser accepts the token on any line outside code.

Each executable scenario has these eight facts after inheritance:

| Fact | Required content |
|---|---|
| Preconditions | Concrete starting state and inputs, or deterministic construction or selection rules. Name a predecessor scenario only where it is really required. For a code change, the reach condition. |
| Actions | Ordered business actions through a source-backed entry or adapter, naming the stable operation and its inputs. |
| Observes | The final contractual observation and its completion predicate. Record an approved product time threshold, or `business threshold: none specified`. For a code change, the reach probe. |
| State Footprint | Classes of data read, written, and external effects; `none` for an empty class. Every written or external class names its owner and its lifecycle: `retain`, `restore` or `delete`. |
| Capabilities | What preparing, judging and cleaning up this scenario needs beyond the entry under test; `entry only` when the entry and its response settle all three. A session that lacks one blocks the scenario by name. |
| Expected Results | Concrete values, errors or invariants that tell correct from incorrect behavior. Where a reference answers the same input, its observation is the expectation; state only what differs. |
| Oracle / Expected Authority | The expectation source: `specified`, `derived` or `observed`, named with its revision, and for a stated value where it came from (`document`, `user`, `reference-system`, `store-query`, `invariant`, `calculation` or `target-code`). Mark a first observation as such. |
| Implementation Evidence | Locators for the entry, state, observation and footprint. They establish mechanics, not business correctness. |

The first five facts are the execution anchors. `lint` reports a missing anchor or
missing Expected Results after inheritance. Of Oracle / Expected Authority it only
warns `oracle-target-code` where the value is read from the code under test; check
the rest of it and Implementation Evidence yourself.

The plan holds business facts. The executor resolves live targets, credentials,
commands, wait bounds, run markers and cleanup. When a harness exists, cite it for
the entry address, authentication and identity mapping, and state only the
mechanics it lacks.

## Scenario-tree inheritance

This is the one statement of how a plan's facts resolve.

- Resolve fields from root to leaf. An omitted field inherits the value of the
  nearest ancestor that defines it. A defined field replaces the whole value.
- An ancestor is the nearest enclosing heading that starts with an ID. A heading
  without an ID between a parent and its child breaks the chain: the child then
  has no parent, and `lint` reports only missing anchors.
- A field that only points at an ancestor (`same as SC-01`) inherits like an
  omitted one. Partial append or delete inside an inherited field is invalid.
- A reference to a named fixture, route, footprint or assertion set with parameter
  values is a complete value. Resolve it from the definition with those values,
  together with any condition the field states beside it.
- A variant row is the base scenario's whole path with one change. Apply the row's
  changed condition at the step it names. If it names none, apply it at the
  previous row's step. The row's expected results replace the base's Expected
  Results. The other steps still run, so the base's Observes still completes it.
- A row that names another variant as its starting state resolves from that
  variant first. A variant written as its own block resolves like any child.
- A row whose step, input or starting state cannot be told, or whose change makes
  the base's Observes unreachable, is a plan gap.

The parser reads only the English fact names. For an older plan with localized
labels, resolve by hand with the rules above. Priority, business-step IDs,
requirement links and `Covers` are optional. `Covers` lists inventory item IDs, as
a list item in a block or as the fourth column of a variant table. A block inherits
and replaces it like a fact; a row adds its cell to its base's.

## Block layout

- **Scenario IDs.** A scenario heading starts with its ID, and the ID has at least
  one hyphen: `SC-02`, `SC-02.B1`. The parser silently skips a heading such as
  `TC01 ...`.
- **One label per fact.** Label each field with its fact name exactly as the table
  spells it, in English, whatever language the prose uses. Two facts are two
  fields.
- **A field is a list item** under the scenario heading, such as
  `- **Actions**:`. A label outside a list item is an error.
- **Actions is a numbered list**, one operation per step (`1.` or `1)`). A condition
  or intermediate check sits on the step it gates. A limit on judging sits in
  Expected Results beside the result it qualifies.
- **Write clauses.** In State Footprint, start each written or external clause with
  `writes:`, `written:` or `external:`, and use the English lifecycle words. A write
  phrased another way ("creates an order") escapes the lifecycle check.
- **Each variant has its own stable ID** that starts with its scenario's ID
  (`SC-02.B1`). A table row is the base path run in full with one change: the
  changed condition and its complete Expected Results.
- **Variant tables.** The header's first cell is exactly `Variant`, and a fourth
  column, if any, is exactly `Covers`. Do not localize the header: the parser skips
  the whole table and reports the row IDs as unknown.
- **Step references.** Name the step as `step 2`, `steps 2–3` or `第 2 步`. The
  parser reads every such reference in the condition cell, so name only the steps
  the change applies to. Other phrasings are not read, and the row silently takes
  the previous row's step.
- **Child blocks.** A variant that stops early, uses a different fixture, or changes
  Actions, Preconditions, Observes, State Footprint or Capabilities is a child
  block that states those fields. `lint` warns `field-rewrite` when the child drops
  items of the parent's value; confirm that the drop is intended.
- **Undecided cases.** An undecided or blocked case is its own variant, with its
  `NEEDS-DECISION` or `BLOCKED` token beside its ID, so the base and its other
  variants stay ready.
- **Full fields.** A scenario states only the fields it defines, each in full. A
  field that adds to its parent's value restates the whole value; "same as the
  parent, plus ..." leaves the executor to merge it.
- **Named shared facts.** Define a fixture, route, footprint or assertion set that
  several scenarios share as a bold capitalized name with a digit, a hyphen or
  parameters, such as `**F1(sync)**` or `**R-BUY**`. Put a route's steps in a
  numbered list right after the name, at the start of the line. Reference it with
  values, as in `F1(sync=off)`. To take part of a route, name the steps after it,
  as in `R-BUY(item=A) steps 1–2`. An Actions value that takes a route's steps
  starts with the reference; anything after the steps is a remark and names no
  other step or route (PLAN-CHECK.md gives the exact grammar). The parser does not
  read a definition in another form.
- **Revisions** edit the field that owns the fact.

```markdown
### SC-02 <user action and intended outcome>

- **Preconditions**: <fixture and starting state>
- **Actions**:
  1. <action through the user's entry, with inputs>
  2. <next action on this path>
- **Observes**: <completion signal>; business threshold: none specified
- **State Footprint**: reads: <data>; writes: <data>, owner <run>, delete
- **Capabilities**: entry only
- **Expected Results**: <specific values or invariants>
- **Covers**: <inventory item IDs, when an inventory exists>

| Variant | Changed condition | Expected Results | Covers |
|---|---|---|---|
| SC-02.B1 | At step 1 use <alternative input> | <complete expected result> | <item IDs it adds> |
| SC-02.B3 | Use <another alternative input> | <complete expected result> | |

#### SC-02.B2 <alternative that ends at the first step>

- **Preconditions**: <branch fixture and starting state>
- **Actions**:
  1. <action, entry and inputs>
- **Observes**: <final observation>; business threshold: none specified
- **Expected Results**: <end state and required absences>
```

The template leaves out Oracle / Expected Authority and Implementation Evidence;
supply them on the scenario or a parent.
