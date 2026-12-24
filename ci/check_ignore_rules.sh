#!/usr/bin/env bash
# Regression for the git behaviour the "Workspace" and "Output outside the
# workspace" sections of plugins/stepwitness/skills/verify/SKILL.md rely on.
# Each case builds a throwaway repository and does what the rule tells the agent to do.
# Needs only bash and git; the node --test case runs when Node 22+ is present.
set -euo pipefail

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.invalid
export GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.invalid

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export GIT_CEILING_DIRECTORIES=$WORK

pass=0 fail=0
ok()  { pass=$((pass + 1)); echo "ok   - $1"; }
bad() {
  fail=$((fail + 1))
  if [[ -n ${GITHUB_ACTIONS:-} ]]; then echo "::error::ignore rules: $1"; else echo "FAIL - $1"; fi
}
check() { local name=$1; shift; if "$@"; then ok "$name"; else bad "$name"; fi; }

new_repo() { # new_repo <dir>: repository with one tracked README
  mkdir -p "$1"
  git -C "$1" -c init.defaultBranch=main init -q
  echo readme > "$1/README.md"
  git -C "$1" add README.md
  git -C "$1" commit -qm init
}

workspace() { # workspace <repo>: what the skill creates on first use
  local ws=$1/.stepwitness
  mkdir -p "$ws/harness/features" "$ws/scenarios/login" "$ws/plans/login" "$ws/runs/login/20261129-1200"
  printf '*\n' > "$ws/.gitignore"
  echo h > "$ws/harness/HARNESS.md"
  echo f > "$ws/harness/features/login.md"
  echo s > "$ws/scenarios/login/check.sh"
  echo p > "$ws/plans/login/20261129-login-e2e-test-plan.md"
  echo r > "$ws/runs/login/20261129-1200/report.md"
}

dry_run_empty() { [[ -z $(git -C "$1" add --dry-run -A -- .stepwitness) ]]; }
all_ignored() {
  local repo=$1 f
  while IFS= read -r f; do git -C "$repo" check-ignore -q "$f" || return 1; done \
    < <(cd "$repo" && find .stepwitness -type f)
}
exclude_file() { git -C "$1" rev-parse --path-format=absolute --git-path info/exclude; }

# 1. Default workspace stays out of git add -A
R=$WORK/default; new_repo "$R"; workspace "$R"
check "workspace: git add --dry-run -A -- .stepwitness is empty" dry_run_empty "$R"
check "workspace: whole-repo git add -A stages nothing under .stepwitness" \
  bash -c '! git -C "$1" add --dry-run -A | grep -q stepwitness' _ "$R"
check "workspace: every file passes check-ignore" all_ignored "$R"

# 2. A parent rule that re-includes the workspace cannot override the deeper "*"
R=$WORK/reinclude; new_repo "$R"; workspace "$R"
printf '!.stepwitness/\n!.stepwitness/**\n' > "$R/.gitignore"
check "parent !.stepwitness/** does not re-include the workspace" dry_run_empty "$R"
check "parent !.stepwitness/**: every file still ignored" all_ignored "$R"

# 3. A single file in an existing tracked directory goes to info/exclude
R=$WORK/single; new_repo "$R"
mkdir -p "$R/docs"; printf '*.tmp\n' > "$R/docs/.gitignore"; echo old > "$R/docs/old.md"
git -C "$R" add docs; git -C "$R" commit -qm docs
before=$(git -C "$R" hash-object docs/.gitignore)
echo guide > "$R/docs/guide.md"            # untracked sibling the user still wants to add
echo plan > "$R/docs/acceptance.md"        # the output the user asked for
echo /docs/acceptance.md >> "$(exclude_file "$R/docs")"
check "single file: check-ignore passes after the info/exclude line" \
  git -C "$R/docs" check-ignore -q acceptance.md
check "single file: tracked docs/.gitignore is unchanged" \
  bash -c '[[ $(git -C "$1" hash-object docs/.gitignore) == "$2" ]] && git -C "$1" diff --quiet -- docs/.gitignore' _ "$R" "$before"
check "single file: sibling docs/guide.md can still be staged" \
  bash -c 'git -C "$1" add --dry-run -A | grep -q "docs/guide.md"' _ "$R"
check "single file: acceptance.md is not staged" \
  bash -c '! git -C "$1" add --dry-run -A | grep -q acceptance.md' _ "$R"
check "single file: no new .gitignore was written" \
  bash -c '[[ -z $(git -C "$1" ls-files --others --exclude-standard -- "*.gitignore" ":(glob)**/.gitignore") ]]' _ "$R"

# 4. info/exclude is lowest precedence: a project re-include must be caught as a blocker
R=$WORK/blocker; new_repo "$R"
mkdir -p "$R/docs"; printf '!acceptance.md\n' > "$R/docs/.gitignore"
git -C "$R" add docs; git -C "$R" commit -qm docs
echo plan > "$R/docs/acceptance.md"
echo /docs/acceptance.md >> "$(exclude_file "$R")"
check "re-included file: check-ignore reports it as not ignored (blocker)" \
  bash -c '! git -C "$1" check-ignore -q docs/acceptance.md' _ "$R"

# 5. A directory the run creates gets its own "*" ignore file
R=$WORK/freshdir; new_repo "$R"
mkdir -p "$R/out/run1/shots"; printf '*\n' > "$R/out/run1/.gitignore"
echo r > "$R/out/run1/report.md"; echo s > "$R/out/run1/shots/1.png"
check "fresh run directory: nothing under it is staged" \
  bash -c '[[ -z $(git -C "$1" add --dry-run -A -- out) ]]' _ "$R"

# 6. Output in another repository is judged by that repository
A=$WORK/projA; B=$WORK/projB; new_repo "$A"; new_repo "$B"
mkdir -p "$B/reports/run1"; printf '*\n' > "$B/reports/run1/.gitignore"; echo r > "$B/reports/run1/report.md"
check "other repo: check-ignore in the repo that holds the file passes" \
  git -C "$B/reports/run1" check-ignore -q report.md
check "other repo: asking the wrong repo fails instead of passing" \
  bash -c '! git -C "$1" check-ignore -q "$2" 2>/dev/null' _ "$A" "$B/reports/run1/report.md"
check "other repo: B's git add -A stages nothing from the run" \
  bash -c '[[ -z $(git -C "$1" add --dry-run -A -- reports) ]]' _ "$B"

# 7. Output outside every work tree needs no check
mkdir -p "$WORK/plain"
check "outside a work tree: rev-parse --is-inside-work-tree fails" \
  bash -c '! git -C "$1" rev-parse --is-inside-work-tree >/dev/null 2>&1' _ "$WORK/plain"

# 8. The exclude path is absolute from a subdirectory and shared by linked worktrees
R=$WORK/paths; new_repo "$R"; mkdir -p "$R/a/b"
check "exclude path from a subdirectory is absolute" \
  bash -c 'p=$(git -C "$1/a/b" rev-parse --path-format=absolute --git-path info/exclude); [[ $p == /* || $p == [A-Za-z]:/* ]]' _ "$R"
git -C "$R" worktree add -q "$WORK/paths-wt" -b wt
echo x > "$WORK/paths-wt/out.md"
echo /out.md >> "$(exclude_file "$WORK/paths-wt")"
check "linked worktree: info/exclude line is honoured" \
  git -C "$WORK/paths-wt" check-ignore -q out.md

# 9. git clean -fdX removes the whole workspace (the documented warning holds)
R=$WORK/clean; new_repo "$R"; workspace "$R"
git -C "$R" clean -fdXq
check "git clean -fdX removes .stepwitness" bash -c '[[ ! -e "$1/.stepwitness" ]]' _ "$R"

# 10. node --test does not collect checks kept in .stepwitness/scenarios
if command -v node >/dev/null && [[ $(node -p 'process.versions.node.split(".")[0]') -ge 22 ]]; then
  R=$WORK/nodetest; new_repo "$R"; workspace "$R"
  mkdir -p "$R/test"
  echo "import test from 'node:test'; test('ok', () => {});" > "$R/test/ok.test.mjs"
  echo "import test from 'node:test'; test('kept', () => { throw new Error('collected'); });" \
    > "$R/.stepwitness/scenarios/login/login.test.mjs"
  check "node --test skips .stepwitness/scenarios" bash -c 'cd "$1" && node --test >/dev/null 2>&1' _ "$R"
else
  echo "skip - node --test case (needs Node 22+)"
fi

echo "ignore rules: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
