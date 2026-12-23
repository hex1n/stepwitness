# Interface run

An interface run verifies a business outcome through its HTTP/RPC or service
entry. The outcome covers what the interface returns, how it compares with a
reference, and what it stores.

## The path

When the project's harness has an adapter for the entry, an interface run is five
steps:

1. Create the run directory and write `run.json`. RESULTS-FORMAT.md has its fields.
2. On a shared environment, trace each query in scope and write `effects.json`
   ("Before the first call").
3. Write the inventory and the case table ("Scope and cases"). Put the path of the
   inventory into `run.json`.
4. Run the cases on the runner. Use the `id` of `run.json` for `--run-id` and the
   `environment` of its target for `--target`. The harness recipe names the
   adapters file.

   ```
   node scripts/interface-check/cli.mjs run --cases FILE --adapters FILE --inventory FILE \
     --out RUN_DIR/interface --run-id ID --target LABEL
   ```

5. Run the preview. Close the gaps that you can. Run each case that you meant to
   run and that has not run yet. Write the report. Then run the final close.

   ```
   node scripts/results/cli.mjs close --run RUN_DIR --preview
   node scripts/results/cli.mjs close --run RUN_DIR --final --report FILE
   ```

If the harness has no adapter for the entry, write one first. INTERFACE-CHECK.md
has a minimal adapter around a client that the project already has. Record its
recipe in `.stepwitness/harness/`. The project pays that cost once.

Do not call an operation under test by hand and then write its verdict yourself.
Such a call leaves no evidence that the tools can check. Six runs delivered such
reports, and none had runner results behind it. Call an operation under test by
hand only to diagnose. Do not count that call as a case.

## Before the first call

On a shared environment, trace each query in scope before you call it. Follow it
from its entry to the data layer. Ask one question: does the query write? A list
query on a real service refreshed a status on every non-empty page. If a query
writes, or you cannot finish its trace, treat it as a state-changing operation.
The four properties then apply, and the run is no longer read-only.

Put each trace into `effects.json` of the run directory: the operation, the path to
the data layer, and whether it writes (RESULTS-FORMAT.md, "Effect facts"). The
runner sends a call to a shared target only on such a trace, whatever the `kind` of
its case. Without one, the case is `blocked` and the runner prints the rows to
fill in. Do the trace before you fill them in: the runner cannot tell a trace from
a guess.

## Scope and cases

- If the request covers a whole feature, the scenario plan comes first. Each case
  names the scenarios that it shows in `covers`, next to its operation.
- Write the inventory: one item per operation in scope, with a stable ID. Give
  its `basis`: the source of the scope and the total that the source gives. Give
  each item its `call`, the operation name that the adapter receives. An operation
  then counts as tested only when a case called it.
- The case table is what the run executes. Each case names the operation, its
  input class (positive, rejection, boundary) and its expectation. State an
  expected value only where it differs from the reference or where no reference
  exists. The case table does not stand in for the formal plan of an approved
  write.
- Keep the inventory and the case table in `scenarios/{feature}/`, not in the run
  directory.
- The report gives tested out of total per operation and lists the untested ones.
  A final report once gave only scenario counts. The user had to dig out which
  operations were never called.

## Running cases

Run the cases on the bundled interface-check runner through a project adapter. The
runner writes the shared `scenario-results/1` format. Give the run its ID with
`--run-id`. The results then carry a receipt.

- `--allow-writes` opens writes for the whole run. It is not an authorization. Use
  `--grep` to select only the cases whose four properties hold, or that the user
  authorized.
- A creation says where its answer holds the new ID (`createdId`), and the script that
  removes the records is listed in `repeat.json`. A repeat then runs whole by itself.
- Each runner command writes its own `results.json`. Give each command of a run
  its own `--out` directory. The delivery reads all of them.
- After a write, read back the stored state for the selected record and for an
  unselected one. A success response alone does not show what was stored.
- To diagnose an intermittent failure, run the retry into another output directory
  with the same scenario ID. The delivery counts the scenario once and lists both
  attempts.

## Comparison with a reference

- Compare the target and the reference on equivalent inputs at the requested
  boundary. Include the business error, the payload and the stored effect that the
  contract covers.
- Normalize only approved differences, in the adapter or in comparison rules. List
  each normalized or excluded difference in the reply.
- A material difference fails the comparison, even with identical HTTP statuses.
- A rejection that the contract expects on both sides is ordinary agreement.
- If both sides show the same evidenced business fault, the comparison passes.
  Record the fault as a separate finding. Count that pass as a subset of `passed`
  in the report.
- If the records show the same fault intermittently on both sides, judge the
  affected field `unverified`. Record the fault as a finding, and compare the
  other fields as usual. In one run, repeated calls with the same input dropped
  one field at random on both sides. A single comparison caught the drop on one
  side only. The run counted it as a target difference.
- An unavailable reference leaves the comparison `blocked`. Two failed probes
  never establish agreement.
- Judge a separate requirement for working behavior against its own expectation
  source. An example is a field that only the target has.

## Changing an expectation

- Change an expected value, a baseline, a reference or a comparison rule only for
  a new approved source or an explicit user override. The workspace is not under
  version control, so nothing else keeps the earlier expectation.
- Record each change in the run file's `expectationChanges`, with the scenario,
  the check and the reason. `results close` compares every check with the last
  delivered run of the feature: a change without its entry is a gap.
- The ID of a record that the run created needs no entry when the ledger holds it:
  register the record, then expect its ID. The close compares such IDs by what created
  them. An expectation that also changes in another part still needs its entry.
- A value that each run reads afresh needs no entry when the script puts it in with
  `s.read`. INTERFACE-CHECK.md, "A value that the run reads itself", says how. The first
  run after that change needs one entry for each check, because the form of the
  expectation changed. A query by a run marker stays the same question only when the
  marker has the form that WRITE.md gives.
- A new expectation that equals what the target returned where the check failed
  before needs `approvedBy`, naming where the user approved it. Moving an
  expectation to the result it contradicted hides a defect unless the user
  decided that the result is right.
