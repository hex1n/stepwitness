# Page run

A page run answers two questions, in this order:

1. What is wrong with the page that nobody wrote down? Explore the real page within
   a timebox to find it.
2. Does what was promised hold? Judge the requests that exploration recorded
   against sourced expectations.

Checks built only from the documents look only at what the documents say. On one
page they found 2 problems; free exploration of the same page found 6 to 9,
including a failure the page never told the user about.

The sections below are in run order. "Page driver" and "Journey rules" apply to
every step that touches the page.

## 1. Confirm that opening is read-only

Before the page first opens, list the queries it sends by itself: on entry, and on
switching each tab or view. Take them from the contract, the client's call sites or
the driver's registry of reads and writes. Trace each query from its entry to the
data layer to answer one question: does it write?

- A query that writes back a status, a counter or a mark is a state-changing
  operation. Settle it under the four properties before the page opens.
- A query whose trace you cannot finish counts as state-changing.
- When the sources cannot list every automatic query, confirm the ones you can
  list. After the first open, trace each query that was not on the list before the
  next step. If its implementation is outside the code at hand, it stays
  unconfirmed; name it in the report.
- Trace a reference page's queries the same way. Register one that is proven
  read-only as a read with the write gate, and cite the trace. The gate blocks an
  unregistered read, and the reference page then does not open.

## 2. Scope and its denominator

- Take the in-scope pages from the deployed client: its routes, menus and bundled
  operations. A document's completion status never narrows the scope; a document
  that said "done" once made a run skip 7 of 11 tabs.
- Write the inventory: the operations of the deployed client and the controls the
  pages actually show. Take the controls from the accessibility snapshot, walked
  through the page's states: each tab, the actions that appear when a row is
  selected, and a dialog's fields once it opens. Add the controls that exploration
  reveals later. Count a control when operating it changes what a request means.
  Remove duplicates.
- Reconcile the contract with the page in both directions: each request field the
  contract lists against the control that sets it, and each counted control
  against its field. Record each mismatch for exploration to confirm. Both arms of
  a comparison missed a documented field that had no control; this check found it.
- Record an operation with no reachable control, or a planned control the page
  lacks, as a finding.

## 3. Page driver

The project's driver gives the page's Drive and Evidence recipes in the harness.
It has these duties:

- It reads by default: the write gate blocks write requests at the request layer.
  A write passes only with an explicit switch, an allow list that names each
  operation, and a validation function per operation. The function checks the
  request's identifiers against this run's registered data, the protected objects
  and the declared quantity.
- A form step runs dry first: fill it in and submit it under the read-only gate.
  The blocked request is the evidence of what that control sends, and it is not a
  write. Run dry only the controls whose effects stay on this run's own data.
  When client-side validation or an upload stops the form before it sends, the
  request's shape stays uncovered; name what would cover it.
- The capture records every request of the session. Before a claim rests on a kind
  of call being absent, show that the capture records a known request of that
  kind. A capture once kept only an allow list of paths, and a claim of "no call
  to the earlier operation" rested on it.
- Keep request and response bodies as evidence. Remove headers, cookies and
  secrets from every capture you carry out, and scan each file for secrets.
- Exploration uses an interactive session: each action returns the page's state at
  once. The session stays read-only throughout. It offers no way to send a request
  or run code outside the browser. It keeps request headers out of its output; the
  explorer reads parameters and responses from a capture without headers. It
  counts down the timebox.

If the driver lacks one of these duties, name the gap before exploring.

## 4. Explore within a timebox

Set and state a timebox before starting. Make it long enough to reach every scope
item once and try its edges. Walk the page under the read-only gate, and write each
anomaly down the moment you find it: the session can be stopped at any time.

From the actor's entry:

- Record the default state: the requests sent, the columns, the controls.
- Operate each counted control once with a non-empty value, then restore it.
  Prefer a value the page already shows, so the result should not be empty. Users
  found two date-format defects before a run did, and every filter that a run
  exercised turned up a problem.
- Try the edges: the last page and beyond, each page size, a value with no match,
  clearing and querying again, one action twice in quick succession.
- Make a request fail, and watch the page.
- At every step, watch what the user sees:
  - whether the page tells the user about a failure;
  - whether indicators (sort arrows, selection, counts, current page) agree with
    the request and the result;
  - whether a reset returns both the display and the request to the defaults;
  - whether one thing has one name and one format everywhere;
  - whether the displayed values match the response.
- With a reference page, repeat the actions there and compare what the user sees.
  When the reference page opens, an interface replay does not replace this step: it
  compares only responses. One run replayed only the interface, and two display
  findings stayed awaiting comparison.
- Confirm each contract-control mismatch from the scope.
- Record a control that would change data this run does not own. Do not operate it.

Keep exploring while scope items remain unreached and time remains. Two explorers
stopped early with items left; one said time had run out at minute 29 of 40.

The anomaly list gives, per item:

- a one-line symptom;
- steps from the page entry that reproduce it;
- the request and response at that time, with their place in the capture;
- what the page showed;
- what it should be, with its source: the contract, the reference page, or common
  sense, named as such.

Mark uncertain items as uncertain. The list ends with the scope items reached, the
items not reached and why, the IDs of the controls operated, and the time used.

The page facts give how each control is located and operated, sample data that
gives non-empty results, and the default request parameters. A write script is
built from them.

### A separate exploring session

When another session explores, its brief holds: this section, the dry-run rule from
"Page driver", the scope, the contract, the timebox, and the two output paths. It
holds no write instructions. When it ends before the timebox with scope items left,
find the reason in its record. The reason is its own choice or an outside stop,
such as a usage limit or a crash. A launcher once recorded such a stop as a normal
end. Once the cause clears, resume the session from where it stopped, or explore
the unreached items yourself. Report what neither covers as uncovered, with the
reason.

## 5. Judge on the capture

- Write field rules for each operation in scope from the contract, each with its
  expectation source. Keep a reference page's requests out of the target's
  verdicts and coverage. The capture adapter marks each of them `reference`. An
  operation that only the reference page sends can be marked `reference` in the
  rules instead. Unmarked, they count as the target's own requests.
- Convert the exploration's capture with the project's adapter, and run
  capture-check. Before you read its verdicts, settle the operation names it lists
  as unmatched, and check its `requests by side` lines: a reference page's requests
  counted as target requests mean the marks are missing.
- One rules file judges the whole run's request shapes, parameter formats, fields
  that never carried a value, fields seen with more than one type, and error
  responses. Do not write a script per filter for this.
- Judge a filter's result count or members by SKILL.md's independent-source rule.
  Derive them from the data source, or take the reference's result for the same
  parameters.
- Count control coverage from the controls the explorer operated. List their IDs
  in a file, and run `node scripts/results/cli.mjs reached` on it. Merge its output
  with the capture-check results. When exploration ends with items unreached,
  operate them yourself or give each its reason in the coverage file. One explorer
  stopped itself with 5 minutes left, and 22 controls stayed unreached with no
  reason and no second pass.
- Run capture-check and the merge against the same final inventory, with the
  controls that exploration added. One run judged against 46 items and merged
  against 62, so its counts did not agree.

## 6. Falsify findings before reporting

Check each anomaly, each rule mismatch and each group of error responses once
against the contract and the source, and give it a class as the "Findings" rule in
SKILL.md says. Then name the first of the three points where the step departs:

| Where it departs | Class | Category |
|---|---|---|
| The action sent no request: control not found, timeout | Script drift | `tooling` |
| The request went out with the wrong shape | Page defect | `product` |
| A valid input got an error response | Backend defect or environment problem | `product` or `environment` |
| The response is right and the display is wrong | Page display defect | `product` |
| The write gate blocked the request | Blocked by the gate, not drift | none |

## 7. Writes on own data

When the scope holds writes whose four properties all hold, a script runs the write
journey. Explore first, read-only; nobody writes interactively.

- The script holds only operations whose four properties all hold, all on this
  run's registered data.
- It carries the allow list, a validation function per operation, the declared
  need for each class of data (how many, and why), and an expectation file.
- It cleans up and reads the deletion back.
- You can start it while exploration is still running, from the page facts written
  so far.
- Its capture joins the exploration's capture for judging.

## 8. Scripts for what reruns

Script only three things. Read-only checks rest on the capture.

- A write journey, which must run as declared.
- The reproduction of a defect that will be fixed, so the same script judges the
  fix.
- A check that every new build must pass again.

For each script:

- One file per scenario, named by its scenario ID. It lists the business steps in
  order and runs the whole path in one browser session. Helpers wrap how one
  control is operated; the order of business steps stays in the scenario file.
- The file runs three ways: dry, write, and cleanup. Cleanup deletes the records
  the ledger registered, so it touches only this run's data. Then read by run
  marker to find leftovers the ledger missed.
- Build it from the page facts. Record each step once it works on the live page.
- Keep expected values in a file apart from the script, each with its expectation
  source. The report pins the file by hash. Change an expected value only for a
  new approved source or an explicit user override, and record the previous value,
  the new value, the source and the scenarios it affects.
- Repair script drift yourself, in locators and waits only, and record the page
  fact behind the repair in the harness. Every other failure is a finding: the
  script and the expectations stay as they are.

## Journey rules

- **Real controls.** Operate the actor's real controls: the native file control, a
  real click. An HTTP replay, a directly called page function or a synthetic event
  covers only that path; it can hide a submit that never fires. Record a direct API
  probe separately, and use separate data for it when it writes.
- **First assertion.** Wait only for the controls and inputs the action needs.
  Drive the requested action and assert its result first. Give
  the unfiltered list, or any other starting state in scope, its own wait,
  assertion and verdict. A script that asserted the default list first never
  judged the filter the user asked about.
- **Changed selection.** When users can change the selection while an earlier read
  is pending, exercise that sequence. After the earlier reads settle, check that
  the visible content belongs to the final selection.
- **Open-ended checks.** Follow a next action or view when it changes the outcome
  of the same business task, until its final state.
- **Roles.** When the result depends on who sees it, follow the same record across
  roles. Use a separate signed-in browser context per role. At each role-sensitive
  step, record the effective actor from the page and the record ID.
- **Required path.** When acceptance requires a path (an operation, entry or
  service) or forbids one, start the capture before the user action. Match the
  action to its actual request by the business method and inputs, including the
  record ID; several paths can return the same success. Judge the visible or
  stored outcome apart from the path. For a forbidden path, cover the interaction
  through completion and account for every call. An incomplete capture leaves the
  claim `unverified`.

## In the report

For each finding, give its class, where it departs, the evidence path, and whether
a fix needs a script. Link the read-only confirmation of step 1, the anomaly list,
the page facts and the capture-check summary.
