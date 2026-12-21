# Time Block

A Vite + React SPA for **time-blocking**: sign in with Google, overlay your real calendar events on a day/week grid, draft ordered block lists ("plans") anchored to a start or end time, run a plan against the clock, and push blocks to Google Calendar.

Your plan, block library, archived plans, settings, guest lists, and sync state persist in **Firebase Firestore** and follow you across devices. A small token-exchange backend in `server/` keeps Google Calendar access working long-term. Sign-in is required — there's no local-only mode.

## What you can do

- **Plan** — Build one or more plans (ordered blocks with durations). Anchor each plan with **Starts** or **Ends**; scrub times and drag stacks on the calendar.
- **Run** — **Start plan** when you're near the plan's time window; track progress, mark blocks finished, insert delays, and sync while executing. On iPhone, per-block alarms can fire while the plan runs.
- **Sync to Google Calendar** — **Add to calendar** / **Update calendar** on one or more writable calendars; optionally keep a pushed plan up to date automatically as you edit it; invite guests without sending email.
- **Block library** — Reusable blocks organized by category; add from the picker or a block's ··· menu.
- **Archived plans** — Archive plans off Home; search, folder, and **Duplicate plan** back when needed.
- **Settings** — Synced prefs for defaults, hidden calendars, calendar auto-sync defaults, time/duration step (1–15 min), undo windows, auto-end timing, default alarm sound, Live Activity, export/import, and saved guest users.

See **How Time Block works** in the app menu for a user-facing walkthrough.

## Setup

### 1. Install and run

```bash
npm install
npm run dev
```

Open [http://localhost:3410](http://localhost:3410).

The committed `dev-public.env` supplies public client identifiers for the
production Google/Firebase project, so a fresh VM or worktree can run
without copying secrets. These values are not secret: every `VITE_*`
value is embedded in the client bundle. The dev server loads them only
when the shell or a local `.env` has not already supplied a usable value.
Because those defaults point at the production project, signing in locally
uses the production backend and data. Use `.env` for personal overrides or a
separate development backend — never for secrets that must stay out of the
browser bundle.

In a linked git worktree, `npm run dev` reserves the lowest-numbered
available port from `3412` through `3418` instead, copies a missing `.env`
from the primary checkout, and serves the page as `[branch] Time Block`;
parallel dev tabs are easy to tell apart. On the VM, port `3411` is reserved for the
main checkout and is not assigned to feature worktrees. The label is
injected only by the dev server; the app source and production build are
unchanged. Port assignments are sticky while their worktree exists and live
in the repo's `.git` metadata rather than the working tree. Inspect them
with `node scripts/dev-server.js --list`, or release the current worktree's
assignment with `node scripts/dev-server.js --release`.

On the VM, `scripts/install-dev-supervisor.sh` installs a macOS launch
agent that keeps the VM main checkout serving on `3411` and every leased
VM worktree serving on its assigned port, restarting servers after crashes or
agent-shell exits. Port `3410` remains the foreground main-checkout default on
machines without the supervisor, so the MacBook can use it while `3411`-`3418`
stay reserved for the VM. With that supervisor enabled, `npm run dev` registers or
refreshes the worktree lease, waits until the independent server responds
to HTTP, prints its URL, and exits — the server does not depend on that
shell staying alive. The supervisor log is
`~/Library/Logs/time-block-dev-supervisor.log`. Machines opt in through
`supervisor: true` in `~/.config/time-block/worktree-dev.json` (the install
script writes this). Without the supervisor, `npm run dev` keeps the
traditional foreground behavior.

Dev servers bind `127.0.0.1` rather than the hostname `localhost`. The browser
origin remains the assigned `localhost` port, while
T3/local forwarding can reliably target IPv4 loopback; on macOS,
binding the hostname can otherwise produce an IPv6-only listener that those
forwards cannot reach. On the MacBook, do not run other servers on `3411`-`3418`;
keeping that range free lets T3 desktop preserve the VM port exactly instead of
choosing an ephemeral local port.

Machines that need the browser-facing ports owned by a local proxy can move
the worktree servers' internal pool with `TIMEBLOCK_WORKTREE_PORT_BASE` or
`~/.config/time-block/worktree-dev.json`. The optional browser port base,
`TIMEBLOCK_WORKTREE_BROWSER_PORT_BASE` or `browserPortBase` in the JSON file,
is the origin users should open. For example:

```json
{
  "portBase": 3512,
  "browserPortBase": 3412,
  "supervisor": false
}
```

With that configuration a worktree server might bind internal port `3513`,
while the correct browser URL remains `http://localhost:3413/`. Environment
variables override the JSON file; without either configuration, the internal
and browser-facing worktree pools are both `3412`-`3418`.

### 2. Google Cloud Console

Follow this section when using your own backend, or when authorizing
additional local origins on an existing project. To use a separate backend,
start with `cp .env.example .env` and fill in the values below.

1. Create a project (or pick an existing one) in the [Google Cloud Console](https://console.cloud.google.com/).
2. Enable the **Google Calendar API**.
3. Configure the [OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent) (External is fine for personal use). Add scopes:
   - `https://www.googleapis.com/auth/calendar.events.readonly`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
   - `https://www.googleapis.com/auth/calendar.events` (requested when you tap **Add to calendar**)
   - `openid`, `email`, `profile` (for Firebase Auth — usually added automatically when you sign in)
4. Create credentials → **OAuth client ID** → Application type **Web application**.
5. Under **Authorized JavaScript origins**, add:
   - Every origin from `http://localhost:3410` through
     `http://localhost:3418` (nine separate entries; Google does not
     support wildcard ports). Port `3410` covers a foreground main-branch
     instance, `3411` covers the VM main-branch instance, and `3412`-`3418`
     cover parallel worktree dev servers. Add the
     corresponding `127.0.0.1` origins too if you use that hostname.
   - Your production origin (e.g. `https://timeblock.day`; before a custom domain, `https://<user>.github.io`)
6. Copy the client ID into `.env`:

```env
VITE_GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
```

### 3. Firebase (cross-device sync)

1. In the [Firebase console](https://console.firebase.google.com/), add Firebase to the same GCP project (or create one).
2. Create a **Web app** and copy its config into `.env`:

```env
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_APP_ID=1:123456789:web:...
```

3. Enable **Firestore** (native mode), deploy security rules from this repo, and enable the automatic seven-day cleanup field for uploaded diagnostics:

```bash
firebase deploy --only firestore:rules --project your-project-id
gcloud firestore fields ttls update expiresAt \
  --collection-group=diagnosticReports \
  --enable-ttl \
  --project your-project-id
```

4. In **Authentication → Sign-in method**, enable **Google** and paste the same OAuth **Web client ID** from step 2.

Restart `npm run dev` after changing `.env`.

If the OAuth app is in **Testing** mode, add your Google account as a test user.

### 4. Problem reports (optional)

Menu → **Report a problem** appears when `VITE_YOUTRACK_FORM_URL` is set. The
intended free-tier receiver is a JetBrains YouTrack Cloud helpdesk project
(unlimited reporters and three agents are free):

1. Create a YouTrack Cloud instance and a **Helpdesk** project.
2. In the project, open **Settings → Channels → Online Forms** and customize
   the default form. Keep email and summary required, include the description,
   drag in an **Attachments** block so reporters can add screenshots/videos,
   and enable CAPTCHA spam protection.
3. Copy the form's direct link and set it as `VITE_YOUTRACK_FORM_URL` in `.env`
   for development or as a GitHub Actions repository/environment variable for
   deployed builds. The value is public client configuration, not a secret.
4. Keep the Firestore TTL command from the Firebase setup enabled. When a
   signed-in user chooses to include diagnostics, the app stores the recent
   device log in the `diagnosticReports` collection with a random diagnostics
   ID, then opens the YouTrack form with that ID in the description parameter.
   The app also shows the ID with a Copy button as a fallback because YouTrack
   controls whether direct-link prefill is applied for the reporter. The
   ticket text and attachments live in YouTrack; the diagnostics live in
   Firestore and become eligible for automatic deletion after seven days.

Redeploy the auth backend after pulling changes (it forwards the Google `id_token` needed for Firebase):

```bash
# see server/README.md
gcloud functions deploy auth ...
```

## Staging environment

Staging is a dedicated Firebase/GCP project (`time-block-staging-502417` by
default) with its own Auth users, Firestore data, Storage bucket, Cloud
Functions, Cloud Tasks queue, hosting site, and CI deployer. It is intended
for destructive validation on disposable Google accounts, never production
user data.

The idempotent setup scripts live in `scripts/`:

```bash
# Creates/checks the project, billing link, APIs, Firestore, Storage bucket,
# service accounts, Cloud Tasks queue, Firestore TTL policies, secret containers,
# Firebase web/iOS apps, hosting site, rules, Auth provider config, and GitHub
# Workload Identity.
scripts/staging-bootstrap.sh

# Uploads secret values without printing them. The Firebase-generated Google
# OAuth client secret is read automatically when the secret has no version yet;
# STAGING_OAUTH_CLIENT_JSON=/path/to/downloaded-client.json is an optional override.
STAGING_APNS_KEY_PATH=/path/to/AuthKey_XXXXXXXXXX.p8 \
scripts/staging-upload-secrets.sh

# Publishes non-secret client/Firebase/config values to the GitHub "staging"
# environment used by .github/workflows/deploy-staging.yml. The Google web/iOS
# client ids are auto-discovered unless STAGING_GOOGLE_CLIENT_ID or
# STAGING_GOOGLE_IOS_CLIENT_ID is supplied as an override.
STAGING_APNS_KEY_ID=<key id> \
STAGING_APNS_TEAM_ID=<team id> \
scripts/staging-configure-github.sh

# Manual deploy while iterating; CI uses the same script on pushes to staging.
scripts/staging-deploy.sh --all
```

Firebase provisioning creates the web/iOS apps and their Google OAuth clients
automatically. Consent-screen configuration and disposable test users remain
console checkpoints; Apple key creation and final DNS confirmation are manual
too. Create manual OAuth clients only if validation shows a generated client
lacks a required JavaScript origin. The bootstrap script prints the exact
console links and required values. The target web hostname is
`staging.timeblock.day`, with the Firebase-provided hosting URLs as fallback.
No OAuth client secret, APNs private key, or service-account key is stored in
GitHub: functions read secrets from GCP Secret Manager and CI authenticates
through keyless Workload Identity Federation.

The `la` function owns both Live Activity delivery and account deletion in
the current backend. Staging deploys pin `ACCOUNT_DELETION_ENABLED=false`;
turning deletion on is a separate operations step after validation. If the
staging project was originally bootstrapped for the older separate `account`
function, rerun `scripts/staging-bootstrap.sh` once so the `la` runtime gets
the current deletion permissions and tombstone TTL policy.

## iOS app

The repo also builds the same SPA as a native iOS app via **Capacitor**
(iOS 18+). Native-only features: Google sign-in through the iOS SDK (the web
popup flow can't run in a webview), cold-launch offline from the Firestore
cache, per-block run alarms armed on the iPhone that starts the run
(AlarmKit on iOS 26+, local-notification fallback on iOS 18–25) with bundled
sounds and a **Delay 5 min** action, a current/next-block home & lock-screen
widget (incl. StandBy), and an execution Live Activity that can show
upcoming alarms. Runs started on the web do not fire alarms in v1. Plans/steps:

```bash
npm run ios:sync   # build the web bundle + copy it into ios/
npm run ios        # sync + open Xcode
```

Prereqs: full Xcode (not just Command Line Tools) and, for device builds, an
Apple Developer account. Use an Xcode/SDK new enough to include AlarmKit for
the iOS 26+ system-alarm path; older SDKs still build the notification
fallback path. After `cap add`/`cap sync` regenerates the project,
re-run `ruby ios/setup-targets.rb` (needs `gem install xcodeproj`) — it
re-wires the bridge plugin, alarm helper/intent sources, bundled alarm
sounds, the `TimeBlockWidget` extension target, and the `AppTests` target +
shared test scheme into the pbxproj. The
`NSAlarmKitUsageDescription` permission string is already in
`ios/App/App/Info.plist` — that's all AlarmKit needs (plus runtime
`AlarmManager.requestAuthorization()`). There is no AlarmKit App ID
capability or `com.apple.developer.alarmkit` entitlement; declaring that
key makes device signing fail, so it is deliberately absent from
`App.entitlements`.

Before first run on device:

1. **iOS OAuth client ID** — create one in
   [Google Cloud credentials](https://console.cloud.google.com/apis/credentials)
   (project `time-blocker-502417`). Put it in `.env` as
   `VITE_GOOGLE_IOS_CLIENT_ID` for dev builds; for release, set
   `PRODUCTION_IOS_CLIENT_ID` in `src/lib/googleIos.ts`. Add the reversed
   client id to the `CFBundleURLSchemes` entry in `ios/App/App/Info.plist`
   (placeholder `YOUR-IOS-CLIENT-ID` is marked).
2. **Bundle id + signing** — the bundle id is `day.timeblock.app`
   (`capacitor.config.ts`; the widget is `day.timeblock.app.widget`). If it
   ever changes, update it, re-run `ruby ios/setup-targets.rb` (bundle ids
   + the App Group `group.<bundleId>.snapshot` in both `.entitlements`
   files derive from it), then set the team in Xcode.
3. **GoogleService-Info.plist** — not needed: there's no native Firebase
   SDK in the project (Firebase runs through the JS SDK + REST). The
   social-login plugin takes the iOS client ID directly.
4. **App Group** — enable `group.day.timeblock.app.snapshot` on both the
   app and widget targets (Xcode automatic signing can create it once
   you're enrolled in the paid developer program).
5. **Privacy policy URL** — required for App Store Connect:
   `https://timeblock.day/privacy.html`.

Native layout: `ios/App/App/TimeBlockBridgePlugin.swift` is the JS↔native
bridge (snapshot push, pending-action queue, storefront, run-alarm sync, Live
Activity); `ios/App/Shared/` holds the Codable snapshot contract + App Group
store plus shared alarm store/intents (compiled into both targets);
`ios/App/App/Sounds/` holds the bundled Core Audio alarm sounds;
`ios/App/TimeBlockWidget/` is the WidgetKit extension (widget, Live Activity,
AppIntents).

## How it works (technical)

1. **Sign in** — Google's authorization-code flow exchanges a code for access + refresh tokens via the backend in `server/`. The refresh token keeps Calendar API access working long-term. The returned ID token also signs you into Firebase Auth for Firestore.
2. **Load user data** — On sign-in, a Firestore listener on `users/{uid}` loads the live plan, block library, archived plans, settings, saved calendar users, target calendar id, push history, calendar auto-sync settings, and execution state (`executingGroupId` plus ownership metadata). Edits from another device show up in real time; local writes debounce ~2s.
3. **Calendars** — Toggle which calendars appear on the grid (hidden ids from Settings are omitted). Events load for the visible FullCalendar range.
4. **Plan & execute** — Groups and tasks are edited in memory via `usePlan`; stack times are derived from anchor + tasks (`resolveStack`). Execution mode locks one group to Starts, tracks `intendedEndAt` and per-block `done`, and syncs `executingGroupId`/`executionOwner` across devices. An iOS owner arms device-local run alarms; web-started runs do not fire alarms in v1.
5. **Add / Update calendar** — Push resolved blocks to writable calendars; track `PushedEvent` / `PushSnapshot` for idempotent updates and drift icons. Per-plan-day auto-sync can reapply later local block edits to the same tracked calendars. Optional guests per calendar (`sendUpdates: none`).
6. **Settings** — `users/{uid}.settings` holds planning defaults, hidden calendar ids, the auto-sync-on-by-default preference, time step, undo seconds, auto-end hours, default alarm sound, and the execution Live Activity toggle.

For every interaction and data field, see [`SPEC.md`](./SPEC.md). For navigating the codebase, see [`AGENTS.md`](./AGENTS.md).

## Scripts

| Command        | Description              |
| -------------- | ------------------------ |
| `npm run dev`  | Local development server; linked worktrees use reserved ports 3412-3418 unless a machine port-base override is configured |
| `npm run dev:plain` | Run Vite directly, bypassing the wrapper and public-default injection |
| `npm run build`| Typecheck + production build |
| `npm run test` | Unit tests (Vitest) + Playwright e2e |
| `npm run test:ios` | iOS XCTest suite on an available iPhone simulator |
| `npm run lint` | Lint (oxlint) |
| `npm run preview` | Preview the production build |
| `npm run ios:sync` | Build web bundle + sync into the iOS project |
| `npm run ios` | Sync + open the project in Xcode |

## Stack

- Vite + React 19 + TypeScript
- FullCalendar (`timeGrid` + `interaction`)
- Google Identity Services + `gapi.client` Calendar v3
- Firebase Auth + Firestore
- Vitest + oxlint
