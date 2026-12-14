// Recheck an interface-check results file: its receipt against the disk, and every verdict against the evidence the run kept.
import fs from 'node:fs';
import path from 'node:path';
import { aggregate, compareResults, judgeReference, judgeValue, observationOfCall, reachedSystem, resultOf } from './core.mjs';
import { FORMAT, countStatuses, coverage, loadInventory } from '../results/results.mjs';
import { checkReceipt } from '../results/receipt.mjs';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/**
 * Judge one evidence check again from what the evidence holds. Returns the status the evidence supports, or null
 * when the evidence lacks what a second judgment needs (a file an earlier version wrote, or a hand-made one).
 */
function rejudge(check, calls) {
  const at = (i) => (Number.isInteger(i) && calls[i] ? observationOfCall(calls[i]) : null);
  const compare = check.compare ?? {};
  if (check.kind === 'reference') {
    const [t, r] = [at(check.calls?.[0]), at(check.calls?.[1])];
    if (!t || !r) return null;
    return judgeReference(t, r, { compare, expectedErrors: check.expectedErrors ?? [], basis: check.basis }).status;
  }
  if (check.kind !== 'value' && check.kind !== 'observed') return null;
  // A check judges one call's observation, or a value the scenario code derived; the derived value is kept as `actual`.
  const obs = check.calls?.length ? at(check.calls[0]) : check.actual ?? null;
  if (!obs) return null;
  if (check.kind === 'value') {
    if (!('expected' in check)) return null;
    return judgeValue(obs, { source: check.source, basis: check.basis ?? 'recheck', value: check.expected, compare }).status;
  }
  if (!obs.usable) return 'blocked';
  // An observed check compared a baseline only when the evidence kept the baseline's result.
  if (!('expected' in check)) return check.status === 'blocked' ? 'blocked' : 'unverified';
  return compareResults(check.expected, resultOf(obs), compare).diffs.length ? 'failed' : 'passed';
}

/**
 * Recheck a results file written by interface-check. options: { runId? } the run the file is claimed for.
 * Returns { problems: [{ code, id?, check?, path?, detail }], summary: { records, checks, rejudged, derived } }.
 * Receipt codes come from checkReceipt. Verdict codes: evidence-unreadable, evidence-id-mismatch, check-not-rejudged,
 * check-status-mismatch (the evidence supports another status), record-check-mismatch (the record and its evidence
 * disagree on a check), record-status-mismatch, no-observation (a verdict with no call behind it),
 * triggered-mismatch, called-mismatch (the operations a record says it called differ from the answered calls in its evidence), counts-mismatch, coverage-mismatch, inventory-unpinned (a receipted run counted coverage
 * against an inventory it did not pin).
 */
export function recheckResults(resultsFile, { runId } = {}) {
  const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  if (results.format !== FORMAT) throw new Error(`${resultsFile}: format is ${results.format}, expected ${FORMAT}`);
  const dir = path.dirname(path.resolve(resultsFile));
  const problems = checkReceipt(results, resultsFile, { runId });
  const summary = { records: 0, checks: 0, rejudged: 0, derived: 0 };
  const scenarios = results.scenarios ?? [];

  for (const s of scenarios) {
    if (s.coverageOnly) continue;
    summary.records++;
    const bad = (code, detail, extra = {}) => problems.push({ code, id: s.id, ...extra, detail });
    let ev;
    try { ev = JSON.parse(fs.readFileSync(path.resolve(dir, s.evidence ?? ''), 'utf8')); } catch (e) {
      bad('evidence-unreadable', `evidence file ${JSON.stringify(s.evidence)} cannot be read: ${e.code ?? e.message}`);
      continue;
    }
    if (ev.id !== s.id) { bad('evidence-id-mismatch', `the evidence file is of scenario ${JSON.stringify(ev.id)}`); continue; }
    const calls = ev.calls ?? [], checks = ev.checks ?? [];
    const reached = calls.some(reachedSystem);
    if (!!s.triggered !== reached) bad('triggered-mismatch', `the record says triggered ${!!s.triggered}; the evidence holds ${reached ? 'a' : 'no'} call the system answered`);
    // The operations a record says it called are the ones its evidence shows answered; a record of an earlier version has no such list.
    const answered = [...new Set(calls.filter(reachedSystem).map((c) => `${c.adapter} ${c.operation}`))].sort();
    if (s.called && !same([...s.called.map((c) => `${c.adapter} ${c.operation}`)].sort(), answered)) bad('called-mismatch', `the record lists ${s.called.length} called operation(s); the evidence shows ${answered.length ? answered.join(', ') : 'none'}`);

    for (const c of checks) {
      summary.checks++;
      if (c.kind !== 'reference' && !c.calls?.length && c.actual) summary.derived++;
      const status = rejudge(c, calls);
      if (status === null) { bad('check-not-rejudged', 'the evidence lacks the observation, expectation or rules a second judgment needs', { check: c.name }); continue; }
      summary.rejudged++;
      if (status !== c.status) bad('check-status-mismatch', `the evidence file says ${c.status}; its observation and expectation give ${status}`, { check: c.name });
    }
    const recorded = new Map((s.checks ?? []).map((c) => [c.name, c.status]));
    const kept = new Map(checks.map((c) => [c.name, c.status]));
    for (const name of new Set([...recorded.keys(), ...kept.keys()])) {
      if (recorded.get(name) !== kept.get(name)) bad('record-check-mismatch', `the record says ${recorded.get(name) ?? 'no such check'}; the evidence says ${kept.get(name) ?? 'no such check'}`, { check: name });
    }

    // A later step that could not run blocks a scenario whose checks passed; nothing else moves a record off its checks.
    const fromChecks = aggregate(checks).status;
    if (s.status === 'skipped') {
      if (calls.length || checks.length) bad('record-status-mismatch', 'the record says skipped; the evidence holds calls or checks');
    } else if (s.status === 'blocked' ? fromChecks === 'failed' : s.status !== fromChecks) {
      bad('record-status-mismatch', `the record says ${s.status}; its checks give ${fromChecks}`);
    }
    if ((s.status === 'passed' || s.status === 'failed') && !calls.length) bad('no-observation', `the record says ${s.status}; the evidence holds no call`);
  }

  if (!same(results.counts, countStatuses(scenarios))) problems.push({ code: 'counts-mismatch', detail: 'the status counts differ from the counts of the records' });
  // Coverage is recounted against the inventory the receipt pins, or against none when the run counted without one.
  // A changed or missing pinned inventory is already a receipt problem.
  const inv = (results.receipt?.inputs ?? []).find((i) => i.role === 'inventory');
  const invFile = inv && path.resolve(dir, inv.path);
  const counted = results.coverage?.basis === 'inventory';
  if (counted && !inv) {
    if (results.receipt) problems.push({ code: 'inventory-unpinned', detail: 'coverage is counted against an inventory that the receipt does not pin' });
  } else if (!inv || (fs.existsSync(invFile) && !problems.some((p) => p.path === inv.path))) {
    const again = coverage(scenarios, inv ? loadInventory(invFile) : undefined, results.run?.declaredCovers ?? []);
    if (!same(results.coverage, again)) problems.push({ code: 'coverage-mismatch', detail: 'the coverage section differs from the coverage of the records' });
  }
  return { problems, summary };
}

/** Print a recheck and return its exit code: 0 when nothing is wrong, 1 otherwise. */
export function printRecheck(resultsFile, { runId, log = console.log } = {}) {
  const { problems, summary } = recheckResults(resultsFile, { runId });
  for (const p of problems) log(`${p.code}${p.id ? ` ${p.id}` : ''}${p.check ? ` / ${p.check}` : ''}${p.path ? ` (${p.path})` : ''}: ${p.detail}`);
  log(`recheck: ${summary.records} record(s), ${summary.rejudged}/${summary.checks} check(s) judged again${summary.derived ? `, ${summary.derived} on a value derived in scenario code` : ''}, ${problems.length} problem(s)`);
  return problems.length ? 1 : 0;
}
