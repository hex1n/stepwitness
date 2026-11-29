#!/usr/bin/env python3
"""Keep the three rule models in SKILL.md the only place their terms are defined.

Standard library only. Scans the verify skill's Markdown and README.md.

Retired terms (rule ids start with "retired-"):
- `NEEDS-DECISION` anywhere, except the legacy-mapping paragraph in SKILL.md and
  the issue-disposition vocabulary in run/ISSUES.md; even there a sentence that
  makes it hold or gate a scenario fails
- `unverified` and `implicit` used as a status or source token (code span, table
  cell, fenced code, `a / b` list); ordinary prose such as "implicitly" passes
- `{stamp}` / `<stamp>` run-directory naming
- a fixed UTC clock: `UTC` (except "UTC offset"), `date -u`, `utcnow`, `--utc`

Redefinitions (rule ids start with "redefines-"), outside SKILL.md and fenced code:
- a table row, header, list item or "X means ..." sentence that defines a
  verdict token or permission level the SKILL.md tables define
- a table of `.stepwitness/` artifact paths, or a run/plan naming placeholder such
  as `{yyyymmdd-hhmm}`, restated from the artifact table

The keys are read from SKILL.md itself, so a renamed token or level moves the
check with it; a missing model section or table is an error. Mentioning a token,
linking to a model or applying it to a case ("leaves the claim `blocked`") is a
citation and passes.

Known residue the rule documents still carry is listed in ci/terms_baseline.txt
(rule, path and the stripped line, tab-separated). Those findings are reported
but do not fail; a baseline line that no longer matches fails, so fixing the
document means deleting its baseline line.
"""
import os
import re
import subprocess
import sys
from pathlib import Path

SKILL_REL = "plugins/stepwitness/skills/verify/SKILL.md"
ISSUES_REL = "plugins/stepwitness/skills/verify/run/ISSUES.md"
LEGACY_MARKER = "In older plans"  # SKILL.md paragraph that maps retired tokens
BASELINE_REL = "ci/terms_baseline.txt"

FENCE = re.compile(r"^\s*(```|~~~)")
CODE_SPAN = re.compile(r"`([^`]+)`")
GATE = re.compile(
    r"\b(hold|holds|held|holding|gate|gates|gated|gating)\b"
    r"|\bbefore (it |the scenario |the run |they )?(runs?|execut\w*)\b"
    r"|\buntil\b[^.;]*\b(decided|decision|answered)\b"
    r"|\b(do not|don't|never|cannot|must not) (be )?(run|executed?)\b"
    r"|\bnot (yet )?(run|executed)\b"
    r"|\bskip\w* until\b",
    re.I,
)
UTC = re.compile(r"\bUTC\b(?!\s*(offset|偏移))|\bdate\s+-u\b|\butcnow\b|--utc\b")
STAMP = re.compile(r"[{<]stamp[}>]")
DEFINES = r"(?:(?:means|denotes|stands for|is defined as)\b|表示|意为|意味着|指)"


# ---------------------------------------------------------------- Markdown helpers

def fence_mask(lines):
    """True for each line inside (or opening/closing) a fenced code block."""
    mask, inside = [], False
    for line in lines:
        if FENCE.match(line):
            mask.append(True)
            inside = not inside
        else:
            mask.append(inside)
    return mask


def split_cells(row):
    """Cells of a Markdown table row; pipes inside code spans or escaped stay."""
    row = row.strip()
    if row.startswith("|"):
        row = row[1:]
    if row.endswith("|") and not row.endswith("\\|"):
        row = row[:-1]
    cells, cur, in_code, i = [], "", False, 0
    while i < len(row):
        ch = row[i]
        if ch == "\\" and i + 1 < len(row) and row[i + 1] == "|":
            cur += "|"
            i += 2
            continue
        if ch == "`":
            in_code = not in_code
        if ch == "|" and not in_code:
            cells.append(cur.strip())
            cur = ""
        else:
            cur += ch
        i += 1
    cells.append(cur.strip())
    return cells


def is_table_row(line):
    return line.lstrip().startswith("|")


def is_separator(cells):
    return all(re.fullmatch(r":?-{3,}:?", c.replace(" ", "")) for c in cells if c) and any(cells)


def bare(cell):
    """A cell with emphasis and code ticks removed."""
    return re.sub(r"[`*]", "", cell).strip()


def tables(lines, mask, start=0):
    """Yield tables as lists of (line_no, cells); line_no is 1-based."""
    current = []
    for idx, line in enumerate(lines):
        if not mask[idx] and is_table_row(line):
            current.append((start + idx + 1, split_cells(line)))
            continue
        if current:
            yield current
            current = []
    if current:
        yield current


def paragraphs(lines, mask):
    """Yield (first_line_no, [lines]) for blank-line separated prose blocks."""
    block, first = [], None
    for idx, line in enumerate(lines):
        if mask[idx] or not line.strip():
            if block:
                yield first, block
            block, first = [], None
            continue
        if first is None:
            first = idx + 1
        block.append(line)
    if block:
        yield first, block


def section(lines, title):
    """Lines of the '## title' section and its 0-based start index, or (None, None)."""
    start = None
    for idx, line in enumerate(lines):
        if re.fullmatch(r"##\s+" + re.escape(title) + r"\s*", line.strip()):
            start = idx + 1
            continue
        if start is not None and re.match(r"##\s", line):
            return lines[start:idx], start
    return (lines[start:], start) if start is not None else (None, None)


# ---------------------------------------------------------------- the three models

def read_models(skill_text):
    """Extract defined keys from the three SKILL.md tables. Returns (model, errors)."""
    lines = skill_text.splitlines()
    errors = []
    model = {"groups": [], "levels": [], "artifact_dirs": set(), "placeholders": set()}

    def model_tables(title):
        body, start = section(lines, title)
        if body is None:
            errors.append(f"{SKILL_REL}: no '## {title}' section")
            return []
        found = [t for t in tables(body, fence_mask(body), start) if len(t) >= 3]
        if not found:
            errors.append(f"{SKILL_REL}: '## {title}' has no table")
        return found

    for table in model_tables("Verdict model"):
        header = table[0][1]
        heads = [m.group(1) for c in header for m in CODE_SPAN.finditer(c)]
        if len(heads) >= 2:
            model["groups"].append(heads)
        firsts = [m.group(1) for _, cells in table[2:] for m in [CODE_SPAN.fullmatch(cells[0])] if m]
        if firsts:
            model["groups"].append(firsts)
    if not model["groups"] and not errors:
        errors.append(f"{SKILL_REL}: verdict model tables define no `token`")

    for table in model_tables("Permission model"):
        if bare(table[0][1][0]).lower() == "level":
            model["levels"] = [bare(cells[0]) for _, cells in table[2:] if bare(cells[0])]
    if not model["levels"] and not errors:
        errors.append(f"{SKILL_REL}: permission model has no Level table")

    for table in model_tables("Artifact model"):
        if bare(table[0][1][0]).lower() != "artifact":
            continue
        for _, cells in table[2:]:
            for cell in cells[1:2]:
                for m in CODE_SPAN.finditer(cell):
                    path = m.group(1)
                    if "/" in path:
                        model["artifact_dirs"].add(path.split("/", 1)[0])
                    for ph in re.findall(r"\{([^}]+)\}", path):
                        if re.fullmatch(r"[ymdhs]+(?:-[ymdhs]+)*", ph):
                            model["placeholders"].add(ph)
    if not model["artifact_dirs"] and not any("Artifact model" in e for e in errors):
        errors.append(f"{SKILL_REL}: artifact model has no Artifact table with paths")
    if model["levels"]:
        model["groups"].append(model["levels"])
    return model, errors


# ---------------------------------------------------------------- the scans

def token_use(word, line, in_fence):
    """True when an ordinary English word is used as a status/source token on this line."""
    w = re.compile(r"\b" + word + r"\b", re.I)
    if in_fence:
        return bool(w.search(line))
    if any(w.fullmatch(m.group(1).strip()) for m in CODE_SPAN.finditer(line)):
        return True
    if is_table_row(line) and any(w.fullmatch(bare(c)) for c in split_cells(line)):
        return True
    return bool(re.search(r"\b" + word + r"\s*/|/\s*" + word + r"\b", line, re.I))


def scan_retired(rel, text):
    lines = text.splitlines()
    mask = fence_mask(lines)
    legacy = set()  # line numbers of the SKILL.md legacy-mapping paragraph
    if rel == SKILL_REL:
        for first, block in paragraphs(lines, mask):
            if LEGACY_MARKER in " ".join(block):
                legacy.update(range(first, first + len(block)))
    out = []

    def hit(rule, no, why):
        out.append((rule, rel, no, lines[no - 1].strip(), why))

    for idx, line in enumerate(lines):
        no = idx + 1
        allowed = no in legacy
        if not allowed and rel != ISSUES_REL and "NEEDS-DECISION" in line:
            hit("retired-needs-decision-gate", no, "NEEDS-DECISION is no longer a scenario status or gate")
        for word in ("unverified", "implicit"):
            if not allowed and token_use(word, line, mask[idx]):
                hit(f"retired-{word}", no, f"`{word}` is retired; see the verdict model's legacy mapping")
        if STAMP.search(line):
            hit("retired-stamp", no, "{stamp} naming is retired; cite the artifact model")
        if UTC.search(line):
            hit("retired-fixed-utc", no, "runs use the machine's local time; only a UTC offset is recorded")

    if rel == ISSUES_REL:  # its disposition vocabulary may keep the token, never as a gate
        units = []
        for first, block in paragraphs(lines, mask):
            if all(is_table_row(l) for l in block):
                units += [(first + i, l) for i, l in enumerate(block)]
            else:
                joined = "\n".join(block)
                pos = 0
                for part in re.split(r"(?<=[.;!?。；])\s+", joined):
                    at = joined.index(part, pos)
                    units.append((first + joined[:at].count("\n"), part))
                    pos = at + len(part)
        for start, unit in units:
            if "NEEDS-DECISION" in unit and GATE.search(unit):
                no = start + unit[: unit.index("NEEDS-DECISION")].count("\n")
                hit("retired-needs-decision-gate", no, "NEEDS-DECISION may name an open question, not hold a scenario")
    return out


def scan_redefinitions(rel, text, model):
    if rel == SKILL_REL:
        return []
    lines = text.splitlines()
    mask = fence_mask(lines)
    out = []
    keys = {k for group in model["groups"] for k in group}

    def hit(rule, no, why):
        out.append((rule, rel, no, lines[no - 1].strip(), why))

    dirs = "|".join(re.escape(d) for d in sorted(model["artifact_dirs"]))
    artifact_cell = re.compile(r"^(\.stepwitness/)?(" + dirs + r")/") if dirs else None
    for table in tables(lines, mask):
        header_no, header = table[0]
        for group in model["groups"]:
            named = [c for c in header if bare(c) in group]
            if len(named) >= 2:
                hit("redefines-key", header_no, f"table header restates {', '.join(bare(c) for c in named)}; cite SKILL.md")
        for no, cells in table:
            if is_separator(cells) or not cells:
                continue
            first = bare(cells[0])
            if no != header_no and first in keys:
                hit("redefines-key", no, f"table row defines `{first}`; cite SKILL.md")
            if artifact_cell and artifact_cell.match(first):
                hit("redefines-artifact", no, "artifact path table restates the artifact model; link it")

    for key in sorted(keys, key=len, reverse=True):
        k = re.escape(key)
        term = r"(?:`" + k + r"`|\*\*`?" + k + r"`?\*\*)"
        item = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(?:" + term + r"\s*(?::|：|—|–|-\s|" + DEFINES + r")"
                          r"|\*\*`?" + k + r"`?\s*[:：]\*\*)")
        prose = re.compile(term + r"\s*" + DEFINES)
        for idx, line in enumerate(lines):
            if mask[idx] or is_table_row(line):
                continue
            if item.search(line):
                hit("redefines-key", idx + 1, f"list item defines `{key}`; cite SKILL.md")
            elif prose.search(line):
                hit("redefines-key", idx + 1, f"sentence defines `{key}`; cite SKILL.md")

    if model["placeholders"]:
        ph = re.compile(r"\b(" + "|".join(re.escape(p) for p in sorted(model["placeholders"], key=len, reverse=True)) + r")\b")
        for idx, line in enumerate(lines):
            if ph.search(line):
                hit("redefines-artifact", idx + 1, "naming placeholder restated; cite the artifact model")
    return out


def check(docs, baseline_text=""):
    """docs: {repo-relative path: text}. Returns (errors, known) as printable lines."""
    errors, known = [], []
    if SKILL_REL not in docs:
        return [f"{SKILL_REL}: missing"], []
    model, model_errors = read_models(docs[SKILL_REL])
    errors += model_errors

    findings = []
    for rel in sorted(docs):
        findings += scan_retired(rel, docs[rel])
        findings += scan_redefinitions(rel, docs[rel], model)
    seen, unique = set(), []
    for f in findings:
        if f[:3] not in seen:
            seen.add(f[:3])
            unique.append(f)

    baseline = {}
    for no, raw in enumerate(baseline_text.splitlines(), 1):
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        parts = raw.split("\t", 2)
        if len(parts) != 3:
            errors.append(f"{BASELINE_REL}:{no}: expected rule<TAB>path<TAB>line")
            continue
        baseline[tuple(p.strip() for p in parts)] = no
    matched = set()
    for rule, rel, no, line, why in unique:
        key = (rule, rel, line)
        if key in baseline:
            matched.add(key)
            known.append(f"{rel}:{no}: [{rule}] {why} (known, {BASELINE_REL}:{baseline[key]})")
        else:
            errors.append(f"{rel}:{no}: [{rule}] {why}: {line[:120]}")
    for key, no in baseline.items():
        if key not in matched:
            errors.append(f"{BASELINE_REL}:{no}: no longer found ({key[0]} in {key[1]}); delete the line")
    return errors, known


def main():
    root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    rels = subprocess.check_output(
        ["git", "-C", str(root), "ls-files", "README.md", "plugins/stepwitness/skills/verify/*.md",
         "plugins/stepwitness/skills/verify/**/*.md"], text=True).split()
    docs = {rel: (root / rel).read_text(encoding="utf-8") for rel in sorted(set(rels))}
    baseline_path = root / BASELINE_REL
    baseline = baseline_path.read_text(encoding="utf-8") if baseline_path.exists() else ""
    errors, known = check(docs, baseline)
    for k in known:
        print(f"::warning::{k}" if "GITHUB_ACTIONS" in os.environ else f"known: {k}")
    for e in errors:
        print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
    print(f"terms: {len(docs)} files, {len(errors)} problem(s), {len(known)} known residue")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
