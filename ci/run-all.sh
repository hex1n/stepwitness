#!/usr/bin/env bash
# Run every self-check. Same entry point locally and in CI.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
export PYTHONDONTWRITEBYTECODE=1
status=0
for step in "python3 ci/check_links.py" "python3 ci/check_skill_routing.py" "python3 ci/check_skill_wording.py" "python3 ci/check_manifests.py" "python3 ci/check_ui_generic.py" "bash ci/check_ignore_rules.sh" \
            "node --test plugins/stepwitness/skills/verify/scripts/interface-check/core.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/plan-check/core.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/results/results.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/results/status.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/results/rerun.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/capture-check/core.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/ui/host.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/ui/wechat.test.mjs" \
            "node --test plugins/stepwitness/skills/verify/scripts/interface-check/adapters/wechat-callback.test.mjs"; do
  echo "== $step"
  $step || status=1
done
exit $status
