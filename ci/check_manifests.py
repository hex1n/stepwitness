#!/usr/bin/env python3
"""Check the plugin manifests and skill front matter. Standard library only.

- every manifest and marketplace file is valid JSON with its required fields
- the Claude Code and Codex plugin.json agree on name and version (semver)
- marketplace sources point at the plugin directory, which holds both manifests
- the Codex "skills" path exists; each SKILL.md has a name matching its
  directory and a non-empty description of at most 500 characters
- no generated workspace (.stepwitness/, .scratch/) is tracked
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
PLUGIN = ROOT / "plugins" / "stepwitness"
SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
errors = []


def err(msg):
    errors.append(msg)


def load(rel):
    path = ROOT / rel
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        err(f"{rel}: missing")
    except json.JSONDecodeError as e:
        err(f"{rel}: invalid JSON ({e})")
    return None


def need(data, rel, *keys):
    for key in keys:
        cur = data
        for part in key.split("."):
            cur = cur.get(part) if isinstance(cur, dict) else None
        if not isinstance(cur, str) or not cur.strip():
            err(f"{rel}: missing or empty \"{key}\"")



claude_rel = "plugins/stepwitness/.claude-plugin/plugin.json"
codex_rel = "plugins/stepwitness/.codex-plugin/plugin.json"
claude = load(claude_rel)
codex = load(codex_rel)
for data, rel in ((claude, claude_rel), (codex, codex_rel)):
    if data is not None:
        need(data, rel, "name", "version", "description", "author.name")
        if isinstance(data.get("version"), str) and not SEMVER.match(data["version"]):
            err(f"{rel}: version \"{data['version']}\" is not semver")
if claude and codex:
    for key in ("name", "version"):
        if claude.get(key) != codex.get(key):
            err(f"plugin.json {key} differs: Claude Code {claude.get(key)!r}, Codex {codex.get(key)!r}")
if codex:
    need(codex, codex_rel, "skills", "interface.displayName")
    skills = codex.get("skills")
    if isinstance(skills, str) and not (PLUGIN / skills).is_dir():
        err(f"{codex_rel}: skills path {skills!r} is not a directory")

# Marketplaces: Claude Code (.claude-plugin) and Codex (.agents/plugins)
cc_rel = ".claude-plugin/marketplace.json"
cx_rel = ".agents/plugins/marketplace.json"
for rel in (cc_rel, cx_rel):
    data = load(rel)
    if data is None:
        continue
    need(data, rel, "name")
    plugins = data.get("plugins")
    if not isinstance(plugins, list) or not plugins:
        err(f"{rel}: \"plugins\" must be a non-empty list")
        continue
    for i, entry in enumerate(plugins):
        src = entry.get("source")
        raw = src.get("path") if isinstance(src, dict) else src
        if not isinstance(raw, str):
            err(f"{rel}: plugins[{i}] has no source path")
            continue
        dest = (ROOT / raw).resolve()
        if dest != PLUGIN.resolve():
            err(f"{rel}: plugins[{i}] source {raw!r} is not plugins/stepwitness")
        if claude and entry.get("name") != claude.get("name"):
            err(f"{rel}: plugins[{i}] name {entry.get('name')!r} differs from plugin.json {claude.get('name')!r}")

# Skill front matter
DESCRIPTION_MAX = 500  # Codex caps a skill description at 500 characters; Claude Code allows 1024


def skill_description(front):
    """Return the description as one string (plain, quoted, or > / | block), or None."""
    m = re.search(r"^description:[ \t]*(.*)$", front, re.M)
    if not m:
        return None
    head = m.group(1).strip()
    if head and head[0] in ">|":
        lines = []
        for line in front[m.end():].split("\n")[1:]:
            if line.strip() and not line[:1].isspace():
                break
            lines.append(line.strip())
        joiner = " " if head[0] == ">" else "\n"
        return joiner.join(l for l in lines if l).strip()
    return head.strip("'\"").strip()


descriptions = []
skill_root = PLUGIN / (codex.get("skills", "skills") if codex else "skills")
skill_files = sorted(skill_root.glob("*/SKILL.md"))
if not skill_files:
    err(f"no SKILL.md under {skill_root.relative_to(ROOT)}")
for path in skill_files:
    rel = path.relative_to(ROOT)
    text = path.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    if not m:
        err(f"{rel}: no YAML front matter")
        continue
    front = m.group(1)
    name = re.search(r"^name:\s*(\S.*)$", front, re.M)
    if not name:
        err(f"{rel}: front matter has no name")
    elif name.group(1).strip() != path.parent.name:
        err(f"{rel}: name {name.group(1).strip()!r} differs from its directory {path.parent.name!r}")
    desc = skill_description(front)
    if desc is None:
        err(f"{rel}: front matter has no description")
    elif not desc:
        err(f"{rel}: description is empty")
    elif len(desc) > DESCRIPTION_MAX:
        err(f"{rel}: description is {len(desc)} characters, over {DESCRIPTION_MAX}")
    else:
        descriptions.append((rel, len(desc)))

# Generated workspaces must never be tracked
tracked = subprocess.check_output(
    ["git", "-C", str(ROOT), "ls-files", "--", ".stepwitness", ".scratch", ":(glob)**/.stepwitness/**", ":(glob)**/.scratch/**"],
    text=True,
).split()
for rel in tracked:
    err(f"{rel}: generated workspace file is tracked")

for e in errors:
    print(f"::error::{e}" if "GITHUB_ACTIONS" in os.environ else e)
version = claude.get("version") if claude else "?"
sizes = ", ".join(f"{r.parent.name} description {n} chars" for r, n in descriptions)
print(f"manifests: version {version}, {len(skill_files)} skill(s) ({sizes}), {len(errors)} problem(s)")
sys.exit(1 if errors else 0)
