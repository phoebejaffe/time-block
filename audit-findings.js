globalThis.AUDIT_GENERATED = '2026-12-17 — all 10 audit areas complete';
globalThis.AUDIT_BASE_REF = 'main @ ad50f8a';
globalThis.AUDIT_PENDING_AREAS = [];
globalThis.AUDIT_FINDINGS = [
  {
    "id": 1,
    "title": "App.tsx is a god component containing execution, alarm, edit-session, and commit logic",
    "priority": "high",
    "category": "complexity",
    "locations": [
      "src/App.tsx:121",
      "src/App.tsx:772",
      "src/App.tsx:354",
      "src/App.tsx:1172"
    ],
    "what": "Beyond composing hooks, App owns run start/end orchestration (~250 lines), a foreground-alarm state machine, auto-end device gating, and ~200 lines of Google Calendar commit/delete flows, plus ~10 copies of the same undo-toast boilerplate.",
    "risk": "Every execution/alarm/sync change requires editing a 1800-line render function; intertwined state makes regressions easy and review hard.",
    "fix": "Extract useExecutionLifecycle, useForegroundAlarms, and a commit-controller hook; add a withUndo(mutate, undo, message) helper to collapse the repeated toast pattern."
  },
  {
    "id": 2,
    "title": "TaskSidebar.tsx: 3238-line file, 1900-line BlockGroupPanel, ~63-prop signature",
    "priority": "high",
    "category": "complexity",
    "locations": [
      "src/components/TaskSidebar.tsx:277",
      "src/components/TaskSidebar.tsx:1080",
      "src/components/TaskSidebar.tsx:341"
    ],
    "what": "BlockGroupPanel (lines 1080-2987) hosts the block-library picker, plan menus, time scrubbing, inline editing, and all drag logic; TaskSidebar destructures ~63 props that are mostly drilled through from App.",
    "risk": "The prop bus couples App to every leaf feature; the monolithic panel makes any sidebar change a high-blast-radius edit.",
    "fix": "Move BlockGroupPanel to its own file, extract library-picker and drag logic into hooks, and introduce a sidebar context for the drilled callbacks."
  },
  {
    "id": 3,
    "title": "Duplicated attachReorderDragListeners wiring in beginTaskTouchDrag/beginInsertDrag",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/components/TaskSidebar.tsx:1947",
      "src/components/TaskSidebar.tsx:2029"
    ],
    "what": "Two ~80-line functions wire the same drag listener callbacks with near-identical onMove/onEnd/onAutoScroll logic and mirrored ref/state pairs (dropLineIndex + dropLineIndexRef, insertDragX/YRef).",
    "risk": "Drag fixes must be applied twice; the ref/state mirroring invites stale-state bugs when only one copy is updated.",
    "fix": "Extract a single useInsertionDrag hook parameterized by what happens on drop (reorder vs. open-library vs. custom-add)."
  },
  {
    "id": 4,
    "title": "useUserData.ts merges doc push-diffing, execution outbox/mirror reconciliation, and archive sync in one 1560-line hook",
    "priority": "high",
    "category": "complexity",
    "locations": [
      "src/hooks/useUserData.ts:189",
      "src/hooks/useUserData.ts:341",
      "src/hooks/useUserData.ts:277"
    ],
    "what": "~25 useState and ~25 refs implement three distinct subsystems: field-diffed Firestore writes, the execution outbox + legacy-mirror import state machine, and a parallel plan-archive write chain; the stateRef field list is duplicated verbatim at 277-308.",
    "risk": "Sync ordering bugs (the hardest kind to debug) are buried in a hook where unrelated fields share refs and effects; the mixed-version reconciliation is nearly unreviewable in place.",
    "fix": "Split into useExecutionSync and usePlanArchiveSync hooks plus a small shared push-doc core; generate the stateRef object once."
  },
  {
    "id": 5,
    "title": "tasks.ts is a 2040-line grab-bag of five unrelated domains",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/lib/tasks.ts:133",
      "src/lib/tasks.ts:666",
      "src/lib/tasks.ts:1023",
      "src/lib/tasks.ts:1381"
    ],
    "what": "~100 exports spanning hex color math, Firestore normalization/migration, floating/pinned occurrence math, execution helpers, and date formatting all in one file.",
    "risk": "Import graph pulls everything everywhere; finding anything requires scanning 2000 lines; merge conflicts concentrate in one file.",
    "fix": "Split into lib/colors.ts, lib/planNormalize.ts, lib/occurrence.ts, lib/execution.ts, and lib/dateFormat.ts re-exported as needed."
  },
  {
    "id": 6,
    "title": "Hex color utilities duplicated across three files",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/lib/tasks.ts:133",
      "src/lib/calendarApi.ts:46",
      "src/components/CalendarView.tsx:234"
    ],
    "what": "darkenHex is verbatim-duplicated in tasks.ts and calendarApi.ts; hexToRgb and contrastingTextColor are re-implemented in CalendarView.tsx despite existing in tasks.ts.",
    "risk": "Behavior can silently diverge (CalendarView's hexToRgb accepts 3-digit hex, tasks.ts's does not), and contrast fixes must be applied twice.",
    "fix": "Extract a single lib/hexColor.ts and import it from all three sites."
  },
  {
    "id": 7,
    "title": "PrototypeLab and lab/ prototypes statically bundled into production build",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/main.tsx:6",
      "src/main.tsx:30",
      "src/components/lab/PrototypeLab.tsx:4"
    ],
    "what": "main.tsx statically imports PrototypeLab (and E2eHarness), pulling 12 lab files including four redesign Shell prototypes and a second copy of BlockGroupPanel into the shipped bundle for a ?lab dev tool.",
    "risk": "Dead prototype code inflates the production bundle and must be kept compiling as TaskSidebar internals change (PrototypeLab imports BlockGroupPanel directly).",
    "fix": "React.lazy() the lab and e2eHarness branches, or move them to a separate Vite entry excluded from the deploy.",
    "status": "fixed",
    "fixedIn": "2fe43b6"
  },
  {
    "id": 8,
    "title": "Task-edit snapshot two-phase ref machine is cryptic and effect-order-dependent",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/App.tsx:522",
      "src/App.tsx:539",
      "src/App.tsx:612"
    ],
    "what": "The inline-edit lifecycle is tracked via taskEditSnapshotRef + editingIdPrevRef in an effect that transitions pending→resolved across commits, with an eslint-disable for exhaustive-deps and subtle blank-placeholder filtering.",
    "risk": "Depends on React effect ordering relative to plan commits; a mistimed close could discard a valid block or fail to discard a blank one.",
    "fix": "Extract a useTaskEditSession hook that owns open/close semantics explicitly rather than inferring transitions from prop changes."
  },
  {
    "id": 9,
    "title": "useNativeBridge carries ~28 refs of Live Activity bookkeeping inside a 787-line hook",
    "priority": "medium",
    "category": "complexity",
    "locations": [
      "src/hooks/useNativeBridge.ts:56",
      "src/hooks/useNativeBridge.ts:84"
    ],
    "what": "Live Activity push state (dead activity IDs, seen tokens, dirty flags, end-outbox retry timers, debounce/immediate flags) lives as ~28 interdependent refs inside one hook alongside widget snapshot pushes and pending-action draining.",
    "risk": "Ref interdependencies make the LA publish/retry ordering hard to reason about; the same pattern already caused the scheduler to be extracted elsewhere.",
    "fix": "Move the LA bookkeeping into a non-React class (like RunAlarmScheduler) with the hook reduced to publishing inputs, matching the codebase's own established pattern."
  },
  {
    "id": 10,
    "title": "syncTasksToCalendar is ~300 lines of nested closures with a test-only tickOverride seam",
    "priority": "low",
    "category": "complexity",
    "locations": [
      "src/lib/calendarApi.ts:599",
      "src/lib/calendarApi.ts:632",
      "src/lib/calendarApi.ts:706"
    ],
    "what": "Planning (PlannedOp union), pooled execution (OpOutcome 4-variant union), retry, and pushed-event bookkeeping are nested closures in one function; a 9-parameter signature includes tickOverride purely for tests.",
    "risk": "The bookkeeping that makes Add-vs-Update correct is interleaved with I/O; changes to op planning require tracing nested outcome types.",
    "fix": "Split into a pure planOps(tasks, anchor, pushedEvents) and an executeOps(calendarId, ops) so planning is directly testable without the tick seam."
  },
  {
    "id": 11,
    "title": "Platform branching (isIOS) scattered through 31 sites including leaf helpers",
    "priority": "low",
    "category": "complexity",
    "locations": [
      "src/lib/google.ts:290",
      "src/lib/google.ts:610",
      "src/lib/google.ts:852"
    ],
    "what": "isIOS() checks appear inside low-level helpers like setGapiToken (silent iOS no-op) as well as in every public facade function, making platform behavior implicit at leaf level.",
    "risk": "A call site can't tell from the API whether a function is a no-op on its platform; new platform features must remember to branch in each leaf.",
    "fix": "Push branching up to the google.ts/googleIos.ts boundary so leaf helpers are platform-pure (e.g., setGapiToken only ever called on web paths)."
  },
  {
    "title": "@capacitor/ios 8.6.0 vulnerable to critical GHSA-7h4g-wwcm-g79w",
    "priority": "critical",
    "category": "dependencies",
    "locations": [
      "package.json:22-23",
      "package.json:37",
      "package-lock.json:152"
    ],
    "what": "Capacitor 8.4.0–8.6.x native bridge accepts plugin calls from any iframe including cross-origin/sandboxed frames and builds iOS bridge replies by interpolating request values into JavaScript. Patched in 8.7.0/8.7.1 (Dec 11, 2026).",
    "risk": "Untrusted embedded content in the iOS WebView can invoke native plugins, reach app cookies, and execute script at the app origin — a critical issue in a shipped Capacitor app.",
    "fix": "Upgrade all @capacitor/* packages to 8.7.1 (or migrate to 9.2.0+) and re-run npm run ios:sync.",
    "id": 12,
    "status": "fixed",
    "fixedIn": "6b3b482"
  },
  {
    "title": "happy-dom 20.11.0 has open high-severity RCE/SSRF advisories",
    "priority": "high",
    "category": "dependencies",
    "locations": [
      "package.json:47",
      "package-lock.json:3192"
    ],
    "what": "Resolved happy-dom 20.11.0 is affected by CVE-2026-118660 (SSRF via iframe/stylesheet loading, fixed 21.0.0) and the incomplete host-code-execution fix CVE-2026-115895 (fixed 21.0.4); the 20.x line still carries open advisories.",
    "risk": "Host code execution / SSRF during test runs if attacker-controlled HTML or module source reaches the happy-dom VM; blast radius limited to dev/CI but the test runner executes against real project code.",
    "fix": "Upgrade happy-dom to ^21.0.4 after verifying vitest@4 environment compatibility.",
    "id": 13,
    "status": "fixed",
    "fixedIn": "3100f6b"
  },
  {
    "title": "firebase JS SDK one major behind (12.16.0 vs 13.5.1)",
    "priority": "medium",
    "category": "dependencies",
    "locations": [
      "package.json:31",
      "package-lock.json:3092"
    ],
    "what": "firebase@^12.16.0 resolves to 12.16.0 while the current major is 13.5.1 (Dec 14, 2026); the ^ range will never cross the major boundary and 12.x receives only selective backports.",
    "risk": "Auth/Firestore are the app's mandatory sign-in and sync path; staying a major behind accumulates unpatched fixes (e.g., auth token-refresh regressions fixed in 13.5.x).",
    "fix": "Plan a firebase@^13 upgrade with a regression pass over sign-in, token refresh, and Firestore sync.",
    "id": 14
  },
  {
    "title": "@capgo/capacitor-social-login pinned 8.7.6, behind 8.x line; v8 now on-demand maintenance",
    "priority": "medium",
    "category": "dependencies",
    "locations": [
      "package.json:26",
      "package-lock.json:188"
    ],
    "what": "Pinned exactly at 8.7.6 (Nov 2) while 8.7.13 (Nov 19) is the latest 8.x release containing iOS OAuth-callback fixes; the vendor's compatibility table marks v8 as 'on demand' maintenance now that v9 (Capacitor 9) is current.",
    "risk": "Single-maintainer, AI-heavy vendor on the Google sign-in critical path for iOS; delayed patching means missing fixes that already shipped.",
    "fix": "Bump to 8.7.13 now; track 9.x alongside the Capacitor 9 migration.",
    "id": 15
  },
  {
    "title": "FullCalendar v6 while v7.x is current major",
    "priority": "medium",
    "category": "dependencies",
    "locations": [
      "package.json:27-30"
    ],
    "what": "RESOLVED on branch fullcalendar-v7: migrated to consolidated @fullcalendar/react@7.1.5 (+ temporal-polyfill). Classic theme imported; custom styling re-applied via v7 render hooks (slotHeaderClass/slotLaneDidMount/eventInnerClass/eventDidMount + app-owned tb-*/cal-* marker classes) so nothing depends on hashed fc-* internals. slotMinHeight replaces the CSS zoom hack; --fc-classic-* palette vars replace --fc-*.",
    "risk": "Maintenance lag on the component that renders the entire calendar UI; subtle React 19.2 integration bugs possible.",
    "fix": "Schedule migration to the consolidated fullcalendar@^7 package (plugins move to subpath imports).",
    "id": 16
  },
  {
    "title": "@types/gapi* DefinitelyTyped packages stale (last publish Nov 2023)",
    "priority": "low",
    "category": "dependencies",
    "locations": [
      "package.json:39-42"
    ],
    "what": "@types/gapi@0.0.47 was last published Nov 2023; gapi.client itself is deprecated by Google in favor of GIS/fetch, so these type stubs will not track API changes.",
    "risk": "Type-only staleness that can mask drift in the gapi.client.calendar usage in src/lib/google.ts; no runtime exposure.",
    "fix": "Acceptable as-is; consider vendoring minimal gapi type declarations or migrating calls to fetch-based Calendar API over time.",
    "id": 17
  },
  {
    "title": "Live Activity content-state mirrored in TS, Swift, and server with a field-name whitelist",
    "priority": "high",
    "category": "duplication",
    "locations": [
      "src/lib/nativeBridge.ts:165",
      "ios/App/Shared/TimeBlockActivityAttributes.swift:11",
      "server/la.js:229"
    ],
    "what": "LiveActivityState/serializeActivity shape is re-declared as Swift ContentState and re-declared a third time inside server/la.js toWireState, which converts dates to APNs ref-epoch seconds by naming each Date field (startedAt, blocks[].startAt/endAt, upcomingAlarms[].fireAt).",
    "risk": "Adding a Date field to LiveActivityState compiles cleanly but ships unconverted to APNs; iOS decodes it as a wrong/garbage date on the lock-screen card.",
    "fix": "Extract a single field list or make toWireState recursively convert any '*At'-suffixed ISO string; document the triplication in all three files.",
    "id": 18
  },
  {
    "title": "WidgetSnapshot v1 contract hand-mirrored TS ↔ Swift",
    "priority": "high",
    "category": "duplication",
    "locations": [
      "src/lib/widgetSnapshot.ts:65",
      "ios/App/Shared/WidgetSnapshotStore.swift:235"
    ],
    "what": "WidgetSnapshot/Group/Block/Occurrence/OccurrenceSeries/WidgetSnapshotAlarm declared identically in TypeScript and Swift Codable.",
    "risk": "Currently field-identical, but a future edit to one side silently breaks widget/LA decoding (version==1 gate treats mismatches as absent, not errors). taskId is already asymmetric (required TS, optional Swift) as an intentional tolerance.",
    "fix": "Keep the mirror comment; add a cross-check test fixture JSON committed in repo decoded by both sides, or bump `version` on any field change.",
    "id": 19
  },
  {
    "title": "Alarm pin→fireAt resolution duplicated within blockAlarms.ts",
    "priority": "high",
    "category": "duplication",
    "locations": [
      "src/lib/blockAlarms.ts:102",
      "src/lib/blockAlarms.ts:190"
    ],
    "what": "resolveBlockAlarms and alarmFireBuckets each re-implement: resolveStack, skip disabled/delay/done tasks, pin→start/end/midpoint, fireAt = pinAt + offset*MINUTE_MS.",
    "risk": "Collision warnings (collidingAlarms) are derived from the second copy while actual arming uses the first; one-sided changes make 'will NOT ring' warnings lie.",
    "fix": "Extract a shared `iterateAlarmInstants(group)` generator both functions consume.",
    "id": 20,
    "status": "fixed",
    "fixedIn": "cf29319"
  },
  {
    "title": "Task field normalization repeated in four places + two field-list comparators",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/lib/tasks.ts:666",
      "src/lib/tasks.ts:720",
      "src/lib/tasks.ts:1845",
      "src/lib/planArchive.ts:158",
      "src/lib/tasks.ts:478",
      "src/lib/tasks.ts:583"
    ],
    "what": "The same per-field pattern (title/durationMinutes/empty/delay/disabled/note/alarms/location/color spreads) is hand-copied in normalizeTasks, normalizeCheckpoint, createSavedBlock, normalizeArchivedTask; snapshotTaskFields and tasksMatchCheckpoint re-enumerate the same field list.",
    "risk": "Adding a Task field requires ~6 parallel edits; `done` already exists only in the live-task path, showing how fields get silently dropped from checkpoints/archives/library.",
    "fix": "Extract a shared `taskPlanningFields` pick list / `normalizeTaskFields(raw)` used by all four normalizers.",
    "id": 21
  },
  {
    "title": "BlockAlarm field list duplicated across normalize/clone/match",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/lib/tasks.ts:394",
      "src/lib/tasks.ts:441",
      "src/lib/tasks.ts:455"
    ],
    "what": "normalizeBlockAlarms, cloneBlockAlarms, and blockAlarmsMatch each enumerate pin/offsetMinutes/soundId/name/disabled independently.",
    "risk": "A new alarm field (e.g. repeat rule) added to two of three silently fails clone or drift comparison.",
    "fix": "Share a field-name constant or make cloneBlockAlarms delegate to normalizeBlockAlarms and blockAlarmsMatch compare canonicalized objects.",
    "id": 22
  },
  {
    "title": "Custom-sound constants duplicated into Firestore/Storage rules",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/lib/customSounds.ts:27",
      "src/lib/customSounds.ts:57",
      "firestore.rules:12",
      "storage.rules:29"
    ],
    "what": "CUSTOM_SOUND_ID_PREFIX ('custom-'), MAX_CUSTOM_SOUNDS (25), 4 MiB cap, and `{id}.wav` filename are hardcoded again as rule literals/regex.",
    "risk": "Changing the id scheme, cap, or extension in TS makes rules silently deny uploads/syncs with no compile-time link.",
    "fix": "Generate rules constants from a shared file at build time, or add a test asserting the literals match customSounds.ts constants.",
    "id": 23
  },
  {
    "title": "PendingAction action types mirrored as a Swift String + comment",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/lib/nativeBridge.ts:10",
      "ios/App/Shared/WidgetSnapshotStore.swift:203"
    ],
    "what": "TS union 'done'|'delay'|'delay5'|'skip'|'openRun' vs Swift free-form String with a doc comment listing only four values.",
    "risk": "Comment already omits 'skip'; new action types or renamed types drift silently — the FIFO just carries whatever string arrives.",
    "fix": "Make Swift decode into an enum with an `.unknown` case that survives, and sync the comment with the TS union.",
    "id": 24
  },
  {
    "title": "Lab shells copy ~8 identical helpers across 7 files",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/components/lab/redesign2/ShellA.tsx:39",
      "src/components/lab/redesign2/ShellB.tsx:27",
      "src/components/lab/redesign2/ShellC.tsx:37",
      "src/components/lab/redesign2/ShellD.tsx:43",
      "src/components/lab/layout/LayersLab.tsx:31",
      "src/components/lab/layout/TheaterLab.tsx:78"
    ],
    "what": "todayAt, pad2, fmtLeft, minutesOf(Day), useDemoClock, seedGroups, LabSection, PhoneFrame, ClockChip are copy-pasted per shell (~250k chars total in redesign2).",
    "risk": "Signatures have already drifted (SpatialLab's todayAt takes minutes); a fix in one shell's demo clock never reaches the others.",
    "fix": "Extract a lab/shared.tsx with the helpers; keep only shell-specific views per file.",
    "id": 25
  },
  {
    "title": "Modal shell (Escape+isAnyMenuOpen, backdrop click, ×-header) re-implemented per modal",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/components/ChangelogModal.tsx:10",
      "src/components/SettingsModal.tsx:232",
      "src/components/HowItWorksModal.tsx:59",
      "src/components/TaskSidebar.tsx:3001",
      "src/components/RunSheet.tsx:108",
      "src/components/BlockLibraryModal.tsx:541",
      "src/components/ArchivedPlansModal.tsx:233"
    ],
    "what": "Seven+ modals repeat the keydown effect, modal-backdrop/mousedown-to-close wrapper, and modal-header close button markup.",
    "risk": "The isAnyMenuOpen Escape guard is a behavioral fix that must be hand-copied; a modal that forgets it closes while an overflow menu is open.",
    "fix": "Extract a shared <Modal> or useModalDismiss(onClose) hook; migrate modals to it.",
    "id": 26
  },
  {
    "title": "google.ts TokenPayload duplicated as googleIos.ts IosTokenPayload",
    "priority": "medium",
    "category": "duplication",
    "locations": [
      "src/lib/google.ts:59",
      "src/lib/googleIos.ts:24"
    ],
    "what": "Same token-field shape declared twice for the web postAuth and native SDK paths; both feed persistTokenPayload/readStoredSession including the 'native-sdk' refresh-token sentinel.",
    "risk": "Renaming/retyping a field (e.g. expires_in handling) in one declaration decouples iOS session persistence silently.",
    "fix": "Share one TokenPayload type imported by googleIos.ts.",
    "id": 27
  },
  {
    "title": "Alarm sound catalog ↔ bundled .caf ↔ preview .mp3 ↔ SPEC table manual sync",
    "priority": "low",
    "category": "duplication",
    "locations": [
      "src/lib/alarmSounds.ts:17",
      "ios/App/App/Sounds/",
      "SPEC.md:2840"
    ],
    "what": "Four catalog entries' ids, labels, nativeFilenames, and previewUrls must match bundled .caf resources, public/sounds mp3s, and the SPEC table.",
    "risk": "A missing/renamed .caf yields a silent no-sound alarm on device; catalog/spec drift misleads contributors.",
    "fix": "Add a CI check or unit test asserting every nativeFilename exists in ios/App/App/Sounds and every previewUrl in public/sounds.",
    "id": 28
  },
  {
    "title": "Date/day helpers duplicated between blockAlarms.ts and tasks.ts",
    "priority": "low",
    "category": "duplication",
    "locations": [
      "src/lib/blockAlarms.ts:329",
      "src/lib/tasks.ts:1735",
      "src/lib/tasks.ts:116"
    ],
    "what": "sameLocalDay/localDayKey/'short month' Intl formatting are private re-implementations of localDateKey/startOfLocalDay/format helpers; optionalNote/optionalLocation/optionalColor are three identical bodies.",
    "risk": "Minor; formatting or day-boundary semantics could diverge between alarm labels and the rest of the UI.",
    "fix": "Export shared helpers from tasks.ts (or a dates.ts) and collapse the optional* trio into one generic trimToUndefined.",
    "id": 29
  },
  {
    "title": "localStorage keys redeclared as literals across files/tests",
    "priority": "low",
    "category": "duplication",
    "locations": [
      "src/lib/google.ts:24",
      "src/lib/google.refresh.test.ts:11",
      "src/lib/tasks.ts:1797",
      "src/lib/tasks.test.ts:2148",
      "src/hooks/useNativeBridge.ts:476",
      "src/hooks/useNativeBridge.ts:608"
    ],
    "what": "Session/committed-days keys are copy-pasted into tests; 'tbSeamPush' is written twice in the same file.",
    "risk": "Renaming a key decouples test coverage from production reads; tests keep asserting on a dead key.",
    "fix": "Export the key constants and import them in tests; hoist tbSeamPush to a module constant.",
    "id": 30
  },
  {
    "title": "syncTasksToCalendar failure/recreate bookkeeping untested",
    "priority": "high",
    "category": "test-coverage",
    "locations": [
      "src/lib/calendarApi.ts:743",
      "src/lib/calendarApi.ts:828",
      "src/lib/calendarApi.ts:687",
      "src/lib/calendarApi.ts:439",
      "src/lib/calendarApi.ts:907"
    ],
    "what": "No test covers: tracked event deleted on Google → recreate + forgotMatch; insert failure → forget stale match and pushSnapshot=null; orphan removal when a task is deleted (vs emptied/disabled); cancelled-status events treated as gone.",
    "risk": "Push-tracking drift ships silently → duplicate Google events or a stuck Update/Add state.",
    "fix": "Add tests: pushedEvents row whose gapi get returns 404/'cancelled' → expect insert and row replacement; insert rejects → expect failure entry and forgotten match; delete a task from the group → expect 'remove' op on the orphan; mixed failure → pushSnapshot null.",
    "id": 31
  },
  {
    "title": "gcal.ts iOS REST facade untested",
    "priority": "high",
    "category": "test-coverage",
    "locations": [
      "src/lib/gcal.ts:18",
      "src/lib/gcal.ts:41"
    ],
    "what": "restRequest's error envelope and URL/query building are never tested; all calendarApi tests mock gapi.client (web path) only.",
    "risk": "A malformed {status/statusCode} shape breaks isAuthError/isRateLimitError classification → no 401 refresh-retry or backoff on iOS.",
    "fix": "Mock isIOS()+fetch and assert: thrown error passes isAuthError/isNotFoundError/isRateLimitError, query params serialize, 204 yields empty result, missing token throws.",
    "id": 32,
    "status": "fixed",
    "fixedIn": "56b5d26"
  },
  {
    "title": "subscribeUserState doc-shaping and contentFieldHashes untested; tests re-implement canonicalSerialize",
    "priority": "high",
    "category": "test-coverage",
    "locations": [
      "src/lib/userDataSync.ts:244",
      "src/lib/userDataSync.ts:190",
      "src/hooks/useUserData.test.ts:62",
      "src/hooks/useUserData.ts:99"
    ],
    "what": "useUserData.test.ts mocks userDataSync including a hand-copied canonicalSerialize; the real snapshot normalization and the SYNC_CONTENT_HASH_KEYS↔SYNC_DOC_KEYS invariant are unguarded.",
    "risk": "A new synced field added to one key list but not the other breaks mirror-echo detection → remote echoes clobber local edits across devices.",
    "fix": "Unit-test canonicalSerialize/contentFieldHashes directly; add a test asserting SYNC_CONTENT_HASH_KEYS equals the syncFieldMap keys; test subscribeUserState shaping against fake Firestore snapshots.",
    "id": 33,
    "status": "fixed",
    "fixedIn": "25ee71b"
  },
  {
    "title": "googleIos.ts sign-in/refresh payload mapping untested",
    "priority": "high",
    "category": "test-coverage",
    "locations": [
      "src/lib/googleIos.ts:53",
      "src/lib/googleIos.ts:75",
      "src/lib/googleIos.ts:111"
    ],
    "what": "iosSignIn/iosRefreshSession/iosSignOut have zero tests; token and scope mapping from the native plugin is unverified.",
    "risk": "iOS Google sign-in or token refresh regression ships undetected; users on iOS can't reach Calendar.",
    "fix": "Mock the social-login plugin and assert token/scope extraction, refresh preserving prior scopes, and sign-out cleanup.",
    "id": 34,
    "status": "fixed",
    "fixedIn": "eb533cf"
  },
  {
    "title": "iosNotifications.ts action wiring untested",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/iosNotifications.ts:61",
      "src/lib/iosNotifications.ts:103"
    ],
    "what": "syncBlockNotifications reconcile and listenBlockActions (done/delay/skip handlers) are untested; only the pure desired-alert computation in blockNotifications is covered.",
    "risk": "Block-notification actions silently mis-fire or reconcile deletes pending alerts on iOS.",
    "fix": "Mock @capacitor/local-notifications; assert reconcile cancels/schedules the right ids and each action id invokes the expected callback path.",
    "id": 35
  },
  {
    "title": "RunAlarmScheduler fire path and non-iOS branch untested",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/runAlarmScheduler.ts:188",
      "src/lib/runAlarmScheduler.ts:216"
    ],
    "what": "Tests cover ownership/retry/mute but never advance an alarm past fireAt (fireTimer/passedLogKeys), and never construct the scheduler with nativeIOS=false.",
    "risk": "The 'web-started runs do not fire alarms' invariant and post-fire cleanup could regress silently.",
    "fix": "Fake-timer test that arms a run and advances past an alarm's fireAt asserting rescheduling behavior; test that nativeIOS=false never calls bridge.syncAlarms.",
    "id": 36
  },
  {
    "title": "laPush.ts contract untested",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/laPush.ts:42",
      "src/lib/laPush.ts:48",
      "src/lib/laPush.ts:104"
    ],
    "what": "No tests for postLa timeouts, the no-id-token retryable throw, deadToken mapping, or the endedAccepted=false → 'la-end-not-accepted' error code laEndOutbox depends on.",
    "risk": "Live Activity publish/end silently breaks or hangs the sync spinner (the timeout exists because of a real hang).",
    "fix": "Mock getFirebaseAuth+fetch; assert no-idtoken throws, deadToken:true maps through, endedAccepted:false throws with the expected code.",
    "id": 37
  },
  {
    "title": "executionOutbox.ts persistence/normalization untested",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/executionOutbox.ts:73",
      "src/lib/executionOutbox.ts:136",
      "src/lib/executionOutbox.ts:150"
    ],
    "what": "validEntry for all three transition types, id-deduping, and MAX_ENTRIES bounding of the persisted transition queue are untested.",
    "risk": "Corrupt or duplicated outbox entries replay into commitExecutionTransition on relaunch → wrong run start/end state synced.",
    "fix": "Round-trip tests per transition type, malformed-entry drops, dedupe on re-add, and the 20-entry cap.",
    "id": 38
  },
  {
    "title": "listCalendars/listEvents shaping untested",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/calendarApi.ts:96",
      "src/lib/calendarApi.ts:143"
    ],
    "what": "Primary-first sorting, cancelled/malformed event filtering, all-day vs timed classification, and calendarId-prefixed ids have no tests.",
    "risk": "Regression drops or mislabels overlay events on the calendar grid.",
    "fix": "Mock gcalCalendar list responses; assert sort order, cancelled skip, all-day flag, and id prefixing.",
    "id": 39
  },
  {
    "title": "countTasksSyncOps can diverge from real sync",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/lib/calendarApi.ts:471"
    ],
    "what": "The progress-total predictor duplicates syncTasksToCalendar's matching loop; no test asserts its count equals the ops the sync actually performs.",
    "risk": "Progress labels ('Adding 3 of 2…') lie after any matching-logic change to one copy.",
    "fix": "Table-driven tests comparing countTasksSyncOps output against syncTasksToCalendar's executed op count across empty/disabled/orphan/match scenarios.",
    "id": 40
  },
  {
    "title": "Core hooks untested: useCalendarEvents, useGoogleSession, usePlan",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/hooks/useCalendarEvents.ts:50",
      "src/hooks/useGoogleSession.ts",
      "src/hooks/usePlan.ts:45"
    ],
    "what": "Overlay/hidden-calendar merge and visible-id persistence, degraded-session classification, and the plan CRUD buffer have no hook tests.",
    "risk": "Regressions in visible-calendar persistence or session state surface only at runtime.",
    "fix": "renderHook tests: hidden-id subtraction keeps overlayIds stable across echo Sets; sign-in/refresh error → degraded state; representative usePlan mutators.",
    "id": 41
  },
  {
    "title": "e2e never mounts App — sign-in→push→execute flow untested end-to-end",
    "priority": "medium",
    "category": "test-coverage",
    "locations": [
      "src/main.tsx:30",
      "src/e2eHarness.tsx:1"
    ],
    "what": "VITE_E2E replaces App with E2eHarness fixture components; the real composition (session, sync, push) is never exercised in a browser.",
    "risk": "App-level wiring regressions (prop plumbing between hooks) escape both unit and e2e suites.",
    "fix": "Add an e2e mode that mounts App against stubbed Firebase/gapi layers, covering sign-in → create plan → push → start run.",
    "id": 42
  },
  {
    "title": "alarmRunStorage record normalization untested",
    "priority": "low",
    "category": "test-coverage",
    "locations": [
      "src/lib/alarmRunStorage.ts:18",
      "src/lib/runAlarmScheduler.test.ts:46"
    ],
    "what": "normalizeRunAlarmRecord is only exercised via the scheduler test's vi.mock of the whole module; malformed-record handling is unverified.",
    "risk": "A corrupt localStorage record could resurrect or drop run-alarm ownership after reload.",
    "fix": "Direct unit tests for normalizeRunAlarmRecord and the load/save/clear storage wrappers.",
    "id": 43
  },
  {
    "title": "Entire lab/ prototype tree (~15k LOC) is statically bundled and reachable in production via ?lab URL param",
    "priority": "high",
    "category": "dead-code",
    "locations": [
      "src/main.tsx:6",
      "src/main.tsx:25",
      "src/main.tsx:32",
      "src/components/lab/PrototypeLab.tsx:4",
      "src/components/lab/PrototypeLab.tsx:440"
    ],
    "what": "main.tsx statically imports PrototypeLab and renders it whenever a 'lab' query param exists, with no DEV/env gate. PrototypeLab.tsx:4-10 statically pulls all 7 redesign shells plus block-entry mocks and their CSS into the entry chunk.",
    "risk": "~15k LOC + lab CSS shipped to every user; any visitor adding ?lab sees experimental prototype UI that mounts the real usePlan hook and real BlockGroupPanel; lab styles also bloat index.css (59 .lab-/.e2e- rules).",
    "fix": "Gate labMode on import.meta.env.DEV (or VITE_E2E) and use React.lazy so the chunk is excluded from prod builds; or delete the lab tree if the redesign exploration is done.",
    "id": 44,
    "status": "fixed",
    "fixedIn": "2fe43b6"
  },
  {
    "title": "src/lib/blockText.ts is only imported by lab files",
    "priority": "medium",
    "category": "dead-code",
    "locations": [
      "src/lib/blockText.ts",
      "src/components/lab/QuickAddLine.tsx:4",
      "src/components/lab/BlockTextEntry.tsx:4",
      "src/components/lab/EditPlanAsText.tsx:3",
      "src/components/lab/BlockGridEditor.tsx:3"
    ],
    "what": "parseBlockText/parseBlockLine/parseTsv/tasksToText have no importers outside src/components/lab/* and blockText.test.ts — the paste-multiline feature never shipped to TaskSidebar.",
    "risk": "A whole parsing module looks like live production logic; readers may assume the text-entry grammar is a shipped feature and maintain it.",
    "fix": "Delete with the lab tree (and its test), or move it under src/components/lab/ if the lab stays.",
    "id": 45
  },
  {
    "title": "MobileSplitHandle component and useMobileSplit hook are completely orphaned",
    "priority": "medium",
    "category": "dead-code",
    "locations": [
      "src/components/MobileSplitHandle.tsx:10",
      "src/hooks/useMobileSplit.ts:22",
      "src/index.css:4921"
    ],
    "what": "MobileSplitHandle has zero importers; useMobileSplit's only reference is MobileSplitHandle's clamp import; App.tsx has no split logic. The .mobile-split CSS block remains while .mobile-split-grip styles were already removed.",
    "risk": "Dead persisted-localStorage code (time-blocking.mobile-split), stale AGENTS.md hook-table entry claiming it's active, half-removed CSS misleading readers about a mobile split feature.",
    "fix": "Delete both files, the .mobile-split CSS rules, and the AGENTS.md table row.",
    "id": 46
  },
  {
    "title": "E2eHarness statically imported from main.tsx",
    "priority": "low",
    "category": "dead-code",
    "locations": [
      "src/main.tsx:5",
      "src/main.tsx:30",
      "src/e2eHarness.tsx:468"
    ],
    "what": "The 749-line e2eHarness (importing TaskSidebar, CalendarView, SettingsModal, HowItWorksModal) is a static entry-chunk import behind a VITE_E2E env ternary that is always false in prod builds.",
    "risk": "Relies on bundler tree-shaking to stay out of prod; a config change or side-effect addition silently ships the harness and its ?e2e scenario surface.",
    "fix": "Lazy-import E2eHarness behind the env check, or give e2e its own Vite entry point.",
    "id": 47,
    "status": "fixed",
    "fixedIn": "2fe43b6"
  },
  {
    "title": "Spike Library/Sounds tone installer reachable from shipped Settings UI",
    "priority": "medium",
    "category": "dead-code",
    "locations": [
      "src/lib/iosAlarms.ts:147",
      "src/lib/iosAlarms.ts:164",
      "src/lib/nativeBridge.ts:100",
      "src/components/AlarmDiagnostics.tsx:76",
      "src/components/AlarmDiagnostics.tsx:95",
      "ios/App/App/TimeBlockBridgePlugin.swift:591"
    ],
    "what": "scheduleLibrarySoundsTestAlarm/previewLibrarySoundsTestTone call installSpikeLibrarySound, which writes a synthesized tone into the user's ~/Library/Sounds — code comments label it a 'Spike'. Buttons 'Test custom-sound alarm' and 'Play test sound' are shipped in Settings → Alarm diagnostics.",
    "risk": "Experimental code mutating user device state (a persistent sound file) from a production settings screen; stale spike path can silently activate for any iOS user.",
    "fix": "Gate the two spike buttons behind import.meta.env.DEV, or delete the spike path and its Swift methods if the Library/Sounds experiment concluded.",
    "id": 48
  },
  {
    "title": "drainDiag bridge method dead on JS and Swift sides",
    "priority": "low",
    "category": "dead-code",
    "locations": [
      "src/lib/nativeBridge.ts:75",
      "ios/App/App/TimeBlockBridgePlugin.swift:861"
    ],
    "what": "drainDiag is declared 'legacy... kept for compatibility with older web bundles' but no current JS code calls it (diagnostics use appendDiag/readDiag/clearDiag); the Swift @objc method is still registered.",
    "risk": "Dead plugin method and a destructive drain API kept alive 'just in case'; interface implies a contract nothing exercises.",
    "fix": "Remove drainDiag from the TS interface and the Swift plugin — old web bundles are replaced on every ios:sync deploy.",
    "id": 49
  },
  {
    "title": "tbSeamPush localStorage escape hatch shipped in production Live Activity path",
    "priority": "low",
    "category": "dead-code",
    "locations": [
      "src/hooks/useNativeBridge.ts:476",
      "src/hooks/useNativeBridge.ts:604"
    ],
    "what": "localStorage.getItem('tbSeamPush') !== '0' gates the seam-push vs replace-on-change Live Activity strategy in shipped code; undocumented to users, documented in ios/AGENTS.md as a debugging revert.",
    "risk": "A hidden flag silently changes live-activity behavior if set (e.g., by a debugging session or another origin script); intentional but invisible.",
    "fix": "Keep if still needed for field debugging; otherwise remove and rely on the configured-endpoint check alone.",
    "id": 50
  },
  {
    "title": "Lab/e2e CSS rules shipped in the global stylesheet",
    "priority": "low",
    "category": "dead-code",
    "locations": [
      "src/index.css:4921"
    ],
    "what": "59 .lab-* and .e2e-* style rules live in the always-shipped index.css (plus the .mobile-split orphan block); index.css has no tree-shaking.",
    "risk": "Small but permanent CSS payload for unreachable UI; class-name collisions possible.",
    "fix": "Move lab styles into the lab CSS files / a lazily imported stylesheet; delete .mobile-split rules.",
    "id": 51
  },
  {
    "title": "Deploy workflow ships untested code",
    "priority": "high",
    "category": "ops-deploy",
    "locations": [
      ".github/workflows/deploy.yml:26-27"
    ],
    "what": "Push to production runs only npm ci + npm run build; npm run test (vitest, server node:test, Playwright e2e) and npm run lint never run in CI — there is no non-deploy CI workflow.",
    "risk": "A commit that fails unit tests or e2e ships to prod as long as it typechecks.",
    "fix": "Add a test+lint job as a `needs:` prerequisite of the build job in deploy.yml (or a separate CI workflow gating merges to production).",
    "id": 52,
    "status": "fixed",
    "fixedIn": "1cfedec"
  },
  {
    "title": "Missing VITE_FIREBASE_* vars deploy a silently broken prod app",
    "priority": "high",
    "category": "ops-deploy",
    "locations": [
      ".github/workflows/deploy.yml:29-34",
      "src/App.tsx:1375",
      "src/lib/firebase.ts:55-64"
    ],
    "what": "Firebase config comes from GitHub `vars`; unset vars compile to undefined, the build still succeeds, and the misconfiguration banner is DEV-only so prod users see no warning while sync silently no-ops.",
    "risk": "Broken production deploy that looks healthy — sync dead for all users with no UI signal.",
    "fix": "Add a build-step assertion (e.g., `test -n \"$VITE_FIREBASE_PROJECT_ID\"` for each required var) that fails the workflow before upload-pages-artifact.",
    "id": 53,
    "status": "fixed",
    "fixedIn": "1cfedec"
  },
  {
    "title": "la client↔function contract unversioned across three independent deploys",
    "priority": "medium",
    "category": "ops-deploy",
    "locations": [
      "src/lib/laPush.ts:88-94",
      "server/la.js:489-499",
      "server/README.md:51-58"
    ],
    "what": "The /schedule payload and the embedded widget-snapshot state wire format are shared by the SPA (Pages), the iOS plugin, and the la Cloud Function, each deployed manually/independently with no version or compat check.",
    "risk": "A state-shape change in the web bundle deployed before la.js is redeployed silently breaks seam pushes/ends — the failure mode the whole la-debug apparatus exists to debug.",
    "fix": "Add a contract version field to the /schedule payload and reject/log mismatches in la.js; document the required deploy order (function first) in server/README.",
    "id": 54
  },
  {
    "title": "server/ has no CI or deploy gating",
    "priority": "medium",
    "category": "ops-deploy",
    "locations": [
      "server/package.json:10-12",
      "server/README.md:15-25"
    ],
    "what": "laRotation.test.js only runs via local `npm run test:unit`; gcloud functions deploy and firebase rules deploy are manual with no automated verification.",
    "risk": "Backend regressions ship undetected; Firestore rules can lag code expectations.",
    "fix": "Run server tests in CI; document or script a deploy checklist pairing function + rules deploys.",
    "id": 55
  },
  {
    "title": "Alarm drift field list wrong in both docs",
    "priority": "medium",
    "category": "doc-drift",
    "locations": [
      "SPEC.md:374",
      "AGENTS.md:226-227",
      "src/lib/tasks.ts:462-470"
    ],
    "what": "SPEC says drift compares alarm 'pin/offset/sound/name' (omits disabled); AGENTS.md says 'pin-offset-sound-disabled' (omits name). blockAlarmsMatch compares pin, offsetMinutes, soundId, name, AND disabled.",
    "risk": "An agent adding/removing an alarm field updates the wrong comparison set, silently changing Save-as-default/Revert behavior.",
    "fix": "Correct both lists to 'pin, offset, sound, name, disabled'.",
    "id": 56
  },
  {
    "title": "Docs name the /schedule token field `pushToken`; code sends `token`",
    "priority": "medium",
    "category": "doc-drift",
    "locations": [
      "server/README.md:56",
      "ios/AGENTS.md:33",
      "src/lib/laPush.ts:88-92",
      "server/la.js:492"
    ],
    "what": "Docs describe publishes as {pushToken, env, state}; the actual body field is `token` — `pushToken` never appears on the wire.",
    "risk": "Anyone implementing a new publisher against the docs writes a field the function ignores → registration silently no-ops.",
    "fix": "Update both docs to `{activityId, token, env, state, ...}`.",
    "id": 57
  },
  {
    "title": "No rollback path or deploy protection",
    "priority": "low",
    "category": "ops-deploy",
    "locations": [
      ".github/workflows/deploy.yml:13-15",
      ".github/workflows/deploy.yml:42-44"
    ],
    "what": "deploy-pages serves only the newest artifact; rollback is revert+push. cancel-in-progress can abort an in-flight deploy, and workflow_dispatch can build arbitrary refs. github-pages environment protection isn't visible in the workflow.",
    "risk": "Slow rollback during an incident; accidental dispatch of a stale ref redeploys old code.",
    "fix": "Restrict workflow_dispatch to production, document the revert-push rollback, and consider required reviewers on the github-pages environment.",
    "id": 58
  },
  {
    "title": "Dev-server 'range fallback' contradicts strictPort",
    "priority": "low",
    "category": "doc-drift",
    "locations": [
      "AGENTS.md:83",
      "vite.config.ts:4,11-12"
    ],
    "what": "Doc claims a port range fallback; vite.config sets strictPort:true for dev and preview — only the PORT env var changes the port.",
    "risk": "Minor confusion when port 3410 is taken.",
    "fix": "Reword to 'localhost:3410 (strict; override with PORT)'.",
    "id": 59
  },
  {
    "title": "Widget snapshot v1 contract omits root executionRunId",
    "priority": "low",
    "category": "doc-drift",
    "locations": [
      "SPEC.md:2267",
      "src/lib/widgetSnapshot.ts:91"
    ],
    "what": "§12.3's shape listing lacks the optional root-level executionRunId that the zombie reaper depends on (described only later at SPEC.md:2524).",
    "risk": "Someone rebuilding the snapshot from §12.3 alone drops the field and resurrects zombie Live Activities.",
    "fix": "Add `executionRunId?: string` to the §12.3 shape listing.",
    "id": 60
  },
  {
    "title": "VITE_GOOGLE_CLIENT_ID is a no-op in production builds",
    "priority": "low",
    "category": "doc-drift",
    "locations": [
      "SPEC.md:683-685",
      "src/lib/google.ts:73-84",
      ".github/workflows/deploy.yml:29"
    ],
    "what": "SPEC calls the hard-coded prod ID a 'fallback', but prod always returns PRODUCTION_CLIENT_ID and never reads the env var; deploy.yml still passes it pointlessly.",
    "risk": "Changing the repo var appears to change prod OAuth but does nothing.",
    "fix": "Either drop the var from deploy.yml or make prod prefer the env var when set.",
    "id": 61
  },
  {
    "title": "test:unit is not Vitest-only; AGENTS lib table missing key files",
    "priority": "low",
    "category": "doc-drift",
    "locations": [
      "AGENTS.md:86,137",
      "package.json:11",
      "src/lib/userSettings.ts:45,47"
    ],
    "what": "test:unit also runs `node --test server/laRotation.test.js`; the userSettings table row omits fontScale/clockFormat and the lib table omits laPush.ts, laEndOutbox.ts, gcal.ts, executionSync.ts et al.",
    "risk": "Mild misdirection for a newcomer navigating or wanting a Vitest-only run.",
    "fix": "Amend the command comment and add rows for the laPush/laEndOutbox/gcal/executionSync files.",
    "id": 62
  },
  {
    "title": "Google refresh token persisted in localStorage",
    "priority": "medium",
    "category": "security",
    "locations": [
      "src/lib/google.ts:24",
      "src/lib/google.ts:259",
      "src/lib/google.ts:611"
    ],
    "what": "The OAuth session (access_token + long-lived refresh_token) is stored in plain localStorage under 'time-blocking.google-session' and mints Calendar read/write tokens via the unauthenticated /refresh endpoint.",
    "risk": "Any XSS or malicious browser-extension script on timeblock.day can exfiltrate the refresh token and gain durable Google Calendar access even after the victim signs out of the tab. Requires an XSS sink or hostile script on the origin.",
    "fix": "No cheap fix for a SPA, but add a strict CSP (see CSP finding) to reduce XSS likelihood; at minimum document the accepted localStorage-refresh-token risk explicitly in SPEC.md §data table.",
    "id": 63
  },
  {
    "title": "No Content-Security-Policy on the SPA",
    "priority": "medium",
    "category": "security",
    "locations": [
      "index.html:1"
    ],
    "what": "index.html defines no CSP meta tag and GitHub Pages cannot set response headers, so there is no script-src/connect-src/object-src/base-uri restriction despite storing OAuth tokens in web storage.",
    "risk": "If any injection sink is ever introduced (a future innerHTML, a vulnerable dependency, FullCalendar html config), nothing limits it; combined with the localStorage refresh token this is the primary XSS mitigation currently absent.",
    "fix": "Add a <meta http-equiv=\"Content-Security-Policy\"> allowing self + apis.google.com + accounts.google.com + *.googleapis.com + fonts.googleapis.com/gstatic + cloudfunctions.net, with object-src 'none' and base-uri 'none'; verify gapi/GIS still load under script-src.",
    "id": 64
  },
  {
    "title": "laStart/{installationId} writable by any authenticated user with no ownership check",
    "priority": "medium",
    "category": "security",
    "locations": [
      "server/la.js:735",
      "server/la.js:382",
      "server/la.js:400"
    ],
    "what": "/schedule unconditionally writes laStart/{installationId} with the caller's uid and pushToStartToken; unlike laPush docs there is no existing.uid === uid check, so any signed-in user can claim any installationId.",
    "risk": "If an attacker learns a victim's installationId, they can overwrite the victim's push-to-start registration; the next rotate task push-starts a successor Live Activity containing the victim's serialized plan content-state (block titles/times) on the attacker's device. Precondition: obtaining a victim's installationId, which is only stored server-side.",
    "fix": "On the laStart write, if the doc exists and existing.uid !== uid, return 403 (or require the caller to also prove the stored token); mirror the laPush ownership check at line 704.",
    "id": 65
  },
  {
    "title": "billing.pro and usage fields are client-writable on users/{uid}",
    "priority": "low",
    "category": "security",
    "locations": [
      "firestore.rules:9",
      "src/lib/billing.ts:43",
      "src/lib/userDataSync.ts:140"
    ],
    "what": "Firestore rules allow a user to write any fields on their own doc (only customSounds is bounded); the billing entitlement and runs-per-month meter live in that same doc, so a user can self-grant {pro: true} or reset usage.",
    "risk": "Trivial paywall bypass via any Firestore client; impact today is nil-to-low because the upgrade prompt is informational-only, but it becomes a real entitlement bypass the moment a checkout webhook/pro feature ships.",
    "fix": "Before billing goes live, tighten the write rule: reject changes where request.resource.data.diff(resource.data).affectedKeys() intersects ['billing'] (and optionally 'usage'), letting only the admin SDK write them.",
    "id": 66
  },
  {
    "title": "No rate limiting on /schedule publishes",
    "priority": "low",
    "category": "security",
    "locations": [
      "server/la.js:488",
      "server/la.js:68",
      "server/la.js:862"
    ],
    "what": "Any authenticated user (Firebase token or device credential) can republish at arbitrary rate; each publish can create up to 250 Cloud Tasks, write Firestore docs, and trigger an immediate priority-10 APNs push.",
    "risk": "A malicious or buggy signed-in client can burn Cloud Tasks quota and APNs volume at cost to the project; impact is financial/quota, not data access.",
    "fix": "Enforce a minimum publish interval or per-uid publish counter (Firestore), and/or enable Firebase App Check on the function.",
    "id": 67
  },
  {
    "title": "strict mode never enabled despite AGENTS.md claiming strict TypeScript",
    "priority": "high",
    "category": "type-safety",
    "locations": [
      "tsconfig.app.json",
      "tsconfig.node.json"
    ],
    "what": "No \"strict\": true (or strictNullChecks/noImplicitAny/noUncheckedIndexedAccess/exactOptionalPropertyTypes) in either tsconfig. All the `!` assertions and `as` casts in src/ are effectively unverified — the compiler isn't checking null-safety or index access at all.",
    "risk": "Null/undefined crashes and lying casts compile silently; AGENTS.md's 'TypeScript (strict)' claim is false, so contributors assume guarantees that don't exist. Every other type-safety finding is downstream of this.",
    "fix": "Enable \"strict\": true in tsconfig.app.json (and node). If the error surface is large, stage it: start with strictNullChecks + noUncheckedIndexedAccess, fix the resulting errors (concentrated in tasks.ts, CalendarView.tsx, tests).",
    "id": 68
  },
  {
    "title": "Malformed remote plan silently replaced with defaultPlan()",
    "priority": "medium",
    "category": "type-safety",
    "locations": [
      "src/lib/userDataSync.ts:257",
      "src/hooks/useUserData.ts:798-799"
    ],
    "what": "subscribeUserState casts raw Firestore data to `plan: Plan`, then applyRemote falls back to `defaultPlan()` when migratePlan returns null instead of rejecting the snapshot.",
    "risk": "A corrupted or shape-drifted remote plan silently wipes the user's real plan locally, and the debounced sync can then push the default plan back — permanently destroying remote data.",
    "fix": "When migratePlan returns null, treat the remote snapshot as invalid: skip applying the plan (keep local), log a diagnostic, or refuse the whole snapshot rather than substituting defaultPlan().",
    "id": 69
  },
  {
    "title": "Native bridge event/return payloads trusted into typed interfaces unvalidated",
    "priority": "medium",
    "category": "type-safety",
    "locations": [
      "src/lib/nativeBridge.ts:73",
      "src/hooks/useNativeBridge.ts:308-311",
      "src/hooks/useNativeBridge.ts:344"
    ],
    "what": "consumePendingActions() declares `{ actions: PendingAction[] }` with no runtime check; laPushToken events are used as `e.activityId.slice(0,8)` unguarded.",
    "risk": "A malformed native payload (plugin bug, older build writing different JSON) crashes the listener at slice() or injects an action with a non-string groupId/type into App.tsx's handler.",
    "fix": "Add a small normalizePendingAction/validateLaPushRegistration guard at the drain site, like the `includes()` check already used for notification actionIds in iosNotifications.ts:111-114.",
    "id": 70
  },
  {
    "title": "Firestore updatedAt checked for truthiness, not type",
    "priority": "low",
    "category": "type-safety",
    "locations": [
      "src/lib/userDataSync.ts:250",
      "src/lib/userDataSync.ts:329",
      "src/lib/userDataSync.ts:351"
    ],
    "what": "`if (!data.updatedAt)` accepts any truthy value; it then flows into fields typed `updatedAt: string` used for last-write-wins freshness.",
    "risk": "A number/object updatedAt would pass the gate and poison freshness comparisons — inconsistent with the typeof-guarded normalization applied to every sibling field.",
    "fix": "Add `typeof data.updatedAt === 'string'` to the existing existence checks in subscribeUserState, fetchPlanArchive, subscribePlanArchive.",
    "id": 71
  },
  {
    "title": "Stale eslint-disable comments; oxlint config nearly empty",
    "priority": "medium",
    "category": "tech-debt",
    "locations": [
      ".oxlintrc.json",
      "src/e2eHarness.tsx:575",
      "src/components/TaskFieldsForm.tsx:400",
      "src/components/TaskFieldsForm.tsx:413",
      "src/components/TaskFieldsForm.tsx:484",
      "src/components/BlockLibraryModal.tsx:234",
      "src/App.tsx:612"
    ],
    "what": "Six `eslint-disable-next-line react-hooks/exhaustive-deps` comments survive from an ESLint setup that no longer exists; oxlint only has react/rules-of-hooks and only-export-components enabled.",
    "risk": "If oxlint honors eslint-disable comments (recent versions do), these suppress exhaustive-deps checks that were never re-audited for correctness; if it doesn't, they're misleading noise. Either way the dep arrays are unreviewed.",
    "fix": "Re-audit each disabled effect's dependency array for correctness, then convert legit ones to oxlint-disable-next-line with a justification comment and remove the rest. Consider enabling exhaustive-deps in .oxlintrc.json.",
    "id": 72
  },
  {
    "title": "gapi/REST boundary casts response JSON into gapi types without structural checks",
    "priority": "low",
    "category": "type-safety",
    "locations": [
      "src/lib/gcal.ts:59",
      "src/lib/gcal.ts:87",
      "src/lib/gcal.ts:89",
      "src/lib/gcal.ts:106",
      "src/lib/gcal.ts:115"
    ],
    "what": "`(await res.json()) as T`, `res?.result as T`, `fn(params as never)`, `params as QueryParams` — the iOS REST path and the gapi path both trust response/param shapes entirely.",
    "risk": "An unexpected API payload (or a gapi change) produces wrong-typed data that fails later in calendarApi.ts far from the boundary — no localization of the error. Low likelihood, standard for gapi consumers.",
    "fix": "Acceptable as-is given the gapi contract; optionally add a light items-array guard on events.list results. The `params as never` cast in callWith could be replaced by typing fn to accept Record<string, unknown>.",
    "id": 73
  },
  {
    "title": "~21 silent catch blocks swallow errors without diagnostics",
    "priority": "low",
    "category": "tech-debt",
    "locations": [
      "src/hooks/useNativeBridge.ts:313-315",
      "src/hooks/useNativeBridge.ts:389",
      "src/hooks/useNativeBridge.ts:409",
      "src/lib/theme.ts",
      "src/hooks/useSidebarWidth.ts:12-14,32-34"
    ],
    "what": "Aggregate: ~21 empty `catch {}` or `.catch(() => {})` in src/. Most are deliberate (bridge absent off-iOS, storage unavailable), but several bridge calls (syncLiveActivityTokens, configureLaPublish partially) fail silently.",
    "risk": "Real native errors are indistinguishable from expected absences; the la-debug skill exists precisely because these paths are hard to diagnose — silent catches make it harder.",
    "fix": "No blanket change needed; route the bridge-related ones through logDiagnostic (as configureLaPublish already does at useNativeBridge.ts:383-385) so they appear in pull-ios-diagnostics.sh output.",
    "id": 74
  },
  {
    "title": "No unchecked-index access protection; `!` on array indexing concentrated in tasks.ts",
    "priority": "low",
    "category": "type-safety",
    "locations": [
      "src/lib/tasks.ts:1046-1047",
      "src/lib/tasks.ts:1322-1342",
      "src/lib/tasks.ts:1401-1402",
      "src/lib/tasks.ts:1645-1667",
      "src/lib/widgetSnapshot.ts:168"
    ],
    "what": "~15 non-null assertions on array indexing in non-test code (rest are tests). Spot-check shows they're guarded by length checks, but with strict off nothing enforces that.",
    "risk": "Refactors that move or remove a guard turn a guarded `!` into a runtime crash; noUncheckedIndexedAccess would make the compiler verify each site.",
    "fix": "Enabling strict + noUncheckedIndexedAccess covers this; where a guard exists, prefer binding to a local after the check rather than `!`.",
    "id": 75
  },
  {
    "title": "PushedEvent tracking lost when Firestore write fails → duplicate or resurrected calendar events",
    "priority": "high",
    "category": "error-handling",
    "locations": [
      "src/lib/calendarApi.ts:804",
      "src/App.tsx:1231",
      "src/hooks/useUserData.ts:950",
      "src/hooks/useUserData.ts:1292"
    ],
    "what": "Google events are written first; the pushedEvents bookkeeping is persisted only via a 2s-debounced Firestore push that gives up after ~6.5min of retries (or is lost on close).",
    "risk": "Lost tracking makes the next 'Update' re-insert every event (duplicates); a lost delete-tracking write makes the next sync recreate events the user removed.",
    "fix": "SHIPPED (54170a8): applyCalendarSync/applyCalendarDelete set pushImmediateRef and the debounced effect flushes with 0 delay. Residual: retry exhaustion (~6.5min) or applyRemote's whole-doc apply can still drop unpersisted tracking rows — the layer-2 reconcile in #77 makes tracking self-healing and retires this entirely.",
    "id": 76,
    "status": "fixed",
    "fixedIn": "54170a8"
  },
  {
    "title": "Concurrent pushes from two devices produce duplicate + permanently orphaned Google events",
    "priority": "high",
    "category": "error-handling",
    "locations": [
      "src/lib/calendarApi.ts:599",
      "src/lib/calendarApi.ts:689",
      "src/lib/pushedEvents.ts:62",
      "src/hooks/useUserData.ts:812"
    ],
    "what": "No cross-device lock or merge: both devices read empty pushedEvents, both insert; last-write-wins on the Firestore doc discards the loser's tracking rows.",
    "risk": "Duplicate events on the user's calendar plus untracked orphan events that no future sync or 'Remove from calendar' can ever delete. (Partially mitigated by 54170a8: events now carry extendedProperties stamps enabling identification, but no list-and-match reconcile exists yet.)",
    "fix": "REMAINING — layer 2, day-list reconcile in syncTasksToCalendar (~150 lines + tests). DONE in 54170a8: every pushed event is stamped with extendedProperties.private = { timeblock:'1', timeblockGroupId, timeblockTaskId, timeblockDayKey } via timeblockPushMarker() in pushedEvents.ts — on insert, and refreshed on update while preserving other apps' shared props. TO DO: (1) events.list the stack day's time range (timeMin/timeMax, singleEvents) before planning ops — one call per calendar sync. (2) A marked-but-untracked event → adopt: update it in place and add its tracking row instead of inserting a duplicate. (3) A marked event for this group/day matching no resolved non-empty task and untracked → delete with sendUpdates:'none' — self-heals orphans already on users' calendars. (4) Unmarked events keep current behavior (tracked eventId path only) for backwards compat with pre-marker pushes. Edge cases: prefer marker taskId over the unusedDay fallback (~calendarApi.ts:673) — that path retags events to a different taskId, so the marker records what the event last represented, not necessarily its tracked taskId; reconcile adopted/deleted rows into the tracked[] result so pushSnapshot bookkeeping stays consistent. Tests: extend mockGapiCalendar in calendarApi.sync.test.ts with a list() — FakeEvent and the calls log already capture extendedProperties. Skip the alternative (execution-outbox-style push locking): more machinery, fixes less, can't heal orphans.",
    "id": 77,
    "status": "partial",
    "fixedIn": "54170a8 (markers only)"
  },
  {
    "title": "pushArchiveNow stamps lastArchiveSyncedAt before the write completes",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/hooks/useUserData.ts:985",
      "src/hooks/useUserData.ts:759"
    ],
    "what": "lastArchiveSyncedAtRef.current = updatedAt is set before savePlanArchive resolves (and before the shrink-guard early return).",
    "risk": "A failed archive write advances the freshness marker, so a remote archive update with an earlier/equal updatedAt is silently dropped — deletes on another device never apply.",
    "fix": "Move the marker assignment after a successful savePlanArchive; also skip stamping when the shrink-guard short-circuits.",
    "id": 78
  },
  {
    "title": "Run-alarm cancels are unverified: Promise.allSettled swallows native cancel failures",
    "priority": "high",
    "category": "error-handling",
    "locations": [
      "src/lib/iosAlarms.ts:361",
      "src/lib/iosAlarms.ts:369",
      "src/lib/runAlarmScheduler.ts:629",
      "src/lib/runAlarmScheduler.ts:850"
    ],
    "what": "cancelAllRunAlarms/syncEmptyRunAlarmSurfaces settle all rejections silently; the enqueued cancel in clearLocalRun and the empty-desired reconcile path both treat a failed cancel as success with no retry.",
    "risk": "Phantom alarms keep firing after a run ends or ownership is lost — the exact failure the 'verified stop+cancel' invariant claims to prevent.",
    "fix": "Aggregate per-surface failures and either throw (so scheduleSyncRetry engages) or log + retry the cancel; keep allSettled only for best-effort cosmetic cleanup.",
    "id": 79
  },
  {
    "title": "Alarm sync retry budget exhausts silently after ~80s",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/lib/runAlarmScheduler.ts:34",
      "src/lib/runAlarmScheduler.ts:704"
    ],
    "what": "scheduleSyncRetry gives up after 3 retries (5s/15s/60s) and only resets when the input fingerprint changes — which may not happen for the rest of a run.",
    "risk": "A transient native failure at run start leaves every alarm unscheduled with only a sidebar warning; no recovery until the plan data changes.",
    "fix": "Keep a slow tail retry (e.g. every 5-15min) while the run is active, or re-arm retries on foreground/online events.",
    "id": 80
  },
  {
    "title": "Live Activity start retries forever via the 15s repush poll",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/hooks/useNativeBridge.ts:422",
      "src/hooks/useNativeBridge.ts:549",
      "src/hooks/useNativeBridge.ts:646"
    ],
    "what": "laRetries caps startLiveActivity at 4 retries per edge, but the repushPoll re-runs the effect and calls startLiveActivity unconditionally while executing; updateLiveActivity failures only warn.",
    "risk": "A permanently failing native start spins a ~15s retry loop for the whole run (the same storm class as the fixed end-retry bug); failed updates leave a stale activity.",
    "fix": "Gate the repush path on laRetries or an exponential backoff shared with the edge retry; add bounded retry for updateLiveActivity.",
    "id": 81
  },
  {
    "title": "Unhandled rejections and leaked listeners in useNativeBridge setup effect",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/hooks/useNativeBridge.ts:319",
      "src/hooks/useNativeBridge.ts:325",
      "src/hooks/useNativeBridge.ts:368",
      "src/hooks/useNativeBridge.ts:397"
    ],
    "what": "listenBlockActions and three addListener calls chain .then() with no .catch, and push h.remove() into cleanups even after the effect was torn down.",
    "risk": "Unhandled promise rejections on bridge failure; listeners that attach after cleanup (StrictMode remount, slow plugin) are never removed → duplicate pending-action delivery.",
    "fix": "Add .catch(warn) to each call and check `cancelled` before pushing the remover — or call h.remove() directly when cancelled.",
    "id": 82
  },
  {
    "title": "ensurePlanArchiveLoaded rejection unhandled from archived-plans modal open",
    "priority": "low",
    "category": "error-handling",
    "locations": [
      "src/components/TaskSidebar.tsx:349",
      "src/hooks/useUserData.ts:1047"
    ],
    "what": "openArchivedPlans fires `void onEnsurePlanArchiveLoaded?.()` — the promise rejects via settleErr on subscription failure.",
    "risk": "Unhandled promise rejection and a modal that silently never loads the archive (no error shown to the user).",
    "fix": "Add .catch that surfaces a notice and closes or marks the modal as failed, mirroring handleArchiveGroup's handling.",
    "id": 83
  },
  {
    "title": "Firestore setDoc has no timeout — write chain stalls behind a hung write",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/lib/userDataSync.ts:307",
      "src/hooks/useUserData.ts:943",
      "src/lib/firebase.ts:95"
    ],
    "what": "With memory-only persistence, setDoc pends indefinitely offline; userWriteChainRef serializes all pushes behind it and pushWithRetry can only react to rejections.",
    "risk": "One wedged write freezes all subsequent sync for the session while status shows 'syncing'; pushedEvents tracking (finding 1) is also blocked behind it.",
    "fix": "Race setDoc against a timeout that fails the await so the retry loop engages, or enable persistent writes and treat pending writes as a distinct sync state.",
    "id": 84
  },
  {
    "title": "onSnapshot error kills the remote listener with no re-subscribe",
    "priority": "medium",
    "category": "error-handling",
    "locations": [
      "src/hooks/useUserData.ts:1185",
      "src/hooks/useUserData.ts:1222"
    ],
    "what": "subscribeUserState/subscribeExecutionState onError set status 'error' but never re-subscribe; Firestore listeners are dead after an error.",
    "risk": "Remote updates silently stop arriving while local writes continue — cross-device divergence only healed by re-sign-in.",
    "fix": "Re-subscribe in the existing foreground/online retry effect, or recreate the subscription on terminal listener errors.",
    "id": 85
  },
  {
    "title": "Post-sync refreshEvents failure reported as a sync failure",
    "priority": "low",
    "category": "error-handling",
    "locations": [
      "src/App.tsx:1240",
      "src/App.tsx:1278"
    ],
    "what": "await calendars.refreshEvents() runs inside the same try as the Google writes and tracking apply, so a list error surfaces 'Couldn't sync calendar' after a fully successful push.",
    "risk": "Misleading error prompts a redundant retry; user loses confidence in sync state.",
    "fix": "Wrap refreshEvents in its own try/catch (warn only) — the push outcome is already authoritative.",
    "id": 86
  },
  {
    "title": "Concurrent pushWithRetry loops share pushRetryTimerRef",
    "priority": "low",
    "category": "error-handling",
    "locations": [
      "src/hooks/useUserData.ts:971"
    ],
    "what": "Debounced push and flushExecutionNow can each enter pushWithRetry; both sleep on the same timer ref, so one loop's setTimeout overwrites the other's ref.",
    "risk": "Retry timers can't be reliably cancelled/cleared; writes still serialize so risk is delayed or doubled retry wakes, not corruption.",
    "fix": "Track retry timers per-invocation or funnel all pushes through a single dispatcher.",
    "id": 87
  },
  {
    "title": "setGroupEnabled drops calendarGuests",
    "priority": "high",
    "category": "correctness",
    "locations": [
      "src/hooks/usePlan.ts:324"
    ],
    "what": "setGroupEnabled rebuilds the group with an explicit field list that omits calendarGuests, so toggling a plan's enabled/collapsed state erases the synced per-calendar guest memory.",
    "risk": "User collapses and re-expands a plan; remembered Google Calendar invitees are silently lost and the next push pre-fills no guests.",
    "fix": "Build next via { ...g, enabled handling } instead of a hand-picked field list (same pattern as setGroupName/setGroupColor), or explicitly carry calendarGuests.",
    "id": 88,
    "status": "fixed",
    "fixedIn": "2b4e94b"
  },
  {
    "title": "duplicateGroup drops the group checkpoint",
    "priority": "medium",
    "category": "correctness",
    "locations": [
      "src/hooks/usePlan.ts:90"
    ],
    "what": "duplicateGroup copies tasks/name/color/enabled/anchor/calendarGuests but not checkpoint, contradicting SPEC.md:1652 ('checkpoint are copied').",
    "risk": "Duplicating a plan loses its saved 'default blocks'; the duplicated plan can't revert to the expected default.",
    "fix": "Extend createBlockGroup's input to accept checkpoint (or assign duplicate.checkpoint = source.checkpoint after creation).",
    "id": 89,
    "status": "fixed",
    "fixedIn": "79dcd29"
  },
  {
    "title": "applyCalendarSync replaces pushedEvents from a stale base",
    "priority": "high",
    "category": "sync-integrity",
    "locations": [
      "src/hooks/useUserData.ts:1604",
      "src/App.tsx:1219"
    ],
    "what": "syncGroupToCalendars builds on userData.pushedEvents captured at click time, then applyCalendarSync wholesale-replaces the array; concurrent remote push tracking (other device or a remote apply during the multi-second sync) is discarded and then propagated to Firestore.",
    "risk": "Lost PushedEvent rows on another device cause duplicate Google Calendar events and broken Update/Delete tracking.",
    "fix": "Merge events into prev inside setPushedEvents keyed on (calendarId, groupId, dayKey, eventId), mirroring the functional merge already used for pushSnapshots; same for applyCalendarDelete.",
    "id": 90,
    "status": "fixed",
    "fixedIn": "5a24c1f"
  },
  {
    "title": "Deleting a pushed plan orphans its Google Calendar events",
    "priority": "medium",
    "category": "sync-integrity",
    "locations": [
      "src/App.tsx:1017"
    ],
    "what": "handleDeleteGroup only confirms 'Delete this plan?' and removes the group; pushed Google events stay, and once the group is gone 'Delete from calendar' is unreachable.",
    "risk": "Stale block events remain on the user's Google Calendar permanently with no in-app way to remove them.",
    "fix": "Check hasPushedGroupOnDay before delete; either warn in the confirm dialog or run deleteGroupFromCalendar as part of the delete.",
    "id": 91
  },
  {
    "title": "updatedAt wall-clock gate can permanently drop remote writes",
    "priority": "medium",
    "category": "sync-integrity",
    "locations": [
      "src/hooks/useUserData.ts:1148"
    ],
    "what": "Snapshots apply only when remote.updatedAt > lastSyncedAtRef (local device clocks), and lastRemoteContentRef is updated even for skipped snapshots, so a clock-skewed device's write is never applied or revisited.",
    "risk": "Edits from a device with a slightly slow clock are silently ignored on all other devices — cross-device sync loss.",
    "fix": "Apply on contentChanged regardless of timestamp ordering, or stamp updatedAt with Firestore serverTimestamp.",
    "id": 92
  },
  {
    "title": "Unsynced local edits silently overwritten by remote apply",
    "priority": "medium",
    "category": "sync-integrity",
    "locations": [
      "src/hooks/useUserData.ts:797",
      "src/hooks/useUserData.ts:1293"
    ],
    "what": "applyRemote replaces plan via onRemotePlan unconditionally; edits inside the 2s debounce window are lost locally (not just remotely) and skipNextPushRef prevents any rewrite.",
    "risk": "A burst of edits loses the last ~2s of work whenever any remote snapshot lands; no user-visible indication.",
    "fix": "Track a local-dirty flag (pushPendingRef or last local-edit timestamp) and skip/defer whole-doc apply for fields with unsynced local changes, or at least log a diagnostic.",
    "id": 93
  },
  {
    "title": "Checkpoint drift includes alarm.disabled not in SPEC field list",
    "priority": "low",
    "category": "correctness",
    "locations": [
      "src/lib/tasks.ts:469",
      "SPEC.md:373"
    ],
    "what": "blockAlarmsMatch compares disabled along with pin/offset/sound/name; SPEC's documented drift list omits disabled while AGENTS.md includes it — docs and code disagree.",
    "risk": "Toggling a rule-level alarm off shows 'drifted'/Revert even though spec says it shouldn't count; confusing UX or stale spec.",
    "fix": "Either remove disabled from blockAlarmsMatch or update SPEC.md §4.6 to include it.",
    "id": 94
  },
  {
    "title": "removeGroup reuses last group's id, re-attaching stale push tracking",
    "priority": "low",
    "category": "correctness",
    "locations": [
      "src/hooks/usePlan.ts:68"
    ],
    "what": "Deleting the last group recreates a blank group with the same id, so retained PushedEvent/PushSnapshot rows for that groupId/dayKey attach to the new empty plan.",
    "risk": "Commit button shows 'Update' against an unrelated old push; next commit may delete the previous plan's Google events.",
    "fix": "Give the replacement group a fresh id; let old push rows prune naturally.",
    "id": 95
  },
  {
    "title": "Post-write baseline update can clobber remote-seeded baseline",
    "priority": "low",
    "category": "sync-integrity",
    "locations": [
      "src/hooks/useUserData.ts:926"
    ],
    "what": "pushNow sets lastDocFieldsRef to its written values after the write resolves; an applyRemote that ran mid-flight gets its baseline entries overwritten with stale values.",
    "risk": "Mostly a harmless extra echo push, but deleteField paths (e.g. legacy planArchive) could re-delete a field another device rewrote.",
    "fix": "Serialize baseline updates through userWriteChainRef or guard post-write baseline sets against newer applies.",
    "id": 96
  }
];
