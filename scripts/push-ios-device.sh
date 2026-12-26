#!/bin/bash
# Build the web bundle, compile the iOS app, install it on a connected
# device, and relaunch it. `npx cap run ios` is avoided on purpose: it reads
# the `scheme` URL scheme in capacitor.config.ts as an Xcode scheme name and
# fails.
set -euo pipefail

cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/push-ios-device.sh [device-name-or-udid] [--no-launch]

If no device is given and TIMEBLOCK_IOS_DEVICE is unset, the script uses the
only paired physical iOS device it can find. If multiple physical devices are
present, pass a device name or UDID explicitly.
USAGE
}

DEVICE_REQUEST=""
LAUNCH_AFTER_INSTALL=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-launch)
      LAUNCH_AFTER_INSTALL=0
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
    *)
      if [[ -n "$DEVICE_REQUEST" ]]; then
        echo "Only one device may be given." >&2
        usage
        exit 1
      fi
      DEVICE_REQUEST="$1"
      ;;
  esac
  shift
done

DEVICE_REQUEST="${DEVICE_REQUEST:-${TIMEBLOCK_IOS_DEVICE:-}}"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -f "$TMP_DIR/devices.json" "$TMP_DIR/devicectl.out" "$TMP_DIR/devicectl.err"
  rmdir "$TMP_DIR" 2>/dev/null || true
}
trap cleanup EXIT

if ! xcrun devicectl list devices \
  --json-output "$TMP_DIR/devices.json" \
  --omit-deprecated-fields-in-json \
  >"$TMP_DIR/devicectl.out" 2>"$TMP_DIR/devicectl.err"; then
  echo "Could not list devices with devicectl:" >&2
  cat "$TMP_DIR/devicectl.err" >&2
  exit 1
fi

DEVICE_SELECTION="$(python3 - "$TMP_DIR/devices.json" "$DEVICE_REQUEST" <<'PY'
import json
import sys

path = sys.argv[1]
requested = sys.argv[2].strip()
with open(path, encoding="utf-8") as handle:
    listing = json.load(handle)

candidates = []
for device in (listing.get("result") or {}).get("devices") or []:
    properties = device.get("properties") or {}
    hardware = properties.get("hardware") or {}
    connection = properties.get("connection") or {}
    state = properties.get("state") or {}
    udid = hardware.get("udid") or ""
    name = state.get("name") or hardware.get("marketingName") or "unnamed device"
    identifier = device.get("identifier") or ""
    reality = hardware.get("reality") or hardware.get("fidelity")
    platform = hardware.get("platform") or hardware.get("osPlatform")
    if reality != "physical":
        continue
    if platform != "iOS":
        continue
    if connection.get("pairingState") != "paired":
        continue
    if not udid:
        continue
    candidates.append({
        "udid": udid,
        "name": name,
        "identifier": identifier,
    })

if requested:
    needle = requested.casefold()
    matches = [
        device for device in candidates
        if needle in device["name"].casefold()
        or needle in device["udid"].casefold()
        or needle in device["identifier"].casefold()
    ]
else:
    matches = candidates

if len(matches) != 1:
    if not candidates:
        print("No paired physical iOS devices found. Connect and pair a device first.", file=sys.stderr)
    elif requested and not matches:
        print(f"No paired physical iOS device matches {requested!r}.", file=sys.stderr)
    else:
        print("Multiple paired physical iOS devices found; pass one explicitly:", file=sys.stderr)
    for device in candidates:
        print(f"  {device['name']} — {device['udid']}", file=sys.stderr)
    sys.exit(1)

selected = matches[0]
print(f"{selected['udid']}\t{selected['name']}")
PY
)"

if [[ "$DEVICE_SELECTION" != *$'\t'* ]]; then
  echo "Internal error selecting an iOS device." >&2
  exit 1
fi
UDID="${DEVICE_SELECTION%%$'\t'*}"
DEVICE_NAME="${DEVICE_SELECTION#*$'\t'}"

DERIVED="ios/DerivedData/device"
APP_PATH="$DERIVED/Build/Products/Debug-iphoneos/App.app"

echo "==> npm run ios:sync (web bundle -> ios/, bridge + widget wiring)"
npm run ios:sync

echo "==> xcodebuild for $DEVICE_NAME ($UDID)"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "id=$UDID" -derivedDataPath "$DERIVED" build

echo "==> devicectl install -> $DEVICE_NAME"
xcrun devicectl device install app --device "$UDID" "$APP_PATH"

if [[ "$LAUNCH_AFTER_INSTALL" -eq 1 ]]; then
  echo "==> devicectl relaunch -> $DEVICE_NAME"
  if xcrun devicectl device process launch \
    --device "$UDID" \
    --terminate-existing \
    day.timeblock.app; then
    echo "Done — App installed and relaunched on $DEVICE_NAME."
  else
    status=$?
    echo "Install succeeded, but relaunch failed on $DEVICE_NAME. Unlock the device and launch Time Block manually, or rerun the script after resolving the device error." >&2
    exit "$status"
  fi
else
  echo "Done — App installed on $DEVICE_NAME (launch skipped)."
fi
