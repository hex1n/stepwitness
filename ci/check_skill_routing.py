#!/usr/bin/env python3
"""Check that each skill's SKILL.md is its only router. Standard library only.

- In a skill directory (plugins/*/skills/*/), a Markdown file other than SKILL.md
  links to no other file: only same-file #anchor links and external URLs.
- No tracked Markdown file has a relative link target starting with ./ or ../;
  a document inside a skill names its neighbours by file name.

Links inside fenced or inline code are ignored. A link whose text spans lines is
still found: each paragraph is checked as one string.
"""
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
FENCE = re.compile(r"^\s*(```|~~~)")
LINK = re.compile(r"!?\[(?:[^\[\]]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
INLINE_CODE = re.compile(r"`[^`]*`")
EXTERNAL = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")
SKILL_DIR = re.compile(r"^plugins/[^/]+/skills/[^/]+/[^/]+\.md$")


def paragraphs(text):
    """Yield (first_line_number, paragraph) outside fenced code, inline code removed."""
    in_fence, buf, start = False, [], 0
    for no, line in enumerate(text.splitlines(), 1):
        if FENCE.match(line):
            if buf:
                yield start, " ".join(buf)
                buf = []
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        if not line.strip():
            if buf:
                yield start, " ".join(buf)
                buf = []
            continue
        if not buf:
            start = no
        buf.append(INLINE_CODE.sub("", line))
    if buf:
        yield start, " ".join(buf)


def main():
    files = subprocess.check_output(["git", "-C", str(ROOT), "ls-files", "*.md"], text=True).split()
    errors = []
    routed = 0
    for rel in files:
        in_skill = bool(SKILL_DIR.match(rel)) and PurePosixPath(rel).name != "SKILL.md"
        routed += in_skill
        text = (ROOT / rel).read_text(encoding="utf-8")
        for no, para in paragraphs(text):
            for m in LINK.finditer(para):
                target = m.group(1)
                if EXTERNAL.match(target):
                    continue
                if target.startswith(("./", "../")):
                    errors.append(f"{rel}:{no}: {target} -> link target starts with ./ or ../")
                if in_skill and not target.startswith("#"):
                    errors.append(f"{rel}:{no}: {target} -> only SKILL.md links to other files in a skill")
    for e in errors:
        print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
    print(f"routing: {len(files)} Markdown files, {routed} non-entry skill files, {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
