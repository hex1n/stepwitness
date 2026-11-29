#!/usr/bin/env python3
"""Regression cases for ci/check_terms.py. Standard library only.

Each case feeds a small synthetic document set to check_terms.check() and asserts
which rule fires (positive) or that nothing fires (negative, normal citations).
The last cases read the real SKILL.md so the check keeps finding its three tables.
"""
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_terms as ct  # noqa: E402

SKILL = ct.SKILL_REL
ISSUES = ct.ISSUES_REL
RUN = "plugins/stepwitness/skills/verify/run/RUN.md"
PLAN = "plugins/stepwitness/skills/verify/plan/PLAN-FORMAT.md"

SKILL_TEXT = """---
name: verify
description: test fixture
---

# Fixture

## Verdict model

| Expectation source | Meaning |
|---|---|
| `specified` | Approved. |
| `derived` | Independent. |
| `observed` | Current behavior only. |

| Execution result | Meaning |
|---|---|
| `passed` | Held. |
| `failed` | Contradicted. |
| `blocked` | Missing something. |
| `skipped` | Not run. |

| Conclusion | `specified` | `derived` | `observed` |
|---|---|---|---|
| `passed` | Confirmed | Consistent | Characterized |
| `failed` | Defect | Deviation | Changed |

An open business question never holds a scenario. In older plans, ledgers and
reports, `NEEDS-DECISION` on a scenario reads as such a question, Oracle
`implicit` as `observed`, and result `unverified` as `blocked`.

## Permission model

| Level | Covers | Default |
|---|---|---|
| Read | Files | Allowed |
| Local write | `.stepwitness/` | Allowed |

## Artifact model

| Artifact | Path under `.stepwitness/` | Lifetime |
|---|---|---|
| Plans | `plans/{feature}/{yyyymmdd}-{feature}-e2e-test-plan.md` | Long-lived |
| Runs | `runs/{feature}/{yyyymmdd-hhmm}/` in local time | Disposable |

## Next
"""

ISSUES_TEXT = """# Issue records

| Disposition | Meaning |
|---|---|
| `OPEN` | Unresolved. |
| `NEEDS-DECISION` | Waits on a named owner's answer to a business question; the scenario still ran at its source. |

A failed `specified` result is an `OPEN` product finding; a failed `derived` or
`observed` one, like a plan's open question, is `NEEDS-DECISION`; a plan's `BLOCKED`
items keep their tokens.
"""


def run(extra=None, baseline="", skill=SKILL_TEXT, issues=ISSUES_TEXT):
    docs = {SKILL: skill, ISSUES: issues}
    docs.update(extra or {})
    return ct.check(docs, baseline)


def rules(errors):
    return sorted({e.split("[", 1)[1].split("]", 1)[0] for e in errors if "[" in e})


class Baseline(unittest.TestCase):
    def test_fixture_is_clean(self):
        errors, known = run()
        self.assertEqual(errors, [])
        self.assertEqual(known, [])


class RetiredTermsFire(unittest.TestCase):
    def fires(self, rule, text, rel=RUN):
        errors, _ = run({rel: text})
        self.assertIn(rule, rules(errors), errors)

    def test_needs_decision_as_scenario_status(self):
        self.fires("retired-needs-decision-gate", "Mark the scenario `NEEDS-DECISION` and move on.\n")

    def test_needs_decision_bare_word_in_plan(self):
        self.fires("retired-needs-decision-gate", "Status: covered / planned / NEEDS-DECISION\n", PLAN)

    def test_needs_decision_in_skill_outside_legacy_note(self):
        skill = SKILL_TEXT.replace("## Next\n", "## Next\n\nHold a NEEDS-DECISION scenario.\n")
        errors, _ = run(skill=skill)
        self.assertIn("retired-needs-decision-gate", rules(errors))

    def test_needs_decision_gate_sentence_in_issues(self):
        issues = ISSUES_TEXT + "\nHold the scenario until its `NEEDS-DECISION` is answered.\n"
        errors, _ = run(issues=issues)
        self.assertIn("retired-needs-decision-gate", rules(errors))

    def test_needs_decision_gate_row_in_issues(self):
        issues = ISSUES_TEXT.replace("the scenario still ran at its source", "do not run the scenario yet")
        errors, _ = run(issues=issues)
        self.assertIn("retired-needs-decision-gate", rules(errors))

    def test_unverified_code_span(self):
        self.fires("retired-unverified", "Record the result as `unverified`.\n")

    def test_unverified_table_cell(self):
        self.fires("retired-unverified", "| ID | Result |\n|---|---|\n| SC-01 | unverified |\n")

    def test_unverified_slash_list(self):
        self.fires("retired-unverified", "Result is passed / unverified / failed.\n")

    def test_unverified_in_fenced_template(self):
        self.fires("retired-unverified", "```md\n- Result: unverified\n```\n")

    def test_implicit_oracle(self):
        self.fires("retired-implicit", "Oracle `implicit` is at most a weak claim.\n", PLAN)

    def test_stamp_braces_and_angles(self):
        self.fires("retired-stamp", "Write to `.stepwitness/runs/{feature}/{stamp}/`.\n")
        self.fires("retired-stamp", "| `runs/<feature>/<stamp>/` | 运行 |\n|---|---|\n", "README.md")

    def test_fixed_utc(self):
        self.fires("retired-fixed-utc", "Name the run directory in UTC.\n")
        self.fires("retired-fixed-utc", "```sh\nstamp=$(date -u +%Y%m%d-%H%M)\n```\n")
        self.fires("retired-fixed-utc", "每次运行的目录，时间为 UTC。\n", "README.md")
        self.fires("retired-fixed-utc", "now = datetime.utcnow()\n")


class RetiredTermsQuiet(unittest.TestCase):
    def quiet(self, text, rel=RUN):
        errors, _ = run({rel: text})
        self.assertEqual(errors, [])

    def test_legacy_mapping_paragraph_in_skill(self):
        errors, _ = run()  # the fixture's legacy paragraph names all three tokens
        self.assertEqual(errors, [])

    def test_issue_disposition_vocabulary(self):
        errors, _ = run(issues=ISSUES_TEXT)
        self.assertEqual(errors, [])

    def test_ordinary_english(self):
        self.quiet("The contract is implicitly required; an unverified rumour is no evidence. Be explicit.\n")

    def test_utc_offset(self):
        self.quiet("Its first line gives the start time with its UTC offset (such as `+08:00`).\n")
        self.quiet("报告开头记 UTC 偏移。\n", "README.md")

    def test_words_containing_terms(self):
        self.quiet("Each outcome carries a timestamp; outcomes are judged at the boundary.\n")


class RedefinitionsFire(unittest.TestCase):
    def fires(self, rule, text, rel=RUN):
        errors, _ = run({rel: text})
        self.assertIn(rule, rules(errors), errors)

    def test_table_row_defines_result(self):
        self.fires("redefines-key", "| Result | Meaning |\n|---|---|\n| `passed` | Every result held. |\n")

    def test_table_header_restates_matrix(self):
        self.fires("redefines-key", "| Result | `specified` | `derived` |\n|---|---|---|\n| x | y | z |\n")

    def test_table_row_defines_level(self):
        self.fires("redefines-key", "| Level | Default |\n|---|---|\n| Local write | Allowed |\n")

    def test_list_item_defines_token(self):
        self.fires("redefines-key", "- `blocked`: a capability was missing.\n")
        self.fires("redefines-key", "1. `skipped` — deliberately not run.\n")

    def test_bold_list_item_defines_level(self):
        self.fires("redefines-key", "- **Local write**: allowed inside the workspace.\n")
        self.fires("redefines-key", "- **Read:** files and logs.\n")

    def test_sentence_defines_token(self):
        self.fires("redefines-key", "Here `observed` means current behavior only.\n")
        self.fires("redefines-key", "`derived` 表示独立于被测路径的推导。\n", "README.md")

    def test_artifact_path_table(self):
        self.fires("redefines-artifact", "| Dir | Lifetime |\n|---|---|\n| `.stepwitness/runs/{feature}/` | Disposable |\n")
        self.fires("redefines-artifact", "| 目录 | 寿命 |\n|---|---|\n| `plans/<feature>/` | 长期 |\n", "README.md")

    def test_naming_placeholder_restated(self):
        self.fires("redefines-artifact", "Create `runs/{feature}/{yyyymmdd-hhmm}/` for the run.\n")
        self.fires("redefines-artifact", "Name the plan `{yyyymmdd}-{feature}-e2e-test-plan.md`.\n", PLAN)


class RedefinitionsQuiet(unittest.TestCase):
    def quiet(self, text, rel=RUN):
        errors, _ = run({rel: text})
        self.assertEqual(errors, [])

    def test_citations_and_applications(self):
        self.quiet(
            "Each ID gets its result from the [verdict model](../SKILL.md#verdict-model).\n\n"
            "Incomplete capture leaves that claim `blocked`. A pass on a `derived` or\n"
            "`observed` source characterizes behavior. Count each `passed` scenario.\n\n"
            "Apply the [permission model](../SKILL.md#permission-model) before a Local write.\n"
        )

    def test_token_in_a_later_cell(self):
        self.quiet("| Fact | Content |\n|---|---|\n| Expected Results | Values, or a baseline (an `observed` source). |\n", PLAN)

    def test_list_item_that_only_mentions(self):
        self.quiet("- `blocked` scenarios keep their trigger record.\n- **Reach:** the entry and data.\n")

    def test_concrete_example_paths(self):
        self.quiet("```sh\nls .stepwitness/runs/login/20261129-1200/\n```\n\nThe run directory is named as the [artifact model](../SKILL.md#artifact-model) says.\n")

    def test_issue_status_table_is_not_a_verdict_table(self):
        self.quiet("| Disposition | Meaning |\n|---|---|\n| `BLOCKED` | Waits on a grant. |\n")

    def test_skill_md_may_define(self):
        errors, _ = run()
        self.assertEqual(errors, [])


class ModelAndBaseline(unittest.TestCase):
    def test_missing_model_section(self):
        errors, _ = run(skill=SKILL_TEXT.replace("## Permission model", "## Permissions"))
        self.assertTrue(any("no '## Permission model' section" in e for e in errors), errors)

    def test_model_section_without_table(self):
        start = SKILL_TEXT.index("| Artifact |")
        end = SKILL_TEXT.index("## Next")
        errors, _ = run(skill=SKILL_TEXT[:start] + SKILL_TEXT[end:])
        self.assertTrue(any("'## Artifact model' has no table" in e for e in errors), errors)

    def test_renamed_token_moves_with_the_table(self):
        skill = SKILL_TEXT.replace("| `skipped` | Not run. |", "| `omitted` | Not run. |")
        errors, _ = run({RUN: "- `omitted`: not run.\n- `skipped`: not run.\n"}, skill=skill)
        self.assertEqual(len([e for e in errors if "omitted" in e]), 1, errors)
        self.assertFalse(any("`skipped`" in e for e in errors), errors)

    def test_baseline_entry_is_known_not_error(self):
        line = "Name the run directory in UTC."
        errors, known = run({RUN: line + "\n"}, baseline=f"retired-fixed-utc\t{RUN}\t{line}\n")
        self.assertEqual(errors, [])
        self.assertEqual(len(known), 1)

    def test_stale_baseline_entry_fails(self):
        errors, _ = run(baseline=f"retired-fixed-utc\t{RUN}\tA line that was fixed.\n")
        self.assertTrue(any("no longer found" in e for e in errors), errors)

    def test_malformed_baseline_line_fails(self):
        errors, _ = run(baseline="retired-fixed-utc only one field\n")
        self.assertTrue(any("expected rule<TAB>path<TAB>line" in e for e in errors), errors)

    def test_real_skill_md_exposes_three_tables(self):
        root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
        model, errors = ct.read_models((root / SKILL).read_text(encoding="utf-8"))
        self.assertEqual(errors, [])
        keys = {k for g in model["groups"] for k in g}
        self.assertTrue({"specified", "derived", "observed", "passed", "failed", "blocked", "skipped"} <= keys)
        self.assertIn("Business data write", model["levels"])
        self.assertTrue({"plans", "runs"} <= model["artifact_dirs"])
        self.assertIn("yyyymmdd-hhmm", model["placeholders"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
