# ios/ — iOS app (Capacitor)

These instructions apply when working inside `ios/`. The app is a
Capacitor (iOS 18+) wrapper around the same SPA in `../src`; see the root
`AGENTS.md` for the app model, commands, and invariants.

**Installing on a device:** Xcode only packages the web bundle from the
last `ios:sync` — it never rebuilds it, so an Xcode-only build ships stale
code. `npm run ios:push -- [device]` does the whole flow headlessly,
including relaunching the app; when no device is given it uses the only
paired physical iOS device it finds. Do NOT use `npx cap run ios`: it
misreads `capacitor.config.ts`'s URL `scheme` ('https') as an Xcode scheme
name and fails — use the script or Xcode's Cmd+R after `ios:sync`.

**Uploading to TestFlight:** use `npm run deploy:testflight` from the repo
root. The script syncs the web bundle, gives the build a unique timestamped
`CURRENT_PROJECT_VERSION`, archives Release into the ignored
`ios/App/build/testflight-<build>/` directory, exports with automatic
signing, uploads to App Store Connect, and prints the delivery UUID/state it
can recover. It uses an App Store Connect API key when `ASC_KEY_ID`,
`ASC_ISSUER_ID`, and either `ASC_KEY_PATH` or `ASC_PRIVATE_KEY` are present;
otherwise it uses the Apple account signed in to Xcode. A successful upload
only starts Apple processing — it does not wait for processing or assign the
build to a beta group.

**Capturing App Store screenshots:** use `npm run ios:screenshots` from the
repo root. It builds the web bundle with `VITE_SCREENSHOT_DEMO=true`, boots
or creates a large iPhone and 13-inch iPad simulator, installs one Debug
simulator build on both, relaunches once for each capture state
(`home`, `edit`, `run`, `library`, `settings`), normalizes the simulator
appearance/status bar, writes `ios/App/build/screenshots/`, and fails if an
image is not the expected App Store size (1320×2868 iPhone, 2064×2752 iPad).
The demo bundle is tooling only: it signs in a local fake session, seeds
fictional plans/calendars/library data, disables sync and native writes, and
reads `TIMEBLOCK_SCREENSHOT_STEP` plus `TIMEBLOCK_SCREENSHOT_BASE_TIME` from
the launch environment through `getScreenshotState`. Edit the visible fixture
content in `src/lib/screenshotDemoContent.ts`. The demo clock is frozen at
8:20 local time on the capture date. The date is not pinned because
`simctl` cannot override the iPad weekday consistently; pinning the clock and
anchoring the app to the same capture date keeps the visible date coherent.
Normal
TestFlight and production builds do not enable it. After a first successful
build, `--skip-build` is useful while iterating only on capture mechanics;
rebuild whenever web or native source changes.

`npm run ios:sync` already chains `ruby ios/setup-targets.rb` — `cap sync`
regenerates `capacitor.config.json`'s `packageClassList` from node_modules
and silently drops `TimeBlockBridgePlugin`, leaving every bridge method
`UNIMPLEMENTED`. After a bare `cap sync`/`cap update`, re-run
`ruby ios/setup-targets.rb` manually to re-wire the bridge + widget
extension + test target into the pbxproj.

## Tests

Run the iOS XCTest suite from the repo root with `npm run test:ios`. The
script re-runs `setup-targets.rb`, picks an available iPhone simulator, and
runs the shared `App` scheme headlessly. Set `TIMEBLOCK_IOS_DESTINATION` to
a full xcodebuild destination string to use a specific simulator.

Tests live in `App/AppTests/` and target iOS-specific contracts that are
stable across visual redesigns: snapshot Codable compatibility and App
Group persistence, occurrence rollover/current-next block selection,
AlarmKit reconciliation state/signatures, desired-set sync planning, and
alarm-diagnostics diff/format journaling,
Live Activity lineage, pending-end outbox mutation/give-up rules, finite
background-task assertion lifecycle, widget render decisions (compact
countdown, timeline materialization, Delay-5 field selection), and custom
alarm-sound synchronization/pruning. Keep them
focused on those seams — don't add SwiftUI snapshot/layout tests or tests
that merely assert OS framework delivery behavior. Logic that needs tests
should usually be extracted into dependency-free types under `App/Shared/`
or small app-target files (for example `LiveActivityEndOutbox.swift`,
`LiveActivityLineage.swift`, `LibrarySoundSync.swift`, `AlarmSyncPlan.swift`,
and `Shared/WidgetRenderPlan.swift`).

When adding a test file or moving testable Swift code, add it to the
relevant list in `setup-targets.rb`; the script is the source of truth for
the manually wired targets because Capacitor operations can regenerate or
drop pieces of the Xcode project. It also rewrites the shared `App` scheme
so `xcodebuild test` discovers `AppTests`.

## Layout

- `App/App/TimeBlockBridgePlugin.swift` — Capacitor plugin: App Group
  snapshot write, pending-action FIFO drain, StoreKit storefront, device
  identity + AlarmKit sync/cancel, Live Activity start/update/end, and the
  finite-background-work state bridges. Auto-registered via
  `CAPBridgedPlugin`. `App/App/BackgroundWorkController.swift` owns the
  finite `UIApplication` task assertion lifecycle: JavaScript mirrors whether
  automatic calendar writes or Live Activity registration/publishes are
  pending/running, the scene starts an assertion when resigning active or
  backgrounding with that work active, and foregrounding, completion, or
  expiration ends it.
- **Live Activity seam renders come from APNs pushes** (`la` function in
  `server/`): iOS 26/27 delivers app-side `update()` calls (liveactivitiesd
  logs show clean delivery) but never *draws* them on continuously-presented
  surfaces — drawer or lock screen — and ended activities' presentations
  linger as zombies. A priority-10 APNs update push is the one transport
  that forces a re-render (verified on-device). The app publishes the
  activity `token`, `env`, and `state` to `/schedule` (the web request also
  includes `idToken` and `activityId`; native publishing uses
  `installationId` plus `pushToStartToken` as its credential). The plugin
  emits `laPushToken` on issue + rotation; the function stores
  `laPush/{activityId}` in Firestore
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
  and a standalone rotate task push-starts a successor (`event: start` +
  `input-push-token: 1` + mandatory `alert`) at `bornAt + 7h45m`, then
  end-pushes the old card. Rotation is always time-driven — never carried
  by a seam push (the seam trigger once rotated giant-block plans minutes
  after birth). The plugin attaches token observers to activities
  it didn't create (push-started successors) and re-emits on
  `syncLiveActivityTokens`, because the woken app's webview can come up
  after the token event fired.
  **The zombie reaper** ends activities that don't belong to the current
  run lineage instead of merely skipping their registration: mismatched
  `executionRunId` vs the snapshot's root-level run id is decisive;
  unjudgable cases survive. Reaping queues a server-side end (run-scoped
  when the activity carries a run id) and a ~2-minute first-seen grace
  protects the run-start snapshot race. The native end outbox budgets
  durable non-acceptances (6 strikes, then drop) — without that, ends for
  already-gone docs retried forever at every wake.
- **Update mode is the default while the backend is configured** (signed-in
  + a resolved LA endpoint — production builds fall back to the public
  production backend, while `VITE_LA_ENDPOINT` overrides it): one activity
  per run keeps a stable push token.
  Otherwise the fallback is replace-on-visible-change (`useNativeBridge`
  signs each push with the group payload + resolved current/next block ids —
  a seam changes the render without changing the payload; `startLiveActivity`
  requests fresh *then* retires the old). `localStorage.tbSeamPush='0'`
  forces the legacy path for debugging.
- **Execution is the authority for Live Activities.** After synced execution
  state loads, the JS bridge retires persisted activities when no run exists;
  native token observers only register an activity for seam pushes when the
  shared widget snapshot still marks its matching group as executing. Ending
  a run also cancels a foreground-gated pending native start, so it cannot
  appear after the user has ended the run. Execution runs carry an immutable
  `executionRunId` through JS serialization, Swift `ContentState`, `/schedule`
  publishes, and rotation successors. Ending a run records a persistent
  run-scoped end in both the JS and native pending-end outboxes before the
  network attempt; the backend terminal `laEndedRuns` marker is the durable
  acknowledgement, while exact predecessor retirements inside a continuing
  run must use `activityOnly: true` so they do not end the run lineage.
  Both outboxes are account-scoped: entries are stamped with the uid of the
  signed-in account that queued them and only drain for that account, so
  switching accounts on a shared device can't replay one user's ends
  against another's. The native queue authenticates with the device
  credential — which resolves to whatever account currently owns the
  installation — so foreign-stamped entries must stay dormant there;
  unstamped legacy native entries predate scoping and still drain (they
  were only ever written by the device owner). The JS queue authenticates
  with the current user's token, making cross-account replays server-side
  no-ops, so it simply drops unstampable legacy entries.
- **Still-true platform quirks:** `Activity.request` throws
  "Target is not foreground" while `.background`; the plugin requests
  whenever the app isn't backgrounded, but holds the priming update until
  `.active` and drops updates addressed to un-primed activities — a first
  update while `.inactive` can brick an activity's update channel at birth.
  The widget extension's `Activity.activities` sees only extension-owned
  activities (never app-created ones) — extension→LA sync was removed.
- `App/Shared/` — `WidgetSnapshotStore.swift` (App Group files + Codable
  mirror of the v1 snapshot plus bounded persistent diagnostics — repeated
lines flush compact count summaries, native/webview fallback logs are merged,
and rare Live Activity lifecycle evidence has a small reserve inside the LA
area budget),
  `TimeBlockActivityAttributes.swift`, `PlanTimeline.swift` (dependency-free
  occurrence rollover/current-next/done-block resolution), and the shared
  alarm store/intents;
  compiled into **both** the app and widget targets — keep them
  dependency-free. Bundled `.caf` alarm sounds live in `App/App/Sounds/` and
  must be wired as app-target resources. Alarm diagnostics are viewable in
  Settings → App and can be pulled from a connected phone with
  `scripts/pull-ios-diagnostics.sh`.
- `App/TimeBlockWidget/` — WidgetKit extension: widget + Live Activity,
  AppIntents. The home-screen widget and the Live Activity's lock-screen
  card share one render model (`PlanSurface` in
  `TimeBlockLiveActivity.swift`): agenda rows + progress ring + plan bar.
  `systemSmall` uses the card's `compact` variant; `systemMedium` uses the
  full card; `systemLarge`/`systemExtraLarge` switch to a roomier
  current-block focus plus a longer agenda (two columns on extra-large).
  Accessory rectangular shows a small ring beside current/next rows, and
  root-level `upcomingAlarms` in the snapshot feeds the widget's alarm ticks.
- `setup-targets.rb` — re-adds all of the above plus the `AppTests` target
  and shared `App` test scheme to `App.xcodeproj`, and re-adds
  `TimeBlockBridgePlugin` to `capacitor.config.json`'s
  `packageClassList` (Capacitor only auto-registers classes listed there;
  `cap sync`/`cap update` regenerate the list from node_modules plugins and
  drop it — calls then fail with `UNIMPLEMENTED`)
  (idempotent). The App Group `group.<bundleId>.snapshot` must exist in the
  developer portal; both `.entitlements` files reference it.

For "the Live Activity didn't update" investigations (Cloud Logging
queries, uid↔activityId correlation, `laPush` docs), use the **`la-debug`
skill** (`.devin/skills/la-debug/SKILL.md`).
