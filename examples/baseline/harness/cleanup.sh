#!/usr/bin/env bash
# Stop the instance launch.sh started and delete only its own data directory.
# Usage: cleanup.sh <pid> <data-dir>
set -euo pipefail
pid=$1; data=$2
case $data in "${TMPDIR:-/tmp}"/stepwitness-demo-data.*) ;; *) echo "refusing to delete $data: not a launch.sh data dir" >&2; exit 1;; esac
[[ -L $data ]] && { echo "refusing to delete symlink $data" >&2; exit 1; }
kill "$pid" 2>/dev/null || true
for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
rm -rf -- "$data"
if kill -0 "$pid" 2>/dev/null || [[ -e $data ]]; then echo "cleanup incomplete" >&2; exit 1; fi
echo "stopped $pid, removed $data"
