#!/usr/bin/env python3
"""Check that skill files state their rules for every kind of requirement. Standard library only.

The words below tie a general rule to one kind of requirement (a migration, a cutover
from an old system). Rules say "target" and "reference", or "a path the acceptance
requires"; the reference is defined in SKILL.md's Terms table without naming a kind
of requirement. A Markdown file in a skill directory fails when it contains one of
these words outside an allowed sentence.
"""
import os
import re
import subprocess
import sys

# Words that state a general rule as if it belonged to one kind of requirement.
WORDS = ["migrat", "cutover", "legacy", "old/new", "old path", "old and new", "新旧", "旧端", "旧系统"]

# Allowed sentences: (file relative to the repository root, the whole sentence as written).
# Whitespace and line breaks are ignored when matching.
ALLOWED = []

ROOT = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip()
SKILL_FILE = re.compile(r"^plugins/[^/]+/skills/[^/]+/[^/]+\.md$")
PATTERN = re.compile("|".join(re.escape(w) for w in WORDS), re.IGNORECASE)


def flat(text):
    return " ".join(text.split())


def main():
    files = [f for f in subprocess.check_output(["git", "-C", ROOT, "ls-files", "*.md"], text=True).split()
             if SKILL_FILE.match(f)]
    errors = []
    for rel, sentence in ALLOWED:
        if rel not in files:
            errors.append(f"{rel}: allowed sentence names a file that is not a tracked skill file")
    for rel in files:
        text = flat(open(os.path.join(ROOT, rel), encoding="utf-8").read())
        for arel, sentence in ALLOWED:
            if arel != rel:
                continue
            s = flat(sentence)
            if s not in text:
                errors.append(f"{rel}: allowed sentence no longer present, remove it from ALLOWED: {s[:80]}...")
            text = text.replace(s, "")
        for m in PATTERN.finditer(text):
            context = text[max(0, m.start() - 60):m.end() + 60]
            errors.append(f"{rel}: '{m.group(0)}' in: ...{context}...")
    for e in errors:
        print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
    print(f"wording: {len(files)} skill files, {len(ALLOWED)} allowed sentence(s), {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
