#!/usr/bin/env python3
"""Check that the user-interface tools hold nothing of one project. Standard library only.

- No file of scripts/ui names a host other than a local or a reserved one, and none
  holds text outside ASCII, which would be a label of somebody's page.
- The host, the command line and the self-check name no kind of client: what is
  special to one lies in its driver.
"""
import os
import re
import subprocess
import sys

ROOT = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip()
UI = "plugins/stepwitness/skills/verify/scripts/ui"
HOST = re.compile(r"(?:https?|wss?)://([A-Za-z0-9.-]+)")
RESERVED = re.compile(r"^(?:x|localhost|127\.0\.0\.1|.*\.(?:test|example|invalid|localhost))$")
CORE = ("host.mjs", "cli.mjs", "doctor.mjs")
KIND = re.compile(r"playwright|chromium|puppeteer|wechat|weixin|\bwx\b|miniprogram|mini program|appium", re.IGNORECASE)


def problems(rel, text):
    for no, line in enumerate(text.splitlines(), 1):
        for host in HOST.findall(line):
            if not RESERVED.match(host):
                yield f"{rel}:{no}: names the host {host}"
        if not line.isascii():
            yield f"{rel}:{no}: holds text outside ASCII"
        if os.path.basename(rel) in CORE and KIND.search(line):
            yield f"{rel}:{no}: names a kind of client: {KIND.search(line).group(0)}"


def main():
    files = [os.path.relpath(os.path.join(d, f), ROOT).replace(os.sep, "/")
             for d, _, names in os.walk(os.path.join(ROOT, UI)) for f in names if f.endswith((".mjs", ".js"))]
    errors = [p for rel in sorted(files) for p in problems(rel, open(os.path.join(ROOT, rel), encoding="utf-8").read())]
    for e in errors:
        print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
    if not files:
        print(f"no files in {UI}")
    print(f"ui tools: {len(files)} files, {len(errors)} problem(s)")
    return 1 if errors or not files else 0


if __name__ == "__main__":
    sys.exit(main())
