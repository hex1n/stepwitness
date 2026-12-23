# Deliver the result

Write one report per run, `{yyyymmdd}-{feature}-e2e-test-report.md` in the run
directory. Write the report as the run proceeds, so an interrupted run still
leaves its facts.

If the environment refuses to write a report or issue record, put its full text and
path in the reply. State the refusal, and keep writing the other files. One run had
its finding list refused, then wrote neither its report nor its issue records.

Keep the report to one page, about 80 lines: the parts below, one line per item.
Two real reports ran to 187 and 211 lines. The same finding appeared up to four
times in each: in the opening, in the findings, in the pending decisions and in a
script list. Write each fact once and refer to it by its ID.

Put each item-by-item table in a file in the run directory. The report gives the
table one line: its conclusion and its path. Such tables are:

- the read-only confirmation of the automatic queries;
- the scenario table in `delivery/facts.md` when the inventory has scenarios.
  Link the table and explain missing links, missing evidence and limited checks.
  Read each row first: does the asserted value say what the expected result says? If
  not, correct the case from its source and run it again.
  Keep this run separate from the feature's history.
- the verdict of each scenario or comparison ID;
- the coverage of each inventory item;
- the full finding list, when the report lists only part of it.

A report that held these tables ran to 135 lines.

## Close before delivery

A formal delivery is one that `results close` produced or checked. The tool
reconciles the request with what the tools left in the run directory.
RESULTS-FORMAT.md has the run file, the command and its output.

- Keep `run.json` in the run directory from the first step. It holds the request
  as the user put it and the layers that it names. It also holds the inventory,
  and each environment and entry used. Add to it when a fact changes. Give a
  reason for anything that you leave out.
- Run `close --preview` before you write the report. Run it also when the state of
  the run is in doubt. It prints the counts, the reach of each operation and the
  attempts. It also prints three lists: gaps, unfinished work, and facts that the
  report must state.
- To close a gap, do the missing work through the tool that produces its evidence.
  If a gap stays, put it into the report as printed.
- Before the final close, run each case that you meant to run and that has not run
  yet. State each item that stays unfinished in the report, with its reason.
- Do not write the conclusion, the counts or the coverage. `close --final --report
  FILE` writes them at the head of the report, from the evidence. The same block
  opens `delivery/facts.md` at every preview.
- The close refuses a report with a conclusion heading of its own, or with a claim
  such as "all passed" or "ready to release" that the evidence denies. Name what
  passed by ID, by number or by its part ("the read cases passed"). The tool knows
  a few such phrases, and compares a claim about a part at most by its number.
  Read your text against the block.
- After the final close the directory is sealed. Put later work into a new run
  directory.
- If the tool cannot run, give the observations and the analysis you have. Name
  each part of the acceptance that you did not complete. That reply is not a
  formal delivery. Say so.

Six interface runs delivered reports written by hand from manual calls. Each
report looked complete, and none had runner results behind it. The gaps showed
only when the user asked.

## Report parts, in this order

| Part | Content |
|---|---|
| Conclusion | Written by the close: the outcome in one sentence, the counts, what failed, what was not verified, the gaps. Leave no place for it. |
| What it means | What works for the user and what does not, the impact, and the next action or decision. Do not repeat the counts. |
| Run context | One or two lines: the environment and the build or source identity that ran; the selection and exclusions; any plan, expectation file or earlier report used, with its path and hash. |
| Verdicts | One line per group of IDs that share a status and a cause: the status, the expectation source, the number of IDs, and the path of the per-ID verdicts. Add the expected and actual values where they disagree. List each normalization, including every `hidden by compare rules` line, with the source that approved it. |
| Findings | One line per finding, numbered: the symptom, its class, where it departs, the evidence path. Tool and process problems go in the same list with category `tooling`. With more than ten findings, list only those that need a fix or a decision that changes the conclusion, and give the path of the full list. |
| Pending decisions | Three groups, each item with its default answer: those that block further work, those that change only the conclusion, and those the default already handles. Cite finding numbers; do not restate the findings. |
| Data left | Each record the run created, by class, with the declared and the actual quantity; the cleanup and its read-back result; anything left and why. A read-only run states that it changed no business data. |
| Cost | One line: wall time and the number of calls. Keep any per-phase detail in the run directory. |

## Counts

- The conclusion counts this run. Report the current cross-run status separately
  when relevant. A repeat's comparison describes only what the repeat ran.
- Group the failures by cause before you count them, and give each cause its
  number. In one comparison, 31 of 44 failures were the same difference, and the
  bare count read as 44 problems.
- The untested items go in the coverage file. The results merge sums several results
  files into these counts. It counts a scenario ID twice when the ID appears in two
  files, so give each ID to one file only.
- Preserve status tokens, IDs, commands and quoted evidence in their original
  spelling. Write the prose in the user's language.

## Issue records

Create a local issue record for a finding that someone else must fix, or that must
be tracked across runs: `issues/{id}-{short-slug}.md` in the run directory. Link it
from the report, and link it back to the run and its evidence. List other findings
only in the report. Do not create issues on a remote tracker.

## The reply

Start with the bold sentence of the conclusion, word for word. Then give its counts,
each failure, each gap and what was not verified. A check outside the close, such as
an offline recheck that passed, does not replace them. One reply said that 94 of 94
passed, and its run was `unverifiable`. Another said that all 34 checks passed, and
not that 6 of 17 operations and most scenarios had not run.

Then link the report. State each finding, each difference that was normalized or
excluded, each blocker, and the data left.
