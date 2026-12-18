#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

# cap sync/update can drop manually wired targets; setup-targets is idempotent
# and also keeps the App scheme's test action in sync.
ruby ios/setup-targets.rb

destination="${TIMEBLOCK_IOS_DESTINATION:-}"
if [[ -z "$destination" ]]; then
  device_id="$(python3 - <<'PY'
import json
import subprocess
import sys

try:
    raw = subprocess.check_output(
        ["xcrun", "simctl", "list", "devices", "available", "-j"],
        text=True,
    )
    devices = json.loads(raw)["devices"]
except Exception as error:
    sys.exit(f"Could not list available iOS simulators: {error}")

for runtime, entries in devices.items():
    if ".iOS-" not in runtime and "iOS" not in runtime:
        continue
    for entry in entries:
        if entry.get("isAvailable") and "iPhone" in entry.get("name", ""):
            print(entry["udid"])
            sys.exit(0)

sys.exit("No available iPhone simulator found; create one in Xcode or set TIMEBLOCK_IOS_DESTINATION")
PY
)"
  destination="platform=iOS Simulator,id=${device_id}"
fi

xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -destination "$destination" \
  "$@" \
  test
