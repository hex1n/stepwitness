#!/usr/bin/env bash
# Launch the demo order service on a free port with an empty data directory and
# wait for readiness. Prints: BASE=<url> DATA=<dir> PID=<pid> LOG=<file>
# Usage: launch.sh <run-dir> [port]
set -euo pipefail
run_dir=$1; port=${2:-0}
root=$(git rev-parse --show-toplevel)
if [[ $port == 0 ]]; then port=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'); fi
data=$(mktemp -d "${TMPDIR:-/tmp}/stepwitness-demo-data.XXXXXX")
log=$run_dir/app.log
mkdir -p "$run_dir"
PYTHONDONTWRITEBYTECODE=1 python3 "$root/examples/demo-app/app.py" --port "$port" --data-dir "$data" >"$log" 2>&1 &
pid=$!
for _ in $(seq 1 50); do
  if ! kill -0 "$pid" 2>/dev/null; then echo "demo-app exited during startup; see $log" >&2; cat "$log" >&2; exit 1; fi
  if grep -q '^demo-app listening on ' "$log" && curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1; then
    echo "BASE=http://127.0.0.1:$port DATA=$data PID=$pid LOG=$log"; exit 0
  fi
  sleep 0.1
done
echo "demo-app not ready after 5s; see $log" >&2; kill "$pid" 2>/dev/null || true; exit 1
