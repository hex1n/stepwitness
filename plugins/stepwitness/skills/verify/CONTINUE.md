# Continue a prior run

Read the previous, delivered report. When it cites a plan, read that plan and
execute it; a missing cited plan is a gap. When the run had no plan, recover its
scope, expectation sources, IDs, steps, evidence and remaining work from the
report, the original request and its repeatable checks.

Create a fresh run directory, and link and pin the sources you use. Keep the
earlier IDs, so a finding or scenario keeps its number across runs. Keep the
earlier evidence and the earlier report unchanged. Carry forward the user's
overrides and every open data obligation: before you create or reuse data, read
the retained IDs, cleanup commands and do-not-clean items.

## Choose the scope

- A repeat or fresh verification: rerun the requested scope, including what passed
  before.
- Finish the remaining work: resume the outstanding items, including in-scope items
  the earlier run never selected. If none remain, say so.
- Verify a fix: select the earlier `failed`, `blocked` and `unverified` items, plus
  the dependents that use the fixed behavior. Name the affected dependents the
  requested scope leaves out, and do not claim them as checked.

## Judge the fix

- Before judging a fix, show that it is loaded where the run executes: the
  expected version, the loaded source or build, or a behavior only the fix
  produces.
- An earlier failure becomes `passed` only with this run's own outcome and
  evidence. Record the new status beside the earlier one.
- Rerun a repeatable check from its own directory. If its inputs or expected values
  live only in an earlier run directory, move them beside the check first.
- A missing baseline leaves a comparison open. Never build a baseline from the new
  response.
