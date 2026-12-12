/**
 * The user-facing changelog behind "What's new".
 *
 * Writing entries: `feature` is a user-facing change — a short bold
 * `title` plus a line or two of `text`. `fix` is a single untitled line
 * under a small "Fixed" heading. Phrase everything for people who don't
 * read commit logs — name the thing they see ("the block editor",
 * "Settings › Running Plans"), not the mechanism. When several commits
 * land on the same feature or fix, fold them into one entry instead of
 * listing every iteration — including bundling a handful of small
 * usability tweaks into one "polish" feature.
 */
export type ChangelogEntry = {
  /** Local calendar date the change shipped (`YYYY-MM-DD`). */
  date: string
  /**
   * `feature` renders with a bold title and copy below; `fix` renders
   * smaller under a "Fixed" heading within the same section.
   */
  kind: 'feature' | 'fix'
  /** Bold heading line — features should have one; fixes stay untitled. */
  title?: string
  text: string
}

/** Newest first. */
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Live Activity keeps up',
    text: 'The lock-screen card now keeps going on long and overnight runs instead of expiring after about eight hours, cleans up stray duplicate cards on its own, updates faster, and shows a spinner while it syncs. Its "out of date" warning is harder to miss.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Deleting a custom alarm sound now warns if it’s your default or used by existing alarms (and says how many), and resets the default instead of silently going quiet.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'In the block editor, Escape now closes only the topmost dialog, clearing an alarm’s custom time sticks, and edits aren’t lost when a dialog closes mid-edit.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Alarm tick marks in the calendar’s edge now redraw when you flip days.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'No more flash of the wrong theme or text size when the app opens cold.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Plans deleted from the archive on another device no longer resurrect.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Running plans are steadier across devices — auto-end and the per-run alarm switches are handled by the device that started the run, and swapping plans mid-run keeps alarms armed.',
  },
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Update lights up',
    text: 'After a plan is on your calendar, renaming a block or changing its times turns the plan’s Update calendar button the accent color — a nudge that Google is out of date. It dims back down once everything matches again.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Straight into the run',
    text: 'Open the app while a plan is running and you land right in the run view. Starting a different plan mid-run now asks first, then swaps over.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Edits apply instantly',
    text: 'The block editor lost its Save/Cancel buttons — every change lands as you make it, and Done (or Escape) closes it. Closing after a change offers an Undo toast instead. Duration fields select their text on focus and commit on blur, and adding a Custom block drops it in the list immediately — close it unnamed and it disappears. The editor’s ··· menu can now delete the block outright.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Clock format',
    text: 'Settings › Interface: show times as 12-hour, 24-hour, or compact "9:00p / 9:05a" — each option shows a sample — on blocks, the calendar, and alarm lists. Syncs across devices; until you pick one it follows your device.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Tidier alarm lists',
    text: 'Reopening a block with several alarms now shows a compact "4 alarms (10:00a, 10:10a, …)" summary instead of a stack of alarm cards — tap it to expand. Alarm time lists also collapse repeated days — "Dec 12, 10:00a, 10:10a" instead of restating the date on every time.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'What’s new',
    text: 'This running change log — from the app menu or the App updated toast. A blue dot marks it when there’s something new to read; open it once and the dot clears on all your devices.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Light or dark mode',
    text: 'Pick a Light or Dark look in Settings › Interface, or follow your device.',
  },
  {
    date: '2026-12-10',
    kind: 'fix',
    text: 'On iPhone, the alarms bar in the run view now reaches the bottom edge of the screen with rounded top corners instead of floating above the home indicator.',
  },
  {
    date: '2026-12-10',
    kind: 'fix',
    text: 'In dark mode, some icons were invisible and a few controls used off-palette colors.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Custom alarm sounds',
    text: 'Upload your own alarm sounds in Settings › Running Plans — rename, reorder, and trim long clips with a fade-out. Alarms ring on iPhone.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Per-block colors',
    text: "Give a block its own color from the editor's swatches; blocks without one still use the plan's color.",
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Everyday polish',
    text: 'Block rows show their start time, the current block is bolded while a plan runs, calendar blocks got richer colors with easier-to-read dark text, and long plans scroll inside the plan card.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'App-wide text size',
    text: 'Resize all the app’s text — five sizes on a slider in Settings › Interface.',
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: 'New alarms now use your default sound, and the alarms panel stays at the bottom of the run view.',
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: "The plan's progress bar on the lock screen no longer flickers between layouts.",
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: "A block's color dot no longer crowds its start time.",
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'Alarm collision warnings',
    text: 'The editor warns when two blocks’ alarms would ring at the same time and says which one wins; a small flag marks them on collapsed blocks.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'Alarm previews and a mute-all',
    text: 'See upcoming alarm times when a run starts — or mute them all for that run with one switch.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'Editor and calendar polish',
    text: 'The block editor’s action row and dropdowns look consistent, and turning a plan on zooms the calendar to fit it.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'Alarms on blocks',
    text: 'Attach one or more alarms to any block — they ring on iPhone while the plan runs. Give each a name and a sound (including vibrate-only), and their times appear as marks in the calendar’s edge.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'Block locations',
    text: 'A block can have a location, which carries onto the Google Calendar event when you push.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'The running plan stands out',
    text: 'The running plan’s card is tinted with its color.',
  },
  {
    date: '2026-12-07',
    kind: 'fix',
    text: 'Coming back after a session expired could leave you stuck offline — sign-in now recovers cleanly.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    title: 'Time Block for iPhone',
    text: 'Same plans, synced with your Google account — now a real app.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    title: 'Live Activity and a widget',
    text: 'While a plan runs, the lock screen and Dynamic Island show the current block, a countdown, and what’s next — plus a home-screen widget.',
  },
  {
    date: '2026-12-05',
    kind: 'fix',
    text: 'New library blocks could be dropped when saving, and menu taps could leak through to blocks behind them.',
  },
  {
    date: '2026-12-04',
    kind: 'feature',
    title: 'timeblock.day',
    text: 'The app moved to its own domain, and Google sign-in now asks for narrower calendar permissions.',
  },
  {
    date: '2026-11-27',
    kind: 'feature',
    title: 'A proper front door',
    text: 'Signed-out visitors see a landing page explaining what Time Block is for, with privacy policy and terms pages linked from the app menu.',
  },
]

/**
 * Weeks with this many entries or more are split into one section per
 * day; quieter weeks get a single "Week of …" section.
 */
export const CHANGELOG_DAY_SPLIT_THRESHOLD = 8

export type ChangelogSection = {
  /** "Week of Dec 7", or a day like "Wed, Dec 9" in busy weeks. */
  heading: string
  features: ChangelogEntry[]
  fixes: ChangelogEntry[]
}

function parseLocalDate(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/** Monday-start weeks. */
function startOfWeek(d: Date): Date {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day
}

function dateLabel(d: Date, now: Date, withWeekday: boolean): string {
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    ...(withWeekday ? { weekday: 'short' } : {}),
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }
  return new Intl.DateTimeFormat(undefined, options).format(d)
}

function toSection(
  heading: string,
  items: ChangelogEntry[],
): ChangelogSection {
  return {
    heading,
    features: items.filter((item) => item.kind === 'feature'),
    fixes: items.filter((item) => item.kind === 'fix'),
  }
}

/** Group entries newest-first into week (or busy-week → day) sections. */
export function groupChangelogEntries(
  entries: ChangelogEntry[],
  now: Date = new Date(),
): ChangelogSection[] {
  const parsed = entries
    .map((entry) => ({ entry, date: parseLocalDate(entry.date) }))
    .filter(
      (item): item is { entry: ChangelogEntry; date: Date } =>
        item.date !== null,
    )
    .sort((a, b) => b.date.getTime() - a.date.getTime())

  const weeks = new Map<
    number,
    { monday: Date; items: { entry: ChangelogEntry; date: Date }[] }
  >()
  for (const item of parsed) {
    const monday = startOfWeek(item.date)
    const key = monday.getTime()
    let week = weeks.get(key)
    if (!week) {
      week = { monday, items: [] }
      weeks.set(key, week)
    }
    week.items.push(item)
  }

  const sections: ChangelogSection[] = []
  const orderedWeeks = [...weeks.values()].sort(
    (a, b) => b.monday.getTime() - a.monday.getTime(),
  )
  for (const week of orderedWeeks) {
    if (week.items.length < CHANGELOG_DAY_SPLIT_THRESHOLD) {
      sections.push(
        toSection(
          `Week of ${dateLabel(week.monday, now, false)}`,
          week.items.map((item) => item.entry),
        ),
      )
      continue
    }

    const days = new Map<number, { date: Date; items: ChangelogEntry[] }>()
    for (const item of week.items) {
      const day = new Date(
        item.date.getFullYear(),
        item.date.getMonth(),
        item.date.getDate(),
      )
      const key = day.getTime()
      let bucket = days.get(key)
      if (!bucket) {
        bucket = { date: day, items: [] }
        days.set(key, bucket)
      }
      bucket.items.push(item.entry)
    }
    const orderedDays = [...days.values()].sort(
      (a, b) => b.date.getTime() - a.date.getTime(),
    )
    for (const day of orderedDays) {
      sections.push(
        toSection(dateLabel(day.date, now, true), day.items),
      )
    }
  }
  return sections
}

/* --- What's-new modal open state --------------------------------------
 * The app menu (which lives inside TaskSidebar) and the "App updated"
 * toast both need to open the same modal, so it owns a tiny module-level
 * flag instead of threaded props. Subscribed via useSyncExternalStore.
 */
const changelogListeners = new Set<() => void>()
let changelogOpen = false

export function openChangelog() {
  if (changelogOpen) return
  changelogOpen = true
  for (const listener of changelogListeners) listener()
}

export function closeChangelog() {
  if (!changelogOpen) return
  changelogOpen = false
  for (const listener of changelogListeners) listener()
}

export function subscribeChangelog(listener: () => void): () => void {
  changelogListeners.add(listener)
  return () => {
    changelogListeners.delete(listener)
  }
}

export function isChangelogOpen(): boolean {
  return changelogOpen
}

/* --- Unread marker ------------------------------------------------------
 * The app menu shows an unread dot on "What's new" when the entries have
 * changed since the user last opened the modal. "Seen" is a fingerprint
 * of the entries stored on the synced user doc (clears on every device).
 * The fingerprint covers entry identity (date|kind|title), not text:
 * editing copy shouldn't re-dot every device for content they already saw.
 */
export function changelogFingerprint(): string {
  return CHANGELOG_ENTRIES.map(
    (e) => `${e.date}|${e.kind}|${e.title ?? ''}`,
  ).join('\n')
}

export function isChangelogUnread(seen: string | undefined | null): boolean {
  return seen !== changelogFingerprint()
}
