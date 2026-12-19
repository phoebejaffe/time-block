#!/bin/bash
# Deploy the staging backend rules and web app. Safe to re-run. Secret values
# are never passed through GitHub or this shell script: Cloud Functions read
# them as Secret Manager references.
set -euo pipefail

cd "$(dirname "$0")/.."

TARGET="all"
case "${1:-}" in
  "") ;;
  --all|--web|--backend|--auth|--la|--account) TARGET="${1#--}" ;;
  *)
    echo "Usage: scripts/staging-deploy.sh [--all|--web|--backend|--auth|--la|--account]" >&2
    exit 1
    ;;
esac

DEPLOY_AUTH=0
DEPLOY_LA=0
DEPLOY_ACCOUNT=0
DEPLOY_RULES=0
DEPLOY_WEB=0
case "$TARGET" in
  all) DEPLOY_AUTH=1; DEPLOY_LA=1; DEPLOY_ACCOUNT=1; DEPLOY_RULES=1; DEPLOY_WEB=1 ;;
  backend) DEPLOY_AUTH=1; DEPLOY_LA=1; DEPLOY_ACCOUNT=1; DEPLOY_RULES=1 ;;
  auth) DEPLOY_AUTH=1 ;;
  la) DEPLOY_LA=1 ;;
  account) DEPLOY_ACCOUNT=1 ;;
  web) DEPLOY_WEB=1 ;;
esac

PROJECT="${STAGING_PROJECT_ID:-${GCP_PROJECT_ID:-time-block-staging-502417}}"
REGION="${STAGING_REGION:-${GCP_REGION:-us-west1}}"
DOMAIN="${STAGING_DOMAIN:-staging.timeblock.day}"
APNS_BUNDLE="${STAGING_APNS_BUNDLE:-${APNS_BUNDLE:-day.timeblock.app}}"
OAUTH_SECRET="google-oauth-client-secret"
APNS_SECRET="apns-liveactivity-key"
AUTH_SA="timeblock-auth-runtime@${PROJECT}.iam.gserviceaccount.com"
LA_SA="timeblock-la-runtime@${PROJECT}.iam.gserviceaccount.com"
ACCOUNT_SA="timeblock-account-runtime@${PROJECT}.iam.gserviceaccount.com"
TASKS_SA="timeblock-tasks-oidc@${PROJECT}.iam.gserviceaccount.com"
BUILD_SA="timeblock-build@${PROJECT}.iam.gserviceaccount.com"
BUILD_SA_RESOURCE="projects/${PROJECT}/serviceAccounts/${BUILD_SA}"
AUTH_URL="https://${REGION}-${PROJECT}.cloudfunctions.net/auth"
LA_URL="https://${REGION}-${PROJECT}.cloudfunctions.net/la"
HOSTED_ORIGINS="https://${DOMAIN},https://${PROJECT}.web.app,https://${PROJECT}.firebaseapp.com,http://localhost:3410,http://127.0.0.1:3410"

GOOGLE_CLIENT_ID="${STAGING_GOOGLE_CLIENT_ID:-${VITE_GOOGLE_CLIENT_ID:-}}"
GOOGLE_IOS_CLIENT_ID="${STAGING_GOOGLE_IOS_CLIENT_ID:-${VITE_GOOGLE_IOS_CLIENT_ID:-}}"
APNS_KEY_ID_VALUE="${STAGING_APNS_KEY_ID:-${APNS_KEY_ID:-}}"
APNS_TEAM_ID_VALUE="${STAGING_APNS_TEAM_ID:-${APNS_TEAM_ID:-}}"
FIREBASE_API_KEY_VALUE="${STAGING_VITE_FIREBASE_API_KEY:-${VITE_FIREBASE_API_KEY:-}}"
FIREBASE_AUTH_DOMAIN_VALUE="${STAGING_VITE_FIREBASE_AUTH_DOMAIN:-${VITE_FIREBASE_AUTH_DOMAIN:-${PROJECT}.firebaseapp.com}}"
FIREBASE_PROJECT_ID_VALUE="${STAGING_VITE_FIREBASE_PROJECT_ID:-${VITE_FIREBASE_PROJECT_ID:-$PROJECT}}"
FIREBASE_APP_ID_VALUE="${STAGING_VITE_FIREBASE_APP_ID:-${VITE_FIREBASE_APP_ID:-}}"
FIREBASE_STORAGE_BUCKET_VALUE="${STAGING_VITE_FIREBASE_STORAGE_BUCKET:-${VITE_FIREBASE_STORAGE_BUCKET:-${PROJECT}.firebasestorage.app}}"
GOOGLE_API_KEY_VALUE="${STAGING_VITE_GOOGLE_API_KEY:-${VITE_GOOGLE_API_KEY:-}}"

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

secret_has_version() {
  [[ -n "$(gcloud secrets versions list "$1" --project "$PROJECT" --limit=1 --format='value(name)' 2>/dev/null)" ]]
}

firebase_cli() {
  if command -v firebase >/dev/null 2>&1; then
    command firebase "$@"
  else
    npx -y firebase-tools@15.40.0 "$@"
  fi
}

require_cmd gcloud

if ((DEPLOY_AUTH)); then
  require_value "Google OAuth web client id (STAGING_GOOGLE_CLIENT_ID or VITE_GOOGLE_CLIENT_ID)" "$GOOGLE_CLIENT_ID"
  if ! secret_has_version "$OAUTH_SECRET"; then
    echo "Secret $OAUTH_SECRET has no versions. Run scripts/staging-upload-secrets.sh first." >&2
    exit 1
  fi
  echo "==> Deploying auth to $PROJECT/$REGION"
  gcloud functions deploy auth \
    --gen2 \
    --project "$PROJECT" \
    --region "$REGION" \
    --runtime nodejs22 \
    --source server \
    --entry-point auth \
    --trigger-http \
    --allow-unauthenticated \
    --service-account="$AUTH_SA" \
    --build-service-account="$BUILD_SA_RESOURCE" \
    --set-env-vars "^|^GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}|ALLOWED_ORIGINS=${HOSTED_ORIGINS}" \
    --set-secrets "GOOGLE_CLIENT_SECRET=${OAUTH_SECRET}:latest"

fi

if ((DEPLOY_LA)); then
  require_value "APNs key id (STAGING_APNS_KEY_ID or APNS_KEY_ID)" "$APNS_KEY_ID_VALUE"
  require_value "APNs team id (STAGING_APNS_TEAM_ID or APNS_TEAM_ID)" "$APNS_TEAM_ID_VALUE"
  if ! secret_has_version "$APNS_SECRET"; then
    echo "Secret $APNS_SECRET has no versions. Run scripts/staging-upload-secrets.sh first." >&2
    exit 1
  fi
  echo "==> Deploying la to $PROJECT/$REGION"
  gcloud functions deploy la \
    --gen2 \
    --project "$PROJECT" \
    --region "$REGION" \
    --runtime nodejs22 \
    --source server \
    --entry-point la \
    --trigger-http \
    --allow-unauthenticated \
    --service-account="$LA_SA" \
    --build-service-account="$BUILD_SA_RESOURCE" \
    --set-env-vars "^|^APNS_KEY_ID=${APNS_KEY_ID_VALUE}|APNS_TEAM_ID=${APNS_TEAM_ID_VALUE}|APNS_BUNDLE=${APNS_BUNDLE}|TASKS_QUEUE=projects/${PROJECT}/locations/${REGION}/queues/la-seams|LA_BASE_URL=${LA_URL}|TASKS_SA=${TASKS_SA}|FIREBASE_PROJECT_ID=${PROJECT}|LA_ALLOWED_ORIGINS=${HOSTED_ORIGINS}" \
    --set-secrets "APNS_KEY_B64=${APNS_SECRET}:latest"

fi

if ((DEPLOY_ACCOUNT)); then
  echo "==> Deploying account to $PROJECT/$REGION"
  # ACCOUNT_DELETION_ENABLED is pinned to false here on purpose: enabling
  # deletion is a conscious operations step (edit this line or the live
  # function config), never a side effect of a routine redeploy. Disabled
  # mode is a pure 403 before the request body is even parsed.
  gcloud functions deploy account \
    --gen2 \
    --project "$PROJECT" \
    --region "$REGION" \
    --runtime nodejs22 \
    --source server \
    --entry-point account \
    --trigger-http \
    --allow-unauthenticated \
    --service-account="$ACCOUNT_SA" \
    --build-service-account="$BUILD_SA_RESOURCE" \
    --set-env-vars "^|^ACCOUNT_DELETION_ENABLED=false|FIREBASE_PROJECT_ID=${PROJECT}|FIREBASE_STORAGE_BUCKET=${FIREBASE_STORAGE_BUCKET_VALUE}|TASKS_QUEUE=projects/${PROJECT}/locations/${REGION}/queues/la-seams|ALLOWED_ORIGINS=${HOSTED_ORIGINS}"

fi

if ((DEPLOY_RULES)); then
  echo "==> Deploying Firestore and Storage rules"
  firebase_cli --config firebase.staging.json \
    --project "$PROJECT" \
    --non-interactive \
    deploy --only firestore:rules,storage
fi
if ((DEPLOY_WEB)); then
  require_value "Google OAuth web client id (STAGING_GOOGLE_CLIENT_ID or VITE_GOOGLE_CLIENT_ID)" "$GOOGLE_CLIENT_ID"
  require_value "Google OAuth iOS client id (STAGING_GOOGLE_IOS_CLIENT_ID or VITE_GOOGLE_IOS_CLIENT_ID)" "$GOOGLE_IOS_CLIENT_ID"
  require_value "Firebase api key (STAGING_VITE_FIREBASE_API_KEY or VITE_FIREBASE_API_KEY)" "$FIREBASE_API_KEY_VALUE"
  require_value "Firebase app id (STAGING_VITE_FIREBASE_APP_ID or VITE_FIREBASE_APP_ID)" "$FIREBASE_APP_ID_VALUE"

  export VITE_GOOGLE_CLIENT_ID="$GOOGLE_CLIENT_ID"
  export VITE_GOOGLE_IOS_CLIENT_ID="$GOOGLE_IOS_CLIENT_ID"
  export VITE_AUTH_ENDPOINT="$AUTH_URL"
  export VITE_LA_ENDPOINT="$LA_URL"
  export VITE_FIREBASE_API_KEY="$FIREBASE_API_KEY_VALUE"
  export VITE_FIREBASE_AUTH_DOMAIN="$FIREBASE_AUTH_DOMAIN_VALUE"
  export VITE_FIREBASE_PROJECT_ID="$FIREBASE_PROJECT_ID_VALUE"
  export VITE_FIREBASE_APP_ID="$FIREBASE_APP_ID_VALUE"
  export VITE_FIREBASE_STORAGE_BUCKET="$FIREBASE_STORAGE_BUCKET_VALUE"
  if [[ -n "$GOOGLE_API_KEY_VALUE" ]]; then
    export VITE_GOOGLE_API_KEY="$GOOGLE_API_KEY_VALUE"
  fi

  echo "==> Building the staging web bundle"
  npm run build

  echo "==> Deploying Firebase Hosting"
  firebase_cli --config firebase.staging.json \
    --project "$PROJECT" \
    --non-interactive \
    deploy --only hosting
fi

echo "Staging deploy complete: https://${DOMAIN} (fallback: https://${PROJECT}.web.app)"
