#!/usr/bin/env bash
# Run every self-check. Same entry point locally and in CI.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
export PYTHONDONTWRITEBYTECODE=1
status=0
for step in "python3 ci/check_links.py" "python3 ci/check_manifests.py" "bash ci/check_ignore_rules.sh" "python3 ci/check_terms.py" "python3 ci/test_check_terms.py"; do
  echo "== $step"
  $step || status=1
done
exit $status
