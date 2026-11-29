#!/usr/bin/env python3
"""Check that every relative Markdown link and #anchor in tracked files resolves.

Standard library only. Anchors follow GitHub's heading slugs: lowercase, drop
punctuation except "-" and "_", turn spaces into "-", and number repeats.
"""
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
FENCE = re.compile(r"^\s*(```|~~~)")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
LINK = re.compile(r"!?\[(?:[^\[\]]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
INLINE_CODE = re.compile(r"`[^`]*`")
EXTERNAL = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")


def strip_code(lines):
    """Yield (line_number, text) for lines outside fenced code, inline code removed."""
    in_fence = False
    for no, line in enumerate(lines, 1):
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence:
            yield no, line


def slugify(text):
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)  # links -> their text
    text = re.sub(r"<[^>]+>", "", text)  # inline HTML tags
    text = text.lower()
    text = re.sub(r"[^\w\- ]", "", text)
    return text.replace(" ", "-")


_anchor_cache = {}


def anchors(path):
    if path not in _anchor_cache:
        seen = {}
        found = set()
        lines = path.read_text(encoding="utf-8").splitlines()
        for _, line in strip_code(lines):
            m = HEADING.match(line)
            if not m:
                continue
            base = slugify(m.group(2))
            n = seen.get(base, 0)
            seen[base] = n + 1
            found.add(base if n == 0 else f"{base}-{n}")
        for m in re.finditer(r"<a\s+(?:name|id)=\"([^\"]+)\"", path.read_text(encoding="utf-8")):
            found.add(m.group(1))
        _anchor_cache[path] = found
    return _anchor_cache[path]


def main():
    files = subprocess.check_output(["git", "-C", str(ROOT), "ls-files", "*.md"], text=True).split()
    errors = []
    checked = 0
    for rel in files:
        src = ROOT / rel
        for no, line in strip_code(src.read_text(encoding="utf-8").splitlines()):
            for m in LINK.finditer(INLINE_CODE.sub("", line)):
                target = m.group(1)
                if EXTERNAL.match(target):
                    continue
                checked += 1
                path_part, _, frag = target.partition("#")
                dest = (src.parent / unquote(path_part)).resolve() if path_part else src
                where = f"{rel}:{no}: {target}"
                try:
                    dest.relative_to(ROOT)
                except ValueError:
                    errors.append(f"{where} -> points outside the repository")
                    continue
                if not dest.exists():
                    errors.append(f"{where} -> missing file")
                    continue
                if frag:
                    if dest.suffix.lower() != ".md" or dest.is_dir():
                        errors.append(f"{where} -> anchor on a non-Markdown target")
                    elif unquote(frag).lower() not in anchors(dest):
                        errors.append(f"{where} -> no heading for #{frag}")
    for e in errors:
        print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
    print(f"links: {checked} relative links in {len(files)} files, {len(errors)} broken")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
