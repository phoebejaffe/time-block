/** Keep about one month of push history. */
const RETAIN_MS = 31 * 24 * 60 * 60 * 1000

const LEGACY_EVENTS_KEY = 'time-blocking.pushed-events'
const LEGACY_SNAPSHOTS_KEY = 'time-blocking.pushed-snapshots'

const DEFAULT_LOVE_EMOJI = '❤️'

/** Firebase Auth UIDs that get a weighted random love emoji. */
const SPECIAL_LOVE_EMOJI_UIDS = new Set([
  'U3gTVL0CZJXNKCbtepijZfKbIE82',
  'T3ysIyCIQIcrkC6jZqmBtKYuZBD3',
])

/**
 * Weighted pool (repeats raise odds). Segmented as grapheme clusters so
 * ZWJ sequences stay intact.
 */
const SPECIAL_LOVE_EMOJI_POOL =
  '❤️❤️❤️❤️❤️🩷❤️‍🔥❣️💞💖💘💝💌🌹🥂🍾🌷✨🍲🍜🍵🌱🪴🪺🎶🌈🕊️🦢🐈🐝🦋🐣🐣🐣🐣🐣'

const loveEmojiGraphemes: string[] = (() => {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    return [...segmenter.segment(SPECIAL_LOVE_EMOJI_POOL)].map((s) => s.segment)
  }
  return [...SPECIAL_LOVE_EMOJI_POOL]
})()

export function pickLoveEmoji(uid: string | null | undefined): string {
  if (!uid || !SPECIAL_LOVE_EMOJI_UIDS.has(uid)) return DEFAULT_LOVE_EMOJI
  const pool = loveEmojiGraphemes
  if (pool.length === 0) return DEFAULT_LOVE_EMOJI
  const index = Math.floor(Math.random() * pool.length)
  return pool[index]!
}

export const TIMEBLOCK_EVENT_DESCRIPTION_STAMP_PREFIX =
  'Added via Time Block, with love'

/** Description stamped on Google Calendar events created by Time Block. */
export function timeblockEventDescription(
  uid: string | null | undefined,
): string {
  return `${TIMEBLOCK_EVENT_DESCRIPTION_STAMP_PREFIX} ${pickLoveEmoji(uid)}`
}

/** Google Calendar description: optional block note, then the Time Block stamp. */
export function calendarEventDescription(
  uid: string | null | undefined,
  note?: string,
): string {
  const stamp = timeblockEventDescription(uid)
  const text = note?.trim()
  return text ? `${text}\n\n${stamp}` : stamp
}

/**
 * Private extendedProperties stamped on every Google event Time Block
 * writes, so a sync can identify its own events — and which group/block/day
 * they came from — without trusting synced push history. Private properties
 * are only visible to this OAuth client, so nothing here leaks into what
 * other apps or guests see.
 */
export function timeblockPushMarker(
  groupId: string,
  taskId: string,
  dayKey: string,
): { private: Record<string, string> } {
  return {
    private: {
      timeblock: '1',
      timeblockGroupId: groupId,
      timeblockTaskId: taskId,
      timeblockDayKey: dayKey,
    },
  }
}

export type PushedEvent = {
  calendarId: string
  eventId: string
  taskId: string
  groupId: string
  dayKey: string
  pushedAt: string
}

export type PushSnapshot = {
  calendarId: string
  groupId: string
  dayKey: string
  fingerprint: string
  savedAt: string
}

export function prunePushedEvents(
  events: PushedEvent[],
  now = Date.now(),
): PushedEvent[] {
  const cutoff = now - RETAIN_MS
  return events.filter((e) => {
    const t = new Date(e.pushedAt).getTime()
    return Number.isFinite(t) && t >= cutoff
  })
}

function pushedEventKey(event: PushedEvent): string {
  return JSON.stringify([
    event.calendarId,
    event.groupId,
    event.dayKey,
    event.eventId,
  ])
}

function samePushedEvent(a: PushedEvent, b: PushedEvent): boolean {
  return (
    a.calendarId === b.calendarId &&
    a.eventId === b.eventId &&
    a.taskId === b.taskId &&
    a.groupId === b.groupId &&
    a.dayKey === b.dayKey &&
    a.pushedAt === b.pushedAt
  )
}

/**
 * Apply a completed calendar operation's tracking delta to the latest state.
 * Rows absent from the result were removed by the operation; unchanged base
 * rows are not replayed over any newer value already in current state.
 */
export function mergePushedEvents(
  base: PushedEvent[],
  result: PushedEvent[],
  current: PushedEvent[],
): PushedEvent[] {
  const baseByKey = new Map(base.map((event) => [pushedEventKey(event), event]))
  const resultByKey = new Map(
    result.map((event) => [pushedEventKey(event), event]),
  )
  const removedKeys = new Set(
    [...baseByKey.keys()].filter((key) => !resultByKey.has(key)),
  )
  const changedRows = [...resultByKey.entries()]
    .filter(([key, event]) => {
      const previous = baseByKey.get(key)
      return !previous || !samePushedEvent(previous, event)
    })
    .map(([, event]) => event)
  const changedKeys = new Set(changedRows.map(pushedEventKey))
  const replacedKeys = new Set([...removedKeys, ...changedKeys])

  return prunePushedEvents([
    ...current.filter((event) => !replacedKeys.has(pushedEventKey(event))),
    ...changedRows,
  ])
}

function prunePushSnapshots(
  snapshots: PushSnapshot[],
  now = Date.now(),
): PushSnapshot[] {
  const cutoff = now - RETAIN_MS
  return snapshots.filter((s) => {
    const t = new Date(s.savedAt).getTime()
    return Number.isFinite(t) && t >= cutoff
  })
}

function parsePushedEvent(item: unknown): PushedEvent | null {
  if (
    !item ||
    typeof item !== 'object' ||
    typeof (item as PushedEvent).calendarId !== 'string' ||
    typeof (item as PushedEvent).eventId !== 'string' ||
    typeof (item as PushedEvent).taskId !== 'string' ||
    typeof (item as PushedEvent).dayKey !== 'string' ||
    typeof (item as PushedEvent).pushedAt !== 'string'
  ) {
    return null
  }
  const groupId =
    typeof (item as PushedEvent).groupId === 'string'
      ? (item as PushedEvent).groupId
      : ''
  return {
    calendarId: (item as PushedEvent).calendarId,
    eventId: (item as PushedEvent).eventId,
    taskId: (item as PushedEvent).taskId,
    groupId,
    dayKey: (item as PushedEvent).dayKey,
    pushedAt: (item as PushedEvent).pushedAt,
  }
}

function parsePushSnapshot(item: unknown): PushSnapshot | null {
  if (
    !item ||
    typeof item !== 'object' ||
    typeof (item as PushSnapshot).calendarId !== 'string' ||
    typeof (item as PushSnapshot).dayKey !== 'string' ||
    typeof (item as PushSnapshot).fingerprint !== 'string' ||
    typeof (item as PushSnapshot).savedAt !== 'string'
  ) {
    return null
  }
  const groupId =
    typeof (item as PushSnapshot).groupId === 'string'
      ? (item as PushSnapshot).groupId
      : ''
  return {
    calendarId: (item as PushSnapshot).calendarId,
    groupId,
    dayKey: (item as PushSnapshot).dayKey,
    fingerprint: (item as PushSnapshot).fingerprint,
    savedAt: (item as PushSnapshot).savedAt,
  }
}

export function normalizePushedEvents(raw: unknown): PushedEvent[] {
  if (!Array.isArray(raw)) return []
  const events = raw
    .map(parsePushedEvent)
    .filter((e): e is PushedEvent => e != null)
  return prunePushedEvents(events)
}

export function normalizePushSnapshots(raw: unknown): PushSnapshot[] {
  if (!Array.isArray(raw)) return []
  const snapshots = raw
    .map(parsePushSnapshot)
    .filter((s): s is PushSnapshot => s != null)
  return prunePushSnapshots(snapshots)
}

/** One-time migration from pre-Firestore localStorage. */
export function loadLegacyPushedEvents(): PushedEvent[] {
  try {
    const raw = localStorage.getItem(LEGACY_EVENTS_KEY)
    if (!raw) return []
    return normalizePushedEvents(JSON.parse(raw) as unknown)
  } catch {
    return []
  }
}

/** One-time migration from pre-Firestore localStorage. */
export function loadLegacyPushSnapshots(): PushSnapshot[] {
  try {
    const raw = localStorage.getItem(LEGACY_SNAPSHOTS_KEY)
    if (!raw) return []
    return normalizePushSnapshots(JSON.parse(raw) as unknown)
  } catch {
    return []
  }
}

/** True when we already pushed this group to this calendar on this day. */
export function canUpdateCalendar(
  events: PushedEvent[],
  calendarId: string,
  groupId: string,
  dayKey: string,
): boolean {
  if (!calendarId || !groupId || !dayKey) return false
  return events.some(
    (e) =>
      e.calendarId === calendarId &&
      e.groupId === groupId &&
      e.dayKey === dayKey,
  )
}

/** True when this group was pushed for this day on any calendar. */
export function hasPushedGroupOnDay(
  events: PushedEvent[],
  groupId: string,
  dayKey: string,
): boolean {
  if (!groupId || !dayKey) return false
  return events.some((e) => e.groupId === groupId && e.dayKey === dayKey)
}

/** True when this block was pushed for this day on any calendar. */
export function hasPushedTaskOnDay(
  events: PushedEvent[],
  taskId: string,
  dayKey: string,
): boolean {
  if (!taskId || !dayKey) return false
  return events.some((e) => e.taskId === taskId && e.dayKey === dayKey)
}

/** Calendar ids this group was pushed to on a given day. */
export function pushedCalendarIdsForGroupDay(
  events: PushedEvent[],
  groupId: string,
  dayKey: string,
): string[] {
  if (!groupId || !dayKey) return []
  return [
    ...new Set(
      events
        .filter((e) => e.groupId === groupId && e.dayKey === dayKey)
        .map((e) => e.calendarId),
    ),
  ]
}

/** Sidebar / commit CTA: Add to calendar / Update calendar(s). */
export function calendarCommitLabel(
  isUpdate: boolean,
  calendarCount: number,
): string {
  if (!isUpdate) return 'Add to calendar'
  return calendarCount > 1 ? 'Update calendars' : 'Update calendar'
}

/** True when this block matches what was last pushed for its group/day on every calendar. */
export function isTaskPushUnchanged(
  events: PushedEvent[],
  snapshots: PushSnapshot[],
  groupId: string,
  dayKey: string,
  task: { id: string; title: string; start: Date; end: Date },
): boolean {
  const pushes = events.filter(
    (e) =>
      e.taskId === task.id && e.groupId === groupId && e.dayKey === dayKey,
  )
  if (pushes.length === 0) return false

  return pushes.every((push) => {
    const snapshot = snapshots.find(
      (s) =>
        s.calendarId === push.calendarId &&
        s.groupId === groupId &&
        s.dayKey === dayKey,
    )
    if (!snapshot) return false

    try {
      const parsed = JSON.parse(snapshot.fingerprint) as {
        items?: [string, string, string, string][]
      }
      const item = parsed.items?.find(([id]) => id === task.id)
      if (!item) return false
      return (
        item[1] === task.title &&
        item[2] === task.start.toISOString() &&
        item[3] === task.end.toISOString()
      )
    } catch {
      return false
    }
  })
}

/** Stable fingerprint of what a sync would write for this stack. */
export function stackPushFingerprint(
  resolved: {
    id: string
    title: string
    start: Date
    end: Date
    empty?: boolean
    disabled?: boolean
    note?: string
    location?: string
  }[],
): string {
  return JSON.stringify({
    items: resolved
      .filter((t) => t.empty !== true && t.disabled !== true)
      .map((t) => {
        const item: string[] = [
          t.id,
          t.title,
          t.start.toISOString(),
          t.end.toISOString(),
        ]
        const note = t.note?.trim()
        const location = t.location?.trim()
        if (note || location) item.push(note ?? '')
        if (location) item.push(location)
        return item
      }),
  })
}

function parsePushFingerprintItems(fingerprint: string): unknown[] | null {
  try {
    const parsed = JSON.parse(fingerprint) as { items?: unknown }
    return Array.isArray(parsed.items) ? parsed.items : null
  } catch {
    return null
  }
}

function samePushFingerprint(a: string, b: string): boolean {
  const aItems = parsePushFingerprintItems(a)
  const bItems = parsePushFingerprintItems(b)
  if (aItems && bItems) {
    return JSON.stringify(aItems) === JSON.stringify(bItems)
  }
  return a === b
}

/** Remember the stack last successfully pushed for this group/calendar/day. */
export function upsertPushSnapshot(
  snapshots: PushSnapshot[],
  calendarId: string,
  groupId: string,
  dayKey: string,
  fingerprint: string,
): PushSnapshot[] {
  if (!calendarId || !groupId || !dayKey) return snapshots
  const next: PushSnapshot = {
    calendarId,
    groupId,
    dayKey,
    fingerprint,
    savedAt: new Date().toISOString(),
  }
  const filtered = snapshots.filter(
    (s) =>
      !(
        s.groupId === groupId &&
        s.dayKey === dayKey &&
        s.calendarId === calendarId
      ),
  )
  return prunePushSnapshots([...filtered, next])
}

/** Remove synced state for one calendar on a group/day. */
export function clearGroupDayCalendarPushSnapshot(
  snapshots: PushSnapshot[],
  calendarId: string,
  groupId: string,
  dayKey: string,
): PushSnapshot[] {
  if (!calendarId || !groupId || !dayKey) return snapshots
  return snapshots.filter(
    (s) =>
      !(
        s.calendarId === calendarId &&
        s.groupId === groupId &&
        s.dayKey === dayKey
      ),
  )
}

/** Remove synced state for a group on a given day (after deleting from calendar). */
export function clearGroupDayPushSnapshots(
  snapshots: PushSnapshot[],
  groupId: string,
  dayKey: string,
): PushSnapshot[] {
  if (!groupId || !dayKey) return snapshots
  return snapshots.filter((s) => !(s.groupId === groupId && s.dayKey === dayKey))
}

/** True when an Update would write the same events as the last successful push. */
export function isPushUnchanged(
  snapshots: PushSnapshot[],
  calendarId: string,
  groupId: string,
  dayKey: string,
  fingerprint: string,
): boolean {
  if (!calendarId || !groupId || !dayKey || !fingerprint) return false
  return snapshots.some(
    (s) =>
      s.calendarId === calendarId &&
      s.groupId === groupId &&
      s.dayKey === dayKey &&
      samePushFingerprint(s.fingerprint, fingerprint),
  )
}
