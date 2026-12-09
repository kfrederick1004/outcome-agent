#!/bin/bash
# Install or remove the macOS launchd job that runs the worker every day at 6:00 local time.
# Usage: scripts/schedule.sh install | uninstall | status
set -euo pipefail

LABEL="local.outcome-agent.worker"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="gui/$(id -u)"

case "${1:-}" in
  install)
    tz="$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')"
    mkdir -p "$HOME/Library/LaunchAgents" "$ROOT/logs"
    cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$ROOT/scripts/daily-run.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$ROOT/logs/launchd.log</string>
  <key>StandardErrorPath</key><string>$ROOT/logs/launchd.log</string>
</dict>
</plist>
PLIST
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Scheduled: the worker runs daily at 6:00 ($tz). Logs: $ROOT/logs/"
    [ "$tz" = "America/Chicago" ] || echo "Note: this Mac isn't on Central time; 6:00 is in $tz."
    echo "If the Mac is asleep at 6:00, the run starts when it wakes. Run now with: launchctl kickstart $DOMAIN/$LABEL"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed the daily worker job."
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "state|last exit|runs" || echo "Not scheduled."
    ;;
  *)
    echo "Usage: $0 install | uninstall | status"; exit 1 ;;
esac
