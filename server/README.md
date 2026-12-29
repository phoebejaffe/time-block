# Auth token-exchange function

Tiny Cloud Run function that keeps the OAuth client secret off the browser.
The SPA sends a Google Identity Services popup auth code to `/exchange` and
gets back an access token plus a long-lived refresh token; `/refresh` mints
new access tokens without user interaction, and `/revoke` revokes on sign-out.

## Deploy

```bash
gcloud services enable cloudfunctions.googleapis.com run.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com \
  --project time-blocker-502417

gcloud functions deploy auth \
  --gen2 \
  --project time-blocker-502417 \
  --region us-west1 \
  --runtime nodejs22 \
  --source server \
  --entry-point auth \
  --trigger-http \
  --allow-unauthenticated \
  --set-env-vars "^@^GOOGLE_CLIENT_ID=<client id>@GOOGLE_CLIENT_SECRET=<client secret>@ALLOWED_ORIGINS=https://timeblock.day,https://phoebejaffe.github.io"
```

The client secret comes from Google Cloud console → APIs & Services →
Credentials → the OAuth 2.0 web client. `ALLOWED_ORIGINS` is a comma-separated
CORS allowlist (the `^@^` prefix switches gcloud's env-var delimiter to `@`).
Loopback web origins (`localhost`, `127.0.0.1`, or `::1` on any port) are also
accepted so local browser-preview proxies do not each need an allowlist entry.

The `/exchange` response includes `id_token` when the client requests OpenID scopes
(`openid email profile`). The SPA uses that to sign into Firebase Auth for Firestore sync.

## Firebase (Firestore sync)

Cross-device plan data lives in Firestore (`users/{uid}`), not Google Drive.
After deploying this function, also:

1. Enable **Google** under Firebase → Authentication → Sign-in method, using the same Web client ID.
2. Deploy Firestore rules: `firebase deploy --only firestore:rules --project time-blocker-502417`
3. Enable seven-day problem-report cleanup (and mirror the bucket lifecycle
   rule from `scripts/staging-deploy.sh`):

   ```bash
   gcloud firestore fields ttls update expiresAt \
     --collection-group=problemReports \
     --enable-ttl --project time-blocker-502417
   ```

4. Set `VITE_FIREBASE_*` in the SPA `.env` (see root `.env.example`).

## Local dev

```bash
cd server && npm install
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... npm start
```

## `la` — APNs Live Activity seam pushes

A second function in this codebase (`la.js`, entry point `la`) that fires a
priority-10 APNs update push at every block boundary — app-side updates get
delivered but not drawn on continuously-presented surfaces, while pushes
force a render. The web client publishes `{idToken, activityId, token, env,
state}` to `/schedule`; a Cloud Tasks queue fires `/send` at each seam;
`/send` reads the latest state from `laPush/{activityId}` in Firestore so
mid-run edits propagate. Native publishing uses the installation id and
push-to-start token as its device credential.

### One-time setup

```bash
PROJECT=time-blocker-502417
gcloud services enable cloudtasks.googleapis.com --project $PROJECT
gcloud tasks queues create la-seams --location us-west1 --project $PROJECT

# Cloud Tasks signs /send requests with an OIDC token minted for a service
# account — grant its own service agent TokenCreator on that SA (here the
# default compute SA):
PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
gcloud iam service-accounts add-iam-policy-binding \
  $PROJECT_NUMBER-compute@developer.gserviceaccount.com \
  --member=service-$PROJECT_NUMBER@gcp-sa-cloudtasks.iam.gserviceaccount.com \
  --role=roles/iam.serviceAccountTokenCreator --project $PROJECT
```

The APNs auth key: [developer.apple.com → Keys](https://developer.apple.com/account/resources/authkeys/list),
scope **Sandbox & Production** (chosen at creation, can't be changed later —
a single-environment key gets `BadEnvironmentKeyInToken`).
Store the base64-encoded `.p8` value in Secret Manager as `la-apns-key`;
grant the function runtime service account `roles/secretmanager.secretAccessor`
on that secret. Do not pass the private key directly on the deploy command
line.

### Deploy

```bash
LA_URL=https://us-west1-time-blocker-502417.cloudfunctions.net/la
gcloud functions deploy la \
  --gen2 --project $PROJECT --region us-west1 --runtime nodejs22 \
  --source server --entry-point la --trigger-http --allow-unauthenticated \
  --memory=512MiB --timeout=540s \
  --set-env-vars "^#^APNS_KEY_ID=<key-id>#APNS_TEAM_ID=<team-id>#APNS_BUNDLE=day.timeblock.app#TASKS_QUEUE=projects/$PROJECT/locations/us-west1/queues/la-seams#LA_BASE_URL=$LA_URL#TASKS_SA=$PROJECT_NUMBER-compute@developer.gserviceaccount.com#FIREBASE_PROJECT_ID=$PROJECT#FIREBASE_STORAGE_BUCKET=$PROJECT.firebasestorage.app#ACCOUNT_DELETION_ENABLED=false" \
  --set-secrets APNS_KEY_B64=la-apns-key:latest
```

`LA_ALLOWED_ORIGINS` is optional. Without it, the `la` function accepts the
native/local development origins plus `https://timeblock.day`; staging sets it
to the staging hostname and Firebase Hosting fallback origins.

Keep `ACCOUNT_DELETION_ENABLED=false` in this initial deployment; follow
the staging-first sequence below before enabling deletion.

`--allow-unauthenticated` is fine because both routes self-authenticate:
`/send` verifies the OIDC token Cloud Tasks attaches, and `/schedule`
accepts either a Firebase ID token (the JS client) or the device
credential — `installationId` + `pushToStartToken` matching the stored
`laStart/{installationId}` doc, a bearer secret only that device holds.
An installation id remains owned by its first uid; `/schedule` rejects a
Firebase-authenticated publish that tries to replace another uid's token.
The device path exists so the plugin can publish natively when iOS
launched the app for a push-started activity but the webview never ran
(locked-phone wake). Production app bundles fall back to the public
production function URL; set `VITE_LA_ENDPOINT` when targeting a local or
staging function instead.

`/schedule` with `ended: true` ends by `runId` and/or legacy `activityId`
(at least one required). A run end first writes a terminal
`laEndedRuns/{uid}:{runId}` marker, then sends `event: end` pushes
(best-effort — clears zombie presentations) to every `laPush` doc of that
run and deletes each doc (or marks it `ended` when the push transiently
fails, so a retried end can re-push). If any end push is left in that
retry state the response has `endedAccepted: false`, keeping the client
and native end outboxes alive even though the terminal marker already
prevents re-rendering. Once the marker exists the end is
durable: publishes for that runId are suppressed with
`{ok:true, endedRun:true}` and queued seam/rotate/endcheck tasks no-op —
`/send` re-checks the marker fresh at fire time. Ending by `activityId`
alone upgrades to a run end when the target doc carries a runId, since a
rotation successor of the same run would otherwise keep rendering — except
when the request explicitly sets `activityOnly: true`, which is how the
client retires a replaced predecessor inside the same still-active run and
how cleanup-only sign-out/settings retirement avoids terminally ending a
run that may still be active. `activityOnly` wins even if `runId` is also
present. An `activityOnly` end that matches no
target doc is also reported with `endedAccepted: false` — nothing was
actually retired, and the usual cause is a registration racing behind the
end, so the client must keep the end queued rather than drop it. If a
Firestore TTL policy exists for the other `la*` collections, add the same
`expiresAt` policy to `laEndedRuns` — without it markers simply persist
(harmless; they're a few hundred bytes per run). Legacy runId-less
publishes and ends behave exactly as before; `/send` no-ops on
unknown/stale seams and deletes the doc on a permanently dead token. A
boundary-free publish for a missing doc still re-registers it — it may be
the legitimate first registration of a late-started run, and dropping it
left an explicit end with no doc to end-push — but it never fires an
immediate update push (that would resurrect a completed card early); the
deferred end-check re-reads the doc one delay later and makes the real
decision. Its `expiresAt` also covers the end-check window so the TTL
sweep can't reap the doc before its own check runs.

A publish that first registers its activity id introduces a new generation.
After that registration is durably written, `/schedule` end-pushes and
retires earlier `laPush` docs for the same `(uid, installationId, runId)`
lineage. This is deliberately installation-scoped — two devices may
legitimately render the same synced run — and applies only to first
registrations, so a refresh of an already-known doc cannot displace a newer
generation merely by republishing. Predecessors are end-pushed rather than
only deleted because their visible cards otherwise strand as zombies.

iOS ends a Live Activity ~8h after creation and its update push token dies
with it. The app also publishes its device-level push-to-start token
(stored at `laStart/{installationId}` since `laPush` docs self-delete).
`/send` rotates via a standalone task at `bornAt + 7h45m` whenever the plan
outlives the wall — rotation is always time-driven, never carried by a seam
push (the seam trigger once rotated giant-block plans minutes after birth):
an `event: start` push on the push-to-start token (`attributes-type`,
`attributes`, `alert`, and `input-push-token: 1` are required) creates the
successor and wakes the app — the plugin publishes the successor's token
natively (device credential, no webview needed) as a new `laPush` doc;
then an `end` push removes the old card.

## Problem-report triage tickets (`/problem-report`)

The `la` function also serves `POST /problem-report` with `{idToken,
reportId}` (implemented in `problemReports.js`). The app writes
`problemReports/{reportId}` plus optional attachments in Cloud Storage
directly from the client, then calls this route. The handler verifies the
caller owns the report, mints short-lived V4 signed URLs for its
attachments, and files one Linear issue containing the reporter email,
report text, device metadata, and attachment links. The raw diagnostics log
never leaves Firestore — the ticket names the report document as the
correlation key. Dedupe uses the report document's `ticketId` with a
two-minute `ticketClaimedAt` lease, so client retries cannot create
duplicate tickets.

Required environment — without it the route answers 503
(`ticketing_unconfigured`) and everything else is unaffected:

- `LINEAR_TEAM` — team key, e.g. `TB` (resolved to the team UUID at
  runtime and cached; enable the team's Triage feature so reports land in
  the triage inbox)
- `LINEAR_TOKEN` — a Linear personal API key; store it in Secret Manager
  as `linear-api-key` and reference it with `--set-secrets`, never on the
  deploy command line. Note that Linear passes the key verbatim in the
  `Authorization` header — there is no `Bearer` prefix.

Two supporting pieces are mandatory for the feature to work end to end:

1. The runtime service account needs `roles/iam.serviceAccountTokenCreator`
   **on itself** — signed URLs are minted through IAM signBlob — and
   `roles/storage.objectViewer` **on the attachments bucket**
   (`gs://<project>.firebasestorage.app`), because GCS authorizes signed-URL
   reads as the signing identity.
2. The retention promise: the Firestore TTL policy on
   `problemReports.expiresAt` plus a bucket lifecycle rule deleting objects
   under `problemReports/` after 7 days. `scripts/staging-deploy.sh`
   automates both for staging, including merging the lifecycle rule without
   clobbering unrelated rules.

The handler only signs objects whose path starts with the report's own
`problemReports/{uid}/{reportId}/att-` prefix — attachment metadata is
client-written and never trusted beyond that.

## Account deletion: staging, rollout, and recovery

The `la` function also owns authenticated `POST /delete-account/preflight`
and `POST /delete-account` routes. Preflight is read-only. The delete route
derives the uid from a verified Firebase ID token, requires a Google
reauthentication timestamp no older than five minutes for a new operation,
and permits retries for an existing pending tombstone. New operations are
disabled unless `ACCOUNT_DELETION_ENABLED=true`; keep it false until staging
validation is complete. The switch blocks new starts but deliberately does
not block retries of pending operations.

### Non-negotiable safety limits

- **Never destructively test a production account.** Use a disposable
  Google identity and a separate Firebase/GCP project, Auth configuration,
  Firestore database, default Storage bucket, Cloud Tasks queue, and `la`
  function. Do not point staging at production resources.
- The preflight fails closed unless the Firebase project is explicit, the
  Storage bucket name belongs to that project, the task queue belongs to
  that project, and `LA_BASE_URL` is the `/la` Cloud Functions URL for the
  same project. It also verifies Storage, queue, Firebase Auth, a parseable
  APNs key/configuration, and a read-only Firestore health read. It cannot
  validate destructive IAM permissions without mutating data, or guarantee
  Apple's APNs service will accept or deliver a future push. Staging
  deletion tests must validate the service account's cleanup permissions.
- Set `ACCOUNT_DELETION_ENABLED=false` in the first backend deployment.
  Do not release a client that exposes deletion before staging succeeds.
- Pending `accountDeletionTombstones/{uid}` documents have no `expiresAt`.
  Configure the Firestore TTL field policy for `expiresAt` on this
  collection group so only completed tombstones are eventually removed.
  The function writes that field only after Auth deletion succeeds; TTL
  processing is asynchronous. Never add an expiry to a pending tombstone.
- The tombstone blocks Live Activity writes immediately. The service marks
  owned `laStart` records as deleting before APNs work, so a racing native
  push-start can identify its account only to receive `account_deleting`
  and end locally. Those credential records are physically deleted after
  owned cleanup and before Firebase Auth deletion.
- Cleanup queries the four uid-scoped Live Activity collections plus
  `problemReports` records owned by the uid, and deletes the uid's
  `problemReports/{uid}/` attachment objects from Cloud Storage. It
  derives deterministic task names from owned `laPush`/`laRotate` records
  and deletes at most 2,000 names per request, advancing a tombstone cursor
  across retries. It does not enumerate the shared queue. It refuses more
  than 1,000 owned documents per collection. A Cloud Tasks failure leaves
  the tombstone pending and preserves activity records; Firebase Auth is
  not deleted.
- Do not delete the tombstone collection, disable tombstone-aware rules, or
  roll back to a backend version that does not understand pending retries.
  If new deletion starts must stop, set the kill switch false; keep the
  deletion routes available for retries.

### Staging setup

For the canonical staging project, `scripts/staging-bootstrap.sh` and
`scripts/staging-deploy.sh` automate the setup and deploy described here.
The manual commands remain useful when auditing what those scripts do or
creating a differently shaped environment.

Create a dedicated project first; never substitute the production project
ID in these commands. Use that project's normal Firebase default bucket
(`PROJECT.firebasestorage.app`, or its existing `PROJECT.appspot.com`
bucket), an isolated queue, and the staging function URL. Keep all secrets
in Secret Manager / deployment configuration; do not commit them.

```bash
PROJECT=YOUR_STAGING_PROJECT
REGION=us-west1
QUEUE=la-seams
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
APNS_KEY_ID=STAGING_KEY_ID
APNS_TEAM_ID=STAGING_TEAM_ID
APNS_BUNDLE=STAGING_BUNDLE_ID
APNS_SECRET=staging-apns-key

gcloud services enable cloudfunctions.googleapis.com run.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudtasks.googleapis.com secretmanager.googleapis.com \
  firestore.googleapis.com storage.googleapis.com \
  identitytoolkit.googleapis.com --project "$PROJECT"
gcloud tasks queues create "$QUEUE" --location "$REGION" --project "$PROJECT"
gcloud iam service-accounts add-iam-policy-binding \
  "$PROJECT_NUMBER-compute@developer.gserviceaccount.com" \
  --member="service-$PROJECT_NUMBER@gcp-sa-cloudtasks.iam.gserviceaccount.com" \
  --role=roles/iam.serviceAccountTokenCreator --project "$PROJECT"

  gcloud storage buckets add-iam-policy-binding \
    "gs://${PROJECT}.firebasestorage.app" \
    --member="serviceAccount:<la runtime service account>" \
    --role=roles/storage.objectViewer --project "$PROJECT"

# Set the expiresAt TTL policy on the tombstone and diagnostics collection groups.
gcloud firestore fields ttls update expiresAt \
  --collection-group=accountDeletionTombstones \
  --enable-ttl --project "$PROJECT"
gcloud firestore fields ttls update expiresAt \
  --collection-group=problemReports \
  --enable-ttl --project "$PROJECT"

# Deploy tombstone-aware Firestore and Storage rules before the function.
firebase deploy --only firestore:rules,storage --project "$PROJECT"
```

Before deployment, create `APNS_SECRET` in this project with the
base64-encoded staging `.p8` key and grant the staging function runtime
service account Secret Manager access to that secret. Do not reuse the
production key or a production APNs topic for native staging tests.

```bash
gcloud secrets create "$APNS_SECRET" \
  --replication-policy=automatic --project "$PROJECT"
base64 -i AuthKey_STAGING.p8 | tr -d '\n' | \
  gcloud secrets versions add "$APNS_SECRET" --data-file=- --project "$PROJECT"
gcloud secrets add-iam-policy-binding "$APNS_SECRET" \
  --member="serviceAccount:$PROJECT_NUMBER-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor --project "$PROJECT"
```

Grant the function's runtime service account only the permissions it needs:
Firebase Auth user deletion, Firestore reads/deletes/recursive cleanup,
Storage object deletion, Cloud Tasks queue inspection/task deletion, and
logging. Keep Cloud Tasks' OIDC service account separate from the runtime
identity unless the project already has an audited reason to combine them.

Deploy the staging function disabled. Resolve the function URL from the
staging project and use the matching URL in `LA_BASE_URL`:

```bash
LA_URL="https://${REGION}-${PROJECT}.cloudfunctions.net/la"
gcloud functions deploy la \
  --gen2 --project "$PROJECT" --region "$REGION" --runtime nodejs22 \
  --source server --entry-point la --trigger-http --allow-unauthenticated \
  --memory=512MiB --timeout=540s \
  --set-env-vars "^#^APNS_KEY_ID=$APNS_KEY_ID#APNS_TEAM_ID=$APNS_TEAM_ID#APNS_BUNDLE=$APNS_BUNDLE#TASKS_QUEUE=projects/$PROJECT/locations/$REGION/queues/$QUEUE#LA_BASE_URL=$LA_URL#TASKS_SA=$PROJECT_NUMBER-compute@developer.gserviceaccount.com#FIREBASE_PROJECT_ID=$PROJECT#FIREBASE_STORAGE_BUCKET=$PROJECT.firebasestorage.app#ACCOUNT_DELETION_ENABLED=false#LA_ALLOWED_ORIGINS=https://staging.timeblock.day,https://${PROJECT}.web.app,https://${PROJECT}.firebaseapp.com" \
  --set-secrets "APNS_KEY_B64=$APNS_SECRET:latest"
```

If the project uses the legacy `.appspot.com` default bucket, set
`FIREBASE_STORAGE_BUCKET` to that exact bucket instead. If the resolved URL
format is not the same-project `cloudfunctions.net` URL, do not bypass the
preflight project check; update the reviewed endpoint validation for the
chosen URL format first.

Configure Google as a Firebase Authentication provider in staging. Use a
disposable Google account that has no important Calendar data; the deletion
flow preserves Calendar events, but test accounts should still be isolated.
The staging Firebase Web app must be configured in the local build
environment, and `VITE_LA_ENDPOINT` must point at the staging `la` URL.
Staging must use an OAuth client authorized for its test origin. For native
iOS end-to-end checks, use a distinct staging bundle ID, App Group, Firebase
configuration, and APNs topic/key; do not reuse a production installation
or production device credentials.

### Ordered rollout

1. **Rules first:** deploy tombstone-aware Firestore and Storage rules and
   confirm that a synthetic tombstone blocks reads/writes in the staging
   Firebase Emulator or staging project. A user cannot delete the Firestore
   root document directly; Admin `recursiveDelete` owns server cleanup.
2. **Backend disabled:** deploy `la` to staging with
   `ACCOUNT_DELETION_ENABLED=false` and all project-local dependencies.
   Verify preflight reports `deletion_unavailable` without creating a
   tombstone, a new delete is rejected with the same code, and an existing
   pending tombstone can still retry. Enable deletion in staging only after
   these fail-closed checks, then verify a clean preflight before deleting
   the disposable account.
3. **Failure injection:** using disposable accounts, test Firestore,
   Storage, Cloud Tasks, APNs end-push, and Auth failures. Confirm each
   partial response lists the remaining category, pending tombstones have
   no TTL, task failures preserve activity documents, and Auth remains until
   every required category is clean.
4. **End-to-end staging:** enable deletion only in staging. Verify a
   successful delete, duplicate request, lost-response retry, stale-token
   write denial, bounded user-scoped task cleanup, retained Google Calendar
   events, and local retry UX. Add unrelated queue tasks and verify they are
   untouched. Confirm the completed tombstone alone receives `expiresAt`.
5. **Enable server:** after staging sign-off, deploy the production function
   with `ACCOUNT_DELETION_ENABLED=false`, verify production preflight
   without deleting an account, then set the switch true in a separate
   reviewed change. Do not run a destructive production smoke test.
6. **Client last:** release the web/iOS client only after the production
   endpoint and rules are ready. An unavailable endpoint must leave the
   user's data intact and present a retryable error.

### Rollback and stuck operations

If new starts need to be stopped, set `ACCOUNT_DELETION_ENABLED=false`.
Pending tombstones remain enforced and retries remain enabled. Keep the
backend version, rules, Firestore TTL policy, Storage access checks, and
Cloud Tasks queue in place while pending operations exist. A client rollback
must not restore sync for an account with a pending tombstone.

For a partial failure, first restore the missing dependency or permission,
then have the same account retry `POST /delete-account` with a valid Firebase
ID token. The service is idempotent; Auth deletion remains last. If Auth was
already removed and the final response was lost, a cached Firebase ID token
may remain usable until it expires. If the user can no longer authenticate,
an operator must verify the tombstone's `remaining` categories and inspect
only that uid's four Live Activity collections, `problemReports` records,
`users/{uid}`, `users/{uid}/sounds/`, and `problemReports/{uid}/` before
resolving anything. Do not scan the shared
Cloud Tasks queue or manually expire a pending tombstone. Orphan tasks
without an owned activity record are allowed to reach their schedule and
no-op against the tombstone.
