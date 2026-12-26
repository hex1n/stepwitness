#!/usr/bin/env bash
# Run every self-check. Same entry point locally and in CI.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
export PYTHONDONTWRITEBYTECODE=1
status=0
python_bin=python3
command -v python3 >/dev/null || python_bin=python
for step in "$python_bin ci/check_links.py" "$python_bin ci/check_manifests.py" "$python_bin ci/check_helpers.py" "bash ci/check_ignore_rules.sh" \
            "node --test tests/e2e-*.test.*"; do
  echo "== $step"
  $step || status=1
done
exit $status
