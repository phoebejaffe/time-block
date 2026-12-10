/**
 * The user-facing changelog behind "What's new".
 *
 * Writing entries: keep each `text` to one line, phrased for people who
 * don't read commit logs — name the thing they see ("the block editor",
 * "Settings › Running Plans"), not the mechanism. When several commits
 * land on the same feature or fix, fold them into one entry instead of
 * listing every iteration.
 */
export type ChangelogEntry = {
  /** Local calendar date the change shipped (`YYYY-MM-DD`). */
  date: string
  /**
   * `feature` renders as a normal line; `fix` renders smaller under a
   * "Fixed" heading within the same section.
   */
  kind: 'feature' | 'fix'
  text: string
}

/** Newest first. */
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    date: '2026-12-10',
    kind: 'feature',
    text: "What's new: this change log — also reachable from the app menu.",
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    text: 'Pick a Light or Dark look in Settings › Interface, or follow your device.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'Upload your own alarm sounds in Settings › Running Plans — rename, reorder, and trim long clips with a fade-out. Alarms ring on iPhone.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'Resize all the app’s text — five sizes on a slider in Settings › Interface.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: "Give a block its own color from the editor's swatches; blocks without one still use the plan's color.",
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'Each block row shows the time it starts, next to its length.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'The block you’re on is bolded while a plan runs.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'Calendar blocks got richer colors with dark text so titles are easier to read.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    text: 'Long plans scroll inside the plan card instead of overflowing the sidebar.',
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
    text: 'The editor warns when two blocks’ alarms would ring at the same time, and says which one wins; a small flag marks them on collapsed blocks.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    text: 'See upcoming alarm times when a run starts — or mute them all for that run with one switch.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    text: 'Turning a plan on now zooms the calendar to fit it.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    text: 'The block editor’s action row and dropdowns look consistent.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    text: 'Alarms on blocks: attach one or more to any block and they ring on iPhone while the plan runs. Give each a name and a sound (including vibrate-only), and their times appear as marks in the calendar’s edge.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    text: 'Blocks can have a location, which carries onto the Google Calendar event when you push.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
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
    text: 'Time Block is now an iPhone app — same plans, synced with your Google account.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    text: 'While a plan runs on iPhone, a Live Activity on the lock screen and Dynamic Island shows the current block, a countdown, and what’s next — plus a home-screen widget.',
  },
  {
    date: '2026-12-05',
    kind: 'fix',
    text: 'New library blocks could be dropped when saving, and menu taps could leak through to blocks behind them.',
  },
  {
    date: '2026-12-04',
    kind: 'feature',
    text: 'The app moved to timeblock.day — and Google sign-in now asks for narrower calendar permissions.',
  },
  {
    date: '2026-11-27',
    kind: 'feature',
    text: 'Signed-out visitors see a landing page explaining what Time Block is for.',
  },
  {
    date: '2026-11-27',
    kind: 'feature',
    text: 'Added privacy policy and terms of service pages, linked from the app menu.',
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
