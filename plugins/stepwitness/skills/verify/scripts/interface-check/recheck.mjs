// Recheck an interface-check results file: its receipt against the disk, and every verdict against the evidence the run kept.
import fs from 'node:fs';
import path from 'node:path';
import { aggregate, compareResults, judgeReference, judgeValue, observationOfCall, reachedSystem, resultOf, vacuityFlags } from './core.mjs';
import { FORMAT, countStatuses, coverage, loadInventory } from '../results/results.mjs';
import { checkReceipt } from '../results/receipt.mjs';
import { pathText, readHolds } from './reads.mjs';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/**
 * Judge one evidence check again from what the evidence holds. Returns the verdict the evidence supports ({ status,
 * flags, surface, unjudged?, unmatchedRules? }), or null when the evidence lacks what a second judgment needs (a file
 * an earlier version wrote, or a hand-made one). The marks of a pass that judged little are worked out here, from the
 * evidence, by the current comparison: a results file cannot hide them, and a file of an earlier version gets them too.
 */
function rejudge(check, calls) {
  const at = (i) => (Number.isInteger(i) && calls[i] ? observationOfCall(calls[i]) : null);
  const compare = check.compare ?? {};
  if (check.kind === 'reference') {
    const [t, r] = [at(check.calls?.[0]), at(check.calls?.[1])];
    if (!t || !r) return null;
    return judgeReference(t, r, { compare, expectedErrors: check.expectedErrors ?? [], basis: check.basis });
  }
  if (check.kind !== 'value' && check.kind !== 'observed') return null;
  // A check judges one call's observation, or a value the scenario code derived; the derived value is kept as `actual`.
  const obs = check.calls?.length ? at(check.calls[0]) : check.actual ?? null;
  if (!obs) return null;
  if (check.kind === 'value') {
    if (!('expected' in check)) return null;
    return judgeValue(obs, { source: check.source, basis: check.basis ?? 'recheck', value: check.expected, compare, ...(check.from !== undefined && { from: check.from }) });
  }
  if (!obs.usable) return { status: 'blocked', flags: [] };
  // An observed check compared a baseline only when the evidence kept the baseline's result.
  if (!('expected' in check)) return { status: check.status === 'blocked' ? 'blocked' : 'unverified', flags: [] };
  const r = compareResults(check.expected, resultOf(obs), compare);
  return { ...r, status: r.diffs.length ? 'failed' : 'passed', flags: vacuityFlags(r, { expected: check.expected, actual: resultOf(obs), kind: 'observed' }) };
}

/** The marks of a pass that judged little or nothing; `both-failed` is a mark of its own and is not one of them. */
const VACUOUS = new Set(['empty-surface', 'rule-matches-nothing', 'unjudged-expectation', 'empty-both']);

/**
 * Recheck a results file written by interface-check. options: { runId? } the run the file is claimed for.
 * Returns { problems: [{ code, id?, check?, path?, detail }], summary: { records, checks, rejudged, derived },
 * vacuous: [{ id, check, flags, surface, unjudged?, unmatchedRules? }] } -- `vacuous` lists the passed checks that
 * judged little or nothing, as the evidence shows them; they are not problems and change no status.
 * Receipt codes come from checkReceipt. Verdict codes: evidence-unreadable, evidence-id-mismatch, check-not-rejudged,
 * check-status-mismatch (the evidence supports another status), record-check-mismatch (the record and its evidence
 * disagree on a check), record-status-mismatch, no-observation (a verdict with no call behind it),
 * read-mismatch (a value kept as read in the run differs from the record of the call that returned it),
 * triggered-mismatch, called-mismatch (the operations a record says it called differ from the answered calls in its evidence), counts-mismatch, coverage-mismatch, inventory-unpinned (a receipted run counted coverage
 * against an inventory it did not pin).
 */
export function recheckResults(resultsFile, { runId } = {}) {
  const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  if (results.format !== FORMAT) throw new Error(`${resultsFile}: format is ${results.format}, expected ${FORMAT}`);
  const dir = path.dirname(path.resolve(resultsFile));
  const problems = checkReceipt(results, resultsFile, { runId });
  const summary = { records: 0, checks: 0, rejudged: 0, derived: 0 };
  const vacuous = [];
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

    // A value that stands as read is what the record of its call holds, in an expectation and in an input.
    const unread = (value, reads, before) => (reads ?? []).filter((r) => !readHolds(value, r, calls, before)).map((r) => pathText(Array.isArray(r?.at) ? r.at : []) || 'the whole value');
    calls.forEach((c, i) => { for (const at of unread(c.input, c.reads, i)) bad('read-mismatch', `call ${i} (${c.adapter} ${c.operation}): its input at ${at} is not what the call that it names returned`); });

    for (const c of checks) {
      summary.checks++;
      for (const at of unread(c.expected, c.reads)) bad('read-mismatch', `the expected value at ${at} is not what the call that it names returned`, { check: c.name });
      if (c.kind !== 'reference' && !c.calls?.length && c.actual) summary.derived++;
      const again = rejudge(c, calls);
      if (again === null) { bad('check-not-rejudged', 'the evidence lacks the observation, expectation or rules a second judgment needs', { check: c.name }); continue; }
      const { status } = again, marks = (again.flags ?? []).filter((f) => VACUOUS.has(f));
      if (status === 'passed' && marks.length) {
        vacuous.push({ id: s.id, check: c.name, flags: marks, surface: again.surface, ...(again.unjudged && { unjudged: again.unjudged }), ...(again.unmatchedRules && { unmatchedRules: again.unmatchedRules }) });
      }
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
  return { problems, summary, vacuous };
}

/** Print a recheck and return its exit code: 0 when nothing is wrong, 1 otherwise. */
export function printRecheck(resultsFile, { runId, log = console.log } = {}) {
  const { problems, summary } = recheckResults(resultsFile, { runId });
  for (const p of problems) log(`${p.code}${p.id ? ` ${p.id}` : ''}${p.check ? ` / ${p.check}` : ''}${p.path ? ` (${p.path})` : ''}: ${p.detail}`);
  log(`recheck: ${summary.records} record(s), ${summary.rejudged}/${summary.checks} check(s) judged again${summary.derived ? `, ${summary.derived} on a value derived in scenario code` : ''}, ${problems.length} problem(s)`);
  return problems.length ? 1 : 0;
}

/**
 * List the passes that judged little or nothing in every interface-check results file under `dir` (a run directory,
 * a workspace's runs/ or any directory): read-only, it writes nothing and changes no verdict.
 * Returns { files, vacuous: [{ file, id, check, flags, surface, unjudged?, unmatchedRules? }], unreadable: [{ file, detail }] }.
 */
export function scanSurface(dir) {
  const files = [], vacuous = [], unreadable = [];
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) visit(f);
      else if (e.isFile() && /results\.json$/i.test(e.name)) {
        let results;
        try { results = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
        if (results?.format !== FORMAT || results.run?.merged) continue;
        const tool = results.receipt?.tool?.name;
        if (tool ? tool !== 'interface-check' : !(results.scenarios ?? []).every((x) => x.layer === 'interface')) continue;
        const rel = path.relative(dir, f).split(path.sep).join('/');
        files.push(rel);
        try { for (const v of recheckResults(f).vacuous) vacuous.push({ file: rel, ...v }); } catch (e) { unreadable.push({ file: rel, detail: e.message }); }
      }
    }
  };
  visit(path.resolve(dir));
  return { files, vacuous, unreadable };
}

/** Print a surface scan; exit code 0 when no pass judged little or nothing, 1 when some did. */
export function printSurface(dir, { log = console.log } = {}) {
  const { files, vacuous, unreadable } = scanSurface(dir);
  for (const v of vacuous) {
    const why = [...(v.unmatchedRules ?? []), ...(v.unjudged ?? []).map((x) => `unjudged ${x}`)];
    log(`${v.file}: ${v.id} / ${v.check}: ${v.flags.join(', ')} (surface ${v.surface ?? '?'})${why.length ? ` -- ${why.join('; ')}` : ''}`);
  }
  for (const u of unreadable) log(`${u.file}: not scanned -- ${u.detail}`);
  log(`surface: ${files.length} results file(s), ${vacuous.length} passed check(s) that judged little or nothing`);
  return vacuous.length ? 1 : 0;
}
