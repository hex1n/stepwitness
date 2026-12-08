# Formal scenario plan format

Use this contract when writing a formal plan or resolving its scenario IDs and variants.
[plan-check](../scripts/plan-check/README.md) lints a plan against it and resolves its IDs.

## Effective scenario facts

Declare `Execution handoff: execution-anchors/v1` in the overview; localize the
label, preserve the token. Each executable scenario has a purpose and these
eight effective facts.

| Fact | Required content |
|---|---|
| Preconditions | Concrete starting state and inputs, or deterministic construction/selection rules; predecessor scenario IDs only where genuinely required. For a code change, the [reach](PLAN.md#1-establish-the-outcome-and-evidence) condition. |
| Actions | Ordered business actions through a source-backed entry or adapter, naming the stable operation and its inputs. |
| Observes | Final contractual observation and completion predicate. Record an approved product time threshold, or `business threshold: none specified`. For a code change, the reach probe. |
| State Footprint | Resources read, written, and external effects; `none` for an empty class. Every writable/external target names provenance or ownership and allowed lifecycle: `retain`, `restore`, or `delete`. |
| Capabilities | What preparing, judging, and cleaning up this scenario needs beyond the entry under test: access to build its fixtures, the probes its observations read, and what its footprint's lifecycle requires; `entry only` when the entry and its response settle all three. Execution selects against this, so a session lacking one blocks that scenario by name instead of discovering it mid-run. |
| Expected Results | Concrete values, errors, or invariants that distinguish correct from incorrect behavior. |
| Oracle / Expected Authority | Use the [verdict model](../run/RUN.md#verdict-model). Name the approved source, independent derivation or prior observation and its revision. Mark a first characterization as baseline collection. |
| Implementation Evidence | Locators supporting the entry, state, observation, and footprint; these establish mechanics, not business correctness. |

The first five facts are the execution anchors. Resolve business facts here; the
execution stage resolves live targets, credentials, commands, safety wait bounds,
owner markers, and cleanup implementations. Keep a known project command when it
is the stable entry interface.

When a harness exists (`.stepwitness/harness/HARNESS.md` or one the project commits), cite it for the
entry address, authentication, and identity mapping. State in the plan only the
mechanics the harness lacks or this plan overrides. Mark these for the run that
first [verifies the entry](../run/RUN.md#new-targets-and-entries).

## Scenario-tree inheritance

This is the one statement of how a plan's facts resolve; the planner writes to it.

Resolve shared fields from root to leaf: an omitted field inherits the value of
the nearest ancestor that defines it; a defined field replaces the whole value.
Partial append/delete inside an inherited field is invalid; a field that only
points at its parent inherits like an omitted one. A reference to a named fixture,
route, footprint, or assertion set with parameter values is a complete value:
resolve it from that definition with those values, together with any condition
the field states beside it.

A variant row is the base scenario's whole path with one change: the base's
effective facts, with the row's changed condition applied at the step it names, or
at the previous row's step when it names none (an input replaced, a step replaced,
or a step inserted), and the row's expected results replacing the base's Expected
Results. The other steps still run, so the base's Observes still completes it. A
row that names another variant as its starting state resolves from that variant
first. A variant written as its own block resolves like any child of the base. A
row whose step, input, or starting state cannot be told, or whose change makes the
base's Observes unreachable, is a plan gap.

Match a fact by its English name. An older plan may use one fixed localized label
per fact, and a merged label there supplies each fact it names. Priority,
business-step IDs, requirement links, layer-allocation tables, a formal ledger, and
`Covers` are optional annotations. `Covers` lists inventory item IDs, as a list item
in a block or a variant table's fourth column; a block inherits and replaces it like
a fact, and a row adds its cell to its base's.

## Scenario block layout

The plan's first reader is the executor, a fresh-context agent. It derives its
trigger from Actions, its probe and wait from Observes, and ownership from State
Footprint, selects and reports by ID, and resolves each block with the
[inheritance rule](#scenario-tree-inheritance). A fact it cannot find
by name is a fact it guesses, and a case without an ID is a result it cannot
record.

- **One label per fact.** Label each field with its fact name exactly as the
  table spells it. The names are identifiers the executor matches, so they stay
  in English whatever language the plan's prose uses. Two facts are two fields.
- **A field is a list item** under the scenario heading. Consecutive label lines
  without list markers render as a single paragraph.
- **Actions is a numbered list**, one operation per step. A condition or
  intermediate check sits on the step it gates; a limit on judging sits in
  Expected Results beside the result it qualifies.
- **Each variant has its own stable ID** (`SC-02.B1`) whenever it is executed or
  recorded separately. A table row is the base path run in full with one change:
  the changed condition and its complete Expected Results. The condition names the
  base step it replaces or follows, unless that is the previous row's, and gives
  the whole changed input; a variant that starts from another variant's end state
  names that variant. A variant that stops early, uses a different fixture, or
  changes what is observed, written, or needed (Actions, Preconditions, Observes,
  State Footprint, Capabilities) is a child block that states those fields. An undecided or
  blocked case is its own variant, its `NEEDS-DECISION` or `BLOCKED` token beside
  its ID, so the base and its other variants stay ready.
- **A scenario states only the fields it defines, each in full.** Inheriting is
  leaving the field out, so a one-step scenario is a heading and a few lines. A
  field that adds to its parent's value restates the whole value; "same as the
  parent, plus…" leaves the executor to merge it.
- **Shared facts sit on the nearest parent, named when reused.** Name a fixture,
  route, footprint, or assertion set that several scenarios share, with the
  parameters its variants change, and reference it with those values, as in
  `F1(sync=off)`, beside any condition the field adds. A reference keeps the
  entry's other eligibility conditions and the journey's shared assertions in
  effect where retyping would drop them.
- **A revision edits the field that owns the fact**, including a repair from the
  delivery check.

Fill placeholders from the project. The parent supplies State Footprint,
Capabilities, Oracle / Expected Authority, and Implementation Evidence.

```markdown
### SC-02 <user action and intended outcome>

- **Preconditions**: <fixture and starting state>
- **Actions**:
  1. <action through the user's entry, with inputs>
  2. <next action on this path>
- **Observes**: <completion signal and applicable business time threshold>
- **Expected Results**: <specific values or invariants>
- **Covers**: <inventory item IDs this path exercises, when an inventory exists>

| Variant | Changed condition | Expected Results | Covers |
|---|---|---|---|
| SC-02.B1 | At step 1 use <alternative input reaching step 2> | <complete expected result> | <item IDs it adds> |
| SC-02.B3 | Use <another alternative input> | <complete expected result> | |

#### SC-02.B2 <alternative ending at step 1>

- **Preconditions**: <branch fixture and starting state>
- **Actions**:
  1. <action, entry and inputs>
- **Observes**: <terminal observation and applicable business time threshold>
- **Expected Results**: <end state and required absences>
```

Add priority, step IDs, and `Requirements` links when they aid selection or
traceability; a handoff is complete without them.
