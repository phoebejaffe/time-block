# AGENTS.md — working in this repo

This file orients an AI agent (or a new human contributor) working in the
Time Block codebase. For the full, exhaustive specification of every data
type, interaction, and flow, see **[`SPEC.md`](./SPEC.md)** — it's detailed
enough to rebuild the app from scratch. This file is the shorter "how do I
find my way around and not break things" companion.

**Keep `SPEC.md` in sync.** If you make a behavior-visible change (new
feature, changed interaction, new/changed data field), update the relevant
section of `SPEC.md` in the same change. If you're unsure whether something
is spec-worthy, check whether `SPEC.md` already describes the area you're
touching.

## What this app is

Time Block is a single-page **time-blocking** app: sign in with Google, see
your real Google Calendar events overlaid on a day/week grid, and draft
ordered lists of "blocks" (title + duration) in a sidebar. Each list
("plan") is anchored to a single time — "**starts** at 9am" or
"**ends** at 5pm" — and blocks lay out back-to-back from that anchor. You
can drag a whole stack around the calendar, reorder/edit blocks (including
run-alarm rules), save a
plan's blocks as a reusable "default" checkpoint, keep a personal library
of reusable blocks, archive whole plans off Home and stamp them back as
fresh copies, invite guests when pushing to Google Calendar, tune synced
Settings (appearance, defaults, hidden calendars, time step, undo windows,
auto-end, alarm sound, Live Activity),
and push ("Add"/"Update") the resolved blocks as real events onto a chosen
Google Calendar. Everything syncs across devices via Firestore, keyed by the
signed-in user. Sign-in is mandatory — there's no local-only mode.

## Stack at a glance

- Vite + React 19 + TypeScript (strict), no router, no external state
  library (state lives in a handful of composed custom hooks).
- FullCalendar (`timeGrid` + `interaction`) for the calendar grid.
- Google Identity Services + `gapi.client` for Calendar API access; a tiny
  stateless backend (`server/`) does the OAuth token exchange so the client
  secret never reaches the browser.
- Firebase Auth + Firestore for cross-device sync (one document per user).
- Vitest (`happy-dom`) for tests; oxlint for linting; one global
  hand-written stylesheet (`src/index.css`) — no CSS framework.

## Commands

```bash
npm run dev      # local dev server (localhost:3410; sites may select a range fallback)
npm run build    # tsc -b && vite build (typecheck is part of the build)
npm run test     # unit tests + Playwright e2e
npm run test:unit # Vitest unit tests only
npm run test:e2e  # Playwright e2e tests only
npm run lint     # oxlint
npm run preview  # preview a production build
npm run ios:sync # build web bundle + copy into ios/
npm run ios      # sync + open in Xcode
scripts/push-ios-device.sh [device] # sync + xcodebuild + devicectl install (device arg or TIMEBLOCK_IOS_DEVICE required)
```

**Installing on a device:** Xcode only packages the web bundle from the
last `ios:sync` — it never rebuilds it, so an Xcode-only build ships stale
code. `scripts/push-ios-device.sh` does the whole flow headlessly. Do NOT
use `npx cap run ios`: it misreads `capacitor.config.ts`'s URL `scheme`
('https') as an Xcode scheme name and fails — use the script or Xcode's
Cmd+R after `ios:sync`.

The iOS app (Capacitor, iOS 18+) wraps the same SPA. `npm run ios:sync`
already chains `ruby ios/setup-targets.rb` — `cap sync` regenerates
`capacitor.config.json`'s `packageClassList` from node_modules and silently
drops `TimeBlockBridgePlugin`, leaving every bridge method `UNIMPLEMENTED`.
After a bare `cap sync`/`cap update`, re-run `ruby ios/setup-targets.rb`
manually to re-wire the bridge + widget extension into the pbxproj.

**Working in a git worktree:** `.env` is gitignored, so a fresh worktree
build has none — every `VITE_*` (including `VITE_LA_ENDPOINT`) compiles to
`undefined` and things like the `/schedule` publish silently no-op. Copy
`.env` from the main checkout into the worktree before building.

The SPA deploys to GitHub Pages automatically: deploying is as simple as
pushing to `main`, which triggers `.github/workflows/deploy.yml`.

See `README.md` for first-time `.env` / Google Cloud / Firebase setup.
`server/README.md` covers the token-exchange backend deploy.

## How the app is wired together (start here)

`src/App.tsx` is the only place that composes everything. It owns almost no
logic itself — it wires hooks together and passes derived state down to two
main children, `TaskSidebar` and `CalendarView`. If you're trying to
understand a feature end-to-end, start in `App.tsx` and follow the prop
that's relevant to it.

| Hook | File | Owns |
| --- | --- | --- |
| `useGoogleSession` | `src/hooks/useGoogleSession.ts` | Google OAuth session (sign in/out, token refresh, ready/busy/error) |
| `useCalendarEvents` | `src/hooks/useCalendarEvents.ts` | Google Calendar list + events for the visible date range, visible-calendar toggles |
| `usePlan` | `src/hooks/usePlan.ts` | In-memory CRUD for the Plan (groups/tasks) — the local editing buffer |
| `useUserData` | `src/hooks/useUserData.ts` | Everything synced via Firestore: plan (via a callback into `usePlan`), block library, archived plans, settings, saved calendar users, target calendar id, push history, executing group id + execution owner |
| `useRunAlarms` | `src/hooks/useRunAlarms.ts` | Thin React binding for per-block run alarms; `src/lib/runAlarmScheduler.ts` owns the device-local state machine and serialized scheduling lifecycle |
| `useNotice` | `src/hooks/useNotice.ts` | Bottom-of-screen toast state |
| `useSidebarWidth` / `useMobileSplit` | `src/hooks/*` | Persisted desktop sidebar width / mobile split percentage |
| `useCalendarZoom` / `useFitEnabledPlans` / `useTaskStackDrag` | `src/hooks/*` | Calendar-only interaction helpers (pinch/scroll zoom; scroll/zoom-out when a plan becomes enabled; drag-a-whole-stack visuals) |

Domain model + pure logic (no React) lives in `src/lib/`:

| File | Contents |
| --- | --- |
| `src/lib/tasks.ts` | `Task`, `BlockAlarm`, `BlockGroup`, `BlockGroupCheckpoint`, `BlockLibrary` types; stack resolution (`resolveStack`); plan/group/task/checkpoint mutators; execution helpers (`prepareGroupForExecution`, `isGroupExecutableNow`, auto-end); date/formatting helpers |
| `src/lib/blockAlarms.ts` / `src/lib/alarmSounds.ts` / `src/lib/runAlarmScheduler.ts` | Pure alarm resolution/labels/filtering; bundled alarm sound catalog + default/override resolution; serialized owner-device scheduling state machine |
| `src/lib/iosAlarms.ts` / `src/lib/alarmRunStorage.ts` / `src/lib/deviceIdentity.ts` | iOS run-alarm payloads, AlarmKit/local-notification reconciliation, Delay 5 target selection; owner-local run record; installation/device identity |
| `src/lib/userSettings.ts` | Synced `UserSettings` (`users/{uid}.settings`): defaults, time step (1/2/5/15 min), undo seconds, auto-end hours, default alarm sound, Live Activity toggle, hidden calendar ids |
| `src/lib/planArchive.ts` | Archived plans + folders (`PlanArchive`); search, duplicate, move, reorder |
| `src/lib/savedCalendarUsers.ts` | Address book (`SavedCalendarUser`) and per-calendar guests (`CalendarGuest`); normalize/merge/partition/label helpers |
| `src/lib/calendarApi.ts` | Google Calendar API calls (list/create/update/delete), writable-calendar filter, and the push/sync algorithm (`syncTasksToCalendar`, `deleteGroupFromCalendar`) |
| `src/lib/calendarFit.ts` | Enabled-plan time range + scroll/zoom-out fit math for the time grid |
| `src/lib/pushedEvents.ts` | `PushedEvent`/`PushSnapshot` tracking — what's been pushed to Google, for idempotent "Add"/"Update" and drift detection |
| `src/lib/google.ts` | Session facade: web = GIS/`gapi` + OAuth exchange + refresh/scope logic; iOS branches to `googleIos.ts`; degraded-session classification |
| `src/lib/googleIos.ts` / `src/lib/platform.ts` | iOS native Google sign-in backend (capgo social-login plugin); platform detection |
| `src/lib/widgetSnapshot.ts` | v1 snapshot contract for the widget/Live Activity — resolved absolute block times |
| `src/lib/nativeBridge.ts` / `src/hooks/useNativeBridge.ts` | `TimeBlockBridge` Capacitor plugin wrapper; pushes snapshots, drives Live Activity + notifications, drains the native pending-action queue |
| `src/lib/blockNotifications.ts` / `src/lib/iosNotifications.ts` | Desired block alerts (pure) + LocalNotifications reconcile/action wiring |
| `src/lib/billing.ts` | Runs-per-month meter + `pro` entitlement + storefront-gated checkout link (soft prompt only) |
| `src/lib/firebase.ts` / `src/lib/userDataSync.ts` | Firebase init + the Firestore read/write for the per-user sync document |
| `src/lib/errors.ts` / `src/lib/notice.ts` | Error-message normalization; toast/notice types + undo duration helpers |
| `src/lib/changelog.ts` | `CHANGELOG_ENTRIES` (user-facing changelog) + week/day grouping + the What's-new modal's open flag |

UI components live in `src/components/`; the two big ones are
`TaskSidebar.tsx` (the whole "Plan" panel: groups, tasks, checkpoints,
modals, block-library picker, archived plans, block ··· menus) and
`CalendarView.tsx` (FullCalendar wiring, event rendering/labels, the
stack-drag visual). Notable modals/sheets: `SettingsModal.tsx` (synced
prefs), `SettingsMenu.tsx` (app menu + opens settings/library/help),
`BlockLibraryModal.tsx`, `ArchivedPlansModal.tsx`, `ExecutionModal.tsx`,
`HowItWorksModal.tsx`, `ChangelogModal.tsx`. Overflow menus portal via `FixedMenuPortal` +
`useFixedMenu` so they aren't clipped by sidebar/modal overflow.

Tests live next to the code they cover (`*.test.ts`), mostly under
`src/lib/`, and run against pure functions — there's little component
testing.

## Key invariants worth knowing before you touch things

- **Stack resolution is pure and derived, never stored.** A group's task
  start/end times are always recomputed from `tasks` + `anchor` via
  `resolveStack` (`src/lib/tasks.ts`) — never persist a resolved time.
- **The calendar view and the sidebar deliberately see different "preview"
  states during a stack drag.** `App.tsx` derives `calendarGroups` (never
  anchor-shifted — the calendar expresses a live drag purely via DOM
  transforms in `useTaskStackDrag`) and `previewGroups` (anchor-shifted, for
  the sidebar). Don't collapse these back into one without understanding
  why they're split (see `SPEC.md` §8.2/§8.3) — it was a deliberate fix for
  a drag-desync bug.
- **`empty`/"spacer" tasks reserve time and render in-app (muted), but are
  never pushed to Google Calendar.** Don't let them leak into
  `syncTasksToCalendar`'s Google-side writes. **`delay: true`** marks an
  "I got delayed" spacer (also empty); delays are created in **execution
  mode** (Starts-locked), not from the planning overflow menu — don't key
  off the title string. **`disabled: true`** crosses the block out in the
  sidebar and omits it from stack layout, the in-app calendar, and Google
  push (as if it weren't in the group); the flag is part of checkpoints.
- **Execution mode** is a single-group modal + top banner (`executingGroupId`
  + `BlockGroup.intendedEndAt` synced via Firestore). Calendar stack-drag is
  off while executing; planning Starts/Ends remains available after ending
  execution. Per-block `done` toggles (pending ↔ finished) live only in the
  execution sidebar and clear when execution ends. **`prepareGroupForExecution`**
  flips to Starts if needed and pins the anchor to the occurrence `now`
  belongs to — the stored day while `now` is still within the stack's ±1h
  window (e.g. an overnight run past midnight), else today's local day at the
  same clock time — the same selection `isGroupExecutableNow` uses, so Start
  eligibility and auto-end agree. A run auto-ends
  N hours after the last non-disabled block (N from Settings, default 2).
  Opening or reopening a run expands the group; the execution sidebar never
  renders it collapsed. Loading into an already-active run opens the
  execution modal automatically (once per run), and Start plan on a
  different eligible group offers to replace the running one after a
  confirm.
- **Block alarms are synced planning data; run alarms are owner-device
  state.** `Task.alarms` travels with checkpoints/library/archive, but only
  the iOS device that starts a new run schedules them. Web-started runs do
  not fire alarms in v1. `executingGroupId` and `executionOwner` must be
  set/cleared together. Per-run off switches stay local to the owner device
  and must never be written into synced plan data; `alarm.disabled` is the
  separate persistent/synced rule-level off switch and suppresses that alarm
  until re-enabled. Alarm schedule/cancel side effects are serialized by
  `RunAlarmScheduler`; routine sync must preserve alerting/recently due
  alarms while explicit run-end/ownership-loss cleanup cancels them. Native
  Stop/Delay is verified stop+cancel (never a single fire-and-forget
  `AlarmManager.stop`) so a foreground dismissal cannot leave an invisible
  alerting alarm that degrades the next one.
- **Checkpoints are per-group, inline, single-slot.** `BlockGroup.checkpoint`
  holds at most one saved snapshot (tasks + anchor); "drift" is computed by
  comparing title/duration/empty/delay/disabled/note/alarm
  pin-offset-sound-disabled/location/color in order plus anchor kind/clock
  time (task/alarm ids don't count). UI label is **Save as default** until
  one exists, then **Update default**. Toggling Starts/Ends shifts `anchor.at`
  by the stack duration so blocks keep their calendar position; when that
  lands the anchor on a neighboring local day (midnight-crossing stacks),
  the calendar view follows the anchor's new day so the displayed stack —
  and its `stackDayKey` push tracking — stays put.
- **Push tracking (`PushedEvent`/`PushSnapshot`) is what makes "Add" vs.
  "Update" and the synced/out-of-sync icons work** — it's how the app knows
  what it already wrote to Google without re-fetching. Any change to the
  sync algorithm in `calendarApi.ts` needs to keep this bookkeeping correct.
- **Calendar guests** — `BlockGroup.calendarGuests` remembers last guests per
  Google calendar id. Commit modal uses `savedCalendarUsers` + one-off emails;
  updates use `events.update` with `sendUpdates: none`. Removing an Invited
  chip before Update uninvites them; committing with no calendars selected on
  Update deletes this group's events for that day everywhere they were pushed.
- **Settings** — `targetCalendarId` is top-level on the user doc; everything
  else lives in `settings`. Default target calendar is set only in Settings
  (not overwritten on successful push). `hiddenCalendarIds` filters calendars
  app-wide (picker + commit modal). Overlay checkboxes persist as
  `visibleCalendarIds` (synced; empty means none shown). Appearance
  (system/light/dark) is **per-device** — `time-block:theme` localStorage
  via `src/lib/theme.ts`, not in `settings`; it resolves on
  `<html data-theme>` and the dark palette is CSS-variable overrides under
  `:root[data-theme='dark']` — add new surface colors as vars, not literals.
  Time step is 1, 2, 5, or 15 minutes.
  Quick/Major undo seconds (`0` disables undo) feed `undoNoticeOptions`.
- **Plan block rows** — a color dot (`BlockColorDot`) and the disable icon
  stay on the row; each row shows its resolved start time, muted and
  right-aligned just left of the row buttons (omitted on disabled blocks);
  Edit / Add note /
  Add to library / Delete live in a per-block ··· menu (`TaskBlockMenu` in
  `TaskSidebar.tsx`). Optional `Task.note` is pushed as the Google Calendar
  event description (above the Time Block stamp). `Task.color` is an
  optional per-block overlay color (in-app only — never pushed to Google);
  unset blocks inherit the group color everywhere (calendar, sidebar dot,
  Live Activity/widget). The shared preset swatch grid is `ColorSwatchGrid`
  in `src/components/ColorSwatchGrid.tsx`; preset hexes live in
  `src/lib/colors.ts` (`PLAN_COLOR_PRESETS`, `BLOCK_COLOR_PRESETS`).
- **Firestore sync is last-write-wins at the whole-document level** (one doc
  per user at `users/{uid}`, no field-level merge). Local edits debounce
  ~2s before writing. Archived plans live in a separate Firestore fragment
  (`users/{uid}/fragments/planArchive`), lazy-loaded when the archive modal
  opens — not on initial sign-in. Home stays the live stack; Duplicate plan clones
  with new ids (push history does not come along).
- **No comments that narrate the obvious.** Existing code favors short
  comments only where intent/trade-offs aren't obvious from the code itself
  — match that style.

## iOS layout (`ios/`)

- `App/App/TimeBlockBridgePlugin.swift` — Capacitor plugin: App Group
  snapshot write, pending-action FIFO drain, StoreKit storefront, device
  identity + AlarmKit sync/cancel, Live Activity start/update/end.
  Auto-registered via `CAPBridgedPlugin`.
- **Live Activity seam renders come from APNs pushes** (`la` function in
  `server/`): iOS 26/27 delivers app-side `update()` calls (liveactivitiesd
  logs show clean delivery) but never *draws* them on continuously-presented
  surfaces — drawer or lock screen — and ended activities' presentations
  linger as zombies. A priority-10 APNs update push is the one transport
  that forces a re-render (verified on-device). The app publishes
  `{pushToken, env, state}` to `/schedule` (plugin emits `laPushToken` on
  issue + rotation); the function stores `laPush/{activityId}` in Firestore
  and schedules one Cloud Task per future block boundary; `/send` reads the
  doc at fire time (mid-run edits propagate) and pushes. State changes push
  immediately from `/schedule` — always `event: update`, never `end`
  (seams=0 can be transient; ended activities can't be revived). The last
  seam sends `event: end` + `dismissal-date` (+10min); a publish with no
  seams schedules a deferred end-check task (+75s) that re-reads the doc
  and only ends a plan that's still boundary-free. Update pushes carry
  `stale-date` (next seam + 90s) so a card whose updates stop arriving
  marks itself "Out of date" (`context.isStale` → header indicator).
  Docs self-delete after terminal pushes; dead tokens (410/
  BadDeviceToken) delete the doc; stale-seam tasks no-op; a Firestore TTL
  on `laPush.expiresAt` (= last seam) sweeps orphaned docs whose tasks
  never got created. Activity push tokens rotate for the activity's life
  and `pushTokenUpdates` is unreliable off-foreground — the app
  republishes on every activation so a rotated token re-reaches the
  backend.
  **Activities die ~8h after creation** (update token included), so the
  backend rotates: the app also publishes its device-level push-to-start
  token (`laStart/{installationId}`, refreshed via `pushToStartTokenUpdates`),
  and `/send` push-starts a successor (`event: start` + `input-push-token: 1`
  + mandatory `alert`) at the last block seam before `bornAt + 7h45m`,
  then end-pushes the old card — a seam-free run gets a standalone rotate
  task at the deadline. The plugin attaches token observers to activities
  it didn't create (push-started successors) and re-emits on
  `syncLiveActivityTokens`, because the woken app's webview can come up
  after the token event fired.
- **Update mode is the default while the backend is configured** (signed-in
  + `VITE_LA_ENDPOINT`): one activity per run keeps a stable push token.
  Otherwise the fallback is replace-on-visible-change (`useNativeBridge`
  signs each push with the group payload + resolved current/next block ids —
  a seam changes the render without changing the payload; `startLiveActivity`
  requests fresh *then* retires the old). `localStorage.tbSeamPush='0'`
  forces the legacy path for debugging.
- **Still-true platform quirks:** `Activity.request` throws
  "Target is not foreground" while `.background`; the plugin requests
  whenever the app isn't backgrounded, but holds the priming update until
  `.active` and drops updates addressed to un-primed activities — a first
  update while `.inactive` can brick an activity's update channel at birth.
  The widget extension's `Activity.activities` sees only extension-owned
  activities (never app-created ones) — extension→LA sync was removed.
- `App/Shared/` — `WidgetSnapshotStore.swift` (App Group files + Codable
  mirror of the v1 snapshot plus bounded persistent diagnostics),
  `TimeBlockActivityAttributes.swift`, and the shared alarm store/intents;
  compiled into **both** the app and widget targets — keep them
  dependency-free. Bundled `.caf` alarm sounds live in `App/App/Sounds/` and
  must be wired as app-target resources. Alarm diagnostics are viewable in
  Settings → App and can be pulled from a connected phone with
  `scripts/pull-ios-diagnostics.sh`.
- `App/TimeBlockWidget/` — WidgetKit extension: widget + Live Activity,
  AppIntents. The home-screen widget and the Live Activity's lock-screen
  card share one render model (`PlanSurface` in
  `TimeBlockLiveActivity.swift`): agenda rows + progress ring + plan bar;
  `systemSmall` uses the card's `compact` variant, accessory rectangular
  shows a small ring beside current/next rows, and root-level
  `upcomingAlarms` in the snapshot feeds the widget's alarm ticks.
- `setup-targets.rb` — re-adds all of the above to `App.xcodeproj` and
  re-adds `TimeBlockBridgePlugin` to `capacitor.config.json`'s
  `packageClassList` (Capacitor only auto-registers classes listed there;
  `cap sync`/`cap update` regenerate the list from node_modules plugins and
  drop it — calls then fail with `UNIMPLEMENTED`)
  (idempotent). The App Group `group.<bundleId>.snapshot` must exist in the
  developer portal; both `.entitlements` files reference it.

## Debugging Live Activity seam pushes (`la` logs)

The `la` function logs to Cloud Logging in project `time-blocker-502417`
(Cloud Run service `la`, us-west1). To investigate "the Live Activity
didn't update" for a user, filter on their uid prefix — only `schedule`
lines log `uid=`; `seam push`/`endcheck`/`end push` lines log just the
activityId, so correlate by matching activityIds between the two, or read
the `laPush/{activityId}` Firestore doc (it stores `uid`).

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="la" AND textPayload:"<uid-prefix or activityId>"' \
  --project time-blocker-502417 --freshness=24h \
  --format='value(timestamp,textPayload)'
```

Known uid prefixes (Firebase `users` doc ids):

| Who | uid starts with |
| --- | --- |
| Phoebe | `U3gTVL0C` |
| Emily | `T3ysIyCI` |
| Mas | `gGXihRyJ` |

For anyone else, map uid→email directly (the `users/{uid}` Firestore doc
doesn't store email):

```bash
curl -s -X POST \
  "https://identitytoolkit.googleapis.com/v1/projects/time-blocker-502417/accounts:lookup" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "x-goog-user-project: time-blocker-502417" \
  -H 'Content-Type: application/json' \
  -d '{"localId":["<uid>"]}'
```

Prefer this targeted lookup over sweeping commands like
`firebase auth:export`, which dump every user's account data to disk —
don't export hundreds of users' data just to identify one.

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

## Supporter prompt scaffolding (disabled)

The supporter/payment prompt is **intentionally disabled for now** — no
banner is shown. The scaffolding underneath is deliberately kept in place:

- `users/{uid}.usage` still counts execution runs per calendar month;
  `recordRun()` is called when execution starts.
- `users/{uid}.billing.pro` is the account-wide entitlement placeholder a
  future checkout webhook would write.
- `billingCheckoutUrl()` (`src/lib/billing.ts`) reads
  `VITE_BILLING_CHECKOUT_URL`; on web it returns the configured URL, and on
  iOS it returns it only for a US App Store storefront
  (`getStorefrontCountry()`).
- **Stripe Payment Link is the current recommended external checkout
  destination**: low-code, supports pay-what-you-want, and costs only normal
  payment processing rather than Apple's commission.
- Apple's rules are storefront-specific and evolving — re-check the current
  App Review Guidelines before re-enabling the prompt, especially for non-US
  storefronts (external-purchase link-out rules differ by region).

Planned future banner design (chosen, not yet implemented) — copy:

> You used Time Block for {runs} runs this month! This app is free, but a
> bit of support helps offset the costs of running the servers, fixing bugs,
> and keeping it in the app store.

with right-aligned controls: **Snooze for a day**, **Snooze for three
months**, **Hide forever**. Snooze/hide state should sync across devices
(the user doc) when implemented.

## Branch-stack view (`gt ls`)

This repo uses stacked feature branches, managed with git machete. `gt`
is a `~/.zshrc` wrapper for `git machete`; `gt ls` runs
`git machete status` and prints the stack tree rooted at `main`, marking
the checked-out branch with `*`:

```
main *
|
o-feat/block-colors
  |
  o-feat/compact-time-format
    |
    o-feat/lab-block-entry-prototypes
```

The layout lives in `.git/machete` (local, uncommitted) and was seeded by
`git machete discover --roots=main`. If branches are added or the stack
changes, re-run `git machete discover` or `git machete edit`; don't fetch
or mutate anything just to draw the picture. Also note stray state worth
attention: unpushed commits, stashes, untracked files, uncommitted work in
the tree (`git status`/`git stash list` are enough).

## Changelog

User-visible changes get a line in `CHANGELOG_ENTRIES`
(`src/lib/changelog.ts`), shown in the **What's new** modal (app menu, or
the "App updated" toast's action button). Conventions:

- `kind: 'feature'` is a user-facing change — a short bold `title` plus
  a line or two of `text`. Written for someone who never reads commit
  logs: name what they tap ("the block editor", "Settings › Running
  Plans"), not the mechanism. Concise but clear.
- Lead with the concrete user benefit: say what someone can do, see, or
  expect before explaining how it works. Use plain language and terms
  visible in the app; translate internal shorthand (such as "cold start,"
  "topmost," or device ownership) instead of exposing implementation
  details.
- Keep the tone direct and reassuring. Avoid metaphors or slang that make
  the outcome less clear, and keep each entry focused on its main benefit.
  Prefer one or two concise sentences; leave out mechanics that don't help
  someone understand or use the change.
- `kind: 'fix'` entries are a single untitled line, rendered much
  smaller under a **Fixed** heading within the same section.
- Fold repeat tweaks to the same feature or fix into a single entry —
  don't list every iteration of the same work. Several small usability
  improvements landing together can become one `feature` entry ("…polish").
- Grouping is automatic: entries cluster into "Week of …" sections, and a
  week with ≥8 entries splits into per-day sections — just set `date`
  (`YYYY-MM-DD`, newest first).
- Add an entry whenever you finish user-visible work ("if it makes
  sense"); skip internal-only changes (refactors, test/deploy plumbing).

## Before you finish a change

1. Run `npm run build` (typecheck) and `npm run test`; run `npm run lint`
   for anything touching React/JSX.
2. If you changed a data shape, interaction, or added/removed a feature,
   update `SPEC.md`'s corresponding section(s).
3. If the change is user-visible, add a `CHANGELOG_ENTRIES` line (see
   Changelog above).
4. Check `git status`/`git diff` for uncommitted work already in the tree
   before assuming the working directory matches the last commit — this
   repo sometimes has in-progress changes from other sessions.
