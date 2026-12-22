# Run saved checks again

Use this file when the user asks for a fresh verification of a feature that has a
delivered run. Typical requests follow a fix or a deployment. For such a repeat,
this file replaces the files of the layer row. Leave this route when the request
adds something that the saved checks do not cover. Then follow the layer row for
that part, in the same run directory.

## Steps

1. Read the output of `results status`. Under "Open", find what was never listed,
   never tested, or passed only with stand-ins. A rerun of the saved checks does
   not close these items.
2. Run the `rerun` command that `results status` prints. Give it the request as
   the user put it. It makes the run directory, runs the saved case tables, writes
   `comparison.md` and prints the preview of the close.
3. Read the evidence of each case that did not pass. Name the cause.
4. Run each check that the output lists under "Not run by this command". The
   harness gives its call. If you leave one out, give the reason under
   `prior.notJudged` in `run.json`. A check under "Left out" stays out. Offer it to
   the user as separate work.
5. If the output lists a gap, close it as printed. Then run `close --preview`
   again.
6. Write the report and deliver it with the command that the output ends with.

## Limits

- The command sends no write. It skips each write case. A write follows
  "Authorization" in SKILL.md and the write boundary. Do not run a skipped write
  case on a shared environment without its approval.
- Do not change an expectation to make a case pass. The comparison names a case
  table that changed since the earlier run.
- A fix is shown by a case that failed before and passes now on the deployed
  system. If the version that runs is not on record, say so.

## The report

Write it in the user's language, in at most 40 lines. Do not copy the tables of
`comparison.md` and `delivery/facts.md`. Link them. Give:

- the first line of `delivery/facts.md`, and what it means for the user
- what is fixed, what still fails and what fails for the first time, by cause and
  not by case, each with one evidence path
- the counts of the statuses
- what stays untested, unlisted or tested only with stand-ins, from
  `results status`
- the environment and its version, and the data left

The reply starts with the status of the close. Then it gives the same points in a
few lines, and the path of the report.
