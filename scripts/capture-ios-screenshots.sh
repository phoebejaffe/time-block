#!/bin/bash
# Build the screenshot-demo web bundle, install it on iPhone/iPad simulators,
# relaunch once per capture state, and validate App Store screenshot sizes.
set -euo pipefail

cd "$(dirname "$0")/.."

OUTPUT_DIR="ios/App/build/screenshots"
STEPS_CSV="home,edit,run,library,settings"
SKIP_BUILD=0
IPHONE_REQUEST="${TIMEBLOCK_SCREENSHOT_IPHONE:-}"
IPAD_REQUEST="${TIMEBLOCK_SCREENSHOT_IPAD:-}"

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/capture-ios-screenshots.sh [options]

Options:
  --output DIR        Screenshot output directory (default ios/App/build/screenshots)
  --steps CSV         Capture states (default home,edit,run,library,settings)
  --iphone DEVICE     Simulator name or UDID for the iPhone capture
  --ipad DEVICE       Simulator name or UDID for the iPad capture
  --skip-build        Reuse ios/DerivedData/screenshots without rebuilding
  -h, --help          Show this help

Environment overrides: TIMEBLOCK_SCREENSHOT_IPHONE, TIMEBLOCK_SCREENSHOT_IPAD,
CAPTURE_DELAY_SECONDS (default 10),
CAPTURE_RETRIES (default 4), CAPTURE_RETRY_DELAY_SECONDS (default 5).
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      OUTPUT_DIR="${2:?--output needs a directory}"
      shift
      ;;
    --steps)
      STEPS_CSV="${2:?--steps needs a comma-separated value}"
      shift
      ;;
    --iphone)
      IPHONE_REQUEST="${2:?--iphone needs a device}"
      shift
      ;;
    --ipad)
      IPAD_REQUEST="${2:?--ipad needs a device}"
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

IFS=',' read -r -a STEPS <<< "$STEPS_CSV"
for step in "${STEPS[@]}"; do
  case "$step" in
    home|edit|run|library|settings) ;;
    *)
      echo "Unknown screenshot step: $step" >&2
      echo "Known steps: home, edit, run, library, settings" >&2
      exit 1
      ;;
  esac
done

SELECTION="$(python3 - "$IPHONE_REQUEST" "$IPAD_REQUEST" <<'PY'
import json
import subprocess
import sys

iphone_request, ipad_request = sys.argv[1], sys.argv[2]


def simctl_json(*args):
    return json.loads(subprocess.check_output(["xcrun", "simctl", *args, "-j"], text=True))


def available_devices():
    rows = []
    for runtime, devices in simctl_json("list", "devices", "available")["devices"].items():
        if "iOS" not in runtime:
            continue
        for device in devices:
            if device.get("isAvailable"):
                rows.append((runtime, device))
    return rows


def matches(device, request):
    needle = request.casefold()
    return (
        needle == device.get("udid", "").casefold()
        or needle in device.get("name", "").casefold()
    )


def choose(kind, request):
    rows = available_devices()

    def is_kind(device):
        name = device.get("name", "")
        if kind == "iphone":
            return name.startswith("iPhone") and "Duo" not in name
        return name.startswith("iPad")

    if request:
        found = [device for _runtime, device in rows if is_kind(device) and matches(device, request)]
        if len(found) == 1:
            return found[0]
        if not found:
            raise SystemExit(f"No available {kind} simulator matches {request!r}")
        raise SystemExit(f"More than one {kind} simulator matches {request!r}")

    def preferred(device):
        name = device.get("name", "")
        if kind == "iphone":
            return "Pro Max" in name
        return "13-inch" in name and ("iPad Pro" in name or "iPad Air" in name)

    for _runtime, device in rows:
        if is_kind(device) and preferred(device):
            return device

    device_types = simctl_json("list", "devicetypes")["devicetypes"]
    runtimes = simctl_json("list", "runtimes")["runtimes"]
    runtime = next(
        (item for item in runtimes if item.get("isAvailable") and item.get("name", "").startswith("iOS")),
        None,
    )
    if runtime is None:
        raise SystemExit("No available iOS simulator runtime found")

    def type_matches(device_type):
        name = device_type.get("name", "")
        if kind == "iphone":
            return name.startswith("iPhone") and "Pro Max" in name
        return name.startswith("iPad Pro 13-inch") or name.startswith("iPad Air 13-inch")

    device_type = next((item for item in device_types if type_matches(item)), None)
    if device_type is None:
        raise SystemExit(f"No creatable {kind} simulator device type found")

    created_name = f"Time Block {kind} screenshots"
    udid = subprocess.check_output(
        [
            "xcrun",
            "simctl",
            "create",
            created_name,
            device_type["identifier"],
            runtime["identifier"],
        ],
        text=True,
    ).strip()
    for _runtime, device in available_devices():
        if device.get("udid") == udid:
            return device
    raise SystemExit(f"Created {created_name}, but it did not appear in simctl")


iphone = choose("iphone", iphone_request.strip())
ipad = choose("ipad", ipad_request.strip())
print("\t".join([iphone["udid"], iphone["name"], ipad["udid"], ipad["name"]]))
PY
)"

IFS=$'\t' read -r IPHONE_UDID IPHONE_NAME IPAD_UDID IPAD_NAME <<< "$SELECTION"
DEVICE_UDIDS=("$IPHONE_UDID" "$IPAD_UDID")
DEVICE_NAMES=("$IPHONE_NAME" "$IPAD_NAME")
DEVICE_KINDS=("iphone" "ipad")

echo "==> iPhone simulator: $IPHONE_NAME ($IPHONE_UDID)"
echo "==> iPad simulator: $IPAD_NAME ($IPAD_UDID)"

wait_for_simulator_boot() {
  python3 - "$1" <<'PYBOOT'
import json
import subprocess
import sys
import time

udid = sys.argv[1]
for _ in range(90):
    listing = json.loads(
        subprocess.check_output(
            ["xcrun", "simctl", "list", "devices", "-j"], text=True
        )
    )
    for devices in listing["devices"].values():
        for device in devices:
            if device.get("udid") == udid and device.get("state") == "Booted":
                sys.exit(0)
    time.sleep(1)
raise SystemExit(f"Timed out waiting for simulator {udid} to boot")
PYBOOT
}

for udid in "${DEVICE_UDIDS[@]}"; do
  xcrun simctl boot "$udid" >/dev/null 2>&1 || true
  wait_for_simulator_boot "$udid"
  xcrun simctl ui "$udid" appearance light >/dev/null
  xcrun simctl status_bar "$udid" clear >/dev/null
  xcrun simctl status_bar "$udid" override \
    --time "8:20" \
    --dataNetwork wifi \
    --wifiMode active \
    --wifiBars 3 \
    --cellularMode active \
    --cellularBars 4 \
    --batteryState charged \
    --batteryLevel 100 >/dev/null
 done

DERIVED="ios/DerivedData/screenshots"
APP_PATH="$DERIVED/Build/Products/Debug-iphonesimulator/App.app"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "==> npm run ios:sync with VITE_SCREENSHOT_DEMO=true"
  VITE_SCREENSHOT_DEMO=true npm run ios:sync

  echo "==> xcodebuild simulator app"
  xcodebuild \
    -project ios/App/App.xcodeproj \
    -scheme App \
    -configuration Debug \
    -destination "platform=iOS Simulator,id=$IPHONE_UDID" \
    -derivedDataPath "$DERIVED" \
    build
fi

if [[ ! -d "$APP_PATH" ]]; then
  echo "Simulator app not found at $APP_PATH; run without --skip-build first." >&2
  exit 1
fi

for udid in "${DEVICE_UDIDS[@]}"; do
  echo "==> install on $udid"
  xcrun simctl install "$udid" "$APP_PATH"
 done

BASE_TIME="$(python3 - <<'PY'
from datetime import datetime
base = datetime.now().astimezone().replace(hour=8, minute=20, second=0, microsecond=0)
print(base.isoformat())
PY
)"
CAPTURE_DELAY="${CAPTURE_DELAY_SECONDS:-10}"
CAPTURE_RETRIES="${CAPTURE_RETRIES:-4}"
CAPTURE_RETRY_DELAY="${CAPTURE_RETRY_DELAY_SECONDS:-5}"
mkdir -p "$OUTPUT_DIR"

echo "==> demo base time: $BASE_TIME"
failures=0
for index in "${!DEVICE_UDIDS[@]}"; do
  udid="${DEVICE_UDIDS[$index]}"
  name="${DEVICE_NAMES[$index]}"
  kind="${DEVICE_KINDS[$index]}"
  if [[ "$kind" == "ipad" ]]; then
    expected="2064x2752"
  else
    expected="1320x2868"
  fi

  for step in "${STEPS[@]}"; do
    output="$OUTPUT_DIR/${kind}-${step}.png"
    echo "==> capture $kind/$step on $name"
    SIMCTL_CHILD_TIMEBLOCK_SCREENSHOT_STEP="$step" \
    SIMCTL_CHILD_TIMEBLOCK_SCREENSHOT_BASE_TIME="$BASE_TIME" \
      xcrun simctl launch --terminate-running-process "$udid" day.timeblock.app >/dev/null
    sleep "$CAPTURE_DELAY"
    captured=0
    for attempt in $(seq 1 "$CAPTURE_RETRIES"); do
      rm -f "$output"
      if xcrun simctl io "$udid" screenshot --display primary "$output" >/dev/null 2>&1 && [[ -s "$output" ]]; then
        if content_check="$(python3 scripts/validate-screenshot-png.py "$output" 2>&1)"; then
          captured=1
          break
        fi
        echo "    screenshot attempt $attempt was blank or still loading ($content_check)" >&2
      else
        echo "    screenshot attempt $attempt failed; retrying" >&2
      fi
      if [[ "$attempt" -lt "$CAPTURE_RETRIES" ]]; then
        sleep "$CAPTURE_RETRY_DELAY"
      fi
    done
    if [[ "$captured" -ne 1 ]]; then
      echo "    CAPTURE FAILED: simulator did not produce a rendered $output" >&2
      failures=1
      continue
    fi

    dimensions="$(sips -g pixelWidth -g pixelHeight "$output" 2>/dev/null | awk '/pixelWidth:/ { width=$2 } /pixelHeight:/ { height=$2 } END { print width "x" height }')"
    if [[ "$dimensions" == "$expected" ]]; then
      echo "    $output ($dimensions)"
    else
      echo "    DIMENSION MISMATCH: $output is $dimensions; App Store expects $expected for this device class" >&2
      failures=1
    fi
  done
 done

echo "==> screenshots written to $OUTPUT_DIR"
if [[ "$failures" -ne 0 ]]; then
  echo "One or more screenshots failed capture validation." >&2
  exit 1
fi
