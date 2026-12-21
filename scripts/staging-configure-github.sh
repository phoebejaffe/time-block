#!/bin/bash
# Publish non-secret staging configuration as GitHub Actions environment
# variables. Secrets stay in GCP Secret Manager; GitHub receives no OAuth
# client secret, APNs private key, or service-account key.
set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT="${STAGING_PROJECT_ID:-time-block-staging-502417}"
REGION="${STAGING_REGION:-us-west1}"
DOMAIN="${STAGING_DOMAIN:-staging.timeblock.day}"
GITHUB_REPO="${GITHUB_REPOSITORY:-phoebejaffe/time-block}"
WIF_POOL="${STAGING_WIF_POOL:-github}"
WIF_PROVIDER="${STAGING_WIF_PROVIDER:-github-actions}"
DEPLOYER_SA="github-staging-deployer@${PROJECT}.iam.gserviceaccount.com"
APNS_BUNDLE="${STAGING_APNS_BUNDLE:-day.timeblock.app}"

DEFER_APNS=0
case "${1:-}" in
  "") ;;
  --defer-apns) DEFER_APNS=1 ;;
  *)
    echo "Usage: scripts/staging-configure-github.sh [--defer-apns]" >&2
    exit 1
    ;;
esac

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_value() {
  local name="$1"
  local value="$2"
  if [[ -z "$value" ]]; then
    echo "Missing required $name." >&2
    exit 1
  fi
}

require_cmd gh
require_cmd firebase
require_cmd gcloud
require_cmd node
require_cmd curl

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"

if [[ -z "${STAGING_GOOGLE_CLIENT_ID:-}" ]]; then
  ACCESS_TOKEN="$(gcloud auth print-access-token)"
  IDP_JSON="$(curl -fsS \
    -H "Authorization: Bearer $ACCESS_TOKEN" \
    -H "x-goog-user-project: $PROJECT" \
    "https://identitytoolkit.googleapis.com/admin/v2/projects/$PROJECT/defaultSupportedIdpConfigs/google.com")"
  STAGING_GOOGLE_CLIENT_ID="$(printf '%s' "$IDP_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); process.stdout.write(x.clientId||"")')"
fi

if [[ -z "${STAGING_GOOGLE_IOS_CLIENT_ID:-}" ]]; then
  IOS_APPS_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:list IOS)"
  IOS_APP_ID="$(printf '%s' "$IOS_APPS_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const apps=x.result||[]; console.log(apps.find((a)=>a.bundleId==="day.timeblock.app")?.appId||apps[0]?.appId||"")')"
  require_value "staging Firebase iOS app id" "$IOS_APP_ID"
  IOS_SDK_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:sdkconfig IOS "$IOS_APP_ID")"
  STAGING_GOOGLE_IOS_CLIENT_ID="$(printf '%s' "$IOS_SDK_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const c=x.result?.fileContents||""; const m=c.match(/<key>CLIENT_ID<\/key>\s*<string>([^<]+)/); process.stdout.write(m?.[1]||"")')"
fi

require_value STAGING_GOOGLE_CLIENT_ID "${STAGING_GOOGLE_CLIENT_ID:-}"
require_value STAGING_GOOGLE_IOS_CLIENT_ID "${STAGING_GOOGLE_IOS_CLIENT_ID:-}"
if (( ! DEFER_APNS )); then
  require_value STAGING_APNS_KEY_ID "${STAGING_APNS_KEY_ID:-}"
  require_value STAGING_APNS_TEAM_ID "${STAGING_APNS_TEAM_ID:-}"
fi

PROVIDER_NAME="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$WIF_POOL/providers/$WIF_PROVIDER"
APPS_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:list WEB)"
APP_ID="$(printf '%s' "$APPS_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const apps=x.result||[]; console.log(apps[0]?.appId||"")')"
require_value "staging Firebase web app id" "$APP_ID"
SDK_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:sdkconfig WEB "$APP_ID")"

sdk_field() {
  node -e '
    const x = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const c = x.result?.sdkConfig || {}
    process.stdout.write(c[process.argv[1]] || "")
  ' "$1" <<<"$SDK_JSON"
}

FIREBASE_API_KEY="$(sdk_field apiKey)"
FIREBASE_AUTH_DOMAIN="$(sdk_field authDomain)"
FIREBASE_PROJECT_ID="$(sdk_field projectId)"
FIREBASE_APP_ID="$(sdk_field appId)"
FIREBASE_STORAGE_BUCKET="$(sdk_field storageBucket)"
if [[ -z "$FIREBASE_STORAGE_BUCKET" ]]; then
  FIREBASE_STORAGE_BUCKET="${PROJECT}.firebasestorage.app"
fi

require_value Firebase apiKey "$FIREBASE_API_KEY"
require_value Firebase authDomain "$FIREBASE_AUTH_DOMAIN"
require_value Firebase projectId "$FIREBASE_PROJECT_ID"
require_value Firebase appId "$FIREBASE_APP_ID"

log() {
  printf '\n==> %s\n' "$*"
}

set_var() {
  gh variable set "$1" --env staging --body "$2" --repo "$GITHUB_REPO"
}

log "Ensuring the GitHub staging environment exists"
gh api "repos/$GITHUB_REPO/environments/staging" -X PUT >/dev/null

log "Writing staging environment variables to $GITHUB_REPO"
set_var GCP_PROJECT_ID "$PROJECT"
set_var GCP_REGION "$REGION"
set_var STAGING_DOMAIN "$DOMAIN"
set_var GCP_WORKLOAD_IDENTITY_PROVIDER "$PROVIDER_NAME"
set_var GCP_DEPLOYER_SERVICE_ACCOUNT "$DEPLOYER_SA"
set_var VITE_GOOGLE_CLIENT_ID "$STAGING_GOOGLE_CLIENT_ID"
set_var VITE_GOOGLE_IOS_CLIENT_ID "$STAGING_GOOGLE_IOS_CLIENT_ID"
set_var VITE_AUTH_ENDPOINT "https://${REGION}-${PROJECT}.cloudfunctions.net/auth"
set_var VITE_LA_ENDPOINT "https://${REGION}-${PROJECT}.cloudfunctions.net/la"
set_var VITE_FIREBASE_API_KEY "$FIREBASE_API_KEY"
set_var VITE_FIREBASE_AUTH_DOMAIN "$FIREBASE_AUTH_DOMAIN"
set_var VITE_FIREBASE_PROJECT_ID "$FIREBASE_PROJECT_ID"
set_var VITE_FIREBASE_APP_ID "$FIREBASE_APP_ID"
set_var VITE_FIREBASE_STORAGE_BUCKET "$FIREBASE_STORAGE_BUCKET"
set_var APNS_BUNDLE "$APNS_BUNDLE"
if [[ -n "${STAGING_APNS_KEY_ID:-}" && -n "${STAGING_APNS_TEAM_ID:-}" ]]; then
  set_var APNS_KEY_ID "$STAGING_APNS_KEY_ID"
  set_var APNS_TEAM_ID "$STAGING_APNS_TEAM_ID"
else
  echo "APNs key/team variables deferred; re-run without --defer-apns after the key is created."
fi

if [[ -n "${STAGING_VITE_GOOGLE_API_KEY:-}" ]]; then
  set_var VITE_GOOGLE_API_KEY "$STAGING_VITE_GOOGLE_API_KEY"
fi
if [[ -n "${STAGING_VITE_YOUTRACK_FORM_URL:-}" ]]; then
  set_var VITE_YOUTRACK_FORM_URL "$STAGING_VITE_YOUTRACK_FORM_URL"
fi

if [[ -n "${STAGING_APNS_KEY_ID:-}" && -n "${STAGING_APNS_TEAM_ID:-}" ]]; then
  echo "GitHub staging environment variables are configured."
else
  echo "Core GitHub staging environment variables are configured; APNs variables are still missing."
fi
