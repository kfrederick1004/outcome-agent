#!/bin/bash
# The daily job launchd runs at 6 AM: start Postgres, then one full worker pass.
# Installed by `pnpm schedule:install`; output goes to logs/worker-YYYY-MM-DD.log.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.nvm/versions/node/v22.13.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

mkdir -p logs
LOG="logs/worker-$(date +%F).log"
exec >>"$LOG" 2>&1
echo "=== $(date) ==="

# Docker Desktop may not be running at 6 AM: start it and wait up to 3 minutes.
if ! docker info >/dev/null 2>&1; then
  echo "Starting Docker Desktop…"
  open -a Docker
  for _ in $(seq 1 90); do
    docker info >/dev/null 2>&1 && break
    sleep 2
  done
fi
docker compose up -d --wait || { echo "Postgres didn't start; giving up."; exit 1; }

RUN_OUT="$(mktemp)"
pnpm worker:run 2>&1 | tee "$RUN_OUT"
status=${PIPESTATUS[0]}
echo "=== exit $status ==="

# The Gmail sign-in expired (Google ends it every 7 days while the app is in Testing):
# say so on screen, since the morning email that would have told you can't go out.
if grep -q "sign-in has expired or was revoked" "$RUN_OUT"; then
  osascript -e 'display notification "Gmail sign-in expired. Run pnpm gmail:auth in outcome-agent." with title "Outcome Agent"' || true
fi
rm -f "$RUN_OUT"

# Keep 30 days of logs.
find logs -name 'worker-*.log' -mtime +30 -delete
exit $status
