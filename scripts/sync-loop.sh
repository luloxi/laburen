#!/usr/bin/env bash
# Runs the Laburen sync every N minutes (default 10). The box has no cron.
# Start: nohup /workspace/laburen/scripts/sync-loop.sh 10 >> /workspace/laburen-local/sync.log 2>&1 &
# Stop:  pkill -f laburen/scripts/sync-loop.sh
set -u
MIN="${1:-10}"
while true; do
  echo "$(date '+%F %T') $(python3 "$(dirname "$0")/sync.py" 2>&1 | tail -1)"
  sleep "$((MIN * 60))"
done
