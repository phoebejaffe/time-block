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
  --set-env-vars "^@^GOOGLE_CLIENT_ID=<client id>@GOOGLE_CLIENT_SECRET=<client secret>@ALLOWED_ORIGINS=https://timeblock.day,https://phoebejaffe.github.io,http://localhost:5173,http://localhost:3410,http://127.0.0.1:3410"
```

The client secret comes from Google Cloud console → APIs & Services →
Credentials → the OAuth 2.0 web client. `ALLOWED_ORIGINS` is a comma-separated
CORS allowlist (the `^@^` prefix switches gcloud's env-var delimiter to `@`).

The `/exchange` response includes `id_token` when the client requests OpenID scopes
(`openid email profile`). The SPA uses that to sign into Firebase Auth for Firestore sync.

## Firebase (Firestore sync)

Cross-device plan data lives in Firestore (`users/{uid}`), not Google Drive.
After deploying this function, also:

1. Enable **Google** under Firebase → Authentication → Sign-in method, using the same Web client ID.
2. Deploy Firestore rules: `firebase deploy --only firestore:rules --project time-blocker-502417`
3. Set `VITE_FIREBASE_*` in the SPA `.env` (see root `.env.example`).

## Staging

The staging backend is deployed by `scripts/staging-deploy.sh` in the repo
root. Unlike the production commands above, staging stores
`GOOGLE_CLIENT_SECRET` and `APNS_KEY_B64` in Secret Manager and passes only
secret references to Cloud Functions. `la` also sets `LA_ALLOWED_ORIGINS` to
the staging hosting origins; when it is unset the code preserves the existing
production default of `https://timeblock.day`. See the root README's Staging
environment section for bootstrap order and manual OAuth/Apple/DNS checkpoints.

## Local dev

```bash
cd server && npm install
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... \
ALLOWED_ORIGINS=http://localhost:3410,http://127.0.0.1:3410 npm start
```

## `la` — APNs Live Activity seam pushes

A second function in this codebase (`la.js`, entry point `la`) that fires a
priority-10 APNs update push at every block boundary — app-side updates get
delivered but not drawn on continuously-presented surfaces, while pushes
force a render. The app publishes `{pushToken, state}` to `/schedule`; a
Cloud Tasks queue fires `/send` at each seam; `/send` reads the latest state
from `laPush/{activityId}` in Firestore so mid-run edits propagate.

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

### Deploy

```bash
LA_URL=https://us-west1-time-blocker-502417.cloudfunctions.net/la
gcloud functions deploy la \
  --gen2 --project $PROJECT --region us-west1 --runtime nodejs22 \
  --source server --entry-point la --trigger-http --allow-unauthenticated \
  --set-env-vars "^@^APNS_KEY_B64=$(base64 -i AuthKey_KID.p8 | tr -d '\n')@APNS_KEY_ID=<key id>@APNS_TEAM_ID=<team id>@APNS_BUNDLE=day.timeblock.app@TASKS_QUEUE=projects/$PROJECT/locations/us-west1/queues/la-seams@LA_BASE_URL=$LA_URL@TASKS_SA=$PROJECT_NUMBER-compute@developer.gserviceaccount.com@FIREBASE_PROJECT_ID=$PROJECT"
```

`--allow-unauthenticated` is fine because both routes self-authenticate:
`/send` verifies the OIDC token Cloud Tasks attaches, and `/schedule`
accepts either a Firebase ID token (the JS client) or the device
credential — `installationId` + `pushToStartToken` matching the stored
`laStart/{installationId}` doc, a bearer secret only that device holds.
The device path exists so the plugin can publish natively when iOS
launched the app for a push-started activity but the webview never ran
(locked-phone wake). App-side, set `VITE_LA_ENDPOINT` to the function URL.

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

## `account` — account lifecycle (incl. deletion)

Separate function on purpose: it is the only service holding destructive
privileges (`datastore.user` delete, `firebaseauth.admin`, bucket-scoped
`storage.objectAdmin`, Cloud Tasks list/delete), so those grants stay off
the token-exchange and push runtimes entirely.

`POST /deleteAccount` takes `{ id_token, refresh_token? }`. The id token
must be fresh — `auth_time` within 5 minutes — or the response is
`401 reauth_required` and the client must reauthenticate first. Deletion
then runs as an ordered, idempotent sequence (any failure answers
`500 {step, retryable: true}` and the client simply calls again):

1. revoke the client-supplied Google refresh token (`invalid_token` counts
   as done; a transient failure aborts before anything is deleted)
2. delete Live Activity state: `laPush`/`laStart`/`laRotate` by `uid`
   field, `laEndedRuns` by `uid:` document-id prefix
3. delete queued `la-{activityId}-*` Cloud Tasks — best-effort, since the
   `la` worker already no-ops once the `laPush` doc is gone
4. delete Storage objects under `users/{uid}/` (custom alarm sounds)
5. delete `users/{uid}` recursively (sync doc + `fragments` subcollection)
6. delete the Firebase Auth user — last, because it is the only thing that
   lets the owner retry; `auth/user-not-found` counts as success

Events already pushed to the user's own Google Calendar are deliberately
left alone — they are the user's data in the user's calendar, and the
revoked token means we could not touch them afterward anyway.

**Kill switch:** the function is inert unless
`ACCOUNT_DELETION_ENABLED === 'true'`. The check runs before the request
body is even parsed — disabled mode answers `403 deletion_disabled` to
everything (including requests bearing tokens), proving zero writes.
`scripts/staging-deploy.sh` pins the variable to `false` on every deploy;
enabling deletion is a conscious operations step, never a side effect of
a redeploy. Orchestration logic lives in `server/accountDeletion.js` with
injected dependencies; `server/accountDeletion.test.js` covers ordering,
isolation between users, and idempotent retry.

### Validating a deletion (`assertDeletion.js`)

Operator script for the destructive-validation matrix; authenticates with
the operator's `gcloud auth login` token like every staging script — no
ADC, keys, or other setup. Two commands:

```bash
# capture a user's footprint as content hashes (no user data hits disk)
node server/assertDeletion.js snapshot --project time-block-staging-502417 \
  --uid UID --out before.json

# after a deletion: prove the user is gone from every store, no orphaned
# cloud tasks remain, and a control user is byte-for-byte unaffected
node server/assertDeletion.js verify --project time-block-staging-502417 \
  --uid DELETED_UID --pre-snapshot before.json \
  --control-uid CONTROL_UID --control-snapshot control-before.json
```

`verify` exit 0 means every assertion held; exit 1 itemizes each failure.
The matrix procedure per disposable account: snapshot the deletion
candidate and the control, run the deletion, then verify with both
snapshots. Control accounts are never deletion candidates — pick one
account per project and keep it untouched forever.
