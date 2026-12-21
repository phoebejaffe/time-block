#!/bin/bash
# Build, archive, and upload the iOS app to App Store Connect/TestFlight.
set -euo pipefail

cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/testflight-upload.sh [--build-number N] [--team-id TEAM] [--skip-sync]

Builds the current checkout with npm run ios:sync, archives the Release app,
and uploads it to TestFlight. By default the build number is a UTC timestamp.
Authentication uses an App Store Connect API key when ASC_KEY_ID,
ASC_ISSUER_ID, and either ASC_KEY_PATH or ASC_PRIVATE_KEY are present;
otherwise it uses the Apple account signed in to Xcode.
USAGE
}

BUILD_NUMBER="${TIMEBLOCK_TESTFLIGHT_BUILD_NUMBER:-}"
TEAM_ID="${APPLE_TEAM_ID:-}"
SKIP_SYNC=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-number)
      if [[ $# -lt 2 ]]; then
        echo "--build-number requires a value" >&2
        exit 1
      fi
      BUILD_NUMBER="$2"
      shift
      ;;
    --team-id)
      if [[ $# -lt 2 ]]; then
        echo "--team-id requires a value" >&2
        exit 1
      fi
      TEAM_ID="$2"
      shift
      ;;
    --skip-sync)
      SKIP_SYNC=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

if [[ -z "$BUILD_NUMBER" ]]; then
  BUILD_NUMBER="$(date -u +%Y%m%d%H%M%S)"
fi
if ! [[ "$BUILD_NUMBER" =~ ^[0-9]{1,18}$ ]]; then
  echo "Build number must be 1-18 digits: $BUILD_NUMBER" >&2
  exit 1
fi

if [[ -z "$TEAM_ID" ]]; then
  TEAM_ID="$(sed -n 's/.*DEVELOPMENT_TEAM = \([A-Z0-9][A-Z0-9]*\);.*/\1/p' ios/App/App.xcodeproj/project.pbxproj | head -n 1)"
fi
if [[ -z "$TEAM_ID" ]]; then
  echo "Could not determine the Apple team id; pass --team-id or set APPLE_TEAM_ID." >&2
  exit 1
fi

ARTIFACT_DIR="ios/App/build/testflight-$BUILD_NUMBER"
if [[ -e "$ARTIFACT_DIR" ]]; then
  echo "Artifact directory already exists: $ARTIFACT_DIR" >&2
  echo "Choose a new --build-number instead of overwriting a prior release artifact." >&2
  exit 1
fi

ASC_KEY_FILE=""
ASC_TEMP_KEY_FILE=""
cleanup() {
  if [[ -n "$ASC_TEMP_KEY_FILE" && -f "$ASC_TEMP_KEY_FILE" ]]; then
    rm -f "$ASC_TEMP_KEY_FILE"
  fi
}
trap cleanup EXIT

AUTH_ARGS=()
ASC_KEY_PATH_VALUE="${ASC_KEY_PATH:-${APP_STORE_CONNECT_KEY_PATH:-}}"
if [[ -n "${ASC_KEY_ID:-}" || -n "${ASC_ISSUER_ID:-}" || -n "$ASC_KEY_PATH_VALUE" || -n "${ASC_PRIVATE_KEY:-}" ]]; then
  if [[ -z "${ASC_KEY_ID:-}" || -z "${ASC_ISSUER_ID:-}" ]]; then
    echo "ASC_KEY_ID and ASC_ISSUER_ID are required when using App Store Connect API authentication." >&2
    exit 1
  fi
  if [[ -n "$ASC_KEY_PATH_VALUE" ]]; then
    if [[ ! -f "$ASC_KEY_PATH_VALUE" ]]; then
      echo "App Store Connect key file does not exist: $ASC_KEY_PATH_VALUE" >&2
      exit 1
    fi
    ASC_KEY_FILE="$ASC_KEY_PATH_VALUE"
  elif [[ -n "${ASC_PRIVATE_KEY:-}" ]]; then
    ASC_TEMP_KEY_FILE="$(mktemp "${TMPDIR:-/tmp}/timeblock-asc-key.XXXXXX")"
    chmod 600 "$ASC_TEMP_KEY_FILE"
    KEY_CONTENT="$ASC_PRIVATE_KEY"
    if [[ "$KEY_CONTENT" != *$'\n'* ]]; then
      KEY_CONTENT="${KEY_CONTENT//\\n/$'\n'}"
    fi
    printf '%s\n' "$KEY_CONTENT" > "$ASC_TEMP_KEY_FILE"
    ASC_KEY_FILE="$ASC_TEMP_KEY_FILE"
  else
    echo "Provide ASC_KEY_PATH or ASC_PRIVATE_KEY with ASC_KEY_ID and ASC_ISSUER_ID." >&2
    exit 1
  fi
  AUTH_ARGS=(
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
    -authenticationKeyPath "$ASC_KEY_FILE"
  )
  echo "==> Using App Store Connect API key authentication"
else
  echo "==> Using the Apple account signed in to Xcode"
fi

mkdir -p "$ARTIFACT_DIR/export"
cat > "$ARTIFACT_DIR/ExportOptions.plist" <<EOF2
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>upload</string>
  <key>teamID</key>
  <string>$TEAM_ID</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
  <key>uploadSymbols</key>
  <true/>
</dict>
</plist>
EOF2
printf '%s\n' "$BUILD_NUMBER" > "$ARTIFACT_DIR/build-number.txt"

if [[ "$SKIP_SYNC" -eq 0 ]]; then
  echo "==> npm run ios:sync (web bundle -> ios/, bridge + widget wiring)"
  npm run ios:sync
else
  echo "==> Skipping ios:sync because --skip-sync was supplied"
fi

echo "==> Archiving build $BUILD_NUMBER"
if xcodebuild archive \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARTIFACT_DIR/TimeBlock.xcarchive" \
  -derivedDataPath "$ARTIFACT_DIR/DerivedData" \
  -allowProvisioningUpdates \
  "${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"}" \
  DEVELOPMENT_TEAM="$TEAM_ID" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  > "$ARTIFACT_DIR/archive.log" 2>&1; then
  :
else
  status=$?
  echo "Archive failed; last log lines:" >&2
  tail -n 120 "$ARTIFACT_DIR/archive.log" >&2
  exit "$status"
fi

echo "==> Uploading build $BUILD_NUMBER to App Store Connect"
if xcodebuild -exportArchive \
  -archivePath "$ARTIFACT_DIR/TimeBlock.xcarchive" \
  -exportOptionsPlist "$ARTIFACT_DIR/ExportOptions.plist" \
  -exportPath "$ARTIFACT_DIR/export" \
  -allowProvisioningUpdates \
  "${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"}" \
  > "$ARTIFACT_DIR/export.log" 2>&1; then
  :
else
  status=$?
  echo "Export/upload failed; last log lines:" >&2
  tail -n 160 "$ARTIFACT_DIR/export.log" >&2
  exit "$status"
fi

DISTRIBUTION_LOG_DIR="$(sed -n 's/.*Created bundle at path "\([^"]*\.xcdistributionlogs\)".*/\1/p' "$ARTIFACT_DIR/export.log" | tail -n 1)"
CONTENT_LOG=""
if [[ -n "$DISTRIBUTION_LOG_DIR" && -f "$DISTRIBUTION_LOG_DIR/ContentDelivery.log" ]]; then
  CONTENT_LOG="$DISTRIBUTION_LOG_DIR/ContentDelivery.log"
fi

DELIVERY_UUID=""
UPLOAD_STATE=""
if [[ -n "$CONTENT_LOG" ]]; then
  DELIVERY_UUID="$(sed -n 's/^Delivery UUID: //p' "$CONTENT_LOG" | tail -n 1)"
  UPLOAD_STATE="$(sed -n 's/.*"state" : "\([A-Za-z_]*\)".*/\1/p' "$CONTENT_LOG" | tail -n 1)"
fi

echo ""
echo "TestFlight upload succeeded."
echo "  build number: $BUILD_NUMBER"
echo "  artifacts: $ARTIFACT_DIR"
if [[ -n "$DELIVERY_UUID" ]]; then
  echo "  delivery UUID: $DELIVERY_UUID"
fi
if [[ -n "$UPLOAD_STATE" ]]; then
  echo "  App Store Connect state: $UPLOAD_STATE"
else
  echo "  App Store Connect state: upload accepted; processing state unavailable"
fi
echo "Processing and beta-group assignment happen in App Store Connect after upload."
