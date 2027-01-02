# Time Block — Application Specification

This document describes the "Time Block" application in enough detail that it
could be rebuilt from scratch. It covers what the app does, its data model,
architecture, external integrations, and UI/interaction behavior. It
deliberately omits exact visual styling (colors, spacing, fonts) beyond
what's needed to understand structure and behavior.

## 1. Purpose / elevator pitch

Time Block is a single-page web app for **time-blocking your day**. A user
signs in with Google, sees an overlay of their real Google Calendar events on
a day/week grid, and drafts one or more ordered lists of "blocks" (tasks with
a title and a duration) in a sidebar. Each list ("plan") is anchored
to a single time — either "this plan **starts** at 9:00am" or "this plan
**ends** at 5:00pm" — and the app lays the blocks out sequentially,
back-to-back, from that anchor. The user can drag the whole stack around on
the calendar, reorder/edit/delete individual blocks, reorder whole plans,
save a plan's blocks as a "default" checkpoint and revert back to it later,
maintain a personal library of reusable blocks, and — when
ready — push ("Add to calendar" / "Update") the resolved blocks as real
events onto a chosen Google Calendar. The plan and all related settings sync
in real time across devices via a cloud database (Firestore), keyed by the
signed-in user.

Sign-in is mandatory; there is no local-only/anonymous mode. The app is a
Vite + React + TypeScript SPA with no server-rendered pages, plus one tiny
stateless backend function used only to keep the OAuth client secret out of
the browser.

## 2. Tech stack

- **Build tool / framework:** Vite, React 19, TypeScript, strict mode.
- **Calendar UI:** FullCalendar (`@fullcalendar/react` + `timegrid` +
  `interaction` plugins) — a `timeGrid`-based day/3-day/week view.
- **Auth:** Google Identity Services (GIS) `oauth2.initCodeClient` popup flow
  (authorization-code grant) + `gapi.client` for calling the Calendar API.
- **Cross-device sync backend:** Firebase Authentication (sign-in with
  Google credential) + Cloud Firestore (one document per user).
- **Token-exchange backend:** a minimal stateless HTTP function (deployable
  as a Google Cloud Function / Cloud Run service) that holds the OAuth
  client secret and exchanges/refreshes/revokes tokens on behalf of the SPA.
- **Testing:** Vitest + `happy-dom`.
- **Linting:** oxlint.
- **No CSS framework** — plain hand-written CSS (one global stylesheet) with
  CSS custom properties for a couple of dynamically-controlled layout values
  (sidebar width, calendar zoom, run-tray dock height).
- **No routing library** — the app is a single view; there is no client-side
  router.
- **Installable (PWA icon):** the HTML shell links a web app manifest and
  PNG icons derived from the header brand mark (gradient green square with
  faint vertical stripes) so Add to Home Screen / install uses that mark.
  There is no service worker required for the icon itself.
- **No app-level global state library** (no Redux/Zustand/etc.) — state is
  composed from several custom React hooks, wired together in one top-level
  component.

## 3. High-level architecture

The app is one root component that composes several independent hooks, each
owning one concern, and passes their state/handlers down to two main child
components (a sidebar and a calendar view):

- `useGoogleSession` — Google OAuth session lifecycle (sign in/out, token
  restore/refresh, "ready"/"busy"/"error" flags).
- `useCalendarEvents` — loads the list of the user's Google Calendars and the
  events visible in the calendar's current date range; tracks which
  calendars are toggled visible.
- `usePlan` — in-memory CRUD for the "Plan" (the ordered `BlockGroup`s the
  user is editing; the UI calls each one a plan). This is *not* persisted
  directly; it's the local editing buffer that gets mirrored to/from the
  cross-device store.
- `useUserData` — owns everything that must sync across devices: the Plan
  (via a callback into `usePlan`), the block library, archived plans, the
  chosen "target calendar" for pushing, and calendar-push history. Uses a
  Firestore real-time listener plus a debounced writer.
- `useNotice` — small toast/snackbar state (success/error/info messages,
  optional "Undo" action button, optional auto-dismiss countdown).
- `useSidebarWidth` — persists (to `localStorage`) and exposes the user's
  chosen sidebar width on desktop.
- `useCalendarZoom`, `useTaskStackDrag` — calendar-only interaction helpers
  (pinch/ctrl-scroll zoom of the time grid; visually shifting a whole block
  stack together while one block in it is being dragged).

Two data domains are kept deliberately separate:

1. **Cross-device data** (synced via Firestore): the Plan (`BlockGroup`s,
   their tasks/anchors, and each group's optional saved checkpoint), the
   block library, archived plans, the chosen target calendar id, and the
   history of what's been pushed to Google Calendar (so the app can tell
   "Add" from "Update" and detect drift).
2. **Device-local data** (kept in `localStorage`, never synced): whether the
   browser remembers the Google session, the sidebar width, whether the
   mobile calendar pane is hidden, and the mobile plan/calendar split. A
   couple of legacy/local-only keys exist purely as one-time migration
   sources into Firestore for users who used an older, pre-sync version of
   the app (safe to omit in a rebuild).

## 4. Domain model

### 4.1 Task (a "block")

```ts
type BlockAlarmPin = 'start' | 'middle' | 'end'

type BlockAlarm = {
  id: string               // uuid/stable within the task copy
  pin: BlockAlarmPin
  offsetMinutes: number    // signed integer, clamped to ±24h
  soundId?: string         // concrete bundled or custom- sound; omitted
                            // legacy/imported rows use the synced default
                            // alarm sound
  name?: string            // optional label; becomes the fired alert's title
  disabled?: boolean       // true = rule is kept but suppressed until re-enabled
}

type Task = {
  id: string               // uuid
  title: string
  durationMinutes: number  // integer >= 1
  alarms?: BlockAlarm[]    // optional run cues; omitted when empty (§4.10)
  empty?: boolean          // true = "spacer": reserves time in the stack but
                            // is never sent to Google Calendar
  delay?: boolean          // true = "I got delayed" spacer (implies empty);
                            // identified by this flag, not by title
  disabled?: boolean       // true = omitted from stack layout / calendar /
                            // push (as if not in the group); crossed out in
                            // the sidebar; included in checkpoints
  done?: boolean           // finished during execution; not in checkpoints;
                            // cleared when execution ends
  note?: string            // optional; trimmed; omitted when blank;
                            // pushed as the Google Calendar event description
  location?: string        // optional; trimmed; omitted when blank;
                            // pushed as the Google Calendar event location
  color?: string           // optional per-block overlay color (hex); inherits
                            // the group color when unset; never sent to Google
}
```

- Duration is always rounded to a positive integer minute count; the UI
  nudges it in 5-minute steps (arrow keys, or by "scrubbing" — see §7).
- Wherever the app presents a block's title, a blank or whitespace-only
  stored title renders as italic lowercase "untitled". The stored title
  remains blank.
- **`alarms`** are optional planning data for run-time cues (§4.10). A block
  can carry several alarms, each pinned to its start, exact midpoint, or end
  with a signed minute offset. They synchronize with the block everywhere the
  block is copied, are editable on web and iOS (including in the block
  library), and never become Google Calendar events or part of the
  calendar-push fingerprint. An individually disabled alarm rule stays with
  the block but does not resolve, render as a calendar alarm line, or
  schedule until re-enabled.
- An "empty" task is a placeholder that still consumes time in the stack
  layout (e.g. a deliberate gap). It's still rendered as an event on the
  in-app calendar overlay — with desaturated/muted colors and a reduced
  style in the sidebar row — so the gap is visible, but it is always
  skipped/removed when syncing to Google Calendar (§4.8, §8.5).
- A **delay** task (`delay: true`, always also `empty`) is created by
  **I'm delayed** while a run is active (§7.9). On a start-anchored stack
  (running locks Starts), inserting empty time pushes later blocks later.
  Changing a delay's duration may show an "Undo" toast (§7.6) that restores
  the prior tasks. Delays are tracked by the `delay` flag, not by matching
  the title "Delay".
- A **disabled** task (`disabled: true`) stays in the group's ordered list
  (and in checkpoints) but consumes no stack time — later blocks close the
  gap. It is crossed out and recessed onto a muted grey row background in
  the sidebar, omitted from the in-app calendar overlay, and
  skipped/removed on Google Calendar sync like an empty
  spacer. Toggle via the disable icon on the block row (§7.3).
- **`done`** marks a block finished during execution (§7.9). It starts unset
  (pending). It is not part of checkpoints and does not affect calendar push.
  Ending execution clears `done` on that group's tasks.
- **`note`** is optional free text on the block. Blank/whitespace is stored
  as omitted. It is included in checkpoints, the block library, archive,
  and duplicate. On Google Calendar push (§8.5.1) it becomes the event
  **description** (above the fixed "Added via Time Block…" stamp). Empty
  and disabled blocks are still never pushed, so their notes stay in-app
  only. Edit via **Add note** / **Edit note** on the block ··· menu, or
  the inline editor's ··· menu (§7.3).
- **`location`** is optional free text on the block, treated exactly like
  `note` for storage (trimmed; blank stored as omitted; included in
  checkpoints, the block library, archive, and duplicate). On Google
  Calendar push (§8.5.1) it becomes the event **location**. Edit via
  **Add location** / **Edit location** on the block ··· menu, or the
  inline editor's ··· menu (§7.3).
- **`color`** is an optional per-block overlay color (hex). When set, it
  replaces the group color for that block's calendar event, the row's color
  dot, and its Live Activity/widget tint; unset blocks inherit the group
  color (§4.3). It is included in checkpoints, the block library, archive,
  and duplicate; like the group color it is never sent to Google Calendar.
  Set via the color dot on the block row (§7.3), the block library row, or
  the inline editor's Color swatch row (§7.3).

### 4.2 StackAnchor

```ts
type StackAnchor = {
  kind: 'start' | 'end'
  at: string  // ISO datetime
  pinned?: boolean  // true: `at`'s date is one concrete occurrence;
                    // absent: `at` is a reusable wall-clock template
  pinnedAt?: string // ISO timestamp of when the pin was placed; a pin set
                    // after its occurrence already expired stays current
                    // until unpinned (see §4.5)
}
```

Defines how a group's tasks are laid out in time (see §4.4) and whether the
anchor's date is a floating template or a pinned occurrence day (see §4.5).

### 4.3 BlockGroup

```ts
type BlockGroup = {
  id: string
  tasks: Task[]
  anchor: StackAnchor
  name?: string            // shown as the label when collapsed
  color?: string           // hex or CSS color, used for the group's calendar
                            // event fill (never sent to Google Calendar)
  enabled?: boolean        // default true; false = collapsed in the sidebar
                            // and hidden from the
                            // in-app calendar overlay (its tasks are *not*
                            // deleted, and existing Google Calendar events
                            // pushed for it are untouched)
  checkpoint?: BlockGroupCheckpoint  // saved "default" blocks; see §4.6
  intendedEndAt?: string   // ISO; intended stack end while executing (§7.9);
                            // cleared when execution ends; not in checkpoints
  calendarGuests?: Record<string, CalendarGuest[]>
                            // last invited guests per Google calendar id;
                            // not in checkpoints; copied on duplicate/archive
}

type CalendarGuest = {
  email: string
  name?: string            // from the address book at selection time
}
```

A "Plan" is `{ groups: BlockGroup[] }` — the live **Home** stack. The UI
calls each `BlockGroup` a **plan**; the TypeScript `Plan` type is the Home
stack of those plans. This document keeps the code names (`BlockGroup`,
`Plan.groups`) in technical descriptions; quoted UI labels use “plan.”
There is always at least one group; the UI never allows deleting or archiving
the last remaining Home group. Archived whole-group templates live in a separate
synced `planArchive` field (§4.9), not inside `groups`. Groups are edited
independently — each has its own anchor, its own enabled state, its own
checkpoint, and its own push history — and can be reordered top-to-bottom in
the sidebar via explicit "Move up"/"Move down" menu actions (there is no
group drag-to-reorder; that's reserved for tasks within a group and blocks
within a library category — see §7.8).

### 4.4 Resolving a stack (turning tasks into concrete times)

Given a group's `tasks` (ordered array) and its `anchor`, compute concrete
start/end `Date`s for every task ("resolve the stack"):

- If `anchor.kind === 'start'`: the first task begins at `anchor.at`; each
  subsequent task begins exactly when the previous one ends (no gaps, no
  overlaps) — a forward pass.
- If `anchor.kind === 'end'`: the *last* task ends at `anchor.at`; walk
  backward so each task ends exactly when the next one begins — a
  backward pass.
- **Disabled** tasks keep their slot in the resolved array but contribute
  zero duration (`start === end` at the current cursor), so neighboring
  active tasks abut as if the disabled block were absent.

This resolution is pure and recomputed on every render from `tasks` +
`anchor`; concrete times are never stored per-task.

### 4.5 Floating templates and pinned occurrence days

The anchor's `at` stores a full ISO datetime, but an **unpinned** anchor
(`pinned` absent) is a reusable wall-clock template: only its clock time is
semantic. The calendar renders a floating group's stack only for the single
now-inferred occurrence described below, not by copying the template onto
each viewed day. One Day-view refinement follows from overnight spillover
(§8.3): when that occurrence intersects the continuous time grid it renders
in full, so an overnight occurrence can appear as next-day spillover on its
starting day and as previous-day spillover on the following day. That is the
same occurrence crossing midnight, never a repeated daily instance. The
sidebar, editing, execution inference, calendar rendering, and push
bookkeeping all use the single pinned-or-now-inferred occurrence described
below, independent of the viewed day. Browsing the calendar therefore changes
what is visible, never which occurrence an action targets. Editing the time
or dragging the stack still persists the resulting datetime for
compatibility, but the date portion of an unpinned anchor does not make the
plan specific to that date. Default: a new group uses the Settings default
anchor (Starts/Ends + time; factory default is "ends at 9:00am today").

A **pinned** anchor (`pinned: true`) names one concrete occurrence: the same
clock time on the pinned local calendar day. While the pin is current, the
group renders on that occurrence instead of the template's inferred day,
and execution, restart, widget/Live Activity resolution, and Google Calendar
Add/Update/Delete all use the pinned occurrence. Manual pinning moves the
anchor's clock time onto the chosen local day; unpinning clears only the
pin. Unpinning during an active run does not remap that run mid-flight —
execution itself is concrete — but no pin remains after the run ends. Editing
a pinned anchor's time or dragging its stack moves that same
concrete occurrence (including across midnight/days). Editing an unpinned
anchor remains a template edit and does not implicitly pin it.

A pin is current while the group has `intendedEndAt` (an active run never
loses its pin), and otherwise through the occurrence's currently resolved
end plus one hour. Delaying or editing blocks therefore moves expiry with
the occurrence end. An empty group has no end to expire against, so its pin
remains until blocks give it one. A pin placed after that expiry had
already passed — pinning a past day to view or update an earlier plan — is
a deliberate back-dated pin instead: `pinnedAt` records when the pin was
placed, and it stays current until manually unpinned rather than expiring
on arrival. After expiry the stored flag may remain in the synced document,
but the group is treated as floating again and derived view copies strip
the flag.

When the app needs the occurrence an unpinned template currently refers to —
for calendar rendering, the sidebar occurrence chip and push state,
execution starts, or Google Calendar Add/Update/Delete — it infers which
daily occurrence of that wall clock `now` refers to. It
builds candidates on the surrounding local calendar days needed to cover
the stack duration rather than trusting any stale stored date. Active,
imminent, and recently ended occurrences win: the nearest occurrence from
one hour before its start through one hour after its end is chosen. If
`now` is outside all of those windows, inference chooses the next upcoming
occurrence. Thus at 23:00 an "ends at 08:00" template infers tomorrow
morning even when tomorrow's stack start is still more than an hour away.
This inference does not widen Start eligibility, which remains limited to
the occurrence window described in §7.9. An early Ends anchor may resolve
to a start on the previous local day, and a late Starts anchor may resolve
to an end on the next local day.
Execution then flips the group to Starts if needed, preserves the resolved
stack position, and marks the anchor `pinned: true`, so stopping and
restarting after midnight still targets the original occurrence. The concrete
execution occurrence is not remapped again at midnight.

Toggling Starts/Ends keeps the resolved stack on the same calendar times
(§6.3) and preserves the pin. For a stack that crosses local midnight the
flipped anchor lands on the neighboring local day — in that case the
calendar view follows the anchor to its new day (start→end steps a day
forward, end→start a day back) rather than letting the displayed stack jump
a day. Editing the anchor's clock time directly does not move the view.

Pins are occurrence-specific rather than reusable template data. Duplicating
a group or restoring an archived plan produces an unpinned floating copy;
checkpoints store only anchor kind/clock time, not pin state. Reverting a
pinned group to its checkpoint keeps the current pinned day while adopting
the checkpoint's blocks, anchor kind, and clock time.

### 4.6 Block-group checkpoint (save/revert a group's "default" blocks)

```ts
type BlockGroupCheckpoint = {
  tasks: Array<{
    title: string
    durationMinutes: number
    empty?: boolean
    delay?: boolean
    disabled?: boolean
    note?: string
    alarms?: BlockAlarm[]
    location?: string
    color?: string
  }>
  savedAt: string  // ISO
  anchor?: StackAnchor  // saved with newer checkpoints; omitted on legacy ones
}
```

Each group may hold at most one checkpoint (stored inline on the
`BlockGroup`, not as a separate collection) — a snapshot of "the canonical
version of this group's blocks" that the user can always get back to after
making one-off adjustments (e.g. a daily routine that gets tweaked day to
day but should be easy to reset).

- **Save as default** / **Update default** snapshots the group's current
  tasks (title, duration, `empty`/`delay`/`disabled` flags, `note`, alarm
  rules, `location`, `color`, and order — no task ids) and its current anchor (kind + datetime) as the checkpoint,
  overwriting any previous one. The menu label is **Save as default** when
  there is no checkpoint yet, and **Update default** once one exists
  (including when offering an update after drift).
  Updating an existing checkpoint asks for confirmation via a native dialog
  first. Only offered while the group is enabled, and only when there either
  is no checkpoint yet or the current group has "drifted" from it.
- **Drift** is computed by comparing the group's current tasks against the
  checkpoint's tasks, in order, by title/duration/empty-state/delay/disabled/`note`/`location`/`color`
  and alarm pin/offset/sound/name/disabled (task and alarm ids ignored;
  differing lengths always count as drifted), **and** — when
  the checkpoint includes an `anchor` — by comparing anchor `kind` and local
  clock time (`HH:mm`). Changing Starts/Ends or the anchor time therefore
  shows Revert. Legacy checkpoints without `anchor` only compare tasks.
  While drifted, an inline **Revert** button (with its own icon) appears in
  the group footer — a one-click
  shortcut that replaces the group's tasks wholesale with fresh copies (new
  ids) rebuilt from the checkpoint and restores the saved anchor kind/clock
  time when present — keeping the group's current pinned day if it has one
  (§4.5) — without opening the menu. Reverting is treated as a deliberate
  reset of the calendar projection too: it cancels any pending automatic
  write and removes the current concrete instance's `CalendarAutoSync` row
  (§8.5.2), so calendar events are not rewritten automatically to the
  checkpoint. The user can still run Update manually and re-enable auto-sync
  if desired; undoing the revert restores the prior plan but does not restore
  the removed auto-sync row.
- Both saving and reverting show an "Undo" toast (§7.6) that restores the
  exact previous state (the prior checkpoint, or the prior task list and
  anchor, respectively) if clicked.

### 4.7 Block library (reusable individual blocks, organized by category)

```ts
type SavedBlock = { id: string; title: string; durationMinutes: number; empty?: boolean; note?: string; alarms?: BlockAlarm[]; location?: string; color?: string }
type BlockLibraryCategory = { id: string; name: string; blocks: SavedBlock[] }
type BlockLibrary = { categories: BlockLibraryCategory[]; updatedAt: string }
```

A separate, user-managed catalog of individual reusable blocks (distinct
from a group's checkpoint, §4.6 — a library block gets appended to whatever
group you're editing, one or many at a time, rather than replacing/
restoring the whole list). When no block-library data exists for an
account, it starts with three ordinary starter categories in this order:
**Morning** (Wake 15m, Slow wake 30m, Morning hygiene 10m, Work out 30m,
Shower 15m, Long shower 25m, Post-shower 10m, Get dressed 10m, Make
breakfast 15m, Eat breakfast 15m, Time block for the day 10m, Drive to work
25m, Carpool 35m), **Work** (Email & messages 20m, Meeting (30m) 30m,
Meeting (60m) 60m, Quick task 15m, Deep work 60m, Focus work 45m, Lunch 30m,
Break 15m, Wrap up 15m, Walk to car 5m), and **Evening** (Drive home 30m,
Carpool 40m, Evening walk 20m, Make dinner 30m, Eat dinner 20m, Clean up
dinner 15m, Chores 20m, Family time 45m, Personal project 30m, Dregs and
teeth 15m, Evening tidy 15m, Wind down 30m, Read 30m, Time block for
tomorrow 10m, Sleep (7h) 7h, Sleep (8h) 8h).
The starter order follows a typical daily sequence; the categories and
blocks have no special protection once created. Users create categories,
add/edit/delete/reorder blocks within a category via drag, and
rename/reorder/delete whole categories, from a dedicated "Block library"
modal (opened from the sidebar footer or the app
menu). Each saved block row is draggable as a whole: a click on its title or
duration opens editing, while a drag reorders within a category or moves the
block between categories, including empty categories. Short vertical touch
swipes remain normal list scrolling. A plan-row **Add to block library** menu item can also copy the
current block (title/duration/`empty`/`note`/alarm rules/`location`/`color`) into a category at a precise position chosen from the expandable whole-library view. When adding
blocks from the library into a group, the user multi-selects blocks (in the
picker they're numbered in selection order) and they get appended to the
group in that order as brand-new `Task`s (fresh task ids, including any `note`,
`location`, and deep-copied alarm rules). Library rows (and the picker) show
a note icon when the saved block has a note and a pin icon when it has a
`location`; hovering an icon shows the text. They
likewise show a small amber bell icon when the saved block has alarms, using the
same bottom-right overlapping count when there is more than one. Alarm
editing is available in the library editor on every platform, because
web-built reusable blocks may later be run
on an iPhone.

### 4.8 Calendar-push tracking (making "Add"/"Update" idempotent and drift-aware)

Two records, persisted per user, are the app's memory of what it has written
to Google Calendar:

```ts
type PushedEvent = {
  calendarId: string
  eventId: string     // Google Calendar event id
  taskId: string       // the Task.id this event represents
  groupId: string
  dayKey: string        // 'YYYY-MM-DD' local date the stack's first block
                        // starts on — identical under Starts/Ends anchoring
  pushedAt: string       // ISO
}

type PushSnapshot = {
  calendarId: string
  groupId: string
  dayKey: string
  fingerprint: string    // JSON string; see below
  savedAt: string         // ISO
}

type CalendarAutoSync = {
  groupId: string
  dayKey: string
  enabledAt: string       // ISO
}
```

- `PushedEvent` is one row per Google Calendar event the app created,
  scoped by `(calendarId, groupId, dayKey)` — i.e. a given block, pushed for
  a given group on a given day, to a given calendar, maps to exactly one
  tracked Google event id. `dayKey` is the local date of the stack's first
  non-disabled block (`stackDayKey`), so a midnight-crossing stack keeps the
  same key whether anchored from its start (evening day) or its end
  (morning day). Retained for ~31 days, then pruned (both on
  read and after every push/delete).
- When an asynchronous calendar push or delete completes, merge its tracking
  delta into the latest local state rather than replacing the whole array
  captured when the operation began. Event identity is
  `(calendarId, groupId, dayKey, eventId)`: rows added or changed by the
  operation are applied, rows it removed are dropped, and concurrent rows
  outside that delta are preserved.
- Push/delete tracking bypasses the normal sync debounce — the Google-side
  writes have already landed by the time the merge happens, so the updated
  rows are flushed to Firestore immediately. A crash or close inside the
  debounce window would leave the next "Update" blind to what was already
  written: it would insert every event again (duplicates), or recreate
  events the user just removed.
- Every event the app writes also carries a private marker,
  `extendedProperties.private = { timeblock: '1', timeblockGroupId,
  timeblockTaskId, timeblockDayKey }`, stamped on insert and refreshed on
  update (so events pushed before the marker existed pick it up on their
  next update). Private extended properties are only visible to this OAuth
  client — other apps and event guests never see them.
- A group/day sync lists events by that private marker before planning
  writes, so a missing local `PushedEvent` row can be recovered instead of
  causing a duplicate insert. After writes, it lists again to reconcile
  concurrent pushes: for each active task it keeps the event with the
  lexicographically smallest Google event id and removes extra or obsolete
  marked events. Both scans are scoped to the exact calendar, group, and day;
  a failed initial scan prevents writes, while a failed final scan reports
  an incomplete sync and retains the operation's tracking rows for retry.
  A discovered marker event is only adopted into tracking — and so becomes
  eligible for reuse, relabeling, or deletion — when the device can account
  for it: either it is already in the synced push history, or its marker
  task id belongs to a block the local plan still contains. A marker for an
  unknown block is another device's newer push that this plan hasn't caught
  up with yet; it is left strictly untouched and untracked, so a stale plan
  can never delete or repurpose a newer device's real calendar events.
- `PushSnapshot` is one row per `(calendarId, groupId, dayKey)` capturing a
  fingerprint of exactly what was written on the last *fully successful*
  push, so the UI can tell whether the current in-app stack still matches
  what's on the calendar (see §8.3) without re-fetching from Google.
- `fingerprint` = `JSON.stringify({ items: [[taskId, title,
  startISO, endISO, note?, location?], ...] })` for every non-empty, non-disabled
  resolved task. Because the resolved items already carry the concrete event times,
  anchor metadata is not part of the comparison: a Starts/Ends toggle that
  preserves the resolved stack does not constitute calendar drift. Legacy
  fingerprints may additionally contain `kind` and `at`; snapshot comparison
  ignores that legacy metadata and compares the `items` payload semantically.
  The optional fifth `note` element is emitted when the block has a note or a
  location (as an empty string when only a location is set), and the
  optional sixth `location` element is emitted only when the block has a
  location, so stacks without either keep matching older four-element
  fingerprints.
- `CalendarAutoSync` is one synced row per `(groupId, dayKey)` recording
  that this concrete pushed plan-day instance should be kept up to date
  automatically (§8.5.2). It deliberately does not store calendar ids —
  the target set is derived from that instance's push events/snapshots.
  Rows follow push history's ~31-day retention, and deleting the instance
  from calendar also deletes its auto-sync row.

### 4.9 Archived plans (whole-group templates, off Home)

Home stays a short stack of *live* groups. Everything else lives in an
**Archived plans** library — whole-group templates, distinct from the block
library (§4.7), which is for individual reusable blocks.

```ts
type ArchivedPlanTask = {
  title: string
  durationMinutes: number
  empty?: boolean
  delay?: boolean
  disabled?: boolean
  note?: string
  alarms?: BlockAlarm[]
  location?: string
}

type ArchivedPlan = {
  id: string
  tasks: ArchivedPlanTask[]
  anchor: StackAnchor          // kind + clock time, always unpinned;
                               // day is remapped on restore
  archivedAt: string           // ISO
  name?: string
  color?: string
  checkpoint?: BlockGroupCheckpoint
  calendarGuests?: Record<string, CalendarGuest[]>
}

type ArchiveFolder = { id: string; name: string; plans: ArchivedPlan[] }

type PlanArchive = { folders: ArchiveFolder[]; updatedAt: string }
```

- Stored in its own Firestore fragment document
  (`users/{uid}/fragments/planArchive`), parallel to `blockLibrary` — **not**
  inside `Plan.groups`. Older accounts may still have an inline
  `users/{uid}.planArchive` field until the first sign-in migrates it to the
  fragment. The archive is **not** loaded on sign-in; it loads when the
  Archived plans modal is first opened (or when archiving a plan from Home).
  Once loaded in a session, a real-time listener keeps it synced; reopening
  the modal uses the cached copy.
- Folders are a flat user-created list (no nesting). A built-in **Unfiled**
  folder (id `unfiled`) always exists and cannot be renamed or deleted;
  user folders can be renamed and deleted (a nested picker asks which other
  folder should receive their plans, including Unfiled; an empty folder is
  removed immediately). All folders, including Unfiled, can be reordered
  with Move up / Move down.
- **Archive** (plan ··· menu) takes the live group off Home and writes a
  snapshot into Unfiled: name, color, tasks (title/duration/empty/delay/
  disabled/`note`/alarm rules/`location`/`color` — no live task ids, no `done`), optional checkpoint, calendar guests
  per Google calendar, and anchor kind +
  clock time. Google events already pushed for that group are left alone
  (same as collapsing a group). Disabled on the last remaining Home group
  and while that group is in a run (toast: "End run first."). An Undo toast
  restores the **same** group object (same ids, so push history still
  matches) at its previous index and removes the archive snapshot.
  On touch devices, swiping left across a collapsed Home plan slides the
  panel with the finger and reveals a trailing **Archive** action. Releasing
  a short swipe either snaps the panel back or leaves the action open for a
  tap; continuing into a full left swipe (or a fast enough left flick)
  archives it. A committed swipe visibly slides the panel fully left and
  collapses its height, padding, margins, and following list gap before the
  plan is removed.
  Vertical scrolling still wins the gesture, the swipe does not start block
  reordering, and the swipe affordance is unavailable while the plan is
  expanded and in the same cases as menu Archive.
- **Duplicate plan** stamps a *new* enabled group (fresh ids) onto the end of
  Home with copied tasks, name, color, checkpoint, and calendar guests. The archived original
  stays put. Anchor clock time is kept and remapped onto today (same idea as
  Duplicate). Push history does not come along. After add, the new
  group is scrolled into view and expanded. The archive modal stays open so
  several plans can be restored in one sitting.

### 4.10 Block alarms (run cues)

Block alarms are reusable **planning data** attached to blocks; simply
configuring one never schedules a device alarm. They become live only while
the plan is running, on the iOS device or web browser/profile that owns the run
— initially the device or browser/profile that started it, unless the user
explicitly moves ownership to another open iPhone/iPad (§7.9, §12.7). They are
editable on web/desktop as well as iOS — including inside the block library —
because users may build a plan or reusable block on one device and later start
or own its run on another.

Each alarm resolves from the block geometry produced by `resolveStack` —
never from separately stored times:

- `pin: 'start'` uses the block start, `pin: 'end'` uses the block end, and
  `pin: 'middle'` uses the exact temporal midpoint (`start + duration / 2`,
  preserving sub-minute precision internally even though offsets are whole
  minutes).
- `fireAt = pinTime + offsetMinutes`. The offset is signed: negative means
  before the pin, zero means at the pin, positive means after it. Thus “5
  minutes before end” is `end/-5`, “at the middle” is `middle/0`, and “10
  minutes after start” is `start/+10`. End-relative alarms may therefore fire
  after the block has ended, and start-relative alarms before it starts.
- Offsets normalize to integer minutes clamped to ±24 hours. A block may have
  multiple alarms; resolution sorts them chronologically. The stable key for
  one occurrence is `groupId:taskId:alarmId`. Rules resolving to the exact
  same instant describe one interruption, so resolution arms only the first
  of each simultaneous group — the rest never ring. The tie-break is the
  lexicographically smallest stable alarm key. When several plans run
  concurrently, the same exact-instant suppression applies across their
  active runs as well as within one plan, so simultaneous alarms from
  different plans still produce one interruption.
- Resolution is pure and recomputed from the authoritative plan whenever the
  anchor, ordering, durations, alarm rules, or done/disabled flags change.
  Editing duration therefore moves midpoint/end-pinned alarms, and delay
  spacers move alarms on later blocks through the normal stack shift.
- **Disabled** blocks never produce alarms. An individually disabled alarm
  rule (`alarm.disabled: true`) likewise never resolves or schedules while
  remaining part of the reusable block configuration; this persistent flag
  is distinct from the owner device's run-only off switches (§12.7). Blocks
  marked **done** during a run stop producing future alarms. Empty blocks may
  carry alarms because
  they still reserve meaningful time. Delay spacers (`delay: true`) do not
  produce alarms while marked as delays, and their editors omit alarm
  controls; any retained rules are inert unless the block is converted back
  to a normal empty block.
- An alarm whose fire time is already in the past when alarms are scheduled
  or reconciled is ignored for that scheduling pass. Past configured alarms
  may still be shown faded on the execution calendar (§8.3).
- Run alarm resolution applies the same `executionAutoEndAt` deadline used
  by lifecycle validation: the end of the final non-disabled block plus the
  synced auto-end delay. An alarm strictly after that deadline is never
  armed or fired in-app, because the run is due to end first. Resolution
  may still return it to alarm UI with `suppressedReason: 'after-auto-end'`;
  an alarm exactly at the deadline remains armable.

Alarm rules copy with the block through checkpoints, plan duplication, the
block library, archived plans/restores, export/import, and undo snapshots.
Checkpoint and library matching compares alarm pin/offset/sound/name/disabled in
order and ignores alarm ids, just as task ids are ignored. Alarms do not
affect Google
Calendar push contents or push drift fingerprints — they are in-app/run-only
cues, not calendar events.

The editor saves a concrete bundled `soundId` on each alarm row (new rows
default to the synced default alarm sound) and has no abstract “Default”
choice. If older or
imported data omits `soundId`, resolution falls back to the synced
`settings.defaultAlarmSoundId`. The bundled sound options are **Vibrate only**
(`vibrate-only`, generated silence, the factory default), **Chime** (`chime`),
**Temple** (`temple`), and **Rising chime** (`rising-chime`) (§12.7).
Unknown future sound ids are
preserved opaquely in synced data so newer clients do not lose them; older
clients fall back to a safe default sound rather than failing to schedule.

## 5. Authentication & authorization

### 5.1 Why a backend is needed at all

Google's OAuth "authorization code" flow (used here so a **refresh token**
is issued, letting sign-in persist indefinitely rather than needing a fresh
interactive login every ~1 hour) requires a client secret to redeem the
code. A pure-client SPA cannot hold that secret, so a tiny backend function
does only this narrow job — it never sees the user's calendar data.

### 5.2 Backend: token-exchange function

A stateless HTTP endpoint (framework-agnostic; reference implementation
uses Google's Functions Framework for Node, deployable to Cloud
Functions/Cloud Run) exposing three POST routes:

- `POST /exchange` — body `{ code }`. Exchanges a GIS popup authorization
  code for tokens using `redirect_uri: 'postmessage'` (required for popup
  code clients) and `grant_type: authorization_code`. Returns
  `{ access_token, expires_in, refresh_token, scope, id_token }`.
- `POST /refresh` — body `{ refresh_token }`. Mints a new access token via
  `grant_type: refresh_token`. Returns `{ access_token, expires_in, scope }`.
  On failure with an `invalid_grant`-style 400 from Google, respond 401 so
  the client knows to force a fresh interactive sign-in.
- `POST /revoke` — body `{ token }`. Revokes a token at Google's revoke
  endpoint (best-effort; always returns `{ ok: true }`).

Cross-cutting behavior:
- CORS: only echoes `Access-Control-Allow-Origin` for an explicit allow-list
  of origins (configured via env var); handles `OPTIONS` preflight.
- Reads `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` from environment; 500s
  if either is missing.
- All three routes always call Google's real token/revoke endpoints
  server-side; the function does no persistence of its own (fully
  stateless — safe to run as a single serverless function per app, shared
  by all users).

### 5.3 Client-side session flow

1. On boot, load the GIS script (`accounts.google.com/gsi/client`) and the
   `gapi` client script (`apis.google.com/js/api.js`) with the Calendar v3
   discovery doc, in parallel.
2. Try to restore a previous session from `localStorage`: if a stored
   access token hasn't expired, apply it directly to `gapi.client`; if it
   has expired but a refresh token is stored, call the backend's
   `/refresh` immediately (no user gesture needed — works across full page
   reloads and browser restarts). If neither works, the user is
   "signed out" and sees the sign-in screen.
3. **Sign in** (user-initiated only): open a GIS popup
   (`initCodeClient(...).requestCode()`) requesting the granular calendar
   scopes (`calendar.events.readonly` +
   `calendar.calendarlist.readonly` — exactly what the app calls for reads;
   the broader `calendar.readonly` is not needed — plus `calendar.events`
   for the app's calendar-push feature) and `openid email profile` (needed
   so the token endpoint also returns an `id_token`), with
   `include_granted_scopes: true`. Every interactive OAuth request uses this
   same scope set so the consent screen exactly matches the verified Cloud
   Console configuration. On success, exchange the returned code via the
   backend's `/exchange`, store the resulting tokens, apply the access token
   to `gapi.client`, and — if Firebase is configured — sign into Firebase
   Auth using `GoogleAuthProvider.credential(id_token, access_token)` so
   Firestore rules can authorize this user.
4. **Write-scope recovery**: because existing sessions predate the unified
   request and Google's granular-permission screen lets a user decline
   individual scopes, the push path still checks an in-memory
   `grantedScopes` set before writing. If `calendar.events` is absent, it
   reopens consent with the same full scope set before the manual push.
   Once granted in this session, later pushes don't re-prompt.
5. **Background refresh loop**: while the tab is open, a timer checks every
   ~60s whether the stored access token will expire within 30 minutes and,
   if so, silently refreshes it via the backend. The session hook also runs a
   proactive expiry check when the tab regains focus or visibility (throttled
   to once per 30 seconds; it only calls the refresh endpoint inside the same
   30-minute expiry window as the background loop), updates the signed-in
   state if the refresh token has been revoked, and re-links Firebase when
   needed. Concurrent refresh calls share a single in-flight request.
6. **Reactive retry on auth errors**: if a Calendar API call still fails
   with an auth error (401/`UNAUTHENTICATED` — e.g. the tab slept through
   the refresh window), the app makes one silent token refresh and retries
   that call once before surfacing the error. Only auth-shaped errors
   trigger this — 403s (missing scope/permission) and other failures surface
   immediately without refreshing.
7. **Sign out**: confirm via a native `confirm()` dialog; revoke the
   refresh token (or, if none, revoke the access token directly via GIS);
   sign out of Firebase; clear all stored tokens and in-memory scope state.

### 5.4 Client ID handling

- In development, the OAuth client ID must come from an env var
  (`VITE_GOOGLE_CLIENT_ID`); the app shows a blocking banner if it's unset
  or still the placeholder value.
- In production, a client ID can be hard-coded in the bundle (OAuth client
  IDs are not secret) as a fallback so the deployed static site doesn't
  need its own `.env`.
- The token-exchange backend must be configured with the *same* client ID
  (as its own env var) plus the matching client secret; a client ID
  mismatch surfaces as a distinct, explicit error message.

### 5.5 Firebase Auth

- Used purely as the authorization mechanism for Firestore — "signed in to
  Google" and "signed in to Firebase" are treated as one combined identity;
  the Firebase user's `uid` is the primary key for that user's synced
  document.
- If Firebase env vars are absent, the app still works for calendar
  browsing/pushing, but cross-device sync is unavailable (all sync hooks
  become no-ops); a dev-mode banner flags misconfiguration.
- Credential linking (`signInWithCredential`) shares a single in-flight
  call — concurrent link attempts (interactive sign-in, boot restore, the
  sync hook's retry) dedupe onto it — and rejects after 30s so a stalled
  call can't leave the sign-in gate's controls disabled.
- Auth uses `initializeAuth` without `popupRedirectResolver` on every
  platform. Firebase popup/redirect sign-in is unused, and the default
  resolver proactively loads `gapi.iframes` on mobile browsers and Safari,
  which can race the app's own gapi client initialization; inside
  WKWebView that iframe load can stall the auth queue entirely.

## 6. Google Calendar integration

Implemented via `gapi.client.calendar` (Calendar API v3) once an access
token is applied — on web. All calls go through the `src/lib/gcal.ts`
facade: it delegates to `gapi.client` on web, and calls the same Calendar
REST endpoints via `fetch` with the session's Bearer token on iOS (gapi is
unsupported inside WKWebView — see §12.1). Both paths return the same
`{result, status}` envelope so error handling below applies identically.

- **List calendars**: `calendarList.list({ minAccessRole: 'reader' })`.
  Normalize into `{ id, summary (prefer summaryOverride), backgroundColor,
  foregroundColor, primary, selected, accessRole }`; sort primary calendar
  first, then alphabetically by name. "Writable" calendars (used for the
  push-target picker) are those with `accessRole` of `owner` or `writer`.
- **List events** for a given calendar + date range:
  `events.list({ calendarId, timeMin, timeMax, singleEvents: true, orderBy:
  'startTime', maxResults: 2500 })`. Skip cancelled events and events
  missing both start/end. Support both all-day (`date`) and timed
  (`dateTime`) events; tag each with the owning calendar's color (falling
  back to Google's default blue) and a darkened variant for the border.
- Google events loaded this way are rendered read-only (never editable,
  draggable, or resizable) — they exist purely as visual overlay context.
- **Create/update/delete events** (write path, used only when pushing the
  user's plan — see §8) via `events.insert` / `events.update` /
  `events.delete`. Every event created by this app carries a description
  identifying it as app-created (e.g. "Added via Time Block, with love ❤️").
  If the block has a `note`, that text is placed **above** the stamp
  (separated by a blank line); if the block has a `location`, it is written
  as the event's location field (cleared on update when removed). Most accounts get a heart; a small Firebase
  Auth UID allowlist gets a weighted random love/seasonal emoji instead.
  Purely informational, not used for matching (matching is done via the
  tracked `PushedEvent` records instead, see §8).
- **404/410/"not found" detection**: a small helper normalizes many
  different shapes of Google API error (numeric HTTP status, nested
  `error.code`, `error.errors[].reason`, or a plain-text message containing
  "not found"/"has been deleted") into a single boolean, since if the user
  deleted a previously-pushed event by hand on Google Calendar, the app
  should just recreate it rather than fail.

## 7. UI layout

### 7.1 Top-level structure

Before the module bundle or app stylesheet arrives, `index.html` paints a
self-contained boot splash: a fixed black full-viewport surface with a
centered muted-white spinner. The crawler/no-JS fallback stays in the
initial DOM but is visually hidden behind that splash; `noscript` CSS hides the splash
and restores the fallback when scripts cannot run. React replaces all of it
on first render.

Three states, chosen by session/auth status:

1. **Loading gate** — centered spinner + "Loading your plan…". Shown while a
   stored Google session is still restoring (silent token refresh on return
   visits), or once signed in while cross-device data is still loading from
   Firestore. **Not** shown for first-time or signed-out visitors while
   Google API scripts load — they see the sign-in gate immediately instead.
2. **Signed-out home** — on the web this is the public **landing page**
   (`LandingPage.tsx`): marketing copy explaining the app, an interactive
   light-mode demo of the real plan editor and calendar with example events,
   "Sign in"/"Sign in with Google" CTAs wired to the OAuth
   flow, and a footer with Privacy/Terms links — the homepage is publicly
   viewable because Google OAuth verification requires it. The compact
   centered **sign-in gate** remains for iOS and for returning users whose
   silent sign-in failed (`canRecoverWithoutOauth`): heading **"Time
   blindness is real!"**, a "Sign in with Google" or "Recover session"
   button, build timestamp, and a low-key collapsible **"Session
   diagnostics"** control anchored to the bottom-right. (A dev-only
   banner appears above this if required env vars are missing, explaining
   which ones and to restart the dev server.)
3. **Main app body** — a two-pane layout:
   - **Sidebar** (the "Plan"/task list) on one side.
   - **Calendar** (FullCalendar time grid + its own toolbar) filling the
     rest edge-to-edge, without an inset rounded card frame apart from a
     hairline bottom edge.
   - A **draggable resize handle** between them.

   On mobile the two panes stack vertically: the plan pane occupies the
   upper portion and the calendar the lower portion, with a horizontal
   drag handle between them. Releasing the handle after dragging it into
   the bottom 20% of the viewport hides the bottom calendar pane entirely;
   pressing Escape while the handle is focused does the same. While it is
   hidden, a **◷ Calendar** pill floats over the bottom-right of the
   interface (receiving focus after an in-session collapse) and brings it
   back at the retained split; the open/closed state persists per device
   in `localStorage` (`time-block:calendar-open`). On desktop the calendar
   is always shown.

A slim error banner can appear above everything (session errors, sync
errors, or missing-config warnings) and a toast/notice can appear
overlaying the bottom of the screen for transient success/error/info
messages (see §7.6). Clicking a local task block in the calendar does not
open its editor; it scrolls the matching sidebar block into view and
highlights it for three seconds.

### 7.2 Responsive behavior (desktop vs. mobile split)

There's a single breakpoint (~720px viewport width):

- **Desktop (≥ breakpoint):** sidebar and calendar sit **side by side**.
  The sidebar has a fixed pixel width (persisted, default ~380px, clamped
  to a min/max range e.g. 350–900px, and capped at ~70% of the available
  body width) adjustable by dragging a **vertical** resize handle between
  them.
  - The calendar toolbar's "Week" view option is only offered at this
    width or wider (an already-open week view auto-falls-back to a 3-day
    view if the window narrows below the breakpoint).
- **Mobile (< breakpoint):** the plan list and calendar share the height
  under a slim fixed top bar carrying the app menu. The plan pane is above
  the calendar pane; while a plan is running, a compact run strip also sits
  directly under the fixed top bar and the two flexible panes divide what
  remains. The calendar date toolbar is compact, with borderless
  Previous/Next controls. A horizontal separator between the panes drags
  vertically to resize them, grows slightly under pointer/touch press as
  press feedback, and is keyboard adjustable. The panes extend to the
  physical bottom edge of the screen rather than reserving the bottom
  safe-area inset as empty chrome; floating controls that need home-indicator
  clearance apply that inset themselves. The stored split value is the
  calendar's share of the flexible height (default 42%, clamped to 10–85%)
  and persists per device. Inside the bottom 20% of the viewport, the drag
  immediately gives the separator a 50px magnetic undershoot target ahead
  of the pointer. Beyond the threshold, the separator's target travels
  three times as far as the pointer — each further pixel of pointer travel
  adds two pixels of magnetic undershoot — until the calendar reaches zero
  height or the separator reaches the bottom edge. The initial threshold
  crossing chases that target with a fast, non-overshooting ease-out. Once
  the initial pull has settled, further downward pull increases use a
  springy, lightly underdamped motion that visibly overshoots before
  settling; while dragging back up or out, the pull releases with an
  ease-out. Releasing
  the separator while the pointer is in that zone slides the separator and
  the remaining calendar pane off the bottom edge as one accelerating unit
  before hiding them, giving the plan pane the remaining height; pressing
  Escape while the separator is focused also hides it. Activating the
  floating bottom-right **◷ Calendar** pill slides the separator and
  calendar pane back up from the bottom edge as one easing unit, restoring
  the split it had before the collapse drag. These transitions are instant
  under reduced motion. While hidden, the pill fades in over 0.3s when it
  appears and receives focus after an in-session collapse.

The sidebar's pixel width is persisted to `localStorage` (desktop only)
and exposed to CSS via a custom property rather than inline per-element
sizing.

### 7.3 Sidebar ("Plan") layout

Top to bottom:

1. **Header row** — app name/logo mark, plus a Menu button on the
   far side (an icon-only hamburger-style trigger opening a dropdown; see
   §7.5 for its menu contents).
2. **New-user nudge** — currently suppressed while its placement is
   reconsidered; the `HelpNudge` implementation remains in the codebase but
   renders nothing. If re-enabled, it is a small dismissible card pointing at
   "How Time Block works" (§7.4), shown until the help modal has been
   opened once or the card's "×" is tapped. Dismissal is device-local
   (`localStorage`), not synced — worst case someone sees it once per
   device. Opening help by any route (menu or nudge) counts as
   acknowledging it.
3. **A vertical list of full-width "plan" panels**, one per group in the
   plan (never wrapping into multiple columns, even when the sidebar is
   wide),
   each independently either **expanded** or **collapsed**. On mobile this
   list is the plan-to-plan scrollport inside the upper pane. An expanded
   panel is capped slightly below the visible lane height so a small strip
   of the neighboring plan (or empty lane) remains visible above or below;
   the panel's header/anchor and footer stay fixed within the card while a
   tall block list scrolls internally. On desktop while a run is active,
   the cap subtracts the measured compact bottom run tray plus a small
   clearance, then allows 48px of that space back so the card can use more
   of the lane. Scroll-into-view centering still uses the reduced lane above
   the tray so the revealed card lands above the floating tray. The mobile lane
   fills the plan pane's full height and clips hidden content directly at
   the pane boundary — no inset rim or soft edge fade. Panels with few blocks
   shrink to their natural content height instead of filling the lane.
   Starting a plan scrolls that panel to the center of the available plan
   lane. Opening the app or returning it to the foreground during a run
   scrolls the running plan's panel to the center of the plan list; closing
   the expanded run sheet does the same. When no plan is running, opening
   the app leaves the list position unchanged. On those same running-plan
   reveal moments, the current block — or the next upcoming block before it
   starts — centers inside the running panel's block list. The block list
   also re-centers when the run crosses into another block. This block
   following pauses for 10 seconds after the user edits any block locally
   or scrolls in the plan lane, treating that activity as editing or
   inspection rather than passive following. Leaving and returning to the
   app starts a new inspection session, so edits or scrolling from before
   the return do not delay the immediate running-plan reveal.
   - **Collapsed** group (its `enabled` flag is off): a single compact row
     showing the group's name (or a synthesized "Unnamed
     N" label) followed by its total duration in parens if it has any
     tasks (e.g. "Morning (1h 30m)"), a small pencil edit button beside
     the name that starts inline renaming, and a small "···" overflow menu
     (**Start plan** at the top when the plan can be started ahead of its
     future occurrence (§7.9), followed by a separator / Rename / Plan color
     swatches / Move up / Move down / Duplicate / — separator — /
     Archive / Delete) — expand it again by tapping
     the name. Archive is disabled on the last Home group and while
     that group is in a run. If this group is currently executing (§7.9),
     the collapsed row is highlighted (light grey washed with a touch of the
     plan's color, plus a soft drop shadow; no grayscale) and keeps
     an **End plan** button; tapping the name
     expands the group (`enabled: true`).
   - **Expanded** group — if this group is currently executing (§7.9), its
     panel carries the same running highlight: the grey background washed
     with a touch of the plan's color and a soft drop shadow:
     - **Name row**: the group's name (or its synthesized "Unnamed N"
       label), always visible above the anchor controls — tapping the name
       collapses the group (hides it from the calendar). A small pencil
       edit button beside the name and the overflow menu's **Rename** item
       both replace the name with an inline text field whose empty-value
       placeholder is `ex. "Workday Morning"`; **Return** or the
       primary check button at the field's right edge saves, Escape cancels,
       and moving focus away saves. A **Start plan** / **End plan**
       button when eligible (§7.9); and a "···" overflow menu on the far
       right — using the shared document-body portal that flips above/below
       and clamps to the viewport (§7.5) — containing **Start plan** at the
       top when the plan can be started ahead of its future occurrence
       (§7.9), followed by a separator; then, when the group is
       enabled: "Update default" (only shown while there's
       no checkpoint yet — labeled **"Save as default"** — or the blocks
       have drifted from an existing checkpoint — labeled **"Update
       default"**; see §4.6) /
       — separator —; then always: Rename / a "Plan color" swatch
       grid / —
       separator — / Move up / Move down (either omitted if not
       applicable) / Duplicate / — separator — / **Archive** (disabled if
       it's the only remaining Home group, or while this group is in a
       run) / Delete
       (disabled if it's the only remaining group) / — separator — /
       **Delete from calendar** (disabled unless something's currently
       pushed for this group's current occurrence day).
     - **Anchor row**: a two-state toggle button labeled "Starts" or "Ends"
       (tapping flips the anchor's `kind` and shifts `at` by the stack's
       total duration so the resolved blocks stay on the same calendar
       times — start→end moves `at` forward by the duration; end→start
       moves it backward; if the flipped anchor lands on a neighboring
       local day, the calendar view moves to that day so the stack and its
       pushed events keep their day). The toggle is disabled while the
       group is running — execution anchors on Starts (§7.9) and the kind
       can't change back to Ends until the run ends; the word "at"; a
       scrubbable time control
       showing the anchor's local time (step from Settings; native on touch,
       direct text entry on desktop — see §7.7); the
       word "on"; a compact occurrence-day chip; and, if the group has
       any tasks, a read-only summary of the whole stack's start–end time
       range. The chip shows the current pinned day, or the unpinned plan's
       now-based inferred occurrence day from §4.5 rather than the day being
       browsed. It labels that day by weekday when within
       six days of today, otherwise by short month/date. An unpinned chip is
       dashed, non-bold, and muted with no pin icon or close control; clicking it
       opens a small **Choose occurrence day** dialog with Today/Tomorrow
       quick choices and a month calendar, then **Pin <date>** confirms the
       selection; selecting a day whose occurrence already ended shows a
       warning that the plan stays pinned there until unpinned (§4.5). A
       current pinned chip is solid green, semibold,
       and carries a pin icon plus an × control; × unpins the occurrence
       (§4.5). The summary's day offsets are relative to today, not the
       anchor day: a start or end time falling on a different local day than
       today carries an orange superscript signed day count (`-1` for
       yesterday, `+1` for tomorrow, larger counts for occurrences further
       out), resolved against the same occurrence the chip represents — the
       pinned day for a current pin, otherwise the now-based inferred
       occurrence. Hover text names the offset ("This start time is
       yesterday", "This end time is 3 days after today"). Times falling on
       today itself carry no marker, so an overnight run's end loses its
       `+1` at midnight while its start gains a `-1`.
     - **Task list**: one row per task, each showing (in order): the task's
       title (or italic lowercase "untitled" when the title is blank),
       truncated with an ellipsis if it doesn't fit rather than
       pushing anything else out of the row; then its duration ("· N min");
       then, if the task is currently reflected on Google Calendar for the
       current pinned-or-inferred occurrence day, a small icon — a
       checkmark if it exactly matches what was last pushed, or a
       "calendar" glyph if it's out of sync since the last push; then the
       block's resolved **start time**
       right-aligned in muted text (omitted on disabled blocks); then a
       **color dot** icon-button, a **disable**
       icon-button, and a "···" overflow
       menu (always reserved space so long titles can't crowd them out).
       The color dot is filled with the block's own `color` or rendered as
       an outlined ring in the plan's accent while the block inherits; it
       opens a popover swatch grid (preset block colors, a dashed "Plan
       color" reset swatch, and a "Custom" swatch wrapping the native color
       input — picking a preset or reset closes the popover immediately;
       choosing a custom color reveals **Cancel** / **Done** in the grid and
       previews the new color live as the native picker changes. **Done**
       keeps the previewed color and closes the popover; **Cancel** or
       dismissing the popover restores the color that was active before the
       pick began). The same swatch grid
       appears in the plan ··· menu ("Plan color", plan-level presets, a
       dashed "Default color" reset) and in the archived-plan ··· menu and
       block-library rows (block-level presets, "Inherit plan color" reset).
       A note icon appears after the duration when the block has a `note`
       and a pin icon when it has a `location`
       (hover shows the text). An amber bell icon appears after that when the
       block has alarms; when there is more than one, a small count
       overlaps the bell's bottom-right corner with a white outline for
       legibility.
       The menu has **Edit** / **Add note** (label swaps to **Edit note**
       when the block already has a note) / **Add location** (label swaps
       to **Edit location** when the block already has a location) /
       **Add to block library** (omitted on delay spacers
       and when an identical title/duration/`empty`/`note`/alarm-rule/`location`/`color` block already exists in
       the library) / — separator — / **Delete**. **Add note** / **Edit note**
       opens the inline editor with the note field shown and focused;
       **Add location** / **Edit location** does the same for the location
       field.
       **Add to block library** opens a modal showing the whole block
       library as expandable/collapsible folders (categories; a new one can
       be named when needed). Expanded folders show their blocks with subtle
       blue insertion lines before, between, and after them. Clicking in a
       folder's block list chooses the spatially closest blue line and
       immediately copies title/duration/`empty`/`note`/alarm
       rules/`location`/`color` into that position without removing the
       block from the plan. Hovering anywhere in the list highlights the
       line that click would choose; pressing and holding darkens and
       thickens the pending line before release. The
       disable control (bell-with-X) toggles `disabled` —
       strikethrough title on a muted grey row background, omitted from
       stack layout/calendar/push (§4.1);
       disabled (non-interactive) on delay spacers.
       Tasks with `empty: true` render in a visually muted/reduced style
       when not being edited. Clicking anywhere on a row's main area
       (other than the trailing controls) opens that task for inline
       editing with the duration minutes field focused (title stays focused
       when adding a new Custom block). Existing task rows are draggable as
       whole rows within their own group; a quick vertical touch swipe remains
       normal list scrolling, and releasing outside the task list cancels the
       reorder and restores the original order. Task-row dragging does not
       interfere with the separate Library block/Custom insertion drags.
     - **Inline task editor** (replaces a row, or appears as a fresh row at
       the bottom when adding): a text input for the title, an optional note
       textarea and an optional location input (each shown automatically
       when the block already has that field, or opened via the ··· menu or
       the block row's **Add note** / **Add location**; picking the menu item
       again while the field is open hides it — labels swap to **Hide
       note** / **Hide location** — without clearing saved text), separate
       hours and minutes duration fields on their own row, compact alarm
       cards below that (omitted only on delay spacers), a compact
       color-swatch strip right-aligned on the duration row (the preset
       block colors plus a "Plan color" reset well and a custom-color
       disc — the chosen swatch is the block's `color`, defaulting to
       inherit; custom colors preview live while picking, with the swatch
       row's **Done** keeping the preview and **Cancel** restoring the prior
       color), and a bottom action row
       holding a dashed **Add alarm** chip — bell icon only while the
       block still has no alarms — beside a right-aligned
       ··· overflow menu plus a **Done** button — wrapping when
       the editor is narrow. The menu holds **Add note** /
       **Edit note** / **Hide note**, **Add location** /
       **Edit location** / **Hide location**, **Convert to empty
       block** / **Convert to normal block** (a toggle, highlighted while
       `empty` is on), and — after a separator — **Delete block**, which
       removes it exactly like the collapsed row's ··· Delete (undo toast
       for a named block, silent discard for a blank draft). The ···
       button is highlighted whenever the block has
       `empty`, a note, or a location. The alarm area allows any number of
       compact alarm cards, rendered with a subtle yellow/orange alarm
       treatment rather than a leading alarm icon. The first line of a card
       holds a single timing dropdown — grouped as the three “at” rows
       (At the start/middle/end), then before/after the start, then
       before/after the end — the middle pin is only offered at zero
       offset in the dropdown, though midpoint offsets remain valid
       data the editor can still display — with each row prefixed by
       a positional emoji diagram: the pin is a colored dot (green
       start, yellow middle, red end), and on offset rows a solid triangle sits before or after that marker —
       left-pointing for before, right-pointing for after, matching
       the timing direction — with a minutes input plus “m” appearing beside it only for the offset options (the
       input selects its text on focus so typing replaces it, and clearing
       it keeps the field empty until blur, when the committed value
       returns). The
       bundled-sound picker — a dropdown listing every sound with an inline
       play/pause preview beside each — and the delete button sit on the
       right beside the timing controls when they fit, immediately before the
       persistent disable/enable icon at the trailing edge of the first line.
       A short optional name input is grouped left-aligned beside the sound
       picker; a named alarm fires with that name as its alert title and the
       block title appended to the body, while unnamed alarms keep the block
       title as the title. The delete button sits at the card's trailing
       edge, right of the disable icon. When space is tight, the name input
       and sound picker wrap together onto a second line, still left-aligned.
       Alarms default to **at the start**; picking an offset option while
       minutes is zero seeds it to 5, and entering 0 collapses back to the
       matching "at" option. New sound rows default to the synced default
       alarm sound and there is no “Default” entry.
       When the block has two or more alarms, a toggle row above the cards
       collapses them behind a summary — "N alarms" (preceded by a bell
       icon while collapsed, with a warning triangle immediately after
       the count when any enabled alarm has an editing-time issue) plus,
       when the editor
       knows the block's resolved start (plan blocks, not library or
       unsaved new blocks), the sorted resolved fire times in parentheses
       (rendered in the synced clock format):
       "4 alarms (10:00a, 10:10a, 10:13a, 10:15a)". Times sharing a day
       collapse under one date label ("Dec 12, 10:00a, 10:10a"); days join
       with ";" and today carries no label. Reopening a block that
       already has ≥2 alarms starts collapsed; a fresh editor starts
       expanded, and **Add alarm** re-expands the list. The collapsed
       summary is green when no alarm has an editing-time issue and
       warning orange when any enabled alarm collides or fires after the
       plan ends.
       A card whose resolved instant collides with another alarm's — a
       sibling on the same block, an alarm on a neighboring block, or an
       alarm in another concurrently running plan — gains a full-width line
       naming which side wins, computed by re-resolving the group with the
       form's draft duration and alarms. The winning rule (the smallest alarm key, matching the
       resolver's dedup tie-break) shows muted gray text: "This alarm is
       suppressing an alarm on "X", which is set for the same time."; each
       suppressed rule shows a warning-colored line prefixed with ⚠️:
       "This alarm will NOT ring because an alarm on "X" is set for the
       same time". Same-block siblings are named generically ("another
       alarm on this block"); a colliding rule with a name is identified
       as 'the "name" alarm on "X"', and the winning card lists every
       suppressed rule. When the other rule belongs to a different running
       plan, the copy also names that plan ('an alarm on "X" in "Plan"').
       A card whose draft fire time falls after the end
       of the final block participating in the draft stack likewise gains
       a warning-colored line prefixed with ⚠️: "This alarm fires after
       the plan has ended" (a fire time exactly at the plan end does not
       warn). A collapsed block row containing either kind of alarm issue
       shows a small warning triangle beside its alarm-count badge.
       **Add alarm** appends another card. Sound previews use
       browser-friendly copies of the bundled sounds; starting one stops
       any other preview and previews stop when the editor/modal unmounts.
       **The editor applies changes immediately — there is no Save:**
       every field commits to the block as it changes (title, note,
       location, color, empty flag, duration, and alarm
       add/edit/delete/disable all go live per keystroke/click). Focusing
       a duration hours/minutes field selects its text so typing replaces
       it; valid typed and arrow-key values apply while the field remains
       focused, and blur normalizes the pair. A blank title
       never applies (the block keeps its last non-blank title), and a
       cleared duration field resolves as its own last valid value —
       blanking one or both fields restores that field's previous number
       rather than collapsing the duration toward 1 minute. **Done**,
       **Escape**, or **Enter** in a text/duration field closes the editor,
       first releasing focus from the editor field (so normal blur handling
       runs) and flushing the latest draft. During a fresh Custom editing
       session, **Cmd-Return** (**Ctrl-Return** on Windows/Linux) instead
       saves the current non-blank block and immediately opens another
       blank Custom block directly after it, supporting rapid back-to-back
       entry; if the current title is still blank the shortcut does nothing
       because there is no block to save. Unmounting without a close path
       (the block was deleted on another device, the group switched)
       flushes the same draft so a just-typed duration is never lost. In
       place of the old Cancel, opening the editor snapshots the
       block: closing it after any change fires an undo toast ("Block
       updated." / "Block added." — Quick-undo seconds) that restores the
       pre-edit state, while closing it with the title still blank
       discards a never-named draft block outright.
       See §7.7 for duration/time interaction details.
     - **"Add new" row** (bottom of the list, when not actively adding or
       editing — the plan card's maximum height is `calc(100% - 8px)` and
       over-long block lists scroll inside it, with this row pinned to
       the list's bottom edge):
       two side-by-side triggers — **"Library block"** opens a
       **block library picker** dropdown (grouped by category, each block
       showing its title + duration, a note/pin icon when it has a
       note/location, and a
       bell/count when it has alarms, multi-selectable with a running numeric
       selection order, plus an "Add N block(s)" confirm button; a filter
       field at the top narrows the list by block title — categories with no
       matching blocks are hidden, selections survive filtering, and the
       field clears on close; an "Edit" link beside it (kept last in the tab
       order, after "Add blocks") opens the
       Block library modal; with the filter focused, Up/Down arrows move a
       highlight through the visible blocks (wrapping), Enter toggles the
       highlighted block's selection, and typing more clears the highlight —
       items are skipped by Tab so it jumps input → "Add blocks" → "Edit";
       shows an
       empty-state message pointing at the header menu → Block library if the
       library has no categories yet) and **"Custom"** inserts a blank-titled
       placeholder block (default duration) at the end and opens it in the
       inline editor — live-applied edits land on it as typed, closing the
       editor while its title is still blank discards the block, and
       Cmd/Ctrl-Return after typing a title saves it and opens the next
       blank Custom block immediately after it.
       Clicking either trigger retains
       append-at-end behavior. Pressing and dragging either trigger uses the
       same task-list insertion line as task reordering; releasing over a valid
       boundary opens the Library picker or inserts the Custom placeholder
       with that boundary
       remembered. Confirmed library blocks are inserted there in selection
       order, and a Custom placeholder is created there. Releasing outside the task
       list cancels the insertion. This interaction is available in planning,
       including while a plan is running. The insertion triggers and calendar
       action stay on one row with their wide spacing preserved whenever room
       allows. When space runs short, the gap between the insertion triggers
       first compresses progressively, sharing the shrinking horizontal slack
       with the trailing calendar action; if that is still insufficient,
       **"Library block"** shortens to **"Library"**. Labels never ellipsize,
       wrap, or overlap;
       at exceptionally narrow widths the row progressively omits decorative
       icons and then uses icon-only controls so all three actions remain on
       that row. The same
       row carries the group-level **"Add to calendar"** / **"Update calendar"** /
       **"Update calendars"** button at its trailing edge (label swaps to
       Update once anything has been pushed for this group on the current
       occurrence day — the local date its first block starts on; plural when
       that group+day was pushed to more than one calendar; disabled while
       nothing has ever been pushed and the group has zero tasks) that opens
       the commit modal (§7.4). Once pushed, the button mirrors sync state:
       it takes the primary accent color whenever the live stack differs from
       the last successful push on any of its calendars — a "re-push me" cue
       for renamed/retimed/reordered blocks — and renders as a dimmed,
       "soft-disabled" ghost (clickable but styled inert) while the stack
       exactly matches every pushed calendar's fingerprint. When automatic
       sync is enabled for this group+day (§8.5.2), the button instead reads
       **"Auto-sync"** beside the calendar icon, with a check mark at its
       leading edge once idle; that leading slot shows a small spinner while
       a calendar write is actually running, without changing the button's
       normal ghost treatment, and a warning badge plus a short error note
       appear after a failed automatic write. A collapsed enabled group shows
       the same circular-arrows mark, spinner, or warning in its header.
       Opening the button always remains available for a manual retry or
       settings change.
     - **Group footer** (below the task list, on the group's grey outer
       surface, right-aligned): an inline **Revert** button whenever the
       group has drifted from its saved checkpoint (§4.6).
4. **"New plan +"**, **"Archived plans"**, and **"Block library"** at the
   bottom of the group list, side by side. New plan appends a fresh empty
   group (anchored to "ends at" the Settings default time by default) and
   opens that plan's inline name editor focused, using the same placeholder
   copy as manual renaming. Archived plans opens the archive modal (§7.4)
   so restore is one tap from Home. Block library opens the reusable-block
   library modal (§7.4).

### 7.4 Modals

All modals share a common shell: a full-screen semi-transparent backdrop
(click-outside or Escape to close), a centered dialog with a header
(title + "×" close button) and a body, rendered via a portal. Dialogs are
capped at 90vh (some variants lower) inside a safe-area-inset backdrop, so
the header — and its close button — always stays below the status bar /
notch on iOS; the header is pinned and over-tall bodies scroll inside the
dialog. Dialogs sit
above page-level dropdowns; dropdowns opened from
inside a dialog sit above that dialog; nested dialogs (rename-inside-
library, etc.) sit above those; toasts sit above nested dialogs. Modals used:

- **Commit to calendar** ("Add to calendar" / "Update calendar" /
  "Update calendars", titled based on whether this group+day has already
  been pushed and to how many calendars) — a multi-select
  checklist of the user's writable calendars (pre-checked from the last
  push for this group+day when updating; deselected calendars have that
  group's events deleted on commit). On open, already-selected calendars
  are bubbled to the top of the list; that order stays fixed while the
  modal is open (toggling a checkbox does not reshuffle). Each **checked**
  row has **+ Invite users** on the right: a portaled dropdown of saved
  users (Settings) plus an email field for one-off addresses (not auto-saved).
  Selected people render as chips under that row — **Invited** if they were
  on this group+calendar's last successful push, **Inviting** if added this
  session. Chip × removes them from this commit (an Invited person removed
  is uninvited on Update, without a Google email). Unchecked rows hide the
  button and chips; stored guests for that calendar stay so re-checking
  restores Invited. On a successful sync for a calendar, that row's chip
  list is saved on the group (`calendarGuests`). Partial failure does not
  update guests for calendars that failed. Below the scrolling calendar
  list, always visible even when the list overflows, is a checkbox labeled
  **"Keep calendar up to date with this plan"** — gray while unchecked and
  green while checked. On a first-time Add it starts checked when Settings ›
  Calendars › Auto-sync › **Auto-sync on by default** is enabled; after the
  group+day has been added, only that instance's stored auto-sync setting
  initializes the checkbox, so the global default does not re-enable an
  instance the user turned off. It is modal-local until a fully successful
  commit, at which point it enables or disables automatic sync for that
  concrete group+day (§8.5.2). The dialog is
  capped at 80% of the viewport height with the calendar list scrolling
  and Cancel + the matching commit label pinned at the bottom. The primary
  action is
  disabled while busy, while there are no tasks on a fresh Add, or while
  no calendar is selected on a fresh Add. On Update, committing with none
  selected is allowed: it removes this group's events from every calendar
  they were on for that day.
- **Settings** (opened from the app menu) — a wider dialog with a side nav
  (Interface / Planning / Calendars / Running Plans / App) and
  stacked preference sections. Synced across devices in Firestore
  `users/{uid}.settings` (plus existing top-level `targetCalendarId`).
  Opens on **Interface**.
  - **Interface**: **Appearance** (System / Light / Dark — a **per-device**
    pref in `time-block:theme` localStorage, not synced; System resolves
    against the OS `prefers-color-scheme` and re-applies live when it flips;
    the resolved value lands on `<html data-theme>`, seeded by an inline
    script in `index.html` before first paint (no light flash on cold
    start), and the dark palette is a set of CSS-variable overrides
    under `:root[data-theme='dark']`);
    a synced **Clock format** (12-hour / 24-hour / Compact "9:00p, 9:05a" — each
    option shows a rendered example beneath its label in the picker;
    unset follows the device locale — it drives block start/end times,
    calendar axis and event time labels, and collapsed alarm summaries;
    native Live Activity/widget times render per
    iOS); time & duration step (1, 2, 5, or 15 minutes for scrubbing /
    inputs); a **Text size** slider (five stops — 85%, 92%, 100%, 108%,
    115% — each labeled beneath its stop, with default 100% in the middle)
    that scales text across the app by
    setting the root font size (the last applied value is cached per-device
    in `time-block:font-scale` and seeded pre-paint with `data-theme`, so
    the synced value doesn't pop when Firestore lands); **Quick undo** and
    **Major undo** windows in
    seconds (`0s` disables undo).
  - **Planning**: default new-plan anchor (Starts/Ends + scrubbable time);
    default Custom block duration in minutes.
  - **Calendars**: **Saved users** (name + email on one line; add form
    behind **Add user**); **Default target calendar** for Add/Update (set
    only here — not overwritten by a successful push); **Auto-sync**
    (`calendarAutoSyncDefaultEnabled`, synced, default off) controls only
    whether first-time Adds start with **Keep calendar up to date with this
    plan** checked — it does not change instances already added to Google
    Calendar; **Hide calendars**
    (applies across the entire app; unchecked = hidden; a lock marks
    read-only calendars). Overlay visibility (toolbar calendar checkboxes)
    is `visibleCalendarIds` in the same settings object, synced across
    devices; a missing field seeds from Google’s selected/primary calendars
    once, and an empty list means none shown. Hiding a calendar leaves it
    out of the picker and overlay without clearing the overlay check, so
    un-hiding restores it.
  - **Running Plans**: **Alarms** — one reorderable list of every alarm
    sound, bundled and custom intermingled (drag to reorder; the order
    persists as `settings.alarmSoundOrder` and drives the alarm-sound
    pickers too). Each row has a preview button and a ··· menu with
    **Set as default** (the default is marked by a star next to its name
    and is the sound alarms without a per-alarm override use) plus, for
    custom sounds only, **Rename** and **Delete**; an **Add custom alarm**
    button uploads a new sound (≤30s — longer files can be trimmed with a
    fade-out, see §12.7). Then
    **Live Activity** (**Show Live Activity while a plan runs**, default
    on — whether iOS shows the current block and upcoming alarms on the
    lock screen/Dynamic Island) and **Run auto-end** (auto-end a run N
    hours after the last active block, default 2).
  - **App**: export/import JSON for the block library and for Home plans
    + archived plans (import confirms replace); session diagnostics;
    diagnostics — an expandable card with the device-local log plus, on iOS,
    the **Test alarm** buttons. Uploading that log happens only through the
    separate Report a problem flow and only after explicit consent there.
  Closed via header "×", click-outside, or Escape.
- **Block library** (opened from the sidebar footer or the app menu, not from a group) — a
  wider dialog listing every category, each with a name heading, a small
  "···" overflow menu (Rename — opens a nested "Rename category" modal
  stacked on top of this one, one field + Cancel/Save — / — separator —
  / Move up / Move down (either omitted if not applicable) / — separator
  — / Delete category, which asks for confirmation via a native dialog
  first), its own reorderable list of blocks using the same task-row/
  task-editor UI as the sidebar (including the ··· options menu and the
  alarm rows; rows show a note/pin icon when the saved block has a
  `note`/`location` and a bell/count when it has alarms; library
  rows keep their own ··· menu for Edit / Duplicate / Delete), and
  an "New block +" button; plus a "New category +" button below the list
  that opens a nested name dialog (Create — same pattern as New folder),
  so the category is named before it exists. Closed via its header's "×"
  button, clicking outside, or Escape. Shows an
  empty-state message if there are no categories. A freshly-added block
  opens its inline editor with a *blank* title field; as in the plan
  sidebar (§7.3), edits apply live, closing after a change offers an undo
  toast restoring the pre-edit library, and closing while the title is
  still blank discards the block. Deleting an already-saved block
  shows an "Undo" toast (§7.6), the same mechanism used for deleting a task
  from the plan.
- **Add to block library** (opened from a plan block's ··· menu) — the
  whole block library in one modal, with expandable/collapsible category
  folders and an inline New folder form. Subtle blue insertion lines render
  before, between, and after the blocks in expanded folders. Clicking in a
  folder's block list inserts a copy of the plan block at the spatially
  closest line. Hovering in the list highlights the line that click would
  choose, while pressing and holding darkens/thickens the pending line.
  Closing before the click leaves the library unchanged.
- **Archived plans** (opened from the sidebar footer beside "New plan +"
  and "Block library", or from the app menu under Block library) — a wider dialog
  patterned on Block library. Search at the top matches plan names and
  block titles; results flatten across folders with the folder name as a
  quiet subtitle. Below that, named **folder** sections (flat, not nested;
  order as stored, Unfiled included; tapping a folder header collapses or
  expands it, with a
  plan count when collapsed). Each row shows a left color bar, name, and muted
  `N blocks · duration · archived date`; tapping the row expands it in place and shows the
  archived blocks in a mini group panel (light grey wash, no heading/anchor
  bar; white task-row list underneath). **Duplicate plan** in
  the row ···
  menu stamps a new copy onto Home and **leaves the modal open**. Row ···:
  Duplicate plan / Rename / Change color / Move to folder / Delete from
  archive (Undo toast). On touch devices, the same row swipe gesture as a
  collapsed Home plan reveals a trailing **Delete** action; tapping it, or
  committing a full left swipe/fast left flick, deletes the archived plan
  after the same slide-out-and-collapse animation, including margins and the
  following list gap. Horizontal movement is
  reserved for that delete swipe, while vertical movement still drives the
  drag-reorder gesture. Name and color edits apply to the archived snapshot.
  Folder ···: Move up / Move down (omitted at the ends). Named folders
  also have Rename and Delete folder (a nested picker asks which other
  folder should receive the plans; empty folders delete immediately);
  Unfiled cannot be renamed or deleted, and its ··· is hidden when it is
  the only folder.
  **New folder +** opens a nested name dialog (Create).
  Empty archive: "Archive a plan from its ··· menu."
  Closed via header "×", click-outside, or Escape. Plans can be
  drag-reordered within a folder (same touch hold as §7.8).
- **Report a problem** — an in-app report composer. The composer collects
  a summary (required, ≤200 chars), optional details (≤4000 chars), up to
  four image/video attachments (each ≤64 MiB; oversized or non-media files
  are skipped at pick time with a note), and an **Include diagnostics from
  this device** checkbox (checked by default). Submitting is disabled until
  the summary is non-empty and while a submission is in flight. A signed-out
  user sees a sign-in gate instead of the form. On **Send report** the
  client, in order: (1) uploads each attachment direct-to-Firebase-Storage
  at `problemReports/{uid}/{reportId}/att-{index}-{sanitizedName}`
  (create-only per storage.rules — clients can never read, list, overwrite,
  or delete report attachments; types restricted to image/video, size ≤64
  MiB, at most four objects per report enforced by the `att-[0-3]` index
  prefix); (2) creates `problemReports/{reportId}` in Firestore — schema
  version 2, random report id matching the document id, owner uid, reporter
  email, trimmed summary/details, attachment metadata (name, size, content
  type, storage path), server `createdAt`, client-computed `expiresAt`
  seven days later, and — only when consent is checked — the bounded
  diagnostics bundle: recent log text (≤256 KiB, newest-retained after
  area-aware trimming), installation/device id and label, platform, app
  build time, optional user agent/language/time zone. This is consent-based
  support data, not continuous telemetry. Firestore rules allow authenticated
  create only when the shape and bounds match; clients cannot read, update,
  or delete reports. (3) POSTs `{idToken, reportId}` to the backend `/problem-report`
  route, which verifies the token, checks ownership, mints short-lived
  signed download URLs for the attachments, and files one Linear triage
  ticket containing the reporter email, report text, device metadata, and
  attachment links — the raw diagnostics log stays in Firestore and the
  ticket names its document id as the correlation key. The backend dedupes
  on the report document's `ticketId` with a two-minute filing lease, so
  retries never create duplicate tickets. Retention: a Firestore TTL policy
  on `expiresAt` deletes each report document after seven days, a bucket
  lifecycle rule deletes objects under `problemReports/` seven days after
  upload (which also kills the signed links), and account deletion wipes
  the documents, the whole `problemReports/{uid}/` object prefix
  including orphaned uploads, and the filed Linear tickets themselves
  (permanent deletion). Failure UX is stage-aware: attachment/report
  upload failures retry the whole submission; a ticket-filing failure after
  the report is durably stored offers a ticket-only retry that cannot
  duplicate the report. Progress shows per-file upload state. On success
  the modal confirms and notes replies go to the account email without
  displaying the address. Closed via header ×, click-outside, or Escape.
- **How Time Block works** (help) — a wide modal teaching the core loop in
  first-use order, with larger explanatory type, concise copy, and extra
  space between sections. Each section pairs copy with an interactive
  miniature beside it (alternating sides, stacking on narrow screens). The
  intro defines blocks as activities or reserved time with a duration, and
  explains that choosing when the first block starts or the last ends schedules
  the rest back-to-back. The core sections build a plan from saved or custom
  blocks (a working picker with filter, categories, multi-select order badges,
  and "Add N blocks", alongside plan timing, reordering, editing, and custom-add
  controls); fit it around Google Calendar events (draggable plan); follow a
  live plan one block at a time (progress fill, done checks, ending on-time /
  late strip, and a working "I'm delayed" action that adds time before the
  current block and shifts later blocks); and add the plan to Google Calendar
  (Add → synced checks → duration change marks the changed block and later
  blocks whose times shifted → Update applies plan changes). The calendar
  section explains choosing a calendar and using Add or Update.
  The planner and library picker use the production `BlockGroupPanel`; the
  calendar uses `CalendarView`; the run uses `RunSheetContent`; and sync
  status uses the production push fingerprint and task-row indicators. The
  planner and calendar sections share one example group that ends at 1:15 PM before a
  1:32 PM bus, with blocks for getting ready to leave and editable colors.
  Small wrappers seed isolated in-memory examples and callbacks only
  — they never access a signed-in user's plan or call Google. Below the core
  loop, a "More to explore" appendix uses expandable `<details>` sections
  with a concrete example for each advanced topic: reusable plans and pinned
  dates, empty time-reserving blocks and disabled blocks, saving/reverting a
  plan's usual version, organizing the block library, archiving and duplicating
  plans, guests, calendar navigation, Settings (including device-only
  appearance), iPhone alarms and Live Activity, and layout.
  The pinned-day, empty/disabled, default, and library examples mount the
  production `BlockGroupPanel` against isolated in-memory fixtures; calendar
  navigation reuses `CalendarView`. The alarms section pairs a block with a
  run alarm and an illustrative Lock Screen Live Activity card. It explains
that the starting iOS device or browser/profile owns run alarms, that ownership
can move to an open iPhone or iPad from the run's alarm list, that web alarms
depend on that browser staying open, and that Live Activity must be enabled in
Settings. Archive, guest, Settings, and layout
  examples remain copy-led rather than embedding account-connected screens.
  The intro explains why visualizing time helps in a single short paragraph.
  Opened from the app menu — or from the dormant new-user nudge if it is
  re-enabled — through a module-level open flag (`openHelp`/`subscribeHelp` in
  `src/lib/helpModal.ts`, same pattern as the changelog) with a single host
  in `App.tsx`. Copy follows the benefit-led, plain, direct rules: name
  visible controls and what people can do rather than implementation
  mechanics.
- **What's new** (changelog) — a running list of user-facing changes from
  `CHANGELOG_ENTRIES` (`src/lib/changelog.ts`), newest first. Entries are
  grouped into "Week of …" sections; a week with many entries splits into
  per-day sections instead. Within a section, `feature` entries render as
  a bold title plus explanatory copy, while `fix` entries render as
  single smaller-text lines under a **Fixed** heading. Entry copy uses a
  polished consumer-product voice: outcome-led titles, one or two short
  sentences scaled to complexity, user-visible behavior rather than
  implementation mechanics, and one-line visible results for fixes. The
  writing guide and examples live at the top of `src/lib/changelog.ts`.
  Opened from the app menu or the "App updated" toast's action
  button; both route through a module-level open flag
  (`openChangelog`/`subscribeChangelog`) so a single host in `App.tsx`
  renders it regardless of which menu instance asked. The menu item shows
  a blue unread dot while the entries' fingerprint
  (`changelogFingerprint` — entry `date|kind|title`s, so copy edits don't
  re-light the dot) differs from the synced `changelogSeen` field
  on the user doc; opening the modal stamps the fingerprint, clearing the
  dot on every device. A brand-new user doc is seeded with the current
  fingerprint — entries older than the account aren't news.

### 7.5 App menu (sidebar header)

An icon-button dropdown (hamburger, labeled "Menu") containing, top to
bottom: "Block library" (opens that modal), "Archived plans" (opens the
archive modal, §4.9), "Settings" (opens the Settings
modal, §7.4), and a compact Appearance control (System / Light / Dark — the
same per-device preference as Settings → Interface, applied immediately
without closing the menu); — separator — / "What's new" (opens the
changelog modal, with an unread dot when there are new entries),
"How Time Block works" (opens the help modal), "Report a problem" (visible when the backend endpoint and
Firebase are configured; opens the support report composer in §7.4), "Share app" (copies
`https://timeblock.day/` to the clipboard and toasts
"Link copied.");
— separator — / "Privacy policy" and "Terms of service" (external links to
the standalone `public/privacy.html` and `public/terms.html` pages on the
deployed site, opened in a new tab — these exist for the OAuth consent screen
and App Store listing), then "Reload app" (web only, omitted in the native
iOS shell; clears Cache Storage / service workers if any, then navigates to
the same URL with a cache-busting query so `index.html` and its hashed JS/CSS
are fetched fresh — plain `location.reload()` is not enough on GitHub Pages /
Safari), immediately above either "Sign out" or "Sign in" depending on
session state, — separator — / a small non-interactive line showing the app's
build timestamp (for diagnosing which deployed version is running). Session
diagnostics live under Settings → App.

Dropdowns and overflow menus (plan ···, block ···, block library picker, app menu,
calendar menus, archive/library category menus) all portal to
`document.body` so they are not clipped by sidebar or modal overflow; they
flip above or below the trigger (6px gap) and clamp inside the currently
visible viewport, inset by the device safe area. The visible viewport is
re-measured as the iOS software keyboard opens, closes, or shifts the visible
area. While a run tray is docked, menus that horizontally overlap it treat the
tray's top edge as the bottom of the usable viewport rather than sliding
underneath, scrolling inside the panel if the menu is taller than the
remaining space.
Compact overflow menus share one panel chrome (radius, padding, 12.5rem min
width, 0.9rem items); the block-library picker and calendars panel are the
wider variant. They close on
Escape or on an outside `mousedown` in the capture phase; that outside
press is cancelled so it does not activate the control underneath (the
following `click` is swallowed too). While a
menu's native color picker is focused, that picker does not count as an
outside click. An open menu claims the next Escape keypress: editors and
modals yield their own close-on-Escape while any fixed menu is open, so
Escape peels the topmost layer first.

### 7.6 Notices / toasts

A single-slot (only one at a time) toast anchored to the bottom of the
screen (above nested dialogs), styled per kind (`success` | `error` | `info`), optionally with an
action button (used for "Undo" after deleting a task) and/or a shrinking
progress bar indicating time-to-auto-dismiss. Every toast has a small ×
button that dismisses it immediately. Success and info notices
auto-dismiss after a default delay (~5s, or a custom delay if specified —
Quick undo / Major undo seconds from Settings; `0s` disables undo);
error notices persist until the user dismisses them, another notice
replaces them, or the current action completes/clears them, since they must
not be missed. On app startup, the current build timestamp is compared with
the last timestamp stored in local storage; when it changes, a success toast
says "App updated" with a "What's new" action button that opens the
changelog modal. That toast stays up for the Major undo window, at least
5s (10s default; a `0s` setting falls back to the 10s default rather
than vanishing).

### 7.7 Time & duration "scrub" interaction

Both the anchor's time control (native `<input type="time">` on
touch/coarse-pointer devices, direct text entry on fine-pointer desktops)
and a task's duration hours/minutes `<input type="number">` fields support
a secondary "click-and-drag vertically to change the value" interaction layered on top
of their normal click-to-type behavior, tuned for both mouse and touch:

- A small movement threshold (a few pixels) must be exceeded, and only if
  the drag is more vertical than horizontal, before scrubbing "activates";
  this lets a plain tap/click still open the native picker or focus the
  field for typing, while a deliberate vertical drag changes the value
  without opening the picker (important on mobile, where opening the
  native time picker mid-drag would be disruptive).
- Once active: dragging up increases the value, dragging down decreases it,
  in fixed-size ticks per some number of pixels moved:
  - Duration **minutes** field: step-minute increments (1, 2, 5, or 15 from
    Settings) off the nearest multiple of the step (total duration minimum
    1 minute).
  - Duration **hours** field: 1-hour increments (minutes preserved).
  - Anchor / intended-end time: step-minute increments for minutes (rolling the
    hour when crossing a step boundary), or whole-hour increments if the drag started
    with the cursor/caret over the hour portion of the time text. Arrow
    keys use the same stepping (native minute-segment wrap is overridden).
  - Duration minutes can also be nudged by 5 minutes (hours by 1 hour) via
    the Up/Down arrow keys while the field is focused.
- Releasing simply stops the drag; if scrubbing never activated (i.e. the
  pointer barely moved), the field still receives its normal click
  behavior (focus + select the text, for typing).

- On fine-pointer desktop browsers, focusing the anchor/intended-end time
  reveals the otherwise invisible control as a normal text draft with the
  whole current time selected. Typing a complete replacement such as
  `12:15` or `1215` applies once the minutes are complete. Once a typed
  time is complete, starting another digit entry replaces it rather than
  appending digits; moving the caret or deleting first returns to ordinary
  text editing. In a 12-hour clock format, an omitted meridiem preserves
  the current AM/PM for hours 1–11; a bare `12` means noon, while `0` and
  `13`–`23` behave as 24-hour values. An explicit `a`/`am`/`p`/`pm` suffix
  wins. Enter or leaving the field also accepts finished shorthand (`915`,
  `12`, or `12:5`), Escape discards the draft, and an invalid draft reverts
  on blur. Touch/coarse-pointer devices keep the native time input/picker.

### 7.8 Sidebar drag-to-reorder (tasks within a group, and blocks within a
library category)

Pressing and dragging on a task/block row's main content area (title +
duration, not the trailing controls) reorders it within its list:

- On **touch**, the pointer must be held still for 0.15 seconds before a
  drag can activate (movement beyond the threshold during that hold cancels
  the gesture so scrolling and taps still work). **Mouse** drag activates
  immediately once the movement threshold is met.
- A small movement threshold must be exceeded before a drag "activates"
  (so a simple click still opens the inline editor, not a reorder). On a
  Home plan row, touch activation also waits for vertical movement to
  dominate.
- Once active, a light haptic tick fires on supported devices, a body-level
  CSS class flags "reordering" (used to suppress other hover/interaction
  affordances during the drag), and a horizontal line indicator shows where
  the dragged item would land as the pointer moves over other rows
  (computed by comparing the pointer's Y position against each row's
  vertical midpoint).
- While an active plan-block drag is near the top or bottom edge of its
  scrollable sidebar, the sidebar auto-scrolls in that direction. Scrolling
  accelerates toward the edge and the drop indicator is recalculated as new
  rows are revealed.
- Releasing commits the reorder (a no-op if dropped back at/adjacent to its
  original position) and suppresses the row's own click handler for that
  same release (so it doesn't also re-open the editor).

### 7.9 Running a plan

The Plan sidebar is for drafting multiple plans. A **run** puts one group
against the clock, and multiple groups may run concurrently. Each running
group's own card in the sidebar carries that run's controls, while one
compact ambient readout per run stays visible outside it — stacked bottom
**run trays** on desktop or stacked top **run strips** on mobile, newest
lowest in the stack. Tapping an ambient surface opens the expanded **run
sheet** for that run — a compact status sheet built around the same
ring-and-agenda hero on both form factors; desktop uses its extra width to
make the ring and supporting copy much larger rather than repeating the
plan sidebar's editable block list. When several runs are active, centered
plan tabs in the sheet header choose which run the sheet shows:

1. **"Start plan"** (planning sidebar, to the right of the group's title
   when expanded) appears on an enabled group when wall-clock now belongs to
   the occurrence selected by §4.5: from one hour before its start through one
   hour after its end, whether the occurrence is floating or pinned. While
   **this** group is executing, the same button reads **End plan** (even when
   the group is collapsed) and ends that run (§7.9.8).
   While a **different** group is executing, eligible groups keep their
   **Start plan** button and start alongside the existing run without a
   replacement confirmation. Runs are ended individually and manually,
   except for the automatic completed-run rules in §7.9.9.

   When the occurrence execution would use still starts in the future, the
   group's overflow menu — expanded or
   collapsed — starts with **Start plan**. Choosing it uses the same
   entering-execution path, so the run pins that upcoming occurrence and the
   blocks stay at their planned times (for example, a morning plan can be
   started the night before). The menu item is omitted once the occurrence
   has started, while that group is already running, when the plan has no
   active blocks, and for anchors pinned to a past occurrence — including an
   expired or deliberately back-dated past pin — so a past pin is not
   silently floated onto a future day.
2. Entering execution: persist a durable run-scoped start transition with a
   fresh immutable `runId` and owner metadata. Starts are additive, but the
   same transition also carries the exact end facts of any already-completed
   active runs whose occurrences do not overlap the newly starting occurrence
   (§7.9.9, §8.4); infer the occurrence
   `now` belongs to using the floating/pinned rules in §4.5 (including a
   previous-day start for an early Ends plan or a still-active overnight
   occurrence), flip to `anchor.kind: 'start'` via
   `toggleAnchorPreservingStack` while preserving that occurrence, and mark
   the anchor `pinned: true`; set `intendedEndAt` from the resolved stack
   end if not already set for
   this run; turn the group on (`enabled: true`) if it was collapsed; and
   surface the ambient run control — the bottom **run tray** on desktop or
   the compact top **run strip** on mobile. On mobile the started plan also
   scrolls to the center of the upper plan lane. The running group's own
   card in the Plan sidebar still carries the detailed run controls below;
   the ambient surface is the compact way back into them. While the run is
   active, the sidebar follows the current/upcoming block as described in
   §7.1, including when the expanded run sheet closes.
3. **Run surfaces while runs are active** — the detailed run sheet is
   shared, but compact ambient surfaces dock differently by form factor.
   Multiple concurrent runs render one surface each, stacked in run order.

   **Desktop compact tray:** a floating card docked bottom-center while a
   run is active — the ambient "something is running" surface, styled
   after the iOS Live Activity, themed with the rest of the app — a light
   card in light mode, dark in dark mode — with neutral chrome: accent
   colors survive only in the ring sweep and segment fills. The compact
   desktop card uses a restrained upward shadow, smaller than the expanded
   sheet's floating shadow. The card is a
   text agenda beside a right-hand column: every row leads with its
   block's **start time** on a fixed-width muted column — the block before
   the current one (dimmed) above the headline, the headline row showing
   the current block's title (`Up next · …` between blocks, `Your plan is
   complete!` once the stack is past), and the next upcoming block with
   its duration below; the right column carries a circular **progress
   ring** (Live-Activity-style sweep of the current block's elapsed
   fraction starting at 12 o'clock with the countdown inside; empty ring
   counting down to the next block between blocks). A full-width
   **segmented progress bar** runs under the text block — one segment per
   non-disabled block, separated by narrow 1px gaps and filling elapsed
   portions with block/group accent while unreached portions keep a muted
   but visible tint of that color; separate red vertical lines cross the
   bar where each run alarm's fire time lands on the whole-run compressed
   scale (matching the iOS Live Activity rather than clipping marks inside
   their owning block); and Live-Activity compression applies: segments
   longer than 45 minutes are allotted a fixed 45-minute visual width and
   carry a zigzag compression mark. The progress bar eases forward as time
   passes; schedule edits move each segment straight to its new position
   instead of animating from the old one. The tray is one large open
   target — tapping or clicking it expands the card into the **run sheet**
   while leaving the run active.

   **Mobile compact strip:** on phones (<720px) there is no bottom tray or
   bottom clearance spacer. Instead a short full-width strip sits in
   normal flow directly under the fixed top chrome. Its single text row is
   arranged in three columns: a small live dot and the plan name at the
   left, the current block bolded and centered (`Up next: …` before the
   first block, `Plan complete` after the last), and the compact countdown
   at the right. The strip has a uniform gray surface and a soft white
   downward shadow to separate it from the plan list. Its live dot
   is orange, independent of the plan accent. Beneath the text row are two
   linear progress tracks: the upper
   track is the current block's elapsed fraction and the lower track is the
   same segmented whole-plan bar used by the desktop tray — one segment per
   non-disabled block, filled with each block's color or the plan color,
   with the same compression marks and alarm ticks. Both tracks update once
   per second with time, expose progressbar semantics, and jump rather than
   animate where reduced motion is requested. Tapping the strip opens the
   run sheet as a fixed top overlay above the rest of the app (over a
   dimming scrim, below the modal layer); the overlay is bottom-rounded,
   sized to its summary content up to `min(88dvh, 46rem)`, and closes back
   to the compact strip through its × button, tapping its top header, Escape,
   or tapping the scrim.

   **Desktop expansion:** the expanded run sheet is the same bottom-docked
   card grown in place (a measured height animation plus a matching width
   transition — no separate overlay, no crossfade), staying bottom-anchored
   and theme-following while widening from the compact tray into a larger
   desktop status window; a dimming scrim fades in behind it. Like the
   phone sheet, it sizes to its compact content instead of claiming most
   of the viewport, capped at `min(88dvh, 56rem)`; upcoming alarm rows
   scroll inside their bounded section when needed. Compact content and
   expanded content swap inside the card with a short fade. The plan pane
   runs full height underneath the desktop tray, but expanded panels cap
   their height against the lane above the compact tray with a 48px
   allowance back, while scroll centering uses the reduced lane. A spacer at
   the end of the plan list (sized off the dock's measured height) lets the
   last card scroll clear, and the desktop calendar reserves matching
   clearance below the time grid so its bottom edge and latest hours stay
   above the floating tray
   instead of stopping behind it.

   **Shared expanded sheet:** chrome is deliberately neutral (no
   plan-color tinting). The shared layout, top to bottom, is: a header with
   the live-dot "Running" kicker beside the plan name, the block count and
   run start–end range, and an × close button; when several runs are active,
   centered plan tabs share that same header line and the selected plan's
   name lives in the selected tab rather than being duplicated beside the
   kicker; the run's upcoming alarms
   (struck through when muted for this run, with per-alarm mute toggles and
   a Mute all control on the owner device while other devices see them
   read-only; hidden when none remain — and while the sheet is expanded the
   ambient alarms peek bar hides, since the sheet lists them); the
   current/up-next hero; and the footer actions. When affirmative
   ownership copy accompanies the alarm list, the redundant "Alarms"
   heading is omitted while mute controls remain available. Ownership
   copy uses warning-orange text for legibility. Alarm fire times keep
   their date and time together on one line. When no upcoming alarms
   remain, the whole alarm section — including ownership copy and the
   transfer action — hides. On
   desktop the header fits on one line; on phones it wraps onto two lines —
   the kicker and plan name first, then the block count and run range.
   Numeric run countdowns use `m:ss` below one hour without zero-padding
   the minutes (`4:32`, `0:30`) and `h:mm:ss` at one hour or longer.

   The hero is also shared: a larger circular block countdown beside a
   compact agenda of neighboring blocks — two previous blocks and the next
   four upcoming blocks on both phones and desktop — all smaller than the
   current block and increasingly faded farther from it. The current or
   up-next block remains bold and leads with its start time in the same
   left-hand column. Before the first block begins, that bold position
   instead reads "Plan starting in" followed by the numeric countdown,
   with no time-column entry, and the upcoming rows begin with the first
   block so the block about to start stays visible. Once the run finishes,
   that bold position reads "Your plan is complete!" on desktop and "Plan
   complete" on phones. Otherwise, because the ring carries the live
   countdown, the sheet omits the state eyebrow, textual time-left/end
   meta, and completion count. The segmented whole-plan bar spans the
   hero's full width below those rows.
   On phones this compact agenda is the whole block view. Desktop uses the
   same compact agenda rather than repeating the plan sidebar's ordered
   block list. Its extra width is spent on scale: the circular countdown
   becomes the dominant object. Current and neighboring agenda copy scale
   with viewport width so wider desktop windows use larger type. The
   segmented plan bar is thicker and the footer controls are larger. Editing
   and done toggles remain in the running group's sidebar card, so the
   sheet stays a single glanceable status surface. On desktop the footer
   keeps **I'm delayed** as a compact primary action beside **End run** at
   the right; on phones **I'm delayed** fills the available footer width.
   The × button, tapping the sheet's top header, Escape, or tapping the
   scrim returns to the ambient surface (the bottom tray on desktop, the top
   strip on mobile).

   **"I’m delayed"** (the running sidebar card's row action and the run
   sheet's primary action) inserts an empty spacer titled "Delay" with
   `delay: true`. When wall-clock now is inside a block, insert
   immediately before that block (or before the previous active block when
   still within 5 minutes of the current block's start), sized to the
   elapsed time from that block's start to now rounded to the nearest 5
   minutes (minimum 5). When now is outside the stack, append at the end —
   after the stack ends, size from stack end to now (minimum 5); otherwise
   use 5 minutes. Available for the whole run (not disabled by time).

4. **Alarms**: when the running group has upcoming alarm rules, a small
   theme-following **alarms peek bar** accompanies the ambient run
   surface — riding on the top edge of the bottom run tray on desktop, or
   attached directly beneath the top run strip on mobile — with the label
   "N alarms set: <times>" (times via the shared alarm list format,
   today unlabelled). When another device owns the run, the collapsed
   label instead warns in orange that those alarms are set but not armed
   on this device; tapping still reveals the detailed ownership status and
   any available transfer action. The alarm list expands upward from the
   desktop tray or downward in normal flow from the mobile strip: one line
   per alarm (grey time · block · timing · ♪ sound),
   hairline-separated rows, an **All alarms** mute row on top, and a small
   suppressed note below. Alarms beyond the auto-end deadline stay in the
   list with the reason "Won’t ring — auto-end first"; their toggles are
   unavailable, they do not count as armed, and they are omitted from the
   armable mute-all set. The owner device gets per-alarm and mute-all
   run toggles (strikethrough = disabled for this run); other devices see
   the list read-only. Clicking anywhere in the expanded area collapses
   it (the toggle buttons handle their own click). The bar hides
   while a software keyboard is open or when no upcoming alarms remain.
   Per-run disables
   are stored locally on the owner device and mirrored onto the synced
   `executionOwner` record (`disabledAlarmKeys`, `muteAllForRun`), and a
   run-disabled alarm's tick is hidden from the calendar. The owner keeps a
   `alarmDelivery` classification (system alarms, regular-notification
   fallback, partially scheduled, unavailable, or unknown/legacy).
   Reopening or merely viewing a run never re-arms alarms
   or changes ownership. Ending a run cancels alarms
   immediately rather than waiting for the normal sync debounce.
5. **Current block**: while wall-clock now falls inside a non-disabled
   block's resolved range (`start ≤ now < end`), that row colors the title
   with a darker variant of the block's calendar color in light appearance
   or a lighter variant in dark appearance, and carries a 4px strip along
   its bottom edge — the exact block color in light appearance, the same
   lighter variant in dark — filled left→right with the block's elapsed
   fraction. Like the run bar's segments, the fill animates smoothly as
   time passes but jumps straight into place when schedule edits move or
   resize the block.
   Only the current block carries this strip; past blocks do not keep a
   completed strip.
6. **Finished toggle**: beside each non-delay block, a clickable pending icon
   (circle with three dots) or green check when `done`. Starts pending; click
   the icon to toggle `done`. Completed rows recede: the toggle, title,
   duration, time, color picker, and disable button render at reduced
   opacity. Clicking the row title/main area opens the
   inline editor so duration/title edits stay one tap away.
   Delay spacers omit the control but keep matching empty space so rows
   align; clicking a delay row's title still opens the editor. Cleared with
   `intendedEndAt` when execution ends.
7. **End time and delay**: in both planning and running views, the anchor
   selector and editable time/day controls use an underlined text treatment;
   the primary plan action, menu, and delay action use compact rounded
   buttons. While running, the first timing row keeps the order **Starts**,
   scrubbable start-time input, and the
   occurrence-day chip, followed by **Goal:**, the scrubbable intended-end
   time input, and a tiny signed day offset only when the Goal falls on a
   different calendar day (for example, **+1**); the goal day is not separately
   pinnable. Gaps between these controls are compact. The stack time range is
   omitted while running. The second timing row shows the end status on the left and the
   compact quiet grey **I'm delayed** chip on the right; its contents may wrap
   on narrow screens. On-time/early status uses green text without a
   surrounding panel, while late status uses red text without a panel. Status
   copy shows green **✅ Ending on time**, green **🎉 Ending at … (Xm
   early)**, or red **Ending late at … (Xm late)** — switching **Ending** →
   **Ended**
   once wall-clock now is at or past the stack's actual end. If the mobile
   plan card is too short, the block list yields its space and stays below the
   status; any content past the card edge is clipped by the card.
8. **End plan** (the running group's title-row button, expanded or
   collapsed) records an exact durable end for the active `runId`, clears
   the visible execution state and that group's
   `intendedEndAt` and any task `done` flags. The occurrence anchor remains
   pinned through the restart grace in §4.5 rather than being cleared with
   the run state; the **run tray** and any
   open run sheet simply undock/close. Ending first confirms via a
   native dialog only when alarms could still be interrupted: the owner
   confirms while enabled future alarms remain ("End this run? Alarms for
   this run will turn off."), and any other device confirms when an iOS —
   or unknown — owner may still have alarms scheduled ("…may still be
   scheduled on {device}."). For a web owner, the prompt honestly says
   alarms may still ring in that browser while it remains open. Runs with
   no upcoming alarms end without a prompt. After ending execution,
   the user may flip the group back to Ends in planning if they want.
   Multiple groups may execute at once; ending one leaves sibling runs
   active. When the app loads (or sync delivers)
   already-active runs, each group is expanded once per run
   alongside its tray — a run already past its auto-end
   window (§7.9.9) ends instead. Collapsing the executing group in the
   planning sidebar still leaves the run active: the collapsed
   row is highlighted and its **End plan** button still ends the run.
9. **Auto-end**: auto-end is lazy, validated cleanup rather than a backend
   scheduler. The Settings horizon is the universal backstop: any open
   client may notice once wall-clock now is N hours or more after the last
   non-disabled block in the executing group (N from Settings, default 2),
   using the stored anchor times (not remapped onto today). Two
   concurrent-run rules are layered over that backstop, with the earliest
   deadline winning: a completed run whose blocks do **not** overlap the
   concrete occurrence being started ends atomically when the next plan
   starts; a completed run whose blocks **do** overlap another still-active
   run ends fifteen minutes after completion. Clients check on initial
   sync, at deadline timers, on window focus, and when visibility returns;
   ownership does not matter. A notice
   is a distinct `auto-end` execution transition, deduplicated by run in
   the device-local execution outbox. It is not applied optimistically.
   The execution transaction rereads the latest synced plan and settings,
   recomputes the applicable deadline — including whether the completed
   run overlaps another currently active run — and commits only while the
   noticed run is still active and that deadline has passed. If the plan was
   extended, blocks were re-enabled, settings moved the deadline later, or
   the run already ended, the notice no-ops or conflicts and remote state
   wins. Offline notices may wait in the outbox, but they validate only
   when the outbox drains. When validation commits, the same transaction
   writes the run's exact end fact, clears the active execution state and
   legacy mirror, collapses the group, and removes that group's
   `intendedEndAt` plus run-only task `done` flags from the latest synced
   plan while preserving unrelated fields. Ending a run manually leaves its
   expanded/collapsed state unchanged. If the stack has no active blocks,
   it does not auto-end. Delays that push the stack later also push this
   deadline. There is intentionally no backend sweep, so a run that nobody
   opens remains mirrored as active until a client notices it.

## 8. Core interaction flows

### 8.1 Editing the plan (all local, until synced)

Every plan mutation — add/update/remove/reorder a task, add multiple tasks
at once (from the block library), replace all of a group's tasks (revert to
its saved checkpoint), add/duplicate/remove/reorder a group, rename a
group, recolor a group, enable/disable a group, save/update/revert a
group's checkpoint, or change a group's anchor — goes through a small set
of pure reducer-style functions operating on the whole `Plan` object,
applied via `setState` (no external state library). All of these are
optimistic/instant in the UI; there is no separate "save" step for editing
— persistence happens automatically in the background (§8.4).

Deleting a task shows an "Undo" toast (progress bar over ~5s) that, if
clicked, re-inserts the exact same task object back at its original index.
Saving/updating a group's checkpoint and reverting to it show the same kind
of "Undo" toast (~10s), restoring the exact previous checkpoint or task list,
respectively (§4.6).

Deleting a group requires a native `confirm()` dialog ("Delete this plan?")
and is blocked (with an info toast: "Keep at least one plan.") if it's the
only group left; otherwise an Undo toast (~10s) can restore the plan at its
prior index. Duplicating a group inserts an
exact copy (fresh ids for the group and every task; tasks/name
[unnamed]/color/enabled state/checkpoint are copied, and the anchor keeps
its kind/clock time but is unpinned as a floating template) immediately after
the source group. Reordering a group ("Move up"/"Move down" in its overflow
menu, disabled at the top/bottom of the list respectively) swaps its
position with the adjacent group — there is no drag-to-reorder for groups.

### 8.2 Live "preview" while editing (sidebar ⇄ calendar reactivity)

Two kinds of in-progress edits are mirrored onto the calendar overlay
*before* they're committed to the Plan, purely for visual feedback,
resolved via a small preview layer sitting between the raw Plan and what's
actually rendered:

1. **Editing a task inline** applies changes to the Plan live, and the
   form additionally streams a live preview object `{ groupId, taskId,
   title, durationMinutes, empty }` up
   to the top level on every keystroke/toggle (debounced only by React's
   own render batching — effectively "live"), which is overlaid onto that
   one task (by id) wherever it's rendered — so the calendar also mirrors
   draft states the Plan doesn't hold yet (a blanked-out title, an
   un-blurred duration being typed).
2. **Dragging a block-stack event on the calendar** (see §8.3) streams a
   live millisecond delta for the whole group up to the top level. The
   *sidebar's* derived group list applies that delta to the dragged group's
   displayed anchor (so its anchor-row time and task rows preview the new
   position live); the *calendar's* own derived group list deliberately
   does **not** apply it, since the calendar already expresses the live
   drag purely through direct DOM transforms (§8.3) and re-shifting its
   anchor too would double-apply the movement. Neither touches the Plan
   until the drag is dropped.

Both preview mechanisms are pure/derived (`useMemo`) and are cleared
whenever the calendar's visible date range changes.

### 8.3 Calendar rendering & the "task stack" drag

- **Google events**: rendered non-editable, ordered visually behind
  in-app blocks, colored per calendar, with size-dependent CSS classes for
  very short events (≤5 min, ≤10 min, <30 min) so labels still fit.
- **In-app block events** (one FullCalendar event per task, across all
  *enabled* groups, positioned via §4.4's stack resolution: a floating group
  uses the same now-inferred occurrence as the sidebar and calendar actions,
  while a current pinned group or concrete execution occurrence uses its own
  concrete day; no occurrence is copied onto other viewed days. The rendered
  set includes `empty`/spacer tasks, which use desaturated/muted colors
  instead of being omitted, and excludes `disabled` tasks entirely): each
  carries the block's `color` falling back to the group's color, saturated ~20% and
  darkened ~15% for calendar rendering only (pickers/sidebar/iOS keep the
  true color; spacers get the muted variant of that adjusted color), plus
  a 5px accent bar in the *group's* unmodified color along the left
  edge — painted as a pseudo-element over the border area so it runs flush
  corner-to-corner with no miter and can't be stomped by FullCalendar's
  inline border updates — edged by a 1px half-opacity white hairline, so a
  multi-color plan still reads as one stack, is move-only
  (`startEditable: true`, `durationEditable: false` — duration is owned by
  the plan, resizing is explicitly reverted), and tracks its source
  task/group id as custom metadata for click/drag handling. Each event's
  label renders the start time floating beside the title on the first line
  so wrapped lines run flush left, wraps onto further lines as space
  allows, then ellipsizes once it exceeds the event box's available height
  (for ≤5-minute events below 1.7× zoom, ≤10-minute events below 0.9×,
  ≤15-minute events below 0.5×, and ≤20-minute events below 0.4×, time and
  title stay on one baseline and the label overflows above the box instead); label text color is chosen
  per-event for WCAG-contrast against that event's background color (black
  or white, whichever has the higher contrast), with a soft outline in the
  opposite color so it stays legible over any group color.
- **Alarm lines**: each configured block alarm renders as a small red
  bell marker in the time gutter (day view only): a pure-red bell icon
  at 80% opacity at the right edge of the axis cell next to the day
  columns, vertically centered
  on the exact fire time (each axis cell covers one 15-minute slot, so
  the mark's `top` is the fire time's fraction of that slot). Markers
  never intercept pointer events. They come from the same `resolveStack`
  geometry as blocks, including exact midpoint pins, and are omitted for
  disabled blocks and individually disabled alarm rules. In planning/
  views configured marks keep the normal red emphasis. For the running
  group, alarms already past when the run started — or that have
  since passed and are no longer armed — render faded at about 25%
  opacity; alarms disabled only for this run are hidden outright. The
  gutter is shared across columns in 3-day/week views, so markers are
  suppressed there — and they only exist while the day view shows the
  plan's day (positions are relative to that day, so browsing other days
  draws none). Because each marker carries the group's id, the
  live stack-drag transform slides it along with its blocks. Unlike the
  previous in-block lines, gutter marks also cover alarms whose fire
  time lands outside every block.
- **Dragging any one block** in a stack visually moves the **entire
  group's** blocks together by the same delta, in real time, while
  dragging — not just the one grabbed event — by directly transforming the
  DOM elements of the *other* sibling blocks in the same group (never the
  dragged element itself, which FullCalendar's own mirror already tracks)
  in lockstep with FullCalendar's drag "mirror" element, all re-synced on
  every `requestAnimationFrame` tick together with each visible block's
  floating time-label text (so labels never drift out of sync with the
  visual position mid-drag — a bug in an earlier version). The calendar
  itself never re-renders the dragged group's anchor mid-drag (it always
  reads the *unshifted* plan and expresses the live delta purely via these
  DOM transforms); only the sidebar's live preview layer (§8.2) shifts the
  anchor for its own display, so the two views can't fight over layout
  during a drag. A custom `eventAllow` guard: (a) blocks
  drags entirely during a pinch-zoom gesture, (b) allows Day-view vertical
  movement through adjacent-day overflow slots while retaining the day-column
  guard in multi-day views, (c) refuses any change that would alter duration
  (guards against accidental resize being interpreted as a move), and (d) tracks
  the very first allowed pointer position as the drag's local origin so
  only actual pointer movement counts (cancels out any initial
  snap/centering jump FullCalendar itself introduces at drag start).
- **Dropping** reverts FullCalendar's own single-event mutation (since the
  visual move was already handled manually across the whole group) and
  instead commits a single, real anchor update for the group: the anchor's
  stored time is shifted by the same delta that was dragged. This is the
  exact same code path as manually editing the anchor time field — a drag
  is just another way to change the anchor.
- **Clicking** a block (rather than dragging it) does not open the editor;
  it scrolls the matching sidebar block into view and highlights it for
  three seconds. In Day view the time grid is a continuous vertical timeline
  centered on the logical viewed day rather than a hard midnight-to-midnight
  clip. It renders midnight through midnight by default; enabled Time Block
  blocks — not Google Calendar events — determine how far that timeline
  extends before or after the day. An occurrence intersecting the logical day
  renders in full through the overflow (clipped only at the overflow
  horizon), so a Monday-night → Tuesday-morning plan continues below midnight
  on Monday and extends backward above midnight on Tuesday. That is the same
  pinned-or-inferred occurrence crossing midnight, not another daily copy;
  browsing later days renders nothing unless the occurrence's spillover or
  another enabled occurrence intersects the opened timeline. If widening the
  timeline reveals another enabled occurrence inside the
  overflow, that occurrence also renders and can widen it further, bounded by
  the configured horizon. The current horizon is one adjacent day in either
  direction, but the calculation is parameterized by an overflow day count
  rather than hard-coding ±1 so it can support multi-day overflow later.
  Overflow endpoints round outward to whole-hour slot boundaries, matching the
  time grid's hourly labels. Timed Google Calendar events never widen the
  range themselves, but events intersecting the opened range render in the
  overflow; the Google events fetch uses FullCalendar's exact active range
  (including slot overflow) rather than a fixed ±1-day padding. Prepending
  earlier hours compensates `scrollTop` so the visible clock time does not
  jump. The full left time-label area for overflow slots, including unlabeled
  quarter-hour rows, is tinted saturated light orange for previous-day hours
  and saturated light blue for next-day hours; labeled overflow rows use
  matching orange or blue text. The gutter repeats the adjacent day's
  uppercase full weekday (for example, **TUESDAY**) sideways once per hour,
  centered horizontally in the gutter and vertically in the visual gap
  between the hour labels bounding that hour. The sideways label uses muted
  neutral ink and has a text shadow in the same orange or blue wash as the
  gutter for legibility. CSS container queries swap the full weekday for its
  uppercase three-letter form when the full word does not fit the available
  inter-hour space (and hide it when even the short form does not fit); no
  JavaScript measures that space. The current logical day carries no
  sideways day label, and overflow rows do not use direction arrows.
- **Zoom**: pinch gesture (touch) or Ctrl/Cmd + mouse-wheel scroll changes a
  vertical zoom factor (clamped 0.3×–2.5×) applied to the calendar's row
  heights and exposed as a CSS custom property for zoom-dependent labels.
  Zoom is anchored to the pointer (wheel) or the midpoint between the two
  touches (pinch), adjusting the time-grid scroller so content under that
  point stays put instead of stretching from the top. The anchor is measured
  as a fractional position among the rendered slot rows rather than inferred
  from the nominal zoom ratio, so integer-rounded row heights do not
  accumulate drift. A continuous wheel burst retains its initial anchor until
  the wheel pauses or the pointer moves; a pinch retains the anchor captured
  when the gesture starts. After each zoom commit FullCalendar receives the
  matching scroll time before a direct measured correction, preventing its
  deferred scroll restoration from overwriting the anchor; one next-frame
  measured pass covers any late slot layout. The left gutter's time labels
  keep a constant font size at every zoom, and the red now-line stays pinned
  to the current absolute time on the viewed day's continuous timeline,
  including overflow (its position is driven by a `--now-top-px` property
  recomputed from the measured positions of the individual slot rows).
  Starting a pinch while a block drag is in progress cancels the drag/discards
  its pending move.
- **Fit enabled plans**: when a plan's enabled flag flips on — toggled on
  in place; a newly created/duplicated/stamped-back plan appearing already
  enabled does **not** refit — the time grid
  scrolls so every enabled stack intersecting the visible calendar range is
  in view — 0.5s ease-out, **centered** in the time grid. Day view measures
  overnight spillover relative to the logical viewed day; multi-day views
  measure each concrete stack relative to its own anchor day so plans on
  different dates do not look like one multi-day-tall range. Disabling or
  removing a plan, resizing the viewport, and the view crossing in/out of
  today never trigger a fit; edits to an already-enabled plan don't either
  (only the set of enabled plans is watched). If they already
  fit in the viewport, it does not scroll. When it does scroll, if today's
  current-time bar can share that viewport with the stacks, extra space is
  kept on the now-bar side so the bar stays visible; otherwise the stacks
  stay centered. The now-bar is not used to zoom extra or to trigger a
  scroll on its own. If the stacks cannot fit at the current zoom, it
  zooms **out** until they occupy about 90% of the time grid (never in;
  still clamped to 0.3×). Scroll and zoom share the same 0.5s ease-out;
  zoom is not animated when it does not change. Debounced (~250ms) and
  skipped while the user is scrubbing a time, dragging a stack, or pinching
  zoom, so it does not fight live interaction — an enable that lands
  mid-interaction still fits once the interaction ends. Not run on the main
  calendar's first layout. The main calendar instead scrolls once to center
  today's current-time indicator in the time grid after the slat rows finish
  sizing (clamped to the scrollable range). Opening the app or returning the
  web page to the foreground recenters that current-time position in the
  same way whenever the visible range contains now; this return scroll never
  changes zoom and does not trigger plan fitting. The fixed 6am `scrollTime`
  still applies when the range excludes now; execution's calendar does fit
  on mount.
- **View controls**: Day / 3-Day / Week view switch (Week hidden on narrow
  viewports); Previous/Next/Today navigation; a "not today or tomorrow"
  warning icon appears next to Today when the visible range is neither
  (since the whole app's mental model is "plan around now"); a calendars
  picker (checkboxes with each calendar's color swatch and name; visible
  calendars determine which Google events are fetched/shown, and that
  choice syncs across devices in Settings — see §7.4) and a general
  overflow menu (show/hide all-day events; view switcher) — both portaled
  like other overflow menus (§7.5). While the Google calendar list is still
  loading after sign-in, a small spinner appears just left of the calendars
  icon button.
- **Sync status indicators per task**: while the task's group has been
  pushed to Google Calendar for its current pinned-or-inferred occurrence
  day, its row (in both sidebar and implicitly via what's fetched from
  Google) shows either a
  "matches" checkmark (the live stack exactly matches the last successful
  push's fingerprint for that task) or an "out of sync" calendar icon
  (something changed since the push — title, time, or duration), placed
  immediately after the duration.

### 8.4 Cross-device sync (Firestore)

- One document per user at `users/{uid}` containing: `updatedAt` (ISO),
  `plan` (each group's checkpoint travels inline with it), `blockLibrary`,
  `targetCalendarId`, `pushedEvents`, `pushSnapshots`, `calendarAutoSyncs`,
  and a compatibility
  mirror of the earliest-started active execution (`executingGroupId`,
  optional `executionOwner`, and optional `executionRunId`),
  `savedCalendarUsers` (address book of `{ id, name, email }` for calendar
  invites; unique by lowercased email),
  `settings` (user preferences: default new-plan anchor, default Custom
  block minutes, time step, Quick/Major undo seconds (`0s` disables undo),
  execution auto-end hours, default alarm sound, alarm sound order,
  execution Live Activity
  enabled, text-size scale, hidden calendar ids, visible overlay calendar
  ids — see §7.4), `customSounds` (registry of user-uploaded alarm sounds —
  a map keyed by `custom-<uuid>` id with `{label, durationSeconds, sizeBytes,
  storagePath, downloadUrl, createdAt}` entries; capped at 25 by
  firestore.rules, audio files live in Firebase Storage — see §12.7).
- The app flushes an already-pending debounced user-document write when the
  page is hidden or reaches `pagehide`. This reduces the loss window but does
  not replace the calendar-specific outbox in §8.5.2, which is recorded
  synchronously when calendar drift is first evaluated.
- **`executionOwner`** is informational sync metadata, not a presence or
  health guarantee:

  ```ts
  type ExecutionOwner = {
    deviceId: string
    platform: 'ios' | 'web'
    label: string       // device name on iOS; “Web browser” on web
    startedAt: string   // ISO
    alarmDelivery?:
      | 'unknown'
      | 'alarmkit'
      | 'notifications'
      | 'partial'
      | 'unavailable'
    deliveryUpdatedAt?: string // ISO; when alarmDelivery was last published
    disabledAlarmKeys?: string[]
    muteAllForRun?: boolean
    generation?: number  // ownership epoch; see below
  }
  ```

  `generation` is the ownership epoch: a monotonically increasing counter
  that changes on every ownership transfer. New runs open at epoch 1;
  owner records written before the field existed behave as epoch 0, so
  legacy data needs no migration. Owner patches and transfer transitions
  carry the epoch they were written against, and the transaction layer
  requires an exact epoch match before applying them. Because the epoch
  advances on every transfer — including a transfer *back* to a device
  that owned the run before — a mutation delayed across an A→B→A round
  trip stays stale even though it names the owning device again, which is
  the case a plain device-id fence cannot catch.

  One owner record is stored per active run. In the legacy mirror it is
  written when a **new** earliest-started run begins, on any platform, and
  cleared together with `executingGroupId` when that mirrored run ends or is
  replaced in the mirror by the next earliest-started run. Web runs
  deliberately record `platform: 'web'` so other devices can distinguish
  browser-owned alarm delivery from missing legacy ownership metadata. The
  owner updates `alarmDelivery` after capability/permission/scheduling is
  known, stamping `deliveryUpdatedAt` in the same owner patch.
  The timestamp is declarative evidence of when that scheduling state was
  last published — not a heartbeat, reachability probe, or proof that the
  device is currently open. Malformed or absent owner data is treated as unknown;
  it never proves that alarms are or are not active. Run-only alarm disables
  and the native schedules themselves are **not** synced as alarm schedules
  (§10, §12.7), though the owner mirrors the run-only disabled/mute switches
  onto this owner record for display.

  The main-document execution fields are a compatibility mirror, not the
  authority for current clients. Current clients use two fragment documents.
  The authoritative state lives at `users/{uid}/fragments/executionV2`:

  ```ts
  type ExecutionV2Fragment = {
    schemaVersion: 2
    revision: number       // authoritative execution-generation fence
    activeRuns: Array<{
      runId: string        // immutable, generated when the user starts the run
      groupId: string
      owner: ExecutionOwner
    }>                     // all live runs, sorted by startedAt then runId
    active: {              // denormalized earliest run, for readers/debugging
      runId: string
      groupId: string
      owner: ExecutionOwner
    } | null
    endFacts: Array<{
      runId: string
      groupId: string
      ownerDeviceId: string
      startedAt: string
      endedAt: string
    }>                     // bounded exact terminal facts, newest 100
    mirrorWriteId: string  // random id shared with the user-document mirror
    legacyRevision: number // execution fragment revision last synchronized
    updatedAt: string
  }
  ```

  `users/{uid}/fragments/execution` remains the schema-1 compatibility
  fragment understood by older clients. New clients mirror the same
  `activeRuns`/`active`/`endFacts` there, but keep its `revision` counter
  independent because legacy clients transactionally increment that counter.
  `executionV2.legacyRevision` records the schema-1 revision incorporated
  into the authoritative state. This dual representation is required for
  rollout: a legacy client overwrites the whole schema-1 fragment and drops
  fields it does not know (including `activeRuns`), so the schema-1 document
  cannot be the sole home of concurrent-run state while old clients are
  still installed.

  Every start, exact end, validated auto-end, owner-metadata patch, and
  same-run ownership transfer is committed with a Firestore transaction that
  reads both fragments plus the user document, updates both fragments and
  the legacy user-document mirror atomically, and stamps one fresh random
  `mirrorWriteId` into `executionV2` and `executionMirrorWriteId` in the
  user document. A start carries the authoritative v2 revision it was
  causally based on; a mismatched revision or an already-ended run conflicts
  instead of overwriting newer state. Starts are additive in the
  `activeRuns` collection. A start may atomically retire one or more
  completed non-overlapping runs: it writes their exact end facts and the
  new active run in that same transaction, so an old end cannot clear the
  new run and an old start cannot reactivate a retired run. End facts
  exactly identify a run by `runId` plus the legacy group/device/start
  triple; they suppress stale mirrored or reopened state before ownership
  reconciliation. Before mutating visible local state, the client appends
  the same transition to a bounded device-local execution outbox in
  `localStorage`. Auto-end is the exception: because it is only a notice
  that may fail validation, the outbox deduplicates it by run and does not
  project the run away before commit.

  The outbox is drained immediately and retried with backoff,
  foreground/online recovery, and serialized ordering, so an end or start
  survives the app being backgrounded or relaunched during the old debounce
  window. Owner patches for one run/generation coalesce only when adjacent,
  and a same-generation patch is inserted ahead of a still-pending ownership
  transfer for that run. This preserves causal ordering: the transfer then
  carries the user's latest mute/disable controls instead of committing
  first and leaving the generation-fenced patch permanently stale. When the
  bounded queue overflows it evicts owner patches before lifecycle
  transitions so a control burst cannot discard a start or end. Draining
  rereads the queue after every transaction — a start appended while an
  earlier start is still committing is rebased onto the revision produced by
  its local predecessors, and that rebase is persisted back into the outbox
  so an offline retry or relaunch does not drop the second half of a quick
  start/start sequence. Ordinary debounced user-document sync no longer
  writes execution fields at all, preventing an unrelated stale merge-write
  from bypassing the execution fence. A validated auto-end transaction also
  cleans run-only `intendedEndAt`/`done` state from the plan read inside
  that transaction and collapses the group.

  Mixed-version reconciliation happens in two layers. Inside every execution
  transaction, a schema-1 fragment revision different from
  `executionV2.legacyRevision` means a legacy client overwrote the
  compatibility fragment. Before applying the requested transition, the
  transaction folds that single-run legacy view into v2: it imports the
  mirrored run's end, start/replacement, ownership transfer, and
  owner-control fields, while preserving additional concurrent runs that
  the legacy client could not see. Imported replacement runs preserve a
  valid legacy-generated `runId`; an id proven stale because it names a
  different immutable group/start is replaced with the deterministic
  legacy group/device/start-triple id.

  The same transaction also inspects the user-document mirror it already
  read. When `executionMirrorWriteId` matches authoritative
  `executionV2.mirrorWriteId`, the stored mirror cannot merely be listener
  tearing: it is the mirror written by the same transaction unless a
  legacy client merge-write changed the execution fields while leaving the
  unknown write-id field untouched. Any execution-content divergence with a
  matching write id is therefore positive evidence of a mirror-only legacy
  write. The transaction folds that write into v2 with the same
  end/start/replacement, ownership-transfer, and owner-control rules before
  applying the requested transition, then rewrites both fragments and the
  mirror atomically. An unrelated owner patch or lifecycle commit therefore
  cannot erase the only copy of a legacy mirror edit before the passive
  importer has a chance to commit it. When the schema-1 fragment and user
  mirror carry the same single-run view, the mirror is recognized as the
  second copy of that same legacy transaction rather than applied as another
  replacement. Reconciliation is evidence repair independent of the requested
  transition: if the request itself conflicts, the reconciliation still
  commits, while the conflicting start/end/transfer/patch does not.

  The passive listener path handles periods when no execution transaction
  is being committed. New clients subscribe to both fragments and treat v2
  as authoritative whenever it exists; the schema-1 fragment remains the
  pre-migration fallback. The user-document mirror carries
  `executionMirrorRevision` (the authoritative revision mirrored in that
  transaction) and `executionMirrorWriteId`. Matching write ids with
  divergent execution contents identify a legacy client that wrote only
  the mirror; the new client imports that end/start/replacement, ownership
  transfer, or owner-control patch as a corrective execution-outbox
  transition. A mismatched write id means the independent fragment and
  user-document listeners are merely tearing around one atomic transaction
  and is not imported. Documents written before write ids existed fall
  back to the older revision gate: matching revisions with diverging
  contents are a legacy write, while mismatched revisions are listener
  ordering. Because legacy clients know only the single mirrored run,
  reconciliation never treats the mirror's silence about other
  `activeRuns` as permission to end them.

  The transition layer also has a device-generic `transfer-owner` primitive
  for explicit same-run ownership transfer. It targets one active run by its
  stable `runId`, group, original run `startedAt`, the owner device the
  writer observed, and the ownership epoch (`generation`) the writer
  observed. The transaction preserves `runId` and `startedAt`, replaces
  only the owner device/platform/label metadata, advances the epoch by one,
  resets `alarmDelivery` to `unknown`, drops the prior `deliveryUpdatedAt`,
  and carries run-only disabled alarms plus blanket mute unless the
  transition explicitly overrides either one. If the active run no longer
  matches the target the transition conflicts. Epoch fencing decides the
  rest: the transfer applies only while the epoch is exactly the one it was
  written against, so a competing transfer that commits first leaves the
  loser one epoch behind — a conflict the user sees. A retry that lands
  after its own commit recognizes the exact next epoch with its target
  owner already active and no-ops, so confirmed delivery state is not
  rewound; and an entry whose epoch has moved further past — its own
  transfer or competing ones already settled, possibly back and forth —
  drops silently because reapplying could only rewind newer ownership.
  Owner patches carry the same exact-epoch fence: a delivery or run-control
  patch the *previous* owner queued before losing ownership drops silently
  instead of rewriting the new owner's fresh state, and it stays dropped
  even if ownership round-trips back to that owner's device.
- **Archived plans** sync separately at
  `users/{uid}/fragments/planArchive` (`updatedAt` + `planArchive`). Lazy-loaded
  on first open of the Archived plans modal (or before the first Archive action
  from Home). Legacy inline `planArchive` on the main user doc is migrated to
  the fragment on sign-in when present. Loading alone never writes the
  fragment — it is created by the first local archive edit or by the legacy
  migration, so a fresh load can't clobber a fragment another device just
  created. An existing fragment with an invalid `updatedAt` fails to load
  with a sync error rather than being treated as absent and replaced by a
  default archive.
- **On sign-in**, subscribe to that document in real time:
  - If it exists and its content fields differ from what this tab last
    applied or wrote, replace all local state with the remote values
    (edits from another device "just show up," typically within a couple
    of seconds). Freshness is decided by content, never by comparing
    `updatedAt` stamps: the stamp comes from the writing device's own
    clock, so a clock-skewed peer's genuine edit can arrive stamped
    "older" — rejecting it would mask the edit permanently and overwrite
    it with stale local data on the next push. The document only changes
    when someone writes it, so a content change is always news. Content
    equality is decided by hashing
    each synced field canonically and comparing against the last applied
    or written snapshot. Execution transactions bump the main doc's
    `updatedAt` without changing non-execution content; treating that echo
    as a fresh whole-user snapshot would reapply older in-memory state over
    unsaved local edits made since the last push. Mirror-only snapshots
    (where only `executingGroupId`/`executionRunId`/`executionOwner` and
    their mirror revision/write-id metadata changed) never replace local
    state at all — they only trigger execution reconciliation against the
    authoritative execution fragment, since the mirror exists for legacy
    compatibility, not as an authority. A present user
    document with an invalid `updatedAt` or a plan that cannot be migrated
    is malformed, not a new account: keep the current plan, show a sync
    error, and hold the loading gate until a valid snapshot arrives. Never
    seed a default plan over that document.
  - If it doesn't exist yet (first-ever sign-in), seed it immediately from
    whatever's currently in memory (a fresh default plan, or migrated
    legacy `localStorage` data if present — see below) and mark the
    subscription's own initial write as one to *ignore* when it echoes
    back (to avoid re-processing your own write as if it were a remote
    change).
- **On local edits** (to plan, block library, saved users, settings, target calendar, or push
  history), debounce ~2 seconds of inactivity, then
  merge-write only the top-level fields whose serialized value differs from
  what the document currently holds, plus a fresh `updatedAt`. The hook
  tracks a per-field baseline — seeded from each applied remote snapshot and
  from its own successful writes — so an incidental write (a changelog-seen
  marker, a run count, a settings tweak) can never overwrite a field it
  didn't touch with a stale local copy. Fields that have left the local
  payload entirely (currently the legacy inline `planArchive` after
  migration) are removed via Firestore
  `deleteField` sentinels rather than being nulled; unknown fields the app
  doesn't own are never written or deleted. Conflict resolution remains
  last-write-wins, now at the per-field level: whichever device writes a
  field last wins that field. Archived-plan edits debounce
  separately to the fragment document once the archive has been loaded, and
  writes are serialized so an older in-flight archive snapshot cannot overwrite
  a newer folder change. Archive mutations (archive-from-Home, folder
  create/move/rename, plan edits, deletes) apply to the freshest synced
  archive rather than the last-rendered value, so a lazy load or remote
  update landing mid-edit can't drop plans. Outgoing archive
  snapshots that would
  reduce the plan count or folder count are rejected unless they came from an
  explicit destructive action (such as deleting a plan, deleting a folder, or
  importing a replacement archive). Incoming snapshots always apply when
  their content differs from the last applied or written archive — like the
  main document, freshness is decided by content rather than the writer's
  `updatedAt` clock, so a clock-skewed device's delete still propagates.
  A smaller remote
  archive can only have been produced by an explicit destructive write on
  another device, so accepting it is how deletes propagate (rejecting it
  stranded the delete and let the next local push resurrect the plan).
- **Loading state**: while signed in but the Firestore user isn't
  established yet, or while waiting for the very first snapshot, the app
  shows the full-screen loading gate rather than a half-populated UI. If
  Firebase Auth can't be linked from the restored Google session, the gate
  clears with a sync error banner instead of spinning forever. Brand-new
  accounts (no Firestore doc yet) show the app immediately and seed their
  first document via the normal debounced push.
- **On sign out**: unsubscribe, and reset all cross-device state back to
  defaults in memory (nothing is deleted server-side).
- **Legacy migration**: earlier versions of the app kept pushed-event
  history in plain `localStorage` (pre-dating Firestore sync). If a user's
  Firestore document doesn't yet have any push history, the app opportunistically
  folds in whatever's still sitting in those old `localStorage` keys the
  first time it seeds/loads. Not required for a fresh rebuild, but
  mentioned for completeness.
- **Security model**: Firestore rules restrict every document under
  `users/{uid}` to being read/written only by a request whose
  authenticated uid equals that document's `{userId}` path segment —
  i.e. users can only ever touch their own document. Separately,
  `problemReports/{reportId}` accepts tightly shape- and size-checked
  create-only problem reports owned by the authenticated uid; clients
  cannot read, update, or delete those reports after creation (§7.4).
  Report attachments in Firebase Storage under
  `problemReports/{uid}/{reportId}/` are likewise create-only (image/video,
  ≤64 MiB, ≤4 per report) and never readable or listable by clients; only
  the backend reads them, to mint short-lived signed URLs for the triage
  ticket.

- **Custom alarm sounds** — `users/{uid}.customSounds` is a map
  `{custom-<uuid>: {label, durationSeconds, sizeBytes, storagePath,
  downloadUrl, createdAt}}`, capped at 25 entries by firestore.rules; the
  audio files live in Firebase Storage at
  `users/{uid}/sounds/{id}.wav` (uploads are transcoded to mono 44.1kHz WAV
  client-side, ≤30s, ≤4 MiB — see §12.7). storage.rules additionally
  requires that a file's registry id already exist once the registry is at
  cap, so file count stays bounded; the registry reads as empty before the
  user document exists, so a first upload cannot fail on a missing doc.

### 8.5 Pushing the plan to Google Calendar ("Add"/"Update")

Given a group id and a target calendar id (from the commit modal):

1. Ensure the write scope has been granted (usually already granted at
   sign-in; prompt interactively when the grant is missing).
2. Resolve the occurrence to push: a current pinned or executing group uses
   its concrete stored anchor (§4.5); a floating group uses the same
   now-inferred occurrence as execution and the sidebar occurrence chip. The
   viewed calendar day does not participate, and the inferred date is not
   persisted back onto the floating template.
3. Refuse to proceed (info toast) if the group has zero tasks and nothing
   has ever been pushed for it on this day (nothing to add and nothing to
   update).
4. Run the sync algorithm (§8.5.1) against Google Calendar. While it runs,
   the commit modal shows stepped status text and a determinate progress
   bar (e.g. "Updating 2 of 5…", "Adding 1 of 3…", "Removing 1 of 2…")
   driven by each create/update/remove attempt across the selected
   calendars (and any calendars being deselected — including when none
   remain selected on Update, which removes the group's events from every
   calendar they were on). The primary button
   label stays **"Adding to calendar(s)"** / **"Updating calendar(s)"**
   (plural when more than one calendar is selected), not the step text.
5. On full success, persist the modal's **Keep calendar up to date with
   this plan** choice for this group+day, batching that setting with the
   returned push-tracking rows and flushing them to Firestore immediately —
   push tracking and this enablement skip the usual sync debounce (§4.8).
   A successful Update with no remaining target calendars necessarily turns
   the setting off. Refresh the visible Google events from the API (so the
   newly created/updated/removed events are reflected), and show a toast
   summarizing what happened (e.g. "Updated 2 and added 1 events on Google
   Calendar." / "Updated 6 events on Google Calendar across 2 Google
   Calendars." / "Calendar already up to date." / a partial-failure message
   naming each
   failed block and why, while still reporting whatever *did* succeed).
6. The commit modal closes only on full success; on partial/total failure
   it stays open so the user can retry. Cancel is disabled while the sync
   is in progress.

#### 8.5.1 Sync algorithm (per group, per day, per target calendar)

Goal: make Google Calendar match the group's current resolved, non-empty,
non-disabled tasks for that day on the target calendar, reusing
previously-created events where possible (so editing a title/time updates
the same event rather than creating a duplicate), tolerating events that
were deleted by hand on the Google side, and cleaning up if the user
changed which calendar this group pushes to. Create/update/delete API
calls for a calendar run concurrently (bounded pool) after the matching
plan is computed; when syncing to multiple calendars, those calendars
are also updated in parallel. Google throttles bursts of writes to a
single calendar (403/429 `rateLimitExceeded`) well below its published
per-minute quotas, so rate-limited calls retry with truncated exponential
backoff (~1s doubling, jittered, up to 4 retries) before counting as
failures; non-quota errors (including other 403s) are not retried.

1. **Calendar changed**: for any event previously tracked for this
   group+day but on a *different* calendar than the current target, delete
   it from that old calendar (if it still exists there) with
   `sendUpdates: 'none'` and stop tracking
   it.
2. **Per resolved task, in order**:
   - If the task is `empty` (a spacer) or `disabled`: if it was previously
     pushed (i.e. a tracked event exists for this exact task
     id/group/day/calendar), delete that event (if it still exists) and
     stop tracking it — spacers and disabled blocks are never represented
     on Google Calendar.
   - Otherwise: look for a not-yet-reused tracked event from this exact
     group+day+calendar to reuse — prefer one that was tracking this same
     task id; otherwise take any other not-yet-reused one from that pool
     (so if blocks were reordered/renamed, existing events get relabeled
     rather than orphaned). The initial marker-list response doubles as the
     reconciliation snapshot: if the Google event already has the desired
     title, start/end instant, description, `location`, attendee email set,
     and Time Block private marker, the task plans no write at all. Time
     comparison is semantic, so equivalent RFC3339 offsets do not cause a
     rewrite, Google-added attendee response metadata is ignored, and the
     randomized emoji at the end of the Time Block description stamp is not
     part of the comparison. When
     a rewrite is needed and a candidate exists, `update` it with the new
     title/start/end/`attendees`/description/`location`
     (`sendUpdates: 'none'`), refresh its private marker, and re-tag it as
     tracking this task id (counts as an "update"). The event resource from
     the marker list is the merge base; the sync does not perform a routine
     per-event read before writing, and only falls back to fetching that
     event when it was absent from the marker-list response. The attendees
     list replaces the previous guests, so removing a chip uninvites that
     person (still without a Google email). If a candidate
     existed in tracking but was deleted on the Google side, forget it and
     fall through to creating a new one. If no candidate exists, `insert`
     a new event (title = task title, start/end = resolved times,
     description = optional block `note` above the Time Block stamp,
     `location` = optional block `location`,
     `attendees` from this group+calendar's chip list,
     `extendedProperties.private` = the group/task/day marker, §4.8)
     with `sendUpdates: 'none'` and track it (counts as a "create").
     Guests are written onto the events but Google does **not** email them
     — not for Add, not for later title/time updates, and not when the
     guest list changes.
   - Never reuse an event tracked for a *different* day or group, even if a
     task id happens to match (ids aren't recycled across days).
3. **Leftover previously-tracked events** for this exact group+day+calendar
   that weren't reused by any task this pass (e.g. the list got shorter)
   get deleted from Google (if still present, `sendUpdates: 'none'`) and untracked (counts as a
   "remove").
4. Any individual Google API failure during any of the above is caught,
   recorded (which task, which action — create/update/remove — and a
   human-readable message), and does **not** stop the rest of the sync from
   proceeding — the operation always attempts everything and reports a
   final tally of successes plus a list of failures.
5. If (and only if) there were zero failures, save a fresh `PushSnapshot`
   fingerprinting exactly the desired active-block state, for the
   "already up to date" detection described in §8.3/§4.8. Delta-skipped
   events count as matching that state because their Google payloads were
   verified against the marker-list response.
6. Prune push-tracking rows older than ~31 days as part of every push.

#### 8.5.2 Automatic calendar sync (per enabled group+day)

Automatic sync is a frontend-only, one-way projection from the in-app plan
onto Google Calendar. It never owns the plan template: enabling it applies
only to the concrete `(groupId, dayKey)` instance that was just committed,
and a floating template rolling into another day does not carry the setting
or create that new day's events by itself.

- **Enablement**: the commit modal checkbox is local while the dialog is
  open. Its initial state comes from the instance's existing synced row;
  for a never-pushed instance only, the synced Settings default can precheck
  it. Only a fully successful manual commit writes or removes the synced
  `CalendarAutoSync` row; partial failure leaves the previous setting in
  place. The row is stored with the immediate push-tracking flush so a close
  cannot persist the setting without the events/fingerprint it depends on.
  "Delete from calendar" removes the row for that instance.
- **Which calendars**: the target set is the union of calendars represented
  in that group+day's push events and snapshots. Snapshot-only calendars are
  included so a plan whose blocks were all emptied or disabled still has its
  old events removed. Automatic writes reuse the group's stored per-calendar
  guest lists and do not email guests.
- **When it writes**: only local plan mutations on the current device trigger
  evaluation. Remote Firestore plan echoes do not, so two open devices do not
  race to write the same user edit. Evaluation compares the live push
  fingerprint with every target calendar's snapshot; changes outside the
  fingerprint (plan name/color, run-only `done`, alarm rules) therefore do
  not cause Google writes. When the browser reports the device offline,
  evaluation still records the durable pending-write intent described below
  but does not start a network write; reconnecting drains it.
- **Debounce/serialization**: write timing depends on the edit. Textual
  event fields (block title, note, or location) wait for five seconds of
  typing inactivity. Numeric event edits wait for two seconds: duration
  changes, keyboard start/end-time edits, and start/end arrow-key nudges.
  Discrete calendar-content changes — inserting library or titled custom
  blocks, deleting, reordering, empty/disable toggles, delay spacers,
  dragging the whole stack, discrete day pins, and other structural undo/
  replacement operations — queue immediately. Starts/Ends toggles that
  preserve resolved event times do not queue a write. Scrubbing a time
  control also queues immediately, but an automatic pass never starts while
  a primary mouse button or touch/pen contact remains down; it starts after
  every active pointer is released. Native HTML5 block reordering can end
  without a matching pointerup, so drop/dragend clear mouse/pen holds, and
  a primary mouseup clears a mouse hold. If a mouse/pen release outside the
  window is missed, the next movement whose button mask reports no primary button
  clears that stale hold rather than suppressing writes forever. An automatic
  pass likewise never starts while a calendar-content edit field has focus:
  the block name, duration hours/minutes, location, note, or plan anchor
  (start/end) time fields are the holding fields. Other inputs — including
  alarm controls, the plan-name editor, settings fields, and contenteditable
  elements — do not hold automatic writes. When a holding field has focus,
  the pass starts after focus leaves it; a field removed by closing its
  editor no longer holds the pass even if the browser fails to deliver its
  blur. Hiding or closing the page
  matures any still-debounced automatic pass immediately, subject to the same
  serialization, rather than waiting for the remainder of its typing pause;
  because the interaction has been interrupted, that background flush does not
  remain blocked by a stale field focus or pointer hold. On iOS, the native
  app-resignation signal is an additional early background-flush trigger, so
  this does not depend solely on WKWebView visibility or pagehide delivery.
  Duration scrubbing still uses the
  two-second numeric inactivity window after its final applied tick. A new
  untitled Custom draft block suppresses automatic writes for its group
  until it has a non-blank title or is discarded, so the draft cannot create
  an untitled Google event. Manual Add/Update/Delete operations and
  automatic writes for that same group+day share one serialized write chain,
  so their read/modify/write passes cannot interleave. Starting a manual
  operation cancels a pending automatic pass and queues behind any write
  already in flight. Edits made while an automatic write is running schedule
  exactly one trailing pass; the write started is never aborted mid-flight.
- **Consent**: automatic writes never open an OAuth popup. If the current
  Google session has not already granted calendar write access, the write
  fails with a persistent error telling the user to open Auto-sync and run
  Update once.
- **Diagnostics**: the persistent local diagnostics log records concise
  lifecycle evidence for calendar sync — edit evaluation and skip reasons,
  queue/debounce firing, pointer-held starts, write start/end/failure (with
  manual writes labeled commit or delete), write-pass exit reasons, outbox
  recovery, network-retry scheduling, recovery, waiting, superseding, and
  exhaustion, and manual Add/Update/Delete outcomes. Write outcomes
  distinguish manual commits from deletes and record aggregate plus
  per-calendar created/updated/removed/failure counts, target/successful
  calendar counts, refresh success, and pseudonymous stable calendar keys.
  It records short plan id prefixes, day keys, pacing, counts, and error
  strings, but not event titles, notes, locations, raw calendar ids, or
  calendar event contents.
- **Durable pending writes**: as soon as evaluation sees drift — before the
  debounce, and even while offline — the device coalesces a localStorage
  outbox entry for `(uid, groupId, dayKey)`. An edit that returns the plan to
  the last synced fingerprint while an earlier write is still in flight is
  persisted too, because that in-flight write can otherwise make the reverted
  state owed again. The entry stores the desired
  fingerprint, target calendar ids, and enough state to reconstruct the owed
  events (the group's tasks, the effective concrete anchor, and stored
  per-calendar guests). Entries are bounded to the 50 most recent and age
  out with roughly the same ~31-day retention as push history. A successful
  write clears the entry only when its fingerprint still matches the state
  that write satisfied, so a newer edit made during an older write is never
  accidentally discarded. No-drift states, missing groups, disabled
  auto-sync, and Delete-from-calendar also clear or prune entries. An
  untitled draft suppresses use of an entry while the draft exists but keeps
  the last valid owed state dormant, since the draft is a transient editing
  state rather than a syncable final state.
  On startup after signed-in user data loads, when the app returns to
  foreground/focus, and after an offline device reconnects, enabled instances
  with entries are reconciled. An entry is itself evidence of uncertain
  completion, so recovery runs one delta-reconciling verification pass even
  when push snapshots already carry its fingerprint; this also heals a
  partial failed write that snapshots cannot represent. If the loaded
  plan already carries the outbox state, the normal writer uses it. If the
  edit never reached Firestore but the loaded plan is still exactly the last
  synced snapshot state, the writer reconstructs the events from the outbox
  snapshot. If the loaded plan is a third divergent state, the entry is
  discarded instead of replaying a device-local edit over another writer's
  newer plan.
- **Feedback**: success is quiet — no toast, stepped text, or progress bar.
  When a write is owed but not currently running — during the edit debounce,
  a field-focus/pointer hold, offline time, or network retry backoff — the
  plan's Auto-sync button (and its collapsed-plan badge) shows a small
  pending indicator and its tooltip says Google Calendar is behind. The
  button shows a spinner only while a
  serialized write is actually running, and the spinner does not change the
  button's normal ghost treatment. It returns to its idle state when no
  write is running or owed. A failure caused by a browser/gapi transport
  error that received
  no HTTP response automatically retries the whole serialized write pass
  after 5 seconds, 15 seconds, and 60 seconds. Each retry re-reads the
  marker-tagged Google events before writing, so a request whose response
  was lost does not create duplicates. Retry backoff is quiet. A newer
  local edit supersedes the backoff with its normal write timing. If the
  browser reports the device offline when a retry starts, that retry waits
  for reconnection rather than consuming one of the three retry attempts.
  Permission and Google API failures do not retry automatically. If the
  third network retry also fails, the failure shows one error toast and
  leaves a persistent warning on the expanded plan and collapsed header.
  Returning to the app, refocusing its window, or reconnecting immediately
  runs a waiting retry; after exhaustion, that recovery resets the retry
  budget and tries again. The next local edit or manual Update also
  retries. Automatic failure does not block editing.
- **Close safety**: the browser close warning appears while any serialized
  calendar write is actually in progress. Hiding or closing the page also
  matures debounced automatic writes and flushes a pending Firestore user
  write. On iOS, pending or running automatic calendar work is mirrored to
  the native shell while the app is foreground. When the scene resigns active
  or enters the background, native takes one finite `UIApplication` background
  task assertion and ends it when the work clears, the app returns to the
  foreground, or iOS expires it. That assertion can only extend work in a
  process that is already alive; it does not wake the app later and does not
  guarantee completion after a force quit. A close can still interrupt
  network I/O, so the durable outbox — neither the close warning nor the
  finite assertion — is the correctness mechanism: after reopening or
  reconnecting, automatic sync reconciles the owed state as described above.
  A hard kill in the small window before an edit reaches evaluation still
  cannot be recovered, and no frontend-only mechanism can write to Google
  while every client remains closed.

#### 8.5.3 "Delete from calendar" (per group, per day)

From a group's overflow menu (only enabled once something's tracked for
that group+day, where the day is the same pinned-or-inferred occurrence
day used for Add/Update): confirm via a native dialog naming the calendar(s)
involved, then delete every tracked event for that exact group+day from
whichever calendar(s) they're actually on (tolerating already-deleted
events; deletes run concurrently with a bounded pool), untrack them,
clear that group+day's push snapshot, refresh the visible Google events,
and toast the result. While deletions run, an info toast shows stepped
progress (`Removing events from calendar: Removing 2 of 7` on one line,
pluralizing "calendar" when more than one is involved) with a determinate
bar along the toast’s bottom edge that eases between steps. This does not
touch the in-app plan/tasks at all — it only removes calendar-side events —
and it removes that group+day's automatic-sync setting.

## 9. Error handling conventions

- A single `formatError(unknown): string` helper normalizes anything that
  might be thrown — native `Error`s, Google API error objects in any of
  their various shapes (`error.message`, `result.error.message`,
  `error.errors[0].message`, HTTP status/statusText, a JSON-encoded string
  body, etc.), or arbitrary values — into one readable string, falling back
  to a generic "Unknown error" rather than ever surfacing `"[object
  Object]"`. Recognizable OAuth error responses get a friendlier, more
  specific message where possible (e.g. explicitly calling out an OAuth
  client-ID mismatch between the frontend and the backend).
- A companion `isNetworkError(unknown): boolean` helper classifies only
  browser/gapi transport failures that received no HTTP response — WebKit's
  "Load failed", Chromium's "Failed to fetch", Firefox's "NetworkError when
  attempting to fetch resource.", status 0, and equivalent connection-loss
  messages. HTTP responses, including 403 and 500 responses, are API
  failures rather than transient network failures.
- Sign-in / sign-out / calendar-load failures surface as the persistent
  top-of-page error banner (cleared on the next attempt).
- Plan-mutation-adjacent failures (calendar push/delete) surface as toasts,
  not the banner, since they're scoped to one action rather than the whole
  session.

## 10. Persistence summary (what lives where)

| Data | Storage | Synced across devices? |
| --- | --- | --- |
| Plan (groups/tasks/anchors/checkpoints/intendedEndAt/calendarGuests) | Firestore `users/{uid}.plan` | Yes |
| Block library | Firestore `users/{uid}.blockLibrary` | Yes |
| Archived plans | Firestore `users/{uid}/fragments/planArchive` (lazy-loaded) | Yes |
| Saved calendar users | Firestore `users/{uid}.savedCalendarUsers` | Yes |
| User settings (prefs) | Firestore `users/{uid}.settings` | Yes |
| Target calendar id | Firestore `users/{uid}.targetCalendarId` | Yes |
| Authoritative execution run state | Firestore `users/{uid}/fragments/executionV2` (`revision`, `activeRuns`, exact end facts, mirror write id) | Yes |
| Legacy execution compatibility state | Firestore `users/{uid}/fragments/execution` plus `users/{uid}.executingGroupId` / `.executionOwner` / `.executionRunId` mirror fields | Yes (compatibility) |
| Pending execution transitions | `localStorage` on the device that initiated them | No |
| Run-only alarm disables + owner run record | `localStorage` on the owning iOS device or browser/profile | No |
| Native run-alarm schedules/sync state | AlarmKit / LocalNotifications + App Group/native state on an iOS owner device | No |
| Browser run-alarm notification timers | page memory in the owning browser tab | No |
| Installation/device identity for execution ownership | iOS UserDefaults, with a `localStorage` web/fallback id | No |
| Calendar push history (events + snapshots) | Firestore `users/{uid}.pushedEvents` / `.pushSnapshots` | Yes |
| Calendar auto-sync settings | Firestore `users/{uid}.calendarAutoSyncs` | Yes |
| Pending automatic calendar writes | `localStorage` on the browser/profile that evaluated them (coalesced reconstruction snapshots) | No |
| Firestore offline document cache | IndexedDB on the device (multi-tab shared, cleared during account deletion) | Device-local mirror of synced data |
| Usage meter (`{monthKey, runs}`) | Firestore `users/{uid}.usage` | Yes |
| Supporter entitlement (`{pro?}`) | Firestore `users/{uid}.billing` | Yes |
| Custom alarm sounds | registry: Firestore `users/{uid}.customSounds`; audio: Firebase Storage `users/{uid}/sounds/` + iOS `~/Library/Sounds` cache | Yes (registry); files re-download per device |
| Widget snapshot + pending-action queue (iOS) | App Group container files | Device-local (rebuilt from synced plan) |
| Google OAuth session (access/refresh token, granted scopes) | `localStorage` (device) | No |
| Pending account-deletion retry marker | `localStorage` (device; stores uid + server-pending/local-cleanup stage) | No |
| Deletion tombstone | Firestore `accountDeletionTombstones/{uid}` (backend only) | No |
| Problem reports + consented diagnostics | Firestore `problemReports/{reportId}` (create-only, expires after seven days; deleted with the account) | No — support-only account-owned record |
| Problem-report attachments | Firebase Storage `problemReports/{uid}/{reportId}/` (create-only, lifecycle-deleted seven days after upload; deleted with the account) | No — support-only account-owned record |
| Sidebar width (desktop) | `localStorage` (device) | No |
| Mobile split percentage | `localStorage` (device) | No |
| Which calendars are toggled visible | Firestore `users/{uid}.settings.visibleCalendarIds` | Yes (missing = seed from Google selected/primary; hidden calendars from Settings are omitted from the picker) |
| Live edit/drag previews | in-memory only | No |

The app deliberately never persists "which day you're looking at" — every
fresh load starts on today.

### 10.1 Account deletion

Settings → Delete account is a permanent, backend-owned operation. The user
can export plans/library first, then must type `DELETE`, pass a read-only
preflight, reauthenticate the **currently signed-in Firebase user** with
Google, and successfully revoke the Google OAuth grant before the client
starts deletion. The client never accepts a UID from form input; the backend
derives it from a verified Firebase ID token and requires `auth_time` within
five minutes for a new deletion. A pending operation can be retried without
reauthenticating while Firebase still accepts the current ID token.

The backend creates `accountDeletionTombstones/{uid}` before removing data.
Firestore read and write paths, Storage read and write paths, and Live
Activity write paths reject the account while the tombstone exists,
including stale clients and device push-to-start credentials. (Reads are
blocked too, deliberately: sync must cut off completely so a resurrecting
client can neither re-read nor re-write account data.) One exception:
Live Activity **end** requests during deletion are accepted as no-op
successes — deletion itself end-pushes and deletes every owned activity,
so device end-outboxes on the account's other devices drain instead of
retrying forever. Clients also treat a 410 response to an end request as
terminal for the same reason (version skew with an older backend). A pending tombstone has **no TTL** and retains operation state,
timestamps, a bounded task-progress cursor, and remaining resource
categories. It remains until cleanup succeeds or an operator explicitly
resolves it. The 48-hour TTL is written only after all server cleanup and
Firebase Auth deletion succeed; Firestore TTL processing is asynchronous.
The read-only preflight validates the current project, Storage bucket, Cloud
Tasks queue, APNs configuration, endpoint project, and Firebase Auth
availability without creating or changing a tombstone.

Cleanup is ordered and retryable:

1. Block `laStart` device credentials with the tombstone and mark their
   records as deleting. This lets a device identify the account only so it
   can locally end an activity that races deletion; it cannot publish.
2. Attempt terminal APNs end pushes for `laPush` activities; preserve any
   activity record whose end push fails.
3. Delete only bounded, deterministic Cloud Task names derived from this
   user's `laPush` records (the known seam, end-check, and rotation task
   variants — rotation tasks are named with the owning activity's own
   birth, which the `laPush` record carries), at most 2,000 per request.
   Owned records are enumerated in a deterministic order and the
   seam-filter horizon is captured once on the tombstone, so retry attempts
   paginate a stable task set. Persist a cursor
   and keep all Live Activity records until every page is removed. Never
   list or scan the shared queue. A Cloud Tasks API failure preserves
   records and leaves Firebase Auth in place. Orphan tasks safely no-op
   after the tombstone is created and expire at their scheduled horizon.
4. Delete `laRotate`, successfully ended `laPush`, and (after activity
   cleanup succeeds) `laEndedRuns`; delete sound files under
   `users/{uid}/sounds/`; delete report attachments under
   `problemReports/{uid}/` and remaining owned `problemReports` documents
   (the two deletions are independent so one outage strands neither);
   permanently delete the user's Linear problem-report tickets — candidates
   come both from the `ticketId` on any surviving report documents and from
   a full-text Linear search for the uid embedded in every ticket body (so
   tickets whose report documents already TTL-expired are still erased, and
   retries stay self-healing after the documents are gone), and a candidate
   is deleted only when its description verifiably contains the exact uid;
   Linear erasure is independent of the Storage/Firestore cleanup, runs
   before the report documents are deleted, and no-ops when no LINEAR_TOKEN
   is configured;
   recursively delete `users/{uid}` and every fragment document; then
   physically delete the now-disabled `laStart` records.
5. Delete Firebase Auth last, treating `auth/user-not-found` as success;
   only then mark the tombstone complete and start its TTL.

Incomplete operations return resource categories still requiring cleanup,
keep the account sync-frozen on the initiating device, and expose Retry.
The client freezes user/execution/archive writes and listeners, cancels
pending retries, and awaits in-flight sync chains before the first delete
request. Rejections the server only sends before the tombstone exists
(`recent_auth_required`, `deletion_unavailable`) are definitive proof that
nothing started, so the client discards the just-written pending marker and
returns to the pre-delete state instead of locking; network failures and
mid-cleanup errors stay conservatively locked. Preflight responses for a
verified-absent tombstone carry an explicit `pending: false` even when
deletion is disabled or unready, so a locked client can tell "never started"
apart from an ambiguous outage; error paths that cannot confirm tombstone
state omit the field. If the original sign-in session is unavailable on a
locked device (the deleted account can never mint one again), the gate
offers local cleanup without a server round-trip — safe in every case
because a surviving account simply re-syncs on the next sign-in. After
server success the client signs out, clears the in-memory plan and calendar
state (so a subsequent sign-in to a different account cannot inherit them),
clears account-scoped local
storage, the Firestore offline document cache, iOS alarms/notifications,
Live Activities, App Group snapshot and action files, native pending-end
entries, account-bearing diagnostic history, and cached `custom-*.wav`
sounds. Clearing the multi-tab Firestore cache is bounded rather than allowed
to hang forever; if another open tab keeps IndexedDB busy, local cleanup
reports the remaining offline cache and tells the user to close other Time
Block tabs before retrying. A sanitized native cleanup outcome remains
for troubleshooting. The installation identifier is retained because it
identifies the installation, not the deleted account. Device-only appearance
and layout preferences also remain because they are not account data. If
local cleanup fails after server success, a `local-cleanup` marker keeps the
screen locked and allows local cleanup to be retried without claiming the
server operation failed. On iOS, picking a different Google account at the
re-verification prompt aborts deletion and signs the native Google session
out, because the re-verification sign-in itself replaces that session and
silent refreshes would otherwise mint tokens for the wrong identity.

Time Block never deletes Google Calendar events during account deletion.
Deleting the synced event-tracking records also means Time Block can no
longer identify which events it created; users manage those events in
Google Calendar separately. A Live Activity on an offline device may remain
visible until it reconnects or iOS expires it. Provider-managed backups and
operational logs may persist for their normal retention period; residual
Cloud Tasks contain no plan content and no-op against the tombstone.

#### Rollout and recovery

Never destructive-test a production account. Use a separate staging Firebase
and GCP project, a disposable Google account, the project's default Storage
bucket, its own `la` function/Cloud Tasks queue, and a production-compatible
APNs test setup. Deploy tombstone-aware rules and preflight support first,
then deploy the backend with `ACCOUNT_DELETION_ENABLED=false`. Validate
preflight and disabled behavior, then run successful and injected-failure
deletions, retry behavior, stale-client denial, task isolation, Calendar
preservation, and rollback in staging. Enable deletion only after those
checks pass; release the client last.

Rollback must not remove tombstone-aware rules, disable backend handlers,
or stop retrying pending tombstones. If cleanup is blocked, leave the
tombstone in place, restore the required dependency/configuration, and let
the same authenticated request retry. An operator may resolve a tombstone
only after verifying every remaining resource category; pending tombstones
must never be manually assigned an expiry as a workaround. The exact
staging project, service accounts, rules/TTL setup, failure-injection
checklist, and rollback commands live in `server/README.md`.

## 11. Rebuild checklist (suggested order of implementation)

1. Domain model + pure functions for it (tasks/groups/plan CRUD, stack
   resolution, anchor day-remapping, fingerprinting) with unit tests — no
   UI, no network yet.
2. Static two-pane layout shell (sidebar + calendar placeholder) with the
   resize handles and responsive stacked/side-by-side breakpoint.
3. Calendar view wired to FullCalendar rendering only the in-app block
   events (no Google data yet), including stack drag-to-move and the
   click-to-edit hookup.
4. Sidebar CRUD UI for groups/tasks (add/edit/delete/reorder, anchor
   controls including the scrub interaction), all operating purely on
   local in-memory state.
5. Google sign-in (GIS + gapi) and a minimal token-exchange backend;
   calendar list + read-only event overlay.
6. Firebase Auth + Firestore wiring: real-time subscribe, debounced push,
   sign-out reset, loading gate.
7. Block-group checkpoints (save/revert a "default" block list per group)
   and the block library, and their modals.
8. Calendar push/update/delete sync algorithm and its push-tracking data
   model, plus the sidebar's synced/out-of-sync indicators.
9. Notices/toasts, error-formatting, help modal, settings menu, polish
   (empty/spacer blocks, per-block disable, group colors, group
   enable/disable, group duplicate/reorder, contrast-aware calendar
   event labels).

## 12. iOS app (Capacitor)

The same SPA ships as a native iOS app (iOS 18+) via Capacitor — the web
deploy is unchanged; `ios/` holds the Xcode project. Everything below is a
no-op off the iOS platform (`src/lib/platform.ts` gates all of it).

### 12.1 Auth seam

`src/lib/google.ts` exposes the same session surface on both platforms; the
platform-specific work lives behind it:

- **Web:** GIS `initCodeClient` popup → `server/` token-exchange function →
  `localStorage` session → `/refresh` mints access tokens. Unchanged.
- **iOS:** `src/lib/googleIos.ts` uses `@capgo/capacitor-social-login`
  (GoogleSignIn SDK). Like web, sign-in requests the same read + write +
  OpenID scope set up front. The SDK owns the real
  refresh token in the Keychain; the JS side writes `refresh_token:
  'native-sdk'` as a sentinel so the shared refresh machinery works
  unchanged. `iosRefreshSession()` mints access tokens silently; a missing
  SDK session surfaces as a 401 (same "signed out" path as a revoked web
  refresh token). The iOS OAuth client id comes from
  `VITE_GOOGLE_IOS_CLIENT_ID` (dev) / `PRODUCTION_IOS_CLIENT_ID` (release).
  gapi and GIS are never loaded on iOS — `gapi.load`/`client.init` hang
  silently inside WKWebView — so `initGoogle()` only initializes the native
  SDK, and Calendar access uses the REST path in `src/lib/gcal.ts` (§6).
  Firebase Auth likewise uses `initializeAuth` without
  `popupRedirectResolver` everywhere (§5.5); on iOS its proactive
  `gapi.iframes` initialization would stall the whole auth queue.

### 12.2 Offline cold launch

A refresh failure is classified, never fatal:

- HTTP 401 or `invalid_grant` (any relay format — the client normalizes the
  error name and message match onto the same path) → session cleared →
  sign-in gate. A dead refresh token is never recoverable, so it must not
  degrade into a permanent "offline" banner.
- Network/timeout/other → **degraded**: `session.offline` stays signed in,
  `App.tsx` shows an "Offline" banner, `useCalendarEvents` skips Calendar API calls,
  and commit/delete-to-calendar actions show a notice instead of running.
  The plan renders from Firestore's persistent IndexedDB cache, which the
  app enables with multi-tab ownership; edits queue and sync on reconnect.
  A successful focus/timer refresh
  clears the flag and resumes normal behavior.

### 12.3 Widget snapshot contract (v1)

`src/lib/widgetSnapshot.ts` builds the serialized contract shared with the
widget extension and Live Activity: `{version, generatedAt, upcomingAlarms?,
occurrences?, executionRunId?, executionRuns?, groups[]}` where each group is
`{id, name, color, executing, blocks[]}` and each block is
`{id, title, startAt, endAt, kind:
normal|empty|delay, done, color?}` — absolute resolved times, so Swift never
reimplements stack logic. `occurrences` is passive-widget rollover data keyed
by group id: `{currentExpiresAt, futureOccurrences[]}`, with each future
occurrence `{expiresAt, blocks[]}`.
The optional root-level `upcomingAlarms` (`{fireAt}[]`, past entries
included) carries the alarm-owning device's enabled run alarms whenever a
group is executing — the same entries the Live Activity's optional
`upcomingAlarms` state carries — so the widget's plan bar and ring can mark
alarm fire times like the Live Activity does. Native renderers need only the
instants to position and dim alarm ticks; the ring associates them with blocks
by fire-time containment. Payloads written by older app versions may
also carry `key`, `taskId`, and `blockTitle`; Swift decodes those legacy
fields optionally, but current writers omit them so multi-alarm Live
Activity states fit within ActivityKit's payload limit. `upcomingAlarms`
stays off the group, as does the keyed rollover data, so the group's wire
shape remains identical to the one embedded in Live Activity states (whose
`fireAt` fields the `la` backend rewrites). Older Swift decoders ignore
these optional fields, so `version` stays 1.
The root-level `executionRunId`, when present, identifies the earliest active
run for legacy native zombie-reaper comparisons. The additive `executionRuns`
array carries every active `{runId, groupId}` lineage; current native builds
treat membership in that array as authoritative while preserving the scalar
for older builds.
Non-executing groups bake the occurrence that inference selects at snapshot
time into `blocks`; their keyed `currentExpiresAt` is the first instant
inference would roll away from it, and `futureOccurrences` contains up to
seven following daily occurrences. Each `expiresAt` is the first instant the app's inference
would select the next baked occurrence, including earlier transitions for
overlapping long stacks and expired pins. The passive widget adds those
instants to its WidgetKit timeline beside block boundaries, selects the
current `blocks` before the first expiry, then selects the first baked future
occurrence whose expiry is still in the future, so unpinned plans can roll
forward while the app remains closed. Executing groups omit rollover data and
keep only their concrete stored occurrence so a run past midnight doesn't
re-anchor. Disabled groups/tasks are omitted.
`useNativeBridge` debounce-pushes the snapshot to
`TimeBlockBridge.pushSnapshot`, which writes `widget-snapshot.json` in the
App Group container and reloads widget timelines. Swift decodes `version: 1`;
unknown versions read as absent. Snapshots written before this additive
rollover data existed keep their previous single-occurrence behavior.

### 12.4 Pending actions

Native surfaces can't run plan logic, so AppIntent actions
(`MarkDoneIntent`, `DelayBlockIntent` — iOS 18 `openAppWhenRun`
AppIntents; the widget no longer renders buttons for them but the system
still exposes them to Shortcuts) append `{type, groupId, taskId?}` to `pending-actions.json`
in the App Group and open the app. A Live Activity tap carries no deep-link
URL; `SceneDelegate` recognizes its `NSUserActivityTypeLiveActivity` launch
(both cold-launch connection options and warm `continue` delivery) and
enqueues `openRun`, capturing the snapshot's executing group id when one is
available. `MarkDoneIntent` also mutates the
snapshot and any running Activity state optimistically, so Done visibly
applies even when the app never comes to the foreground. The bridge drains
the FIFO on mount, on `appStateChange`, and on a 4s poll — the poll covers
actions enqueued while the app is already foreground, which produce no
`appStateChange` event; `App.tsx` dispatches:

- `done` → mark the block `done`
- `delay` → same path as the in-app "I'm delayed" (insert delay spacer)
- `skip` → mark the block `disabled`
- `delay5` → extend the active or just-ended current block by 5 minutes and
  reconcile dependent run alarms (§12.7)
- `openRun` → once synced execution state is ready, open the expanded run
  sheet when the captured group id is empty (snapshot unavailable) or still
  matches the executing group; a mismatched or ended run drops the request

Notification actions arrive through the LocalNotifications event channel
directly and dispatch the same way. Every action is age-bounded before it
applies: a drained action older than `DELAY5_GRACE_MS` (10 min) — measured
from `alarmFireAt` for alarm taps or `enqueuedAt` (stamped by
`enqueueAction`) for widget taps — is dropped instead of mutating whatever
run is live when it finally drains; actions carrying no timestamp (older
native builds) stay permissive.

### 12.5 Block notifications

`src/lib/blockNotifications.ts` can derive the legacy automatic alert set
from the snapshot (pure, tested): one alert at each non-done, non-delay
block start and a "plan complete" alert at the last block's end, over the
next 24h. `src/lib/iosNotifications.ts` still carries the matching helper
implementation: registering the `TIMEBLOCK_BLOCK` action type (Done / Delay
10 min / Skip), reconciling pending alerts against the desired set on every
snapshot push, clearing delivered alerts whose block ended, was done, or
vanished (a "plan complete" alert clears once the group has no live blocks
left), and cancelling all on sign-out.

Those automatic block-start/finish notifications are **currently disabled**
in favor of the Live Activity; the app registers the action type and cancels
old pending alerts, but does not schedule new ones. If they are re-enabled,
permission should be requested on first execution start — never on cold
launch — and an automatic block-start notification should be suppressed when
a user-defined run alarm is already scheduled at that same block start.
Run-alarm fallback notifications use a separate namespace/action type so the
two systems cannot cancel or duplicate each other (§12.7).

### 12.6 Widget + Live Activity

- **Widget** (`ios/App/TimeBlockWidget/`): timeline entries at every block
  boundary for ~24h; prefers the executing group, then the stack owning
  `now`, then the latest-ending one. Home-screen families render the same
  plan card as the Live Activity's lock-screen surface — group header,
  previous/current/upcoming agenda rows, the clock-style progress ring
  with the block countdown, and the compressed whole-plan progress bar
  with block-boundary and alarm ticks — built from the same `PlanSurface`
  model in `TimeBlockLiveActivity.swift`. All four system sizes are
  supported. `systemMedium` shows the full card; `systemSmall` uses its
  compact variant (smaller ring, narrower time column, no previous row,
  one upcoming row, stacked "Plan starts in"). `systemLarge` uses the
  extra height for a larger current-block focus/ring plus a height-aware
  list of upcoming rows; `systemExtraLarge` (iPad) splits that focus and
  a longer agenda into two columns. The card is read-only, matching the
  Live Activity. Accessory rectangular pairs a small ring with the
  current/next rows; inline stays text-only (it also gives StandBy for
  free). The container background follows the same light/dark intent as the
  activity card: a dark tint in dark mode, the default material in light.
  The reload policy is `.after(nextBlockBoundary)`
  so the widget rolls onto the next block without needing the app open.
- **Live Activity** (`TimeBlockActivityAttributes`): one activity lineage per
  concurrent run — started when that execution begins (`pushType: .token`),
  updated on each snapshot push while the run is active, and ended when that
  run ends. Only an explicitly started, synced executing
  group authorizes one: after synced execution state loads on iOS, any
  persisted Live Activity is retired if its run or group is no longer active,
  and a pending native ActivityKit start is canceled when its run ends. Native token
  registration for background seam pushes is accepted only when the matching
  group is still marked executing in the shared widget snapshot. Push-started
  successors are continuations of that explicit run, not new plan starts.
  Tapping the activity launches the app into that running plan's expanded
  run sheet through the `openRun` pending action (§12.4).
  The synced **Show Live Activity while a plan
  runs** setting is on by default to preserve behavior; turning it off
  prevents starts/updates and retires any existing activities. Start requests
  are serialized per run lineage so stale activities can't hit the system
  limit while legitimate sibling runs can start independently. Only a
  genuine ActivityKit concurrency-cap failure retires existing activities
  for the same run and retries immediately; deterministic request failures
  (for example an oversized payload or denied authorization) leave healthy
  existing activities alone. Repeated failures of the same rendered content back off
  exponentially from 4 seconds to a 5-minute ceiling instead of retrying
  forever on the 15-second heartbeat, while a content/run change retries
  promptly. An update that finds zero live activities (dismissed/expired)
  triggers a restart.
  Content state bakes the whole group, so current-block + countdown derive
  from `Date()` vs. block times. Every block already carries `startAt` and
  `endAt`; the plan end is the last block end. `startedAt` is part of the
  existing wire shape but is a render/send freshness stamp rewritten by the
  backend, not the plan's start. Duplicating run start/end fields would spend
  scarce ActivityKit payload bytes without adding render information. Diagnostic
  start-failure lines instead carry compact span and boundary-time metadata. On the
  alarm-owning iOS device it can also
  carry optional `upcomingAlarms` entries for the owner's enabled run alarms
  — absolute `fireAt` instants only, past entries included so the UI can dim
  marks whose fire time already passed — letting the lock screen/expanded
  Dynamic Island show the next one or two alarms without displacing the
  current-block countdown/actions. Legacy states may additionally carry
  `key`, owning-block `taskId`, and block title; current writers omit those
  render-redundant fields to keep the ActivityKit payload below its size
  limit. The field is optional so older Swift decoders remain tolerant and
  the widget snapshot version does not change.
- **Seam renders via APNs** (the `la` backend — see `server/README.md`):
  iOS delivers app-side updates but doesn't draw them on continuously-
  presented surfaces; a priority-10 APNs update push forces the render.
  The app publishes the activity's push token + state to `/schedule`;
  a Cloud Tasks queue fires `/send` at each block boundary with the latest
  state, so seams roll on lock screen, drawer, and Dynamic Island even
  with the app dead. Browser CORS uses an explicit origin allow-list:
  native/local origins plus `https://timeblock.day` by default, or the
  comma-separated `LA_ALLOWED_ORIGINS` override used by staging. The
  plugin also publishes natively on every token emit — iOS can launch the
  app to deliver a push-started successor's
  token without ever booting the webview (locked-phone wake), so the
  token handoff can't depend on JS running. The native publish
  authenticates with the device credential (installationId +
  push-to-start token verified against `laStart/{installationId}`)
  instead of a Firebase id token, re-encodes `activity.content.state` to
  the same wire format, and is deduped per token; the server
  canonicalizes state before diffing so JS (ISO strings) and native
  (ref-epoch numbers) serializations don't ping-pong `stateChanged` into
  extra pushes. An installation id remains owned by the uid that first
  registered it; `/schedule` transactionally rejects a different uid rather
  than replacing that installation's push-to-start credential. Tasks only
  queue for seams inside Cloud Tasks' ~30-day
  scheduling window and a per-publish count cap — the doc keeps the full
  seam list (the true last boundary marks completion), and farther seams
  arm when a later republish brings them into range. Every push carries an
  `apns-collapse-id` (per-activity for updates/ends, or a stable compact
  hash of the installation/run pair for run-scoped rotation starts) so an
  unreachable device's backlog coalesces to the latest frame without
  crossing APNs' 64-byte collapse-id limit, and an
  `apns-expiration` matching the push's usefulness window. State-change
  publishes (block done, edits, delays) push immediately. The push pipeline coalesces content churn behind a ~2s
  debounce, but run start/end edges, push-token events, and app resume
  bypass it, so the backend is armed within a couple of seconds of
  pressing Start; a failed publish retries on a 10s timer while the app is
  alive. On iOS, pending or in-flight registration/publish work is mirrored
  to the native shell; when the scene resigns active or enters the
  background, native takes one finite `UIApplication` background-task
  assertion and ends it when that work clears, the app foregrounds, or iOS
  expires it. This only gives already-running web/native work a bounded
  chance to finish — it does not wake the app later, does not permit a new
  `Activity.request` while backgrounded, and is not the correctness
  mechanism (token re-emits, native publishing, and the retry/recovery
  paths remain that). The serialized activity state and publish registration
  carry the execution's immutable `executionRunId`; rotation successors inherit it, so
  the backend treats all activities in the chain as one run lineage rather
  than independent cards. When a registration first introduces a new
  activity generation, the backend end-pushes and retires earlier
  registrations for the same `(uid, installationId, runId)` lineage;
  refreshes of an already-known registration do not displace newer
  generations merely by republishing. The installation scoping is
  deliberate — two devices may legitimately render the same synced run.
  Resume asks the plugin to re-emit current tokens instead of
  forcing a republish — a token rotated while suspended comes back
  different and republishes via `laPushToken`, while an unchanged token
  dedupes, so an ordinary resume posts nothing and never spins. Stray
  activities — leftovers from an earlier run instance, a different plan's
  attributes, or an id the backend's immediate push already 410'd
  (revoked token, typically the ~8h expiry) — are ended natively on the
  next update instead of lingering as frozen cards, and a 410'd
  credential is remembered for the session so its re-emits stop being
  republished; a rotated token for the same activity revives it. While any LA-affecting change is in flight — unpublished content,
  an outstanding POST, or a wait for the activity's fresh push token — the
  execution chrome (top banner and modal toolbar) shows a spinner. The final boundary — or any publish where no seams
  remain — sends `event: end` with a 10-minute `dismissal-date`, so the
  card renders the plan start/end summary and removes itself. Signed-out
  or unconfigured → legacy replace-on-visible-change fallback. Production
  bundles resolve the public production `la` endpoint even when
  `VITE_LA_ENDPOINT` was not compiled in; the env var remains the override
  for development and staging. If no endpoint or Firebase configuration is
  available, publish/end calls fail instead of returning a success-shaped
  no-op, so end-outbox entries remain durable and retry rather than
  silently dropping zombie cleanup. Renders
  lock-screen and Dynamic Island compact/expanded UIs — a read-only
  mini-agenda, no buttons. The lock-screen UI lists the previous block when
  one exists, the current block, and the next two upcoming blocks. Block
  rows lead with their start times in a smaller fixed-width column. The
  running block's row uses the card's primary foreground color (title and
  time); previous and upcoming agenda rows render in the paired secondary
  color.
  The lock-screen card follows the system appearance, with reduced-luminance
  presentations treated as dark. It paints its own translucent light or dark
  background and pins the card's primary foreground color in the same render
  pass, with hierarchical secondary foreground derived from that primary,
  rather than relying on the system material and default foreground colors to
  resolve together. The card therefore cannot become dark-on-dark when
  ActivityKit renders the container and content with different appearance
  decisions. Plan-bar fills/tracks, the ring countdown's halo, and the system
  action foreground use the same effective appearance.
  It also has a clock-style filling ring (circular `ProgressView`) on the
  right with the block countdown inside, and a whole-plan progress bar
  along the bottom with tick marks at each block start. The progress bar
  uses a compressed visual time scale: blocks longer than 45 minutes are
  allotted exactly 45 minutes of visual width and interrupted at their
  midpoint by a zigzag compression mark. Block ticks use the same
  compressed scale. Every segment is the same stock linear
  `ProgressView(timerInterval:)` — a past interval clamps full, a future
  one clamps empty, and only the current one visibly animates. The
  uniform view type is load-bearing twice over: the stock style is
  required because a custom `ProgressViewStyle` is not a system primitive
  and the render server evaluates it once at archive time (the fill would
  freeze), and matching view types per bar position let a seam update
  animate the fraction change in place — when the elapsed/current/upcoming
  segments used different progress-view types, the seam transition
  crossfaded mismatched rectangles instead. Each segment fills with its
  block's `color` (or the group's accent color when the block has none)
  lightened toward white until its luminance clears ~0.5 — a thick flat
  fill of the raw color reads duller on the dark card than the ring's thin
  arc of the same hue, which keeps the raw color.
  Because the stock tracks are translucent and the activity background is
  translucent over the wallpaper, the bar sits on an opaque backing —
  slightly shorter than the stock fill so it can't peek out above or
  below — so the track cannot composite into invisibility. The backing is
  per-segment rather than one uniform capsule: each segment's share is a
  muted variant of its block color (50% color over the dark grey), so
  unreached and in-progress stretches still read as their block's hue.
  The fill's leading edge has no separate marker — a position-computed
  view's layout is frozen at archive time, so it could never track the
  animated fill; the fill head itself is the "now" indicator.
- **Durable run end:** ending execution targets the run, not just whichever
  activity id happens to be in memory. The JS bridge records the end in a
  small persistent outbox before attempting the POST, retries on startup,
  foreground/focus/online recovery, and a timer, and the native plugin keeps
  its own pending-end outbox for locked-phone/background launches. The
  backend writes a terminal `laEndedRuns/{uid}:{runId}` marker before
  sending best-effort end pushes or deleting `laPush` docs. Once that marker
  exists, later publishes for the run are success-shaped no-ops and queued
  seam/rotation/end-check tasks re-check it at fire time and no-op, so an
  in-flight publish or push-started successor cannot resurrect the ended
  run. The web client treats that suppression as evidence of a lost execution
  end rather than as a successful publish: it does not mark the current state
  published and requeues the matching execution-end transition so execution
  authority converges with the terminal Live Activity marker. End pushes are
  not treated as the durable acknowledgement — the
  terminal marker is. A transiently failed end push leaves its doc marked
  `ended` for a later retry; successful/dead-token pushes delete it. Exact
  predecessor retirements inside a still-active run use `activityOnly: true`
  and never write a run terminal marker. Normal plan completion still uses
  the final seam's ordinary end push without tombstoning the run id, but a
  boundary-free publish cannot recreate a missing push doc — that would
  otherwise briefly resurrect the completed card before the deferred
  end-check. A later edit with future seams can still recreate it normally.
  Both outboxes budget their retries: a definitive server non-acceptance
  (`endedAccepted: false` on a successful response) usually means the target
  doc is already gone — the end's goal state is reached and retrying changes
  nothing — so after 6 such rejections the entry is dropped (the publish/end
  race the retries exist for closes in seconds). Transport and auth failures
  are not counted and retry indefinitely on recovery.
- **Zombie reaper:** a Live Activity that doesn't belong to the current run
  lineage can never receive a truthful update again — it can only linger as
  a frozen stale card. The plugin therefore ends such activities itself
  instead of merely skipping their registration. The judgment uses the
  shared widget snapshot: an activity whose `executionRunId` is present but
  absent from the snapshot's active `executionRuns` collection is a zombie even
  when the group matches — same plan, dead run instance; the legacy scalar is
  only a fallback for snapshots/native states that predate the collection.
  When either side predates run ids, the fallback is group-level matching
  against an executing group, and anything unjudgable (no snapshot) survives —
  misreaping a live activity is worse than a zombie surviving. Reaping ends
  the activity locally and queues a server-side end — run-scoped when the
  activity carries a run id, since its run is definitionally not the active
  one and the terminal marker can only suppress an already-dead lineage;
  `activityOnly` otherwise. Because the kill decision depends on the
  snapshot, a first-seen grace window (~2 minutes per app session, then a
  deferred re-check) protects the run-start race where a legitimate
  activity's token emission can precede the snapshot write that proves its
  run; suspects that prove legitimate at the re-check get their deferred
  registration publish.
- **Activity rotation at the ~8h expiry:** iOS ends a Live Activity ~8
  hours after creation and its update push token dies with it. To keep
  long runs rendering, the `la` backend records each activity's `bornAt`
  and arms a standalone rotate task for `bornAt + 7h45m` whenever the
  plan outlives that deadline. Rotation is always time-driven — never
  carried by a seam push. (The earlier seam-driven design rotated when
  "the next seam lands past the wall", which also fired at seams nowhere
  near the wall: a plan with one giant block — e.g. an 8h sleep block —
  rotated minutes after birth, adding a wasted successor generation whose
  card could strand as a zombie.) At the deadline the task push-starts
  the successor: an `event: start` push on the device's push-to-start token
  (stored per-installation at `laStart/{installationId}` — the app
  republishes it with every `/schedule`, like the other LA tokens; the
  doc carries a sliding 90-day TTL so vanished devices don't accumulate)
  creates the successor with the current state and `input-push-token: 1`,
  so iOS wakes the app and the plugin publishes the successor's own
  update token natively as a fresh `laPush` doc (the webview needn't
  boot); then an `end` push on the old token removes its
  card immediately. Because the successor's publish can lag its birth by
  hours when the app was dead, the rotation also writes a
  a run-scoped `laRotate/{installationId}:{runId}` handoff doc recording the true birth time —
  the next `/schedule` from that installation and run adopts it as `bornAt` (when
  the publish isn't the predecessor re-registering), so the successor's
  ~8h clock starts when iOS started it, not when the app woke. When no
  live push-to-start token exists the rotation no-ops and the activity
  ages out as before. Start pushes carry a mandatory alert
  (plan name + "Now: <block>").
  Ticks
  and compression marks are edge/center overlays inside each segment's
  own frame rather than geometry-positioned layers, because Live
  Activities render out-of-process from an archived view tree and
  positioned overlays can silently drop on device. Ticks are dark
  cut-through lines so they stay visible against the grey elapsed fill.
  The bar also marks run-alarm fire times from `upcomingAlarms` with red
  ticks — positioned on the same compressed visual scale, inside whatever
  block interval contains the fire time, and dropped when it falls outside
  every block. Ticks whose `fireAt` already passed render at half opacity
  (`Color.red.opacity(0.5)`); upcoming ones are full red. The block
  progress ring likewise marks the current block's own alarms firing
  inside it — including exactly at its end, the ring's full-turn position —
  with a red radial tick at the matching sweep angle, dimmed the same way
  once its fire time passes. Payloads written before `taskId` existed fall
  back to fire-time containment. Ring ticks are one explicit vector path
  rather than rotated/offset overlay layers, which the archived Live
  Activity renderer can silently drop.
  The expanded Dynamic Island
  left-aligns the plan name beside the camera, places the current row and
  up to two next rows at the left and a smaller clock-style ring with the
  block countdown inside at the right, and insets the whole-plan progress
  bar below them. Next rows are labeled by
  their start times rather than `NEXT`, with a fixed-width time column so
  current and next titles share the same left edge. The
  trailing expanded region is intentionally empty and horizontal margins
  are widened so content stays clear of the rounded shell. The compact
  island pairs a small block-progress ring on the leading side with a
  numeric countdown on the trailing side — blocks an hour or longer count
  down in narrow hour/minute components ("1h 5m", no seconds, the only
  live-updating system format compact enough to fit) while shorter blocks
  keep the seconds-precision timer; the minimal island remains a
  timer glyph. The activity declares the `.small` supplemental family
  (macOS menu bar, Apple Watch, CarPlay): those slots otherwise render
  the compact leading/trailing pieces side by side and clip them, so the
  small-family layout overlays the countdown on the ring as one compact
  unit. The iPhone's own island compact presentation is unaffected. Ring countdowns use `timerInterval` so they clamp at 0:00
  rather than counting up past a boundary when no update is available.

### 12.7 Run alarms

Per-block alarm rules are synced plan data (§4.10), but their schedules are
**device-local run state**. The iOS device or web browser/profile that starts a
new run becomes its initial alarm owner. iOS ownership uses the native
implementation below; web ownership is an honest foreground/open-browser
implementation with in-page timers and optional best-effort browser
Notifications, not closed-device or asleep-device delivery. The user can
explicitly move ownership to an open iPhone/iPad (below). There is no automatic
“primary device adopts the run” or ownership-takeover mechanism. Reopening or
merely viewing a run on any device leaves ownership untouched.

#### Ownership and local state

- Starting a run writes synced `executionOwner` metadata beside
  `executingGroupId` (§8.4). iOS uses a stable installation-scoped id stored
  by the native bridge in UserDefaults and a user-facing device-name label;
  web uses a local UUID plus “Web browser”. If localStorage is unavailable,
  the fallback id remains stable for the current app session. Older native
  builds may fall back to the web-style local id.
- The owner keeps a small local record per run, keyed by run id — group id,
  owner device id, run `startedAt`, whether permission was requested,
  run-disabled alarm keys, and a run-only blanket-mute flag — outside Firestore. Run-only off
  switches are controlled by
  that owner and reset when a new run starts; the owner also mirrors the
  current disabled keys and blanket mute onto the synced `executionOwner`
  record so other devices can render the true armed set (best-effort —
  the mirror can lag a publish behind). They are distinct from
  `alarm.disabled`, which is persistent synced planning data edited in the
  block editor and suppresses that rule across runs until re-enabled.
- `executionOwner.alarmDelivery` is informational copy for other devices:
  `alarmkit` for authorized iOS 26+ system alarms, `notifications` for the
  iOS 18–25 fallback or for a web owner whose hidden-tab Notification cue was
  available at reconciliation, `partial` when only part of the desired
  delivery surface was available (including web in-page alarms whose
  hidden-tab Notification cue is undecided, denied, or unsupported),
  `unavailable` for denied native permission or when none were scheduled,
  and `unknown` initially/legacy. The owner rechecks permission when the app
  foregrounds/reconciles, so granting permission later can recover scheduling;
  because permission can also change while the app is closed, this is still
  not a live health guarantee. Non-owner run surfaces render this state through
  `executionOwnerAlarmStatus` — armed/partially armed/unavailable/not-yet-confirmed
  on the named device — qualified with an "as of" time taken from
  `deliveryUpdatedAt`. That timestamp is when the owner last published the state;
  the copy never implies the device is reachable right now. Web-owner copy is
  platform-aware: even a confirmed armed state means alarms ring only while that
  browser remains open, and hidden/background notifications are best-effort. When
  web delivery is partial, non-owner copy instead says the alarms are armed on
  the web browser but this target device will be more reliable. References to
  that target device use its native device name when available, falling back to
  "this iPhone", "this iPad", or "this device". An empty desired alarm set is
  not represented as actively armed merely because the browser Notification
  capability exists.
- When synced execution ends or the owner no longer matches, the device
  clears that run's local record and hard-cancels only that run's slice of
  both alarm surfaces. Sign-out and account deletion instead perform
  device-wide cleanup because every registration owned by the account —
  including a stale registration whose run is no longer visible — must be
  removed. On launch, cleanup waits until authentication, the authoritative execution
  fragment, and pending execution-outbox recovery are resolved; a newly
  started run is not reconciled against stale React inputs before ownership
  state reaches the scheduler. Ending a run locally cancels alarms
  immediately rather than waiting for the Firestore transaction to finish.
- Missing local ownership is recoverable only when sync proves that the
  same device still owns the visible run. If the authoritative execution
  state names this device as owner and the executing group is present, the
  device recreates an absent local record from the synced owner, including
  mirrored run-disabled keys and blanket mute, then reschedules alarms.
  The same path serves a transferred-in owner: once a `transfer-owner`
  commit names this device, adoption here is how the new owner reconstructs
  its local record. Otherwise this is recovery from local state loss, not
  ownership takeover: adoption requires the committed synced owner to match this
  platform/device identity. A browser/profile adopts a web-owned run only when
  the synced owner platform is web and its browser-local device id matches; runs
  owned by another device or browser/profile are never adopted, and a
  contradicting owner or exact end still clears a surviving record. If ownership
  cannot be proven, the run surface explicitly says alarms are not armed and
  tells the user to end and restart the run on this device to arm them here.
- **Explicit ownership transfer** ("Move alarms to this iPhone/iPad") is a
  user-initiated action on the open target device, offered in the run's
  alarm surfaces (the collapsed run-tray alarm list and the expanded run
  sheet) whenever the device is native iOS/iPadOS, is not the current
  owner, the run has an owner — web-owned or other-device-owned alike — and
  future alarms remain to move.
  There is no automatic transfer, no waking closed devices, and no
  web-to-web transfer. Tapping it first runs a permission preflight
  through the same delivery decision the scheduler uses — AlarmKit
  authorization on iOS/iPadOS 26+, notification permission on older
  supported versions, requesting permission when the system can still
  prompt. A denial refuses the transfer, leaves the existing owner
  unchanged, and explains the refusal with a Settings shortcut. When the
  preflight passes, the hook enqueues the device-generic `transfer-owner`
  transition — stamped with the ownership epoch the user acted on — with
  no control overrides, so run-only per-alarm disables and blanket mute
  carry to the new owner; the commit resets `alarmDelivery` to `unknown`.
  **A queued transfer is display-only pending state, never ownership.**
  Unlike starts, ends, and the owner's own patches, the transfer
  transition is not projected into the execution-owner state that keys
  the scheduler and every other ownership-authorized side effect: the
  target must not adopt, arm, or publish owner delivery
  state for a transfer that is still offline-queued or about to conflict.
  Ownership changes only when the committed sync snapshot says so — the
  previous owner keeps its alarms armed through the queueing window,
  which is exactly the no-gap handoff the overlap acceptance intends.
  The surfaces do show the pending entry as honest copy ("Moving alarms
  to this iPhone/iPad — not armed here yet.") and suppress a second
  transfer action until it settles. Once the commit is visible the target
  adopts ownership through the recovery path,
  schedules, and then patches its real declarative delivery state and
  `deliveryUpdatedAt`; the previous owner observes the owner change as an
  ownership mismatch, clears its local record, and cancels its native
  alarms (brief overlap is accepted). iPad is first-class: the platform
  value stays `ios`, and copy uses the device-family noun from the native
  identity (`model`) rather than hard-coding "iPhone".

#### Scheduling lifecycle

`src/lib/blockAlarms.ts` resolves configured rules into absolute future
alarm instances. It also applies the shared auto-end deadline through
`executionAutoEndSuppressesFireAt`: an instance strictly after that deadline
never enters the delivery desired set or the in-app fire timer, while an
instance exactly at the deadline remains armable. The UI can request those
instances with their stable `after-auto-end` suppression reason.
`src/lib/runAlarmScheduler.ts` owns the device-local scheduling state machine
for one run: it recomputes the desired set when tasks, ordering, durations,
anchor, done/disabled state, alarm definitions, default sound, auto-end delay,
run-only disables, or concurrently running plans' exact-instant collisions
change, debounces that input, and serializes delivery schedule/cancel
operations so overlapping writes cannot interleave.
`src/lib/multiRunAlarmScheduler.ts` owns one such state machine per active
run, scopes local ownership records by run id (importing an exact legacy
single-run record only when group/start/device identity matches), and shares
browser tab leadership across the pool. On iOS it also coordinates the
per-run desired sets before touching AlarmKit/fallback notification surfaces:
native schedule calls publish the merged desired set rather than letting the
last run clobber siblings, empty global reconciliation waits until every
startup scope has had a chance to reconcile, and explicit hard cancellation is
scoped by execution run id so ending one run cannot silence a sibling's
ringing or future alarms (nor a later restart of the same plan). Ownership and adoption decisions are platform-neutral in
`src/lib/runAlarmOwnership.ts`; platform storage, identity requirements, and
delivery sit behind `src/lib/runAlarmPlatform.ts` and the
`RunAlarmDeliveryAdapter` seam in `src/lib/runAlarmDelivery.ts`. The current
app composition uses the native iOS/iPadOS adapter on iOS and the real web
platform elsewhere, while keeping ownership/adoption decisions generic.
`src/hooks/useRunAlarms.ts` is only the thin React binding that publishes
inputs and subscribes to scheduler state. The scheduler pool instance lives in a
ref and is destroyed on unmount; a React StrictMode remount recreates a
destroyed instance before inputs are republished. The first reconciliation
for a newly armed run runs immediately once the prepared group is available;
later content churn remains debounced, and an end/retirement invalidates
the old run before any queued scheduling can use it. Cancellation retries
belong to the clearing operation that created them; re-established ownership
invalidates them so a late retry cannot cancel newly
re-armed alarms, and retiring a multi-run scheduler waits for those retries
to settle before destroying the machine. Past fire times are ignored for new scheduling; disabled
and done blocks are suppressed (§4.10). Because
delay spacers shift `resolveStack`, “I’m delayed” automatically moves later
alarms rather than leaving stale times. When a run begins, alarms that
resolve into the past on the prepared stack are never armed. The app does
not confirm alarms that will play normally. If upcoming configured alarms
cannot play on the current device, it shows a simple warning instead:
a permission warning on iOS when alarm delivery is unavailable or denied. Web
copy instead explains that alarms ring only while that browser/profile stays
open; hidden-tab browser Notifications, when available, are best-effort cues
rather than closed-device delivery.

- **iOS 26+:** use AlarmKit, exposed through the bridge methods
  `getAlarmCapabilities()`, `requestAlarmAuthorization()`,
  `syncAlarms({ alarms: string })`, `cancelAlarmsWithKeyPrefix({ keyPrefix })`,
  and `cancelAlarms()`. Permission is
  requested only when a newly started iOS run has actionable future/enabled
  alarm instances — not on cold launch, not for alarm-free runs, and not
  merely because inert past/suppressed rules exist. `Info.plist` carries
  `NSAlarmKitUsageDescription` — AlarmKit has no App ID capability or
  entitlement, so `App.entitlements` must not declare
  `com.apple.developer.alarmkit` (device signing rejects it). The
  deployment target remains iOS 18 and AlarmKit code is conditional.
- Each desired alarm serializes as `{key, fireAt, title, body, soundFile?,
  groupId, taskId}` — `title` is the alarm's optional `name` when set (with
  the block title appended to `body`), else the block title. The alarm key
  exposed to scheduling UI and run controls remains the logical
  `groupId:taskId:alarmId`; the coordinated iOS delivery adapter rewrites it
  to a delivery-private `run:{executionRunId}:{logicalKey}` before touching
  AlarmKit or fallback notifications. That makes native registrations unique
  across restarts of the same plan and gives explicit cleanup a persistent
  run-scoped prefix even after process death. Native
  scheduling uses one-shot fixed schedules (no
  repeating alarms, countdown timers, or generic snooze). A small native
  sync-state file records key → UUID/payload signature. An unchanged desired
  alarm keeps its existing system UUID; a new or changed payload is scheduled
  under a fresh UUID after the old one is cancelled, avoiding reuse of a
  just-cancelled Live-Activity-backed AlarmKit identifier. Relaunches can
  therefore cancel stale/changed alarms and schedule missing ones.
  System-limit or per-alarm scheduling failures are reported as warnings
  rather than hidden.
- A thrown sync error is treated as transient: the scheduling warning is
  shown and the reconcile retries with backoff (~5s, 15s, 60s, then stops),
  but the synced `alarmDelivery` keeps its last-known value rather than
  flipping to `unavailable`. Only authoritative failures — denied
  permission, or a native warning with nothing scheduled — publish
  `unavailable`.
- Routine desired-set reconciliation must not rescind an alarm at the moment
  it is due: AlarmKit instances currently alerting — or fixed one-shot alarms
  no more than about two minutes past their fire time — survive routine sync
  even though they are no longer future desired instances. Explicit run-end,
  ownership loss, or unavailable-permission cleanup still hard-cancels the
  affected run-scoped slice; sign-out/account-deletion cleanup cancels the
  whole surface. The widget extension also declares an AlarmKit
  `ActivityConfiguration` for `AlarmAttributes<TimeBlockAlarmMetadata>` so
  the system's Live-Activity-backed alarm presentation has a render target.
- **Test alarm** (Settings → App → Diagnostics, iOS only): the bridge's
  `testAlarm` method schedules a real one-shot ~15 seconds out so users can
  verify delivery, sound, and permission end-to-end. On iOS 26+ it registers
  an AlarmKit alarm tracked under `testAlarmIds` in the native sync-state
  file — desired-set reconciliation leaves test registrations alone while
  they are pending or alerting and harvests stale ones, and each test
  replaces the previous registration; explicit `cancelAlarms` still removes
  them. On iOS 18–25 it posts a time-sensitive local notification (requesting
  authorization when needed). The call resolves with which path delivered —
  `alarmkit`, `notifications`, or `unavailable`.
  Time Block draws the scheduled/countdown/paused surroundings while the
  system owns the initial ringing alert itself. The persistent alerting
  Lock Screen/Dynamic Island surface also carries native **Stop** and
  **Delay 5** controls, because the full-screen system alert can collapse
  or disappear while the alarm continues to ring.
- AlarmKit's system alert does not reliably appear while the host app is
  foreground. To preserve the product requirement that alarms fire in that
  state too, the owner app watches its scheduler clock for an enabled alarm's
  fire-time crossing while visible and shows a modal in-app alarm with the
  selected sound looping, **Stop**, and **Delay 5 min**. The in-app alert is
  eligible for the same ~two-minute recently-due window the native surfaces
  preserve, so a late fire timer in a visible-but-throttled webview still
  alerts. An alarm whose
  `fireAt` precedes the run's `startedAt` — already past when the run
  began — never triggers this in-app alert. Stop/dismiss is
  occurrence-local and does not delete or persistently disable the alarm rule;
  Stop and Delay 5 min also ask the native side to stop the corresponding
  alerting AlarmKit instance when one is registered. Native dismissal is
  verified rather than fire-and-forget: Stop/Delay retry briefly across
  AlarmKit's transition into `alerting` and cancel the one-shot registration,
  preventing an invisible still-ringing alarm from overlapping or degrading
  the next alarm when the in-app button wins the fire-time race. Delay 5 min
  applies the same block-extension behavior as native alarm actions. On iOS
  this in-app surface is only a foreground supplement — background, locked,
  force-quit, and reboot delivery remain the job of AlarmKit or the
  notification fallback.
- **iOS 18–25:** schedule the same future instances as ordinary local
  notifications with the selected bundled sound, `timeSensitive`
  interruption level (`App.entitlements` declares
  `com.apple.developer.usernotifications.time-sensitive`, so Focus/Do Not
  Disturb breakthrough works where the user allows time-sensitive
  notifications), and a distinct run-alarm namespace. As with AlarmKit, the
  coordinated multi-run adapter scopes the delivery key by execution run id
  and stores that delivery key in notification extras so one run's explicit
  cancellation can remove its pending/delivered notifications without
  touching siblings.
  This is a best-effort fallback: it cannot guarantee breaking through
  Silent mode or Focus configurations that filter time-sensitive alerts. If AlarmKit exists but permission is
  denied, the app does **not** silently substitute lesser notifications; it
  marks alarms unavailable and shows the permission warning instead.
- The fallback reconciles pending and delivered notifications by stable
  namespaced id plus payload fingerprint, independently of the older
  automatic block-start notification implementation (§12.5). Like AlarmKit
  routine sync, it preserves a pending notification that just crossed its
  fire time (about two minutes) so reconciliation cannot rescind a due alarm
  merely because system delivery is slightly late — unless the same id has a
  replacement desired entry, in which case the changed payload supersedes
  and the stale twin cancels (keeping it would fire the old alarm alongside
  the new schedule). iOS caps pending local
  notifications at 64 per app (a budget block-start notifications share), so
  the fallback clamps the desired set to the budget left — keeping the
  soonest alarms — and reports `partial`/`unavailable` delivery plus a
  scheduling warning rather than letting the overflow silently never fire.

- **Web ownership and tab leadership:** the browser that starts a run writes
  the same browser-local ownership substrate record as a native owner, with
  web platform/device identity. Reloading the same browser/profile therefore
  recovers future alarms for that run. This ownership is not synced transfer
  ownership: another browser/profile never adopts the run merely because it
  can see the execution state. Within a browser/profile, multiple tabs share
  the owner device id, so the scheduler also acquires browser-local delivery
  leadership before reconciling or presenting alarms. Leadership prefers the
  Web Locks API when available and otherwise uses a localStorage heartbeat
  with session-scoped tab identity and instance contention resolution; it can
  move promptly when the leader closes. It is a duplication-prevention
  primitive only, not a synced ownership record.
- **Web delivery:** the leader tab uses ordinary page timers plus clock
  reconciliation. The in-page `ForegroundAlarmAlert` is the primary web
  alarm surface: it loops the resolved selected sound and provides Stop and
  Delay 5 min. Web Stop/Delay never call the absent native bridge; Delay 5
  applies the same block-extension behavior through the shared foreground
  alarm path. The owner optionally creates one-off browser `Notification`
  cues for future alarms when the Notification API exists and permission is
  already granted; those cues fire only while the leader tab is hidden or
  unfocused, cannot outlive the page/browser, and are never represented as a
  guarantee. Clicking one focuses the app where supported and reopens the
  matching in-page alarm occurrence. Permission is requested only from an
  inline link-style control inside the browser warning copy in the
  run-alarm surface, never automatically at sign-in or page load; the
  default-permission state does not also produce a separate scheduling
  warning. No service worker, Web Push endpoint, or server scheduler
  exists in v1.
- **Auto-end suppression:** alarms whose fire time is strictly after the run's
  auto-end deadline are excluded from the armed set on every platform and are
  shown in the run-alarm surfaces with the reason “Won’t ring — auto-end
  first”. Their run toggles are disabled because enabling them cannot make a
  post-deadline alarm ring.

#### Diagnostics

Alarm scheduling and calendar auto-sync use a persistent local diagnostics log
rather than relying on transient console output. Native AlarmKit reconciliation
records the desired future set, existing system alarm ids/states/fire dates, reuse,
cancel, due-preservation, scheduling errors, and post-sync verification. Beyond
reconciliation, the app journals a boot snapshot of system alarms before any
webview-driven reconciliation can cancel them, every pre-cancel state in a
cancel-all sweep, the sound file and resolution source at registration time,
and every `AlarmManager.alarmUpdates` transition observed while the app process
is alive (appearance, state change, removal with its last known state). Stop
paths (foreground Stop, the Live Activity stop control, and the Delay-5 intent)
record the alarm's pre-stop state, where `alerting` is direct proof the alarm
presented. The widget extension additionally journals one line per render pass
of both the alarm presentation surface (a `mode=alert` line is strong evidence
the system drew alert UI for that alarm) and the run Live Activity (whose
timestamps record when seam pushes actually re-rendered on device, for
correlation against alarm fire windows). The
TypeScript scheduler records run arming/clearing, execution start/end intent
and execution-transition outbox begin/success/failure/conflict, synced execution
transitions, exact stale-run suppression, ownership mismatches and explicit non-owner/reconcile-skip
reasons, permission/capability decisions, reconciliation inputs/results
(including configured/upcoming/past-omitted counts and anomalous far-future
fire dates), foreground/background transitions, fallback-notification diffs,
and observed fire-time crossings. Live Activity diagnostics likewise record
the endpoint resolution source (`env-override`, `production-fallback`, or
`missing`, never the URL), token registration and seam publish
begin/success/failure plus end/retire request begin/success/failure/retry.
Start failures are structured: payload byte count, block/alarm counts, plan
span, first/last block instants, group/run id prefixes, stable error class plus native error
domain/code/message, application state, and the retry decision. Successful
state checkpoints record only those counts and byte sizes, not the serialized
plan content. The seam-push backend logs every end request,
including requests whose registration document is already absent. Entries live
in the shared app-group `Library/Caches/timeblock-diagnostics.log` (older
root-level `diag.log` contents are migrated there because `devicectl` cannot
copy files at the app-group root), are trimmed to a bounded recent history,
survive force-quits, and can be reviewed/copied/cleared from Settings → App →
Diagnostics. The log and web fallback retain at most 256 KiB, with individual
lines capped at 4 KiB. Structured JSON detail keys are canonicalized, and
identical high-frequency routine alarm/Live-Activity/auto-sync lines are
suppressed for five minutes after their first occurrence; calendar-write
boundaries and manual write outcomes are exempt so rapid successive writes
remain visible. Suppressed occurrences are counted in memory, and a compact
`repeat-suppressed` summary records the suppressed/occurrence counts, first/last
suppressed instants, and a short sample when the suppression window expires
and another diagnostic arrives, or when the log is read. On iOS the shared
native log and any webview-local fallback lines are merged in timestamp order
so fallback evidence is not hidden by a nonempty native log. When trimming is
necessary, the newest lines are first reserved by area — up to 96 KiB sync,
64 KiB alarm, 48 KiB Live Activity, and 48 KiB other — and any remaining
capacity can then hold additional newer lines from any area. Within the Live
Activity area, up to 12 KiB of the newest protected lifecycle evidence
(start/end/publish outcomes, start-failure structure, circuit-breaker events,
zombie/retire decisions, and repeat summaries) is reserved before routine LA
noise competes for the rest. They remain device-local unless the user explicitly
chooses **Include diagnostics from this device** in the Report a problem
flow (§7.4); nothing uploads them automatically. On a development-connected
phone, `scripts/pull-ios-diagnostics.sh` copies the same file to the Mac with
`devicectl`. The alert-mode render lines and pre-stop `alerting` states are
close to proof of presentation, but the log remains diagnostic evidence rather
than a guarantee: once an alarm is handed to AlarmKit or local notifications,
delivery belongs to the OS, and a process that never runs cannot journal.

Already-scheduled native alarms belong to the OS once armed. That means
iOS alarms still fire after the app is force-quit, closed, offline, or
rebooted — good for reliability — but edits or run-end performed on another
device cannot reach the iPhone during that time. Web alarms have the inverse
honest constraint: they exist only while the owning browser/profile and
leader page remain alive, and no reload, notification permission, or sync
state can make a closed browser ring. Cancellation/rescheduling is
best-effort and happens when the owner app next becomes active and
reconciles; there is no APNs/cloud cancellation path in v1.

#### Delay 5 min

AlarmKit alerts use a custom secondary **Delay 5 min** action rather than
AlarmKit's generic snooze. The custom intent first performs the same
verified stop/cancel as foreground Stop, enqueues a `delay5` pending action,
and opens Time Block; the iOS
18–25 notification fallback exposes the same action where supported. The app
then mutates the authoritative plan model:

- choose the active non-disabled, non-done block when one contains the
  action time;
- otherwise, if the alarm is being answered shortly after a block ended,
  treat that just-ended/overrunning block as current within a short grace
  window (about 10 minutes);
- extend the chosen block's duration by 5 minutes. Repeated presses compound
  intentionally;
- if no plausible current/overrunning block exists, show a notice and make
  no plan change.

Extending the block shifts subsequent blocks through normal stack
resolution. Dependent midpoint/end/start-offset alarms are then reconciled;
some may become future alarms again after the extension. This schedule-aware
behavior is why v1 does not offer a generic snooze button that re-rings
without updating the plan.

#### Bundled sounds and previews

The bundled sound options are mirrored in `src/lib/alarmSounds.ts` with ids,
labels, native filenames, and web-preview URLs:

| id | label | native file |
| --- | --- | --- |
| `vibrate-only` | Vibrate only | `timeblock-vibrate-only.caf` |
| `chime` | Chime | `timeblock-chime.caf` |
| `temple` | Temple | `timeblock-temple.caf` |
| `rising-chime` | Rising chime | `timeblock-rising-chime.caf` |

**Vibrate only** is a generated one-second silent CAF: AlarmKit has no
vibration API, so the silent file suppresses audible ringing while the
system's own alarm vibration remains. iOS controls whether/how a device
vibrates, so this option is silent on devices without a vibration motor.

Native `.caf` files live in `ios/App/App/Sounds/` and are wired into the app
target by `ios/setup-targets.rb`; small MP3 preview copies live in
`public/sounds/`. Sound selectors preview through a singleton audio helper —
starting one preview stops another, and playback stops when the picker/
editor unmounts. In the iOS shell previews play the bundled `.caf` through a
small native `AVAudioPlayer` bridge so WKWebView does not publish the short
preview as a Now Playing media item; browsers use the MP3 copies. Selecting
**Default sound** previews the effective synced default. AlarmKit uses
`.named(soundFile)` only when the bundled file exists and otherwise falls
back safely to the system default; fallback
notifications likewise omit unknown sound files rather than failing to
schedule.

All three audible bundled sounds come from SlapAlert pages that mark them
**CC0 / public domain**; attribution is not required. Exact source and asset URLs are
preserved in `public/sounds/SOUND_LICENSES.md` for provenance. Additional
`.wav`/`.aiff`/`.caf` candidates can be converted to mono 44.1kHz `.caf` and
added to `ios/App/App/Sounds/`; MP3/M4R/OGG are not final native bundle
formats because local notifications expect Core Audio-compatible sound
files.

**Custom sounds.** Users can also upload their own sounds in Settings →
Running Plans → Alarms — sounds take their name from the
uploaded file and can be renamed inline or via the row's ··· menu. Custom
and bundled sounds share one reorderable list there (`settings.alarmSoundOrder`
holds the intermingled id order; the same order drives the alarm-sound
pickers). The client
decodes the file with Web Audio, rejects non-audio, and asks before
using an over-30-second file — accepting keeps the first 30 seconds
with a 3-second fade-out. It re-renders as
mono 44.1kHz 16-bit WAV (legal for both `UNNotificationSound`/AlarmKit and
browser playback), uploads it to Firebase Storage at
`users/{uid}/sounds/{id}.wav`, and registers it in the synced
`users/{uid}.customSounds` map (`src/lib/customSounds.ts`; cap 25, upload
≤4 MiB — enforced by `firestore.rules` + `storage.rules`). A custom sound
id (`custom-<uuid>`) can be stored anywhere a bundled `soundId` can —
per-alarm override or the synced default — and resolves to `{nativeFilename:
<id>.wav, previewUrl: <storage download URL>}` via `resolveAlarmSound`
(`alarmSounds.ts`). The module-level registry in `customSounds.ts` is
mirrored from `useUserData` so resolution needs no prop threading; unknown
or deleted ids fall back to the default sound exactly like unknown bundled
ids. On iOS, run-alarm sync first calls `syncLibrarySounds` on the native
bridge — downloading any missing `custom-*.wav` files into
`~/Library/Sounds` and pruning ones no longer **registered** (the keep
set is the whole registry, not just the run's referenced sounds, so an
installed file isn't churned out and re-downloaded when no current alarm
uses it); older bridge payloads without a keep list use the referenced
sounds as the prune set, while a malformed provided keep list is rejected
without pruning — before
scheduling with AlarmKit or local notifications; both surfaces resolve
runtime-installed files from `~/Library/Sounds` (verified on-device, iOS
27.2.1 — see `spike/library-sounds-alarm`). iOS previews install the file
before playing. Deleting a sound removes the registry entry, the Storage
object, and the on-device copy; the delete confirm reports how many alarm
rules name it (across plans, checkpoints, library, and archive) and, when
the sound is the default, resets the default to Vibrate only — alarms
that referenced it fall back to the default sound.

### 12.8 Supporter prompt scaffolding (prompt currently disabled)

`users/{uid}.usage` counts execution runs per calendar month
(`{monthKey, runs}`, reset on rollover via `incrementUsage`/`normalizeUsage`
in `src/lib/billing.ts`). `users/{uid}.billing.pro` is the account-wide
entitlement a future checkout webhook writes. The metering and entitlement
scaffolding is in place, but **the supporter prompt is currently disabled —
no banner is shown**. When re-enabled, the intended behavior is: when
`runs > 10 && !pro`, a dismissible top banner prompts (never blocks), with a
support link to `VITE_BILLING_CHECKOUT_URL` when configured. On iOS the link
is only offered when `getStorefrontCountry` returns `US` (external-purchase
link-out carve-out); on web it's always offered. The entitlement is
client-readable by design — it only controls whether the prompt shows,
nothing is gated. See `AGENTS.md` for the planned banner copy and snooze/hide
design.
