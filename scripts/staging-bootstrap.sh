#!/bin/bash
# Provision the isolated staging GCP/Firebase project. Safe to re-run; every
# cloud resource creation is checked first. Consent-screen choices/test users,
# Apple keys, and final DNS records remain explicit manual steps.
set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT="${STAGING_PROJECT_ID:-time-block-staging-502417}"
REGION="${STAGING_REGION:-us-west1}"
DOMAIN="${STAGING_DOMAIN:-staging.timeblock.day}"
GITHUB_REPO="${GITHUB_REPOSITORY:-phoebejaffe/time-block}"
WIF_POOL="${STAGING_WIF_POOL:-github}"
WIF_PROVIDER="${STAGING_WIF_PROVIDER:-github-actions}"

AUTH_SA_ID="timeblock-auth-runtime"
LA_SA_ID="timeblock-la-runtime"
TASKS_SA_ID="timeblock-tasks-oidc"
DEPLOYER_SA_ID="github-staging-deployer"
BUILD_SA_ID="timeblock-build"
OAUTH_SECRET="google-oauth-client-secret"
APNS_SECRET="apns-liveactivity-key"

log() {
  printf '\n==> %s\n' "$*"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_cmd gcloud
require_cmd firebase
require_cmd curl
require_cmd node

GCLOUD_ACCOUNT="$(gcloud auth list --filter='status:ACTIVE' --format='value(account)' 2>/dev/null || true)"
if [[ -z "$GCLOUD_ACCOUNT" ]]; then
  echo "No active gcloud account. Run: gcloud auth login" >&2
  exit 1
fi

FIREBASE_LOGIN="$(firebase login:list --json 2>/dev/null || true)"
if [[ "$FIREBASE_LOGIN" != *@* ]]; then
  echo "No Firebase CLI login found. Run: firebase login" >&2
  exit 1
fi

log "Creating or reusing Firebase/GCP project $PROJECT"
if ! gcloud projects describe "$PROJECT" >/dev/null 2>&1; then
  firebase --non-interactive projects:create "$PROJECT" \
    --display-name "Time Block Staging"
fi

for attempt in 1 2 3 4 5 6; do
  if PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)' 2>/dev/null) && [[ -n "$PROJECT_NUMBER" ]]; then
    break
  fi
  if [[ "$attempt" == 6 ]]; then
    echo "Project $PROJECT is not visible yet." >&2
    exit 1
  fi
  sleep 5
done

log "Checking billing"
CURRENT_BILLING="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' 2>/dev/null || true)"
if [[ -z "$CURRENT_BILLING" ]]; then
  BILLING_ACCOUNT_ID="${BILLING_ACCOUNT_ID:-}"
  if [[ -z "$BILLING_ACCOUNT_ID" ]]; then
    BILLING_ACCOUNTS="$(gcloud billing accounts list --filter='open=true' --format='value(name)' | sed '/^$/d')"
    BILLING_COUNT="$(printf '%s\n' "$BILLING_ACCOUNTS" | sed '/^$/d' | wc -l | tr -d ' ')"
    if [[ "$BILLING_COUNT" != "1" ]]; then
      echo "Billing is not linked and $BILLING_COUNT open billing accounts are visible." >&2
      echo "Re-run with BILLING_ACCOUNT_ID=<account id>. Visible accounts:" >&2
      gcloud billing accounts list >&2 || true
      exit 1
    fi
    BILLING_ACCOUNT_ID="${BILLING_ACCOUNTS#billingAccounts/}"
  fi
  gcloud billing projects link "$PROJECT" --billing-account="$BILLING_ACCOUNT_ID"
else
  echo "Already linked to $CURRENT_BILLING"
fi

log "Enabling Google Cloud APIs"
gcloud services enable \
  artifactregistry.googleapis.com \
  calendar-json.googleapis.com \
  cloudbuild.googleapis.com \
  cloudfunctions.googleapis.com \
  cloudresourcemanager.googleapis.com \
  cloudtasks.googleapis.com \
  firebase.googleapis.com \
  firebasehosting.googleapis.com \
  firebaserules.googleapis.com \
  firebasestorage.googleapis.com \
  firestore.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  identitytoolkit.googleapis.com \
  logging.googleapis.com \
  run.googleapis.com \
  secretmanager.googleapis.com \
  securetoken.googleapis.com \
  serviceusage.googleapis.com \
  storage.googleapis.com \
  --project "$PROJECT"
gcloud services enable \
  sts.googleapis.com \
  --project "$PROJECT"

log "Creating the default Firestore database in $REGION if needed"
if ! gcloud firestore databases describe --database='(default)' --project "$PROJECT" >/dev/null 2>&1; then
  gcloud firestore databases create \
    --database='(default)' \
    --location="$REGION" \
    --type=firestore-native \
    --project "$PROJECT"
fi

log "Ensuring the account-deletion tombstone TTL policy"
gcloud firestore fields ttls update expiresAt \
  --collection-group=accountDeletionTombstones \
  --enable-ttl \
  --project "$PROJECT"

log "Ensuring the diagnostics-report TTL policy"
gcloud firestore fields ttls update expiresAt \
  --collection-group=diagnosticReports \
  --enable-ttl \
  --project "$PROJECT"

log "Provisioning the default Firebase Storage bucket if needed"
ACCESS_TOKEN="$(gcloud auth print-access-token)"
BUCKET_BODY="$(mktemp)"
trap 'rm -f "$BUCKET_BODY"' EXIT
BUCKET_STATUS="$(curl -sS -o "$BUCKET_BODY" -w '%{http_code}' \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-user-project: $PROJECT" \
  "https://firebasestorage.googleapis.com/v1alpha/projects/$PROJECT/defaultBucket" || true)"
if [[ "$BUCKET_STATUS" == "404" ]]; then
  REGION_UPPER="$(printf '%s' "$REGION" | tr '[:lower:]' '[:upper:]')"
  BUCKET_STATUS="$(curl -sS -o "$BUCKET_BODY" -w '%{http_code}' \
    -X POST \
    -H "Authorization: Bearer $ACCESS_TOKEN" \
    -H "x-goog-user-project: $PROJECT" \
    -H 'Content-Type: application/json' \
    -d "{\"location\":\"$REGION_UPPER\"}" \
    "https://firebasestorage.googleapis.com/v1alpha/projects/$PROJECT/defaultBucket")"
fi
if [[ "$BUCKET_STATUS" != "200" && "$BUCKET_STATUS" != "409" ]]; then
  echo "Could not provision the default Firebase Storage bucket (HTTP $BUCKET_STATUS):" >&2
  cat "$BUCKET_BODY" >&2
  exit 1
fi

ensure_service_account() {
  local id="$1"
  local display_name="$2"
  local email="${id}@${PROJECT}.iam.gserviceaccount.com"
  if ! gcloud iam service-accounts describe "$email" --project "$PROJECT" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$id" \
      --display-name="$display_name" \
      --project "$PROJECT" >/dev/null
  fi
  printf '%s' "$email"
}

add_project_role() {
  local email="$1"
  local role="$2"
  gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="serviceAccount:$email" \
    --role="$role" \
    --quiet >/dev/null
}

add_service_account_role() {
  local resource_email="$1"
  local member_email="$2"
  local role="$3"
  gcloud iam service-accounts add-iam-policy-binding "$resource_email" \
    --member="serviceAccount:$member_email" \
    --role="$role" \
    --project "$PROJECT" \
    --quiet >/dev/null
}

ensure_secret() {
  local name="$1"
  if ! gcloud secrets describe "$name" --project "$PROJECT" >/dev/null 2>&1; then
    gcloud secrets create "$name" \
      --replication-policy=automatic \
      --project "$PROJECT"
  fi
}

log "Creating least-privilege runtime and deploy service accounts"
AUTH_SA="$(ensure_service_account "$AUTH_SA_ID" "Time Block auth runtime (staging)")"
LA_SA="$(ensure_service_account "$LA_SA_ID" "Time Block Live Activity runtime (staging)")"
TASKS_SA="$(ensure_service_account "$TASKS_SA_ID" "Time Block Cloud Tasks OIDC identity (staging)")"
DEPLOYER_SA="$(ensure_service_account "$DEPLOYER_SA_ID" "GitHub Actions staging deployer")"
BUILD_SA="$(ensure_service_account "$BUILD_SA_ID" "Time Block function builds (staging)")"

log "Granting runtime permissions"
add_project_role "$LA_SA" roles/datastore.user
add_project_role "$LA_SA" roles/cloudtasks.enqueuer
# Account deletion is owned by the la function, so its runtime also needs
# the destructive permissions that route requires: Auth user deletion,
# owned queued-task cleanup, and bucket-scoped sound deletion. Storage
# object deletion is bucket-scoped below, not project-wide.
add_project_role "$LA_SA" roles/firebaseauth.admin
add_project_role "$LA_SA" roles/cloudtasks.taskDeleter
add_project_role "$LA_SA" roles/cloudtasks.viewer
STORAGE_BUCKET_NAME="${STAGING_STORAGE_BUCKET:-${PROJECT}.firebasestorage.app}"
gcloud storage buckets add-iam-policy-binding "gs://$STORAGE_BUCKET_NAME" \
  --member="serviceAccount:$LA_SA" \
  --role=roles/storage.objectAdmin \
  --project "$PROJECT" \
  --quiet >/dev/null
add_project_role "$BUILD_SA" roles/run.builder
add_service_account_role "$TASKS_SA" "$LA_SA" roles/iam.serviceAccountUser

CLOUD_TASKS_AGENT="service-${PROJECT_NUMBER}@gcp-sa-cloudtasks.iam.gserviceaccount.com"
add_service_account_role "$TASKS_SA" "$CLOUD_TASKS_AGENT" roles/iam.serviceAccountTokenCreator || {
  echo "Could not grant TokenCreator to the Cloud Tasks service agent yet; re-run this script after the agent appears." >&2
  exit 1
}

log "Creating secret containers (values are uploaded separately)"
ensure_secret "$OAUTH_SECRET"
ensure_secret "$APNS_SECRET"
gcloud secrets add-iam-policy-binding "$OAUTH_SECRET" \
  --member="serviceAccount:$AUTH_SA" \
  --role=roles/secretmanager.secretAccessor \
  --project "$PROJECT" \
  --quiet >/dev/null
gcloud secrets add-iam-policy-binding "$APNS_SECRET" \
  --member="serviceAccount:$LA_SA" \
  --role=roles/secretmanager.secretAccessor \
  --project "$PROJECT" \
  --quiet >/dev/null
# The deployer only preflights `versions list` before deploying; viewer
# covers get/list without exposing secret payloads to CI.
for SECRET in "$OAUTH_SECRET" "$APNS_SECRET"; do
  gcloud secrets add-iam-policy-binding "$SECRET" \
    --member="serviceAccount:$DEPLOYER_SA" \
    --role=roles/secretmanager.viewer \
    --project "$PROJECT" \
    --quiet >/dev/null
done

log "Creating the Cloud Tasks queue"
if ! gcloud tasks queues describe la-seams --location "$REGION" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud tasks queues create la-seams --location "$REGION" --project "$PROJECT"
fi

log "Creating the Firebase web app if needed"
APPS_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:list WEB)"
APP_ID="$(printf '%s' "$APPS_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const apps=x.result||[]; console.log(apps[0]?.appId||"")')"
if [[ -z "$APP_ID" ]]; then
  CREATE_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:create WEB "Time Block Staging")"
  APP_ID="$(printf '%s' "$CREATE_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(x.result?.appId||"")')"
fi
if [[ -z "$APP_ID" ]]; then
  echo "Could not create or find the staging Firebase web app." >&2
  exit 1
fi

log "Creating the Firebase iOS app if needed"
IOS_APPS_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:list IOS)"
IOS_APP_ID="$(printf '%s' "$IOS_APPS_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const apps=x.result||[]; console.log(apps.find((a)=>a.bundleId==="day.timeblock.app")?.appId||apps[0]?.appId||"")')"
if [[ -z "$IOS_APP_ID" ]]; then
  IOS_CREATE_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:create IOS "Time Block Staging iOS" --bundle-id day.timeblock.app)"
  IOS_APP_ID="$(printf '%s' "$IOS_CREATE_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(x.result?.appId||"")')"
fi
if [[ -z "$IOS_APP_ID" ]]; then
  echo "Could not create or find the staging Firebase iOS app." >&2
  exit 1
fi

log "Ensuring the default Firebase Hosting site exists"
SITES_JSON="$(firebase --json --non-interactive --project "$PROJECT" hosting:sites:list)"
SITE_EXISTS="$(printf '%s' "$SITES_JSON" | node -e 'const x=JSON.parse(require("fs").readFileSync(0,"utf8")); const sites=x.result?.sites||[]; const wanted=process.argv[1]; console.log(sites.some((s)=>(s.name||"").endsWith(`/sites/${wanted}`))?"1":"")' "$PROJECT")"
if [[ -z "$SITE_EXISTS" ]]; then
  firebase --non-interactive --project "$PROJECT" hosting:sites:create "$PROJECT" --app "$APP_ID"
fi

log "Deploying Firebase Auth, Firestore rules, and Storage rules"
firebase --config firebase.staging.json \
  --project "$PROJECT" \
  --non-interactive \
  deploy --only auth,firestore:rules,storage

log "Requesting the $DOMAIN custom-domain resource"
DOMAIN_BODY="$(mktemp)"
trap 'rm -f "$BUCKET_BODY" "$DOMAIN_BODY"' EXIT
DOMAIN_STATUS="$(curl -sS -o "$DOMAIN_BODY" -w '%{http_code}' \
  -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-user-project: $PROJECT" \
  -H 'Content-Type: application/json' \
  -d '{}' \
  "https://firebasehosting.googleapis.com/v1beta1/projects/$PROJECT/sites/$PROJECT/customDomains?customDomainId=$DOMAIN" || true)"
if [[ "$DOMAIN_STATUS" != "200" && "$DOMAIN_STATUS" != "409" ]]; then
  echo "Custom-domain creation returned HTTP $DOMAIN_STATUS. This is safe to finish in the Firebase console." >&2
  cat "$DOMAIN_BODY" >&2
fi

log "Creating GitHub Actions Workload Identity Federation"
if [[ -z "${GITHUB_REPOSITORY_ID:-}" || -z "${GITHUB_OWNER_ID:-}" ]]; then
  if command -v gh >/dev/null 2>&1; then
    GITHUB_REPOSITORY_ID="${GITHUB_REPOSITORY_ID:-$(gh api "repos/$GITHUB_REPO" --jq '.id' 2>/dev/null || true)}"
    GITHUB_OWNER_ID="${GITHUB_OWNER_ID:-$(gh api "repos/$GITHUB_REPO" --jq '.owner.id' 2>/dev/null || true)}"
  fi
fi
if [[ -z "${GITHUB_REPOSITORY_ID:-}" || -z "${GITHUB_OWNER_ID:-}" ]]; then
  echo "Set GITHUB_REPOSITORY_ID and GITHUB_OWNER_ID to finish Workload Identity setup." >&2
  exit 1
fi

if ! gcloud iam workload-identity-pools describe "$WIF_POOL" --location=global --project "$PROJECT" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "$WIF_POOL" \
    --location=global \
    --display-name="GitHub Actions" \
    --project "$PROJECT"
fi

PROVIDER_NAME="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$WIF_POOL/providers/$WIF_PROVIDER"
if ! gcloud iam workload-identity-pools providers describe "$WIF_PROVIDER" \
  --location=global --workload-identity-pool="$WIF_POOL" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "$WIF_PROVIDER" \
    --location=global \
    --workload-identity-pool="$WIF_POOL" \
    --display-name="GitHub Actions staging" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.repository_owner_id=assertion.repository_owner_id,attribute.ref=assertion.ref,attribute.ref_type=assertion.ref_type" \
    --attribute-condition="assertion.repository_id == '${GITHUB_REPOSITORY_ID}' && assertion.repository_owner_id == '${GITHUB_OWNER_ID}' && assertion.ref == 'refs/heads/staging' && assertion.ref_type == 'branch'" \
    --project "$PROJECT"
fi

WIF_MEMBER="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$WIF_POOL/attribute.repository_id/$GITHUB_REPOSITORY_ID"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER_SA" \
  --member="$WIF_MEMBER" \
  --role=roles/iam.workloadIdentityUser \
  --project "$PROJECT" \
  --quiet >/dev/null

log "Granting scoped deploy permissions"
for role in \
  roles/cloudfunctions.developer \
  roles/run.admin \
  roles/firebasehosting.admin \
  roles/firebaserules.admin \
  roles/firebasestorage.admin \
  roles/run.sourceDeveloper \
  roles/serviceusage.serviceUsageConsumer; do
  add_project_role "$DEPLOYER_SA" "$role"
done
add_service_account_role "$AUTH_SA" "$DEPLOYER_SA" roles/iam.serviceAccountUser
add_service_account_role "$LA_SA" "$DEPLOYER_SA" roles/iam.serviceAccountUser
add_service_account_role "$BUILD_SA" "$DEPLOYER_SA" roles/iam.serviceAccountUser

log "Reading public Firebase web config"
SDK_JSON="$(firebase --json --non-interactive --project "$PROJECT" apps:sdkconfig WEB "$APP_ID")"
printf '%s' "$SDK_JSON" | node -e '
const x = JSON.parse(require("fs").readFileSync(0, "utf8"))
const c = x.result?.sdkConfig || {}
console.log(`STAGING_VITE_FIREBASE_API_KEY=${c.apiKey||""}`)
console.log(`STAGING_VITE_FIREBASE_AUTH_DOMAIN=${c.authDomain||""}`)
console.log(`STAGING_VITE_FIREBASE_PROJECT_ID=${c.projectId||""}`)
console.log(`STAGING_VITE_FIREBASE_APP_ID=${c.appId||""}`)
console.log(`STAGING_VITE_FIREBASE_STORAGE_BUCKET=${c.storageBucket||""}`)
'

cat <<EOF

Staging baseline is provisioned.

Manual checkpoints that Google/Apple do not fully automate:
  1. OAuth consent screen:
     https://console.cloud.google.com/apis/credentials/consent?project=$PROJECT
     Use External/Testing for disposable accounts, app name "Time Block Staging",
     support email privacy@timeblock.day, authorized domain timeblock.day, and
     the Calendar scopes listed in README.md. Add only disposable test users.
  2. OAuth clients:
     https://console.cloud.google.com/apis/credentials?project=$PROJECT
     Firebase provisioning creates Google-managed web/iOS clients; the generated
     iOS client is in the iOS Firebase app config. No manual client is normally
     needed. Create a Web client only if validation shows the generated client
     lacks one of these JavaScript origins:
       https://$DOMAIN
       https://$PROJECT.web.app
       https://$PROJECT.firebaseapp.com
       http://localhost:3410 through http://localhost:3418
         (nine separate entries; Google does not support wildcard ports)
  3. Upload the OAuth client secret and APNs key without echoing them. The
     Firebase-generated OAuth client secret is read automatically on first use;
     STAGING_OAUTH_CLIENT_JSON=/path/to/downloaded-client.json is an optional override.
     STAGING_APNS_KEY_PATH=/path/to/AuthKey_XXXXXXXXXX.p8 \\
     scripts/staging-upload-secrets.sh
  4. Publish the non-secret configuration to GitHub Actions variables. Google
     web/iOS client ids are auto-discovered unless explicitly supplied.
     STAGING_APNS_KEY_ID=<key id> \\
     STAGING_APNS_TEAM_ID=<team id> \\
     scripts/staging-configure-github.sh
  5. Finish DNS for $DOMAIN in the Firebase Hosting custom-domain flow:
     https://console.firebase.google.com/project/$PROJECT/hosting/sites

CI values discovered here:
  STAGING_WORKLOAD_IDENTITY_PROVIDER=$PROVIDER_NAME
  STAGING_DEPLOYER_SERVICE_ACCOUNT=$DEPLOYER_SA

EOF
