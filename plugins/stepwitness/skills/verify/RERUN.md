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
2. Check what the repeat may write, as "Writes" says. Then run the `rerun` command
   that `results status` prints. Give it the request as the user put it. It makes
   the run directory, runs the saved case tables with their write cases, then the
   scripts of `repeat.json`. It writes `comparison.md` and prints the preview of the
   close. It repeats the widest saved selection, not a later run of a part. If it
   names saved cases that it did not run, state them in the report or run them too.

   If it stops because a read of a shared target has no trace, follow each
   operation that it lists from its entry to the data layer. Save the printed
   rows with what you found. Then run the command again with `--effects FILE`.
   Later repeats reuse these traces. Trace again when the entry, the environment
   or the stores have changed.

   For an incremental request, add `--affected`. Check that the saved
   assertions still express the current expectations. The command selects
   the cases, reads and writes, for changed or unresolved scenarios within the
   saved scope. Review newly added IDs separately, even when the old filter matches.
   It includes linked checks that need to run together. If no case
   qualifies, report what remains open and stop the repeat. For a fresh
   verification after a fix or an unconfirmed deployment, run the full
   saved selection. A change in the system alone can escape detection.

3. For a scenario plan, read the scenario rows in `comparison.md`. An
   edit to the scenario or its dependencies can make the earlier verdict
   unavailable. A case that was edited, or that expects something else, stands under
   "Case or expectation changed" with its earlier status. Its new verdict can come
   from that change. Say so in the report. Unselected scenarios have no new verdict. When the entries or dependencies differ, the two results
   do not show that a defect was fixed. Check the evidence of each case
   that did not pass. Name the cause.
4. Run each check that the output lists under "Not run in this run directory yet",
   in that directory. The harness gives its call. If you leave one out, give the
   reason under `prior.notJudged` in `run.json`. A check under "Left out" stays out.
   Offer it to the user as separate work.
5. Settle what the output lists under "Open on the systems" and "Held back". If it
   lists a gap, close it as printed. Then run `close --preview` again. It also writes
   `comparison.md` again, with what ran in the directory since.
6. Write the report and deliver it with the command that the output ends with.

## Writes

A repeat sends the saved write cases again, on a ledger and under a scope of its
own. Before it runs, read the traces of those operations in the saved `effects.json`
against the code that runs now. Give each row that changed with `--effects FILE`.

| The operation | The repeat |
|---|---|
| Nothing it touches is shared | Sends it on the `local` basis. |
| It touches something shared, a delivered run of the feature fixed a scope for it, and the target is stated not to be restricted | Sends it without asking again. The new scope names the earlier one. The target, the entry, the landings, the record rule and the limits must be the same, and what stood behind that scope must be unchanged: the reply, the plan, the project's rule and the guards. |
| Any other, such as a new operation, a raised limit or a changed trace | Holds it back as a first write. The case is `blocked` with its reason, and the rest goes on. Clear the reason as WRITE.md says. Then run the printed command in the same run directory. |

- Each repeat creates records again, up to `limits.creates` of each operation. They
  stand on the target until the cleanup. The output gives the number before it sends.
- An attempt of an earlier run with no known outcome holds its operation back. Read
  the actual state first.
- Production and restricted targets need the user's direction for this repeat, as
  SKILL.md says. Without it add `--reads-only`. `"restricted": true` on such a target
  in `run.json` keeps every repeat from writing there by itself.
- When no run says whether a shared target is restricted, its writes are held back
  and the rest goes on. Read what the project says about that environment, or ask the
  user. A name such as `test` does not settle it. If it is not restricted, run the
  command again with `--unrestricted ENV`. The new run records the answer, and later
  repeats write there directly.

A cleanup often lives in a script of the project. List it in
`scenarios/{feature}/repeat.json`, and the command runs it last, also when a case
failed or the repeat stopped on an error. Its script saves the state of a record that
a failed case used before it removes the record. RESULTS-FORMAT.md, "Scripts of a
repeat", has the file. With no such script, the output names each record that stays
and how to remove it. Remove it, record that, and add the script for the next repeat.
A repeat that was killed leaves the same facts on its ledger. Go on in its directory.

## Limits

- Do not change an expectation to make a case pass. The comparison names a case
  table that changed since the earlier run.
- A fix needs a comparable pass of the failed case on the deployed system.
  Keep the entry and its dependencies the same. A different entry is a new
  observation. List limited checks as such, even when the comparison passed. If the version that runs is not on record, say so.

## The report

Write it in the user's language, in at most 40 lines. Do not copy the tables of
`comparison.md` and `delivery/facts.md`. Link them. Give:

- what the result means for the user. The close writes the conclusion itself at the
  head: leave it out
- what is fixed, what still fails and what fails for the first time, by cause and
  not by case, each with one evidence path
- what stays untested, unlisted or tested only with stand-ins, from
  `results status`
- the environment and its version, and the data left

The reply starts with the bold sentence of that conclusion. Then it gives the same points in a
few lines, and the path of the report.
