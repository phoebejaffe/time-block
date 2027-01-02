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

**Maintaining this file:** add a rule only after the same mistake has
happened twice; delete rules that haven't prevented anything. Specialist
content lives outside this file: `ios/AGENTS.md` (loads automatically when
working under `ios/`), the `la-debug` skill, `FUTURE.md` for deferred
ideas, and `AGENTS.local.md` (gitignored) for machine-local notes.

## Boundaries — don't cross these

- **Never create, modify, stage, or commit `.env` files.** Enforced by
  `.devin/config.json` deny rules — if a write is blocked, don't retry it
  another way. Copying the existing `.env` into a new worktree (below) is
  the one sanctioned flow.
- **Never bulk-export Firebase user data** (`firebase auth:export`, full
  account dumps). To identify one user, use the targeted uid lookup in the
  `la-debug` skill.
- **Don't weaken or remove rules in `AGENTS.md`/`SPEC.md` on your own
  initiative.** Doc updates belong in the same change as the behavior they
  describe — if a rule looks wrong, flag it rather than silently rewriting.
- **Pushing to `production` deploys the site**
  (`.github/workflows/deploy.yml`). It's allowed, not blocked — but treat
  it as a release, not a routine commit.
- **Pushing to `staging` deploys the shared staging environment**
  (`.github/workflows/deploy-staging.yml`), including its backend functions,
  Firebase rules, and hosting. Treat it as a deployment, not a scratch branch.

## Communication

- Always show times in Pacific Time in user-facing replies, including when
  restating UTC log timestamps. Label the zone explicitly (for example,
  "3:01 AM PST").
- Do not include personal names or other PII in commit messages, PR titles
  or descriptions, or other public artifacts. Refer to people generically
  instead; when several users need distinguishing, use labels like "User 1".

## T3 Code thread title load marker

When running in T3 Code with thread-renaming tools available, mark expensive
local work in the current thread's sidebar title:

- As soon as one of these commands starts, prepend `🟡 ` to the thread
  title: `npm run test:e2e` (including direct `playwright test`),
  `npm run test`, `npm run test:ios`, or `npm run deploy:testflight`.
- Do not duplicate the dot if it is already present, and preserve the rest
  of the title exactly.
- As soon as the command exits — whether it passes, fails, or is interrupted —
  remove the dot. If overlapping marked commands are running, remove it only
  after the last one exits.

## Status markers — end replies with these

When a turn ends with shipped work, close the reply with one line per
action so the outcome is visible at a glance:

- Committed → `✨ Committed as <hash> on <branch>`
- Deployed (prod, staging, function, …) → `✅ Deployed to <environment>`
- Installed on a device → `📲 Pushed to the phone <phone name>` — only
  when the install succeeds and any attempted relaunch/open also succeeds.
- Partial device push → `🚨 Installed on <phone name>, but <failed step>:
  <reason>` — use this instead of the success marker when install succeeds
  but relaunch/open fails, and say what is needed to finish.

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
Settings (appearance, defaults, hidden calendars, calendar auto-sync default,
time step, undo windows, auto-end, alarm sound, Live Activity),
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
npm run dev      # foreground primary checkout on localhost:3410; on the supervised VM main answers at localhost:3411 and linked worktrees use localhost:3412-3418
npm run dev:plain # bypass the worktree dev wrapper and public-default injection
npm run build    # tsc -b && vite build (typecheck is part of the build)
npm run test     # unit tests + Playwright e2e
npm run test:unit # Vitest tests plus Node tests for server/laRotation.test.js
npm run test:e2e  # Playwright e2e tests only
npm run test:ios  # XCTest iOS tests on an available iPhone simulator (macOS/Xcode only)
npm run lint     # oxlint
npm run preview  # preview a production build
npm run ios:sync # build web bundle + copy into ios/
npm run ios      # sync + open in Xcode
npm run deploy:staging -- [ref] # fast-forward origin/staging to ref (default HEAD) and watch CI
npm run deploy:production # fast-forward origin/production to origin/main and watch CI
npm run ios:push -- [device] # sync + xcodebuild + devicectl install/relaunch; auto-selects one paired physical device
npm run ios:screenshots # build screenshot-demo bundle + capture validated iPhone/iPad simulator images
npm run deploy:testflight # sync + archive + upload to TestFlight with a timestamp build number
```

**iOS build/install/device notes** live in
[`ios/AGENTS.md`](ios/AGENTS.md) (loaded automatically when working under
`ios/`). The iOS app is a Capacitor (iOS 18+) wrapper around the same SPA.
Device install/test commands (`ios:push`, `test:ios`,
`deploy:testflight`) need macOS + Xcode; on a machine without them, check
`AGENTS.local.md` in the primary checkout for a documented delegation
path (for example, routing "push to my phone" to a paired Mac).

**App Store screenshot capture exists.** Use `npm run ios:screenshots` for
deterministic iPhone/iPad captures. It uses a tooling-only demo bundle with
seeded fictional data; edit the visible fixture in
`src/lib/screenshotDemoContent.ts`. See `ios/AGENTS.md` for capture details.

**Machine-local networking:** before changing or troubleshooting dev-port,
VM, Tailscale, or forwarding behavior, read `NETWORKING.local.md` in the
primary checkout when it exists (gitignored; use `git worktree list` to find
the primary checkout). It is the canonical map of this machine's
MacBook/VM/Tailscale setup. Update it in the same change whenever you alter
port ownership, forwarding, VM networking, LaunchAgents, or dev-server
supervision. Because this repo is public, keep machine-specific network
identifiers there rather than committing them.

**Working in a git worktree:** committed public client defaults live in
`dev-public.env`; the dev wrapper loads them only when the shell or local
`.env` has not supplied a usable value. They are public because every
`VITE_*` value ships in the client bundle — never put real secrets in them.
`.env` remains gitignored for personal overrides or a separate backend. When
you create a worktree for coding, install dependencies if needed and ensure
`npm run dev` has started its server before handing off (use a background
shell on machines where it runs in the foreground) unless the user asked
otherwise. In a linked worktree, the dev wrapper copies a missing `.env` from the main
checkout, reserves the lowest-numbered available port in the configured
worktree pool (default `3412`-`3418`, overridable with
`TIMEBLOCK_WORKTREE_PORT_BASE` or `~/.config/time-block/worktree-dev.json`),
and dev-only rewrites the served page title to `[branch] Time Block` without
editing app source. Browser-facing port `3411` is reserved for the VM main
checkout and must not be assigned to a feature worktree. Port `3410` is the
foreground main-checkout default outside the supervisor; on the MacBook, keep
`3411`-`3418` free for exact-port forwarding to the VM. If the machine also
configures a different `browserPortBase`, the wrapper prints the
browser-facing URL separately from the internal Vite port; always report the
browser-facing URL. Leases are sticky while their worktree exists and live
in `.git/worktree-dev-ports.json`; inspect them with
`node scripts/dev-server.js --list` and release the current worktree with
`node scripts/dev-server.js --release` after stopping any foreground server
you started. On the VM, a launchd supervisor
(`scripts/install-dev-supervisor.sh`) keeps main serving on `3411` and leased
worktrees serving on `3412`-`3418`, restarting them after crashes,
agent-shell exits, or a sustained Vite optimized-dependency failure. There,
`npm run dev` registers/refreshes the lease, waits for the independent server
to answer HTTP, and exits; do not expect it to remain running as a shell job.
Releasing the lease makes the supervisor stop that worktree's managed server.
Before telling the user a dev server is running, verify that `npm run dev`
reported `status: responding to HTTP` or independently check the URL with
`curl` — never infer availability merely because a command was started.
Report the URL when you start one. When you choose to put work on a branch or
in a worktree and that server is running, end the final assistant reply for
the user prompt with a compact status line naming the current branch or
worktree and its exact browser-facing dev-server URL. Do not make the URL a
Markdown link when the user is reading through a client that rewrites
loopback links (T3 Code does): the rewritten ephemeral proxy origin breaks
origin-sensitive auth such as Google sign-in. Put the URL in plain inline
code so the user can copy it exactly, and include tunnel instructions when
the dev machine is remote. Do not put the line at the beginning of replies or
repeat it around tool calls, intermediate updates, or other sub-turns. For
example:

```text
✨ Working on feature/example • Dev server: http://localhost:3412/
```

This makes parallel worktrees easy to inspect without filling the thread or
sending the user to a rewritten proxy origin.

## Linear tickets

User problem reports and planned work are tracked as Linear tickets in the
Time Block team, referenced by identifier (`TB-8`). Linear's GitHub
integration watches this repo: mentioning `TB-<n>` in a branch name, commit
message, or PR title/body links the work to the ticket, and the magic words
`fixes`/`closes`/`resolves TB-<n>` in a PR body move the ticket to Done when
the PR merges. When work you're doing addresses a known ticket — because the
user named it or you found the match — reference it in the PR body (magic
word when the PR fully resolves it, plain mention otherwise) and prefer
branch names that carry the id (`fix/tb-8-double-alarm`). The Linear MCP
server is configured for agents in the maintainer's environment: use it to
read ticket details when a prompt names a ticket, rather than asking the
user to paste the contents. Before starting implementation, state the ticket
identifier and a one-sentence description of the work, so revisiting the
agent chat makes the topic easy to identify. When implementation starts,
use the Linear MCP server to move the ticket to the team's first started
status (`In Progress`) before editing files, unless it is already started,
completed, or canceled. Do not move `In Review` tickets back to `In
Progress` while addressing review feedback. If the status update fails,
continue the work and report the failure in the final reply. In user-facing
chat replies, write ticket identifiers as clickable Markdown links —
`[TB-8](https://linear.app/phoebee/issue/TB-8)` — so the user can open the
ticket directly; keep plain `TB-<n>` text for commit messages, branch names,
and other git artifacts.

## Pull-request worktree cleanup

Temporary PR worktrees and branches are not artifacts to keep. When a PR you
own is merged, cleanup is part of completing the PR, not an optional extra:

- If you merge the PR yourself, clean up in that same turn after verifying
  the merge.
- After the merge is verified, update the primary checkout's local `main` so
  later work includes the remote change: first check that checkout is clean
  (use `git worktree list` to find it from a linked worktree), then run
  `git pull --no-rebase origin main` there. Do not discard or rebase away
  local `main`-only commits. If the checkout is dirty or the pull conflicts,
  stop and report it rather than forcing the update.
- In T3 Code, when a worktree-backed PR is waiting for someone else to merge,
  leave a PR watch running with `until: "merged"` before ending the turn; a
  settled chat does not clean anything up by itself. On the merge wake, clean
  up before settling again. If the host cannot watch through merge, say that
  automatic cleanup is not guaranteed instead of assuming it happened.
- Before deleting anything, verify that the PR is merged, no commits were
  added to the head branch after the merge, no other open or stacked PR still
  uses the branch, and the worktree has no uncommitted or untracked
  non-ignored files. Never clean up shared or deployment branches such as
  `main`, `production`, or `staging`.
- Cleanup order: stop any foreground dev server, release the worktree
  dev-port lease (`node scripts/dev-server.js --release` from that worktree),
  remove the worktree, delete the local branch, then delete the remote head
  branch. Remote branch deletion applies to ordinary PR branches even when a
  squash or rebase merge means the branch tip is not an ancestor of `main`;
  the merge-state and no-post-merge-commit checks above are the guard, not
  ancestry alone.
- When every guard passes, this exact cleanup is preauthorized; do not ask
  again. If any guard fails, stop and report what remains rather than forcing
  deletion.

The SPA deploys to GitHub Pages automatically when `production` is pushed,
which triggers `.github/workflows/deploy.yml`. Pushing `staging` triggers
`.github/workflows/deploy-staging.yml`, which deploys the staging backend,
Firestore/Storage rules, and Firebase Hosting after the same lint/unit/e2e
gates. Use `npm run deploy:production` or `npm run deploy:staging -- [ref]`
rather than hand-computing the branch push: the shared script fetches refs,
refuses non-fast-forwards, pushes the exact commit, and watches the matching
workflow unless `--no-wait` is supplied. Both workflows can also be run
manually with `workflow_dispatch`; pushing to `main` alone deploys neither
environment. `scripts/staging-deploy.sh` is the lower-level backend/rules/web
deploy implementation invoked by the staging workflow and is still useful for
manual infrastructure iteration.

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
| `usePlan` | `src/hooks/usePlan.ts` | In-memory CRUD for the Plan (groups/tasks) — the local editing buffer, plus `localEditRevision` distinguishing local mutations from remote replacement |
| `useCalendarAutoSync` | `src/hooks/useCalendarAutoSync.ts` | Thin React binding for plan-day calendar writes: supplies rendered state, transactionally applies write mutations, and owns pointer/close signals |
| `useUserData` | `src/hooks/useUserData.ts` | Everything synced via Firestore: plan (via a callback into `usePlan`), block library, archived plans, settings, saved calendar users, target calendar id, push history + calendar auto-sync settings, executing group id + execution owner |
| `useRunAlarms` | `src/hooks/useRunAlarms.ts` | Thin React binding for per-block run alarms; `src/lib/runAlarmScheduler.ts` owns the device-local state machine and serialized scheduling lifecycle |
| `useNotice` | `src/hooks/useNotice.ts` | Bottom-of-screen toast state |
| `useSidebarWidth` / `useMobileSplit` | `src/hooks/*` | Persisted desktop sidebar width / mobile split percentage |
| `useCalendarZoom` / `useFitEnabledPlans` / `useTaskStackDrag` | `src/hooks/*` | Calendar-only interaction helpers (pinch/scroll zoom; scroll/zoom-out when a plan becomes enabled; drag-a-whole-stack visuals) |

Domain model + pure logic (no React) lives in `src/lib/`:

| File | Contents |
| --- | --- |
| `src/lib/tasks.ts` | `Task`, `BlockAlarm`, `BlockGroup`, `BlockGroupCheckpoint`, `BlockLibrary` types; stack resolution (`resolveStack`); floating/pinned occurrence-day helpers; plan/group/task/checkpoint mutators; execution helpers (`prepareGroupForExecution`, `isGroupExecutableNow`, auto-end); date/formatting helpers |
| `src/lib/blockAlarms.ts` / `src/lib/alarmSounds.ts` / `src/lib/runAlarmScheduler.ts` | Pure alarm resolution/labels/filtering; bundled alarm sound catalog + default/override resolution; serialized owner-device scheduling state machine |
| `src/lib/iosAlarms.ts` / `src/lib/alarmRunStorage.ts` / `src/lib/deviceIdentity.ts` | iOS run-alarm payloads, AlarmKit/local-notification reconciliation, Delay 5 target selection; owner-local run record; installation/device identity |
| `src/lib/userSettings.ts` | Synced `UserSettings` (`users/{uid}.settings`): defaults, time step (1/2/5/15 min), undo seconds, auto-end hours, default alarm sound, Live Activity toggle, hidden calendar ids, calendar auto-sync-on-by-default preference |
| `src/lib/planArchive.ts` | Archived plans + folders (`PlanArchive`); search, duplicate, move, reorder |
| `src/lib/savedCalendarUsers.ts` | Address book (`SavedCalendarUser`) and per-calendar guests (`CalendarGuest`); normalize/merge/partition/label helpers |
| `src/lib/calendarApi.ts` | Google Calendar API calls (list/create/update/delete), writable-calendar filter, and the push/sync algorithm (`syncTasksToCalendar`, `deleteGroupFromCalendar`) |
| `src/lib/calendarAutoSync.ts` | Synced per-plan-day auto-sync settings, target/fingerprint helpers, and the debounced/serialized write coordinator used as internal machinery |
| `src/lib/planCalendarWrites.ts` | Deep plan-day Google Calendar write protocol: manual commit/delete and automatic-sync intents, occurrence targeting, write serialization, tracking mutation, event refresh, and automatic-write feedback |
| `src/lib/calendarFit.ts` | Enabled-plan time range + scroll/zoom-out fit math for the time grid |
| `src/lib/pushedEvents.ts` | `PushedEvent`/`PushSnapshot` tracking — what's been pushed to Google, for idempotent "Add"/"Update" and drift detection |
| `src/lib/google.ts` | Session facade: web = GIS/`gapi` + OAuth exchange + refresh/scope logic; iOS branches to `googleIos.ts`; degraded-session classification |
| `src/lib/googleIos.ts` / `src/lib/platform.ts` | iOS native Google sign-in backend (capgo social-login plugin); platform detection |
| `src/lib/widgetSnapshot.ts` | v1 snapshot contract for the widget/Live Activity — resolved absolute block and passive-widget occurrence rollover times |
| `src/lib/nativeBridge.ts` / `src/hooks/useNativeBridge.ts` | `TimeBlockBridge` Capacitor plugin wrapper; pushes snapshots, drives Live Activity + notifications, drains the native pending-action queue |
| `src/lib/blockNotifications.ts` / `src/lib/iosNotifications.ts` | Desired block alerts (pure) + LocalNotifications reconcile/action wiring |
| `src/lib/billing.ts` | Runs-per-month meter + `pro` entitlement + storefront-gated checkout link (soft prompt only) |
| `src/lib/firebase.ts` / `src/lib/userDataSync.ts` | Firebase init + the Firestore read/write for the per-user sync document |
| `src/lib/problemReports.ts` | In-app problem reports: attachment upload to Firebase Storage, create-only Firestore report with consented diagnostics, backend triage-ticket filing |
| `src/lib/errors.ts` / `src/lib/notice.ts` | Error-message normalization; toast/notice types + undo duration helpers |
| `src/lib/changelog.ts` | `CHANGELOG_ENTRIES` (user-facing changelog) + week/day grouping + the What's-new modal's open flag |

UI components live in `src/components/`; the two big ones are
`TaskSidebar.tsx` (the whole "Plan" panel: groups, tasks, checkpoints,
modals, block-library picker, archived plans, block ··· menus) and
`CalendarView.tsx` (FullCalendar wiring, event rendering/labels, the
stack-drag visual). Notable modals/sheets: `SettingsModal.tsx` (synced
prefs), `SettingsMenu.tsx` (app menu + opens settings/library/help/report-problem),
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
- **Anchor dates are floating templates unless `pinned: true`.** Sidebar and
  calendar occurrence state must use `projectGroupsForCurrentOccurrence`;
  the calendar renders only the current pinned/executing occurrence or the
  floating template's now-inferred occurrence (including its overnight
  spillover), never copies of the template on every viewed day. Calendar
  commit/delete must share `resolveCalendarActionTarget`, so actions target
  the same pinned-or-now-inferred occurrence independent of calendar
  navigation. Pins expire one hour after the resolved occurrence end unless
  the run is still active.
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
  flips to Starts if needed and marks the anchor `pinned: true` for the
  occurrence `now` belongs to, using the same inference
  `isGroupExecutableNow` uses (including overnight previous-day starts), so
  Start eligibility, stop/restart, and auto-end agree. A run auto-ends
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
  Add to block library / Delete live in a per-block ··· menu (`TaskBlockMenu` in
  `TaskSidebar.tsx`). Optional `Task.note` is pushed as the Google Calendar
  event description (above the Time Block stamp). `Task.color` is an
  optional per-block overlay color (in-app only — never pushed to Google);
  unset blocks inherit the group color everywhere (calendar, sidebar dot,
  Live Activity/widget). The shared preset swatch grid is `ColorSwatchGrid`
  in `src/components/ColorSwatchGrid.tsx`; preset hexes live in
  `src/lib/colors.ts` (`PLAN_COLOR_PRESETS`, `BLOCK_COLOR_PRESETS`).
- **Firestore sync is last-write-wins at the per-field level** (one doc
  per user at `users/{uid}`; writes merge only fields whose serialized
  content changed against a baseline). Incoming snapshots apply whenever
  their content differs from what was last applied or written — never gate
  on the writer's `updatedAt` clock, which would drop clock-skewed peers'
  real edits. Local edits debounce
  ~2s before writing. Archived plans live in a separate Firestore fragment
  (`users/{uid}/fragments/planArchive`), lazy-loaded when the archive modal
  opens — not on initial sign-in. Home stays the live stack; Duplicate plan clones
  with new ids (push history does not come along).
- **Comments are rare and explain why, never what.** Existing code favors
  short comments only where intent/trade-offs aren't obvious — match that
  style. Banned: narration that restates the code (`// increment counter`),
  diff-relative or change-history comments (`// renamed from X`, `// NEW:`,
  `// per review`), and task-context comments (`// for the X bug`) that go
  stale the moment the task lands.

## Relocated docs

- **iOS layout + Live Activity internals** → [`ios/AGENTS.md`](ios/AGENTS.md)
  (loads automatically when working under `ios/`)
- **Debugging `la` seam pushes** → the `la-debug` skill — `/la-debug`
  (`.devin/skills/la-debug/SKILL.md`)
- **Supporter prompt scaffolding (disabled)** → [`FUTURE.md`](FUTURE.md)
- **Branch-stack view (`gt ls`)** → `AGENTS.local.md` (gitignored,
  machine-local)
- **MacBook/VM/Tailscale dev networking** → `NETWORKING.local.md` in the
  primary checkout (gitignored, machine-local)

## Privacy policy and terms

When a change affects what data is collected, synced, stored, transmitted,
retained, or deleted — or which service providers process it — update
`public/privacy.html` in the same change. Update `public/terms.html` when
user rights, deletion instructions, or service commitments change, and
refresh the "Last updated" date on either page when editing it.

## User-facing copy

Use these rules for copy people read in the app, including **What's new**
entries and **How Time Block works**:

- Lead with the concrete user benefit: say what someone can do, see, or
  expect before explaining how it works. Use plain language and terms
  visible in the app; translate internal shorthand (such as "cold start,"
  "topmost," or device ownership) instead of exposing implementation
  details.
- Keep the tone direct and reassuring. Avoid metaphors or slang that make
  the outcome less clear, and keep each piece of copy focused on its main
  benefit. Prefer concise sentences; leave out mechanics that don't help
  someone understand or use the feature.
- Write for someone who never reads commit logs: name what they tap
  ("the block editor", "Settings › Running Plans"), not the mechanism.

## Changelog

User-visible changes get a line in `CHANGELOG_ENTRIES`
(`src/lib/changelog.ts`), shown in the **What's new** modal (app menu, or
the "App updated" toast's action button). Follow the user-facing copy rules
above. Conventions:

- `kind: 'feature'` is a user-facing change — a short bold `title` plus
  explanatory `text`.
- `kind: 'fix'` entries are a single untitled line, rendered much
  smaller under a **Fixed** heading within the same section.
- Use a polished consumer-product voice: confident, warm, and concise,
  never cute or salesy. Titles name the outcome in a few scannable words.
  Simple changes need one sentence; complex changes can use two short
  sentences, rarely three. Describe only user-visible behavior, name
  visible controls, and leave out implementation mechanics unless the
  person can act on them. Fixes say what now works in one line. The comment
  at the top of `src/lib/changelog.ts` has examples.
- Fold repeat tweaks to the same feature or fix into a single entry —
  don't list every iteration of the same work. If development spans
  several consecutive days, collapse the day-by-day notes into one entry
  dated the final day the feature was worked on. Several small usability
  improvements landing together can become one `feature` entry ("…polish").
- Grouping is automatic: entries cluster into "Week of …" sections, and a
  week with ≥8 entries splits into per-day sections — just set `date`
  (`YYYY-MM-DD`, newest first).
- Add an entry whenever you finish user-visible work ("if it makes
  sense"); skip internal-only changes (refactors, test/deploy plumbing).

## Before you finish a change

1. Run `npm run build` (typecheck) and `npm run test` **on the final
   diff** — a green run from before your last edit doesn't count; run
   `npm run lint` for anything touching React/JSX. Never weaken, skip, or
   delete a test to make it pass — report the failure instead.
2. If you changed a data shape, interaction, or added/removed a feature,
   update `SPEC.md`'s corresponding section(s).
3. If the change is user-visible, add a `CHANGELOG_ENTRIES` line (see
   Changelog above).
4. Check `git status`/`git diff` for uncommitted work already in the tree
   before assuming the working directory matches the last commit — this
   repo sometimes has in-progress changes from other sessions.
5. Commit completed changes by default unless the user says otherwise.
   Before committing, review `git status`/`git diff` and avoid including
   pre-existing or unrelated changes; if the tree is too entangled to
   isolate your work safely, leave it uncommitted and explain why.
