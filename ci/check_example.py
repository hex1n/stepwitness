#!/usr/bin/env python3
"""Check the dogfooding baseline in examples/baseline/ and replay its scenarios.

1. Structure: the harness has its targets table and five sections in order, the
   feature map exists, the plan declares execution-anchors/v1, the report has one
   `### <ID> `<status>`` heading per selected ID whose tally matches the counts
   line, and every issue file is linked from the report and links back to it.
2. Replay: start examples/demo-app through the baseline's own harness, run the
   baseline's check_orders.py for launch A, the held IDs and launch B, and require
   every ID's status to equal the status the report records. The report is the
   only expected-outcome source; there is no separate expected file.

Exit 0 when both hold. Needs python3, bash, curl and git.
"""
import json
import re
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
BASE_DIR = ROOT / "examples" / "baseline"
HARNESS = BASE_DIR / "harness"
CHECK = BASE_DIR / "scenarios" / "orders" / "check_orders.py"
STATUSES = ("passed", "failed", "blocked", "skipped", "unverified")
errors = []


def err(msg):
    errors.append(msg)
    print(f"ERROR: {msg}")


def check_structure():
    harness = (HARNESS / "HARNESS.md").read_text()
    heads = [m.group(1).strip() for m in re.finditer(r"^## (.+)$", harness, re.M)]
    want = ["Launch", "Doctor", "Drive", "Evidence", "Cleanup"]
    found = [h for h in heads if h in want]
    if found != want:
        err(f"HARNESS.md sections {found}, want {want} in that order")
    launch_at = harness.find("\n## Launch")
    if not re.search(r"^\|.+\|$", harness[:launch_at], re.M):
        err("HARNESS.md has no targets table before Launch")

    if not (HARNESS / "features" / "index.md").is_file():
        err("harness/features/index.md missing")
    for feature in sorted((HARNESS / "features").glob("*.md")):
        if feature.name == "index.md":
            continue
        text = feature.read_text()
        for label in ("Reach", "Drive", "End state", "Gotchas"):
            if f"**{label}:**" not in text:
                err(f"{feature.relative_to(ROOT)}: no **{label}:** entry")

    plans = sorted((BASE_DIR / "plans").glob("*/*-e2e-test-plan.md"))
    if not plans:
        err("no plan named {yyyymmdd}-{feature}-e2e-test-plan.md")
    for plan in plans:
        if "execution-anchors/v1" not in plan.read_text():
            err(f"{plan.relative_to(ROOT)}: no execution-anchors/v1 declaration")

    reports = sorted((BASE_DIR / "runs").glob("*/*/*-e2e-test-report.md"))
    if len(reports) != 1:
        err(f"want exactly one run report, found {len(reports)}")
        return None
    report = reports[0]
    text = report.read_text()
    recorded = {}
    for m in re.finditer(r"^### (\S+) `(\w+)`\s*$", text, re.M):
        sid, status = m.groups()
        if status not in STATUSES:
            err(f"report: {sid} has unknown status {status!r}")
        if sid in recorded:
            err(f"report: {sid} has two headings")
        recorded[sid] = status
    tally = Counter(recorded.values())
    for status in STATUSES:
        m = re.search(rf"(\d+) `{status}`", text)
        if not m:
            err(f"report: counts line has no `{status}`")
        elif int(m.group(1)) != tally[status]:
            err(f"report: counts say {m.group(1)} {status}, headings say {tally[status]}")

    issues = sorted((report.parent / "issues").glob("*.md"))
    for issue in issues:
        rel = f"issues/{issue.name}"
        if f"]({rel}" not in text:
            err(f"report does not link {rel}")
        if f"](../{report.name}" not in issue.read_text():
            err(f"{rel} does not link back to the report")
    print(f"structure: {len(recorded)} report IDs {dict(tally)}, {len(issues)} issue files")
    return recorded


def run(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True, **kw)


def launch(run_dir):
    p = run(["bash", str(HARNESS / "launch.sh"), str(run_dir)])
    if p.returncode != 0:
        raise RuntimeError(f"launch failed: {p.stdout}{p.stderr}")
    return dict(kv.split("=", 1) for kv in p.stdout.split())


def checks(inst, out, ids=None):
    cmd = [sys.executable, "-B", str(CHECK), "--base", inst["BASE"], "--data-dir", inst["DATA"], "--json", str(out)]
    if ids:
        cmd += ["--ids", ",".join(ids)]
    p = run(cmd)
    print(p.stdout, end="")
    if not out.exists():
        raise RuntimeError(f"check wrote no results: {p.stderr}")
    return {r["id"]: r["status"] for r in json.loads(out.read_text())}


def cleanup(inst):
    p = run(["bash", str(HARNESS / "cleanup.sh"), inst["PID"], inst["DATA"]])
    if p.returncode != 0:
        err(f"cleanup failed: {p.stdout}{p.stderr}")


def replay(recorded):
    sys.path.insert(0, str(CHECK.parent))
    import check_orders  # noqa: E402  only for its run-order and held-ID lists

    observed = {}
    with tempfile.TemporaryDirectory(prefix="stepwitness-example-") as tmp:
        tmp = Path(tmp)
        for name, ids in (("a", None), ("b", ["SC-01.B2"])):
            inst = launch(tmp / f"launch-{name}")
            try:
                observed |= checks(inst, tmp / f"{name}.json", ids)
                if name == "a":
                    observed |= checks(inst, tmp / "held.json", list(check_orders.HELD))
            finally:
                cleanup(inst)
    for sid in sorted(set(recorded) | set(observed)):
        want, got = recorded.get(sid, "absent"), observed.get(sid, "not run")
        if want != got:
            err(f"replay: {sid} report says {want}, replay gives {got}")
    print(f"replay: {len(observed)} IDs, {sum(recorded.get(k) == v for k, v in observed.items())} match the report")


recorded = check_structure()
if recorded is not None:
    try:
        replay(recorded)
    except RuntimeError as e:
        err(str(e))
print(f"example: {len(errors)} problems")
sys.exit(1 if errors else 0)
