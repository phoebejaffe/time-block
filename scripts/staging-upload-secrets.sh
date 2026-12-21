#!/bin/bash
# Upload staging backend secrets to GCP Secret Manager without printing them.
# The Firebase-generated OAuth client secret can be read directly on first use;
# optional input files avoid command-line secret values in shell history or CI logs.
set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT="${STAGING_PROJECT_ID:-time-block-staging-502417}"
OAUTH_SECRET="google-oauth-client-secret"
APNS_SECRET="apns-liveactivity-key"
AUTH_SA="timeblock-auth-runtime@${PROJECT}.iam.gserviceaccount.com"
LA_SA="timeblock-la-runtime@${PROJECT}.iam.gserviceaccount.com"
OAUTH_JSON="${STAGING_OAUTH_CLIENT_JSON:-}"
APNS_KEY_PATH="${STAGING_APNS_KEY_PATH:-}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_cmd gcloud
require_cmd node
require_cmd curl

ensure_secret() {
  local name="$1"
  if ! gcloud secrets describe "$name" --project "$PROJECT" >/dev/null 2>&1; then
    gcloud secrets create "$name" \
      --replication-policy=automatic \
      --project "$PROJECT" >/dev/null
  fi
}

secret_has_version() {
  [[ -n "$(gcloud secrets versions list "$1" --project "$PROJECT" --limit=1 --format='value(name)' 2>/dev/null)" ]]
}

umask 077
TEMP_FILES=()
cleanup() {
  if ((${#TEMP_FILES[@]})); then
    rm -f "${TEMP_FILES[@]}"
  fi
}
trap cleanup EXIT

if [[ -z "$OAUTH_JSON" ]]; then
  if secret_has_version "$OAUTH_SECRET"; then
    echo "OAuth client secret already has a version; leaving it unchanged."
  else
    echo "Reading the Firebase-generated Google OAuth client for initial setup."
    OAUTH_JSON="$(mktemp)"
    TEMP_FILES+=("$OAUTH_JSON")
    ACCESS_TOKEN="$(gcloud auth print-access-token)"
    curl -fsS \
      -H "Authorization: Bearer $ACCESS_TOKEN" \
      -H "x-goog-user-project: $PROJECT" \
      -o "$OAUTH_JSON" \
      "https://identitytoolkit.googleapis.com/admin/v2/projects/$PROJECT/defaultSupportedIdpConfigs/google.com"
  fi
fi

if [[ -n "$OAUTH_JSON" ]]; then
  if [[ ! -f "$OAUTH_JSON" ]]; then
    echo "OAuth client JSON not found: $OAUTH_JSON" >&2
    exit 1
  fi
  OAUTH_CLIENT_ID="$(node -e '
    const fs = require("fs")
    const x = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    const c = x.web || x.installed || x
    process.stdout.write(c.client_id || c.clientId || "")
  ' "$OAUTH_JSON")"
  OAUTH_CLIENT_SECRET="$(node -e '
    const fs = require("fs")
    const x = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    const c = x.web || x.installed || x
    process.stdout.write(c.client_secret || c.clientSecret || "")
  ' "$OAUTH_JSON")"
  if [[ -z "$OAUTH_CLIENT_ID" || -z "$OAUTH_CLIENT_SECRET" ]]; then
    echo "Could not read client_id/client_secret from $OAUTH_JSON." >&2
    exit 1
  fi

  ensure_secret "$OAUTH_SECRET"
  SECRET_FILE="$(mktemp)"
  TEMP_FILES+=("$SECRET_FILE")
  printf '%s' "$OAUTH_CLIENT_SECRET" >"$SECRET_FILE"
  gcloud secrets versions add "$OAUTH_SECRET" \
    --data-file="$SECRET_FILE" \
    --project "$PROJECT" >/dev/null
  gcloud secrets add-iam-policy-binding "$OAUTH_SECRET" \
    --member="serviceAccount:$AUTH_SA" \
    --role=roles/secretmanager.secretAccessor \
    --project "$PROJECT" \
    --quiet >/dev/null
  echo "Uploaded the OAuth client secret. Public client id: $OAUTH_CLIENT_ID"
fi

if [[ -n "$APNS_KEY_PATH" ]]; then
  if [[ ! -f "$APNS_KEY_PATH" ]]; then
    echo "APNs key not found: $APNS_KEY_PATH" >&2
    exit 1
  fi
  if ! grep -q -- '-----BEGIN PRIVATE KEY-----' "$APNS_KEY_PATH"; then
    echo "$APNS_KEY_PATH does not look like a .p8 private key." >&2
    exit 1
  fi

  ensure_secret "$APNS_SECRET"
  SECRET_FILE="$(mktemp)"
  TEMP_FILES+=("$SECRET_FILE")
  base64 <"$APNS_KEY_PATH" | tr -d '\n' >"$SECRET_FILE"
  gcloud secrets versions add "$APNS_SECRET" \
    --data-file="$SECRET_FILE" \
    --project "$PROJECT" >/dev/null
  gcloud secrets add-iam-policy-binding "$APNS_SECRET" \
    --member="serviceAccount:$LA_SA" \
    --role=roles/secretmanager.secretAccessor \
    --project "$PROJECT" \
    --quiet >/dev/null

  BASENAME="$(basename "$APNS_KEY_PATH")"
  if [[ "$BASENAME" =~ ^AuthKey_([A-Za-z0-9]+)\.p8$ ]]; then
    echo "Uploaded the APNs key. Key id inferred from filename: ${BASH_REMATCH[1]}"
  else
    echo "Uploaded the APNs key."
  fi
fi

# YouTrack permanent API token for problem-report triage tickets. Provide it
# in a file so the value never touches shell history or CI logs:
#   STAGING_YOUTRACK_TOKEN_FILE=/path/to/token scripts/staging-upload-secrets.sh
YOUTRACK_TOKEN_PATH="${STAGING_YOUTRACK_TOKEN_FILE:-}"
if [[ -n "$YOUTRACK_TOKEN_PATH" ]]; then
  if [[ ! -f "$YOUTRACK_TOKEN_PATH" ]]; then
    echo "YouTrack token file not found: $YOUTRACK_TOKEN_PATH" >&2
    exit 1
  fi
  if ! grep -qE '^perm[:-]' "$YOUTRACK_TOKEN_PATH"; then
    echo "$YOUTRACK_TOKEN_PATH does not look like a YouTrack permanent token (perm:… or perm-…)." >&2
    exit 1
  fi
  ensure_secret "youtrack-api-token"
  SECRET_FILE="$(mktemp)"
  TEMP_FILES+=("$SECRET_FILE")
  tr -d '\n\r ' <"$YOUTRACK_TOKEN_PATH" >"$SECRET_FILE"
  gcloud secrets versions add "youtrack-api-token" \
    --data-file="$SECRET_FILE" \
    --project "$PROJECT" >/dev/null
  gcloud secrets add-iam-policy-binding "youtrack-api-token" \
    --member="serviceAccount:$LA_SA" \
    --role=roles/secretmanager.secretAccessor \
    --project "$PROJECT" \
    --quiet >/dev/null
  echo "Uploaded the YouTrack API token."
fi
