# Scenario plan

The scenario plan of a feature lists every scenario that must hold, before anything
runs. A count of operations does not show it: one feature had all 14 of its
operations on the list and still missed nine main scenarios. The user found them by
asking. The formal plan in PLAN.md is another thing. It guards an approved write.

## When

Write the plan, or bring it up to date, in these cases:

- the feature has no plan yet, and the request is about the whole feature
- the request is a regression of a whole feature
- a requirement changed after the plan was written
- the user asks what is covered

A check of one named point needs no plan. Add its scenario to the plan when the
feature has one. A repeat uses the plan as it stands.

A feature has one plan, `scenarios/{feature}/inventory.json`. Extend it in place. Do
not start a second list in another directory, and do not shorten it for one run.

## 1. Collect what must hold

Read these three sources before you list a scenario:

1. **The requirement.** Take each statement of a result from the whole text and the
   contract. Do not stop at the acceptance section.
2. **What was decided later.** Read the commits, the decisions of the user, and the
   configuration, templates and data scripts of the release. The later statement
   wins. Correct each saved case that still expects the earlier one.
3. **What the change touches.** For each table, field, shared function and contract
   that changed, find its other writers and readers. These include jobs, other
   entries and flows that existed before.

Put the statements into `clauses` of the basis, each with an ID. If the source numbers
its statements, keep its numbers in `no` and its highest number in `total`. Do not join
two numbers into one statement. A number with several results has several IDs. One plan
turned 24 numbered criteria into 13 statements, and one main scenario was lost. If a
source numbers nothing, such as a diff, write `"numbered": false`.

## 2. List the scenarios

Go through the six views. A view asks for its scenarios even when the requirement
does not name them.

| View | Ask |
|---|---|
| `flow` | What does each actor do from the entry to the last effect? Include the step that uses the result in another place, such as another client or a job. Include the value that a later step takes from an earlier response. |
| `input` | For each input: which classes are accepted, and which are rejected? Take each expected limit and format from the requirement. The code shows which edges to try; a limit that only the code holds is a question for the user. Include the empty value, the duplicate, the mixed batch, and the volume of real data. |
| `rule` | Which rules, error codes and independent conditions decide the result? Which one wins when two apply? Choose data where "all of them" and "any of them" differ. |
| `state` | Which states exist, and which steps change them? Include the way back, the change of an owner or a key, the fallback from one level to the next, a repeat of the same request, two requests at once, and a new record after a deletion. Read back each column that a write sets. |
| `failure` | What happens when each dependency fails, times out, or returns nothing or only a part? What remains after an interruption, and what does a retry do? |
| `impact` | Which existing behavior shares the changed data or code and must stay as it was? Which jobs fill the new data? What does a rollback leave? |

If a view has no scenario, give the reason in `notApplicable`.

**Combinations.** Start from one accepted base case. Change one input at a time
through its other classes. Test each rejected class alone. If up to three inputs act
together, test every combination that is possible. If more do, test every pair.

**Keep the list short enough to read, and shorten the scenarios, not the statements.**
Values with the same expected result are one
scenario: write them into its name, such as "ID missing, not a number, or too long".
One scenario can serve several statements. Keep two scenarios apart when their
results differ. A trial without this rule listed 208 scenarios. Lists of about 110
held the same main conditions.

## 3. Write each scenario

A scenario is an inventory item of the kind `scenario`. RESULTS-FORMAT.md,
"Inventory", has the fields.

- `name` states the condition, not the operation: "own level has no pool, the level
  above has one", not "query candidates".
- `expect` states the result that is read and its value. If no source gives the
  value, write `NEEDS-DECISION` and ask the user.
- List the inventory IDs of the page controls and operations that the scenario
  exercises in `controls` and `operations`. Keep their names, `triggers` and
  `call` on the corresponding inventory items. Use an empty list only when
  that kind does not apply. Leave a link unknown until there is a basis for it.
  Update the same scenario when exploration reveals the control or operation.
- Before choosing checks, read the source again. For a compound result,
  list each part that could fail independently in `outcomes`. Give it a
  stable `id` and write the observable value in `text`. For instance, a job
  may finish with all the requested items in the wrong order. Membership
  and order need separate results.
- In `requiredChecks`, give each case and check the `outcome` ID it tests.
  If a case serves several scenarios, bind its checks in each scenario.
  Keep a result on the list even if it has no check yet. The plan will
  show the gap. Never build the list by copying the checks. The tool
  cannot detect a result omitted from both lists.
- When revisiting an older plan, split the changed compound results using
  the source. Keep IDs stable when only the execution order changes.
- Set `first` on the scenarios to run first: the main flow, and those whose failure
  costs the user most. The user reads these one by one.
- Keep a scenario that you cannot run now, or that waits for a grant. It stays open.
  A run gives the reason in `scope.exclusions`.

## 4. Show the plan, then run

Run `node scripts/results/cli.mjs plan --feature NAME`. It names each statement and
each view with no scenario. It writes the plan as a page for the user,
`scenario-plan.md` beside the inventory.

Before the first call, show the user the number of scenarios per view, the scenarios
marked `first`, the open decisions and the link. Ask what is missing. Continue with
the scenarios that need no answer. Add what the user names to the plan.

Each case of a run names its scenarios and the operations it exercises in
`covers`. A case that covers several scenarios cannot tell which one made a
particular call. Keep the cases separate when the distinction matters.

Show the table in `delivery/facts.md` for this run. Use `results status
--feature NAME` for the feature across runs. In the reply, state how
many scenarios the plan has, how many passed, and which were not tested, right
after the conclusion.
