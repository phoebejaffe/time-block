#!/bin/sh
# Copy Time Block's persistent shared diagnostics log from a connected iPhone.
# New builds store it in the copyable Library/Caches app-group subdirectory.
# Usage: scripts/pull-ios-diagnostics.sh [device-name-or-udid] [destination]
set -eu

DEVICE="${1:-${TIMEBLOCK_IOS_DEVICE:-}}"
if [ -z "$DEVICE" ]; then
  echo "No device given — pass one as an argument or set TIMEBLOCK_IOS_DEVICE." >&2
  echo "List devices with: xcrun devicectl list devices" >&2
  exit 1
fi
DESTINATION="${2:-/tmp/timeblock-ios-diag.log}"

xcrun devicectl device copy from \
  --device "$DEVICE" \
  --domain-type appGroupDataContainer \
  --domain-identifier group.day.timeblock.app.snapshot \
  --source Library/Caches/timeblock-diagnostics.log \
  --destination "$DESTINATION"

echo "Diagnostics copied to $DESTINATION"
