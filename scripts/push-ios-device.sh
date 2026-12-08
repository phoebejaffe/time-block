#!/bin/sh
# Build the web bundle, compile the iOS app, and install it on a connected
# device. `npx cap run ios` is avoided on purpose: it reads the `scheme`
# URL scheme in capacitor.config.ts as an Xcode scheme name and fails.
#
# Usage: scripts/push-ios-device.sh [device-name-or-udid]
set -eu

cd "$(dirname "$0")/.."

DEVICE="${1:-${TIMEBLOCK_IOS_DEVICE:-}}"
if [ -z "$DEVICE" ]; then
  echo "No device given — pass one as an argument or set TIMEBLOCK_IOS_DEVICE." >&2
  echo "List devices with: xcrun devicectl list devices" >&2
  exit 1
fi

# xcodebuild -destination wants the hex UDID; resolve a device name if needed.
if echo "$DEVICE" | grep -qE '^[0-9A-Fa-f-]{25,}$'; then
  UDID="$DEVICE"
else
  UDID="$(xcrun devicectl list devices 2>/dev/null \
    | awk -v name="$DEVICE" \
        'index($0, name) && /physical/ {
           for (i = 1; i <= NF; i++)
             if ($i ~ /^[0-9A-F-]{25,}$/) { print $i; exit }
         }' \
    | head -1)"
fi
if [ -z "${UDID:-}" ]; then
  echo "No connected iPhone matching '$DEVICE'." >&2
  echo "List devices with: xcrun devicectl list devices" >&2
  exit 1
fi

DERIVED="ios/DerivedData/device"
APP_PATH="$DERIVED/Build/Products/Debug-iphoneos/App.app"

echo "==> npm run ios:sync (web bundle -> ios/, bridge + widget wiring)"
npm run ios:sync

echo "==> xcodebuild for $DEVICE ($UDID)"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "id=$UDID" -derivedDataPath "$DERIVED" build

echo "==> devicectl install -> $DEVICE"
xcrun devicectl device install app --device "$UDID" "$APP_PATH"

echo "Done — App installed on $DEVICE."
