---
name: la-debug
description: Debug why a Live Activity didn't update — query Cloud Logging for the `la` backend by uid/activityId and correlate with laPush Firestore docs
---

# Debugging Live Activity seam pushes (`la` logs)

The `la` function logs to Cloud Logging in project `time-blocker-502417`
(Cloud Run service `la`, us-west1). To investigate "the Live Activity
didn't update" for a user, filter on their truncated uid — `schedule`
lines log `uid8=` (first 8 chars only); `seam push`/`endcheck`/`end push`
lines log just the activityId, so correlate by matching activityIds
between the two, or read the `laPush/{activityId}` Firestore doc (it
stores the full `uid`).

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="la" AND textPayload:"<uid8 or activityId>"' \
  --project time-blocker-502417 --freshness=24h \
  --format='value(timestamp,textPayload)'
```

Note: pre-migration log lines (before the `uid8` change) logged the full
uid as `uid=` — when reading older logs, a full-uid filter still works.

To find a user's uid, ask them for the email they sign in with and look
it up in Firebase Auth — never keep a uid↔name mapping in the repo:

```bash
curl -s -X POST \
  "https://identitytoolkit.googleapis.com/v1/projects/time-blocker-502417/accounts:lookup" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "x-goog-user-project: time-blocker-502417" \
  -H 'Content-Type: application/json' \
  -d '{"email":["<sign-in email>"]}'
```

The response's `localId` is the uid; its first 8 chars are the log
filter. The same endpoint reverse-maps a uid you already have to an
email with `-d '{"localId":["<uid>"]}'` (the `users/{uid}` Firestore doc
doesn't store email). Prefer these targeted lookups over sweeping
commands like `firebase auth:export`, which dump every user's account
data to disk — don't export hundreds of users' data just to identify
one.

**~8h activity expiry + rotation:** iOS ends a Live Activity ~8h after
creation and its update push token dies with it. The backend rotates at
the last seam before `bornAt + 7h45m` (`rotate start`/`rotate end` log
lines — the `start` push uses the `laStart/{installationId}` push-to-start
token to spawn a successor). The successor's token reaches the backend
two ways: the JS listener path (app foreground) and the plugin's own
`/schedule` POST (device credential — `installationId` +
`pushToStartToken` verified against the `laStart` doc — used when iOS
woke the app backgrounded on a locked phone and the webview never ran;
server log shows `auth=device` vs `auth=firebase`). Device diagnostics
show `LA <id> native publish → <status>` for the native path.
