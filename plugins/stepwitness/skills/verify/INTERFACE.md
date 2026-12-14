# Interface run

Verify a business outcome through its HTTP/RPC or service entry: what the
interface returns, how it compares with a reference, and what it stores.

## Before the first call

On a shared environment, trace each query in scope from its entry to the data
layer before you call it, and ask one question: does it write? A list query on a
real service refreshed a status on every non-empty page. A query that writes, or
whose trace you cannot finish, is a state-changing operation under the four
properties.

## Scope and cases

- Write the inventory: one item per operation in scope, with a stable ID.
- The case table is what the run executes. Each case names the operation, its
  input class (positive, rejection, boundary) and its expectation. State an
  expected value only where it differs from the reference or where there is no
  reference. It does not stand in for the formal plan that an approved write gets.
- The report gives tested out of total per operation and lists the untested ones.
  A final report once gave only scenario counts, and the user had to dig out which
  operations were never called.

## Running cases

Run the cases on the bundled interface-check runner through a project adapter. It
writes the shared `scenario-results/1` format.

- `--allow-writes` opens writes for the whole run. Use `--grep` to select only the
  cases whose four properties hold, or that the user authorized.
- After a write, read back the stored state for the selected record and for an
  unselected one. A success response alone does not show what was stored.

## Comparison with a reference

- Compare the target and the reference on equivalent inputs at the requested
  boundary. Include the business error, the payload and the stored effect the
  contract covers.
- Normalize only approved differences, in the adapter or in comparison rules. List
  each normalized or excluded difference in the reply.
- A material difference fails the comparison, even with identical HTTP statuses.
- A rejection the contract expects on both sides is ordinary agreement.
- If both sides show the same evidenced business fault, the comparison passes.
  Record the fault as a separate finding, and count that pass as a subset of
  `passed` in the report.
- When the records show the same fault intermittently on both sides, judge the
  affected field `unverified`. Record the fault as a finding, and compare the other
  fields as usual. In one run, repeated calls with the same input dropped one field
  at random on both sides. A single comparison caught it on one side only and
  counted it as a target difference.
- An unavailable reference leaves the comparison `blocked`. Two failed probes never
  establish agreement.
- Judge a separate requirement for working behavior, such as a field only the
  target has, against its own expectation source.
