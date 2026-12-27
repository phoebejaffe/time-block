import { normalizeCalendarGuests, type CalendarGuest } from './savedCalendarUsers'
import {
  normalizeAnchor,
  normalizeTasks,
  type StackAnchor,
  type Task,
} from './tasks'

export const CALENDAR_SYNC_OUTBOX_STORAGE_KEY =
  'time-block:calendar-sync-outbox:v1'
const STORAGE_KEY = CALENDAR_SYNC_OUTBOX_STORAGE_KEY
const MAX_ENTRIES = 50
const RETAIN_MS = 31 * 24 * 60 * 60 * 1000

/**
 * Minimum calendar state needed to rebuild the owed Google events without
 * depending on a Firestore write that may never have left this device.
 */
export type CalendarSyncOutboxSnapshot = {
  tasks: Task[]
  /** Effective concrete occurrence anchor, not necessarily the reusable group template. */
  anchor: StackAnchor
  calendarGuests?: Record<string, CalendarGuest[]>
}

/**
 * Device-local record of the newest automatic calendar state this device
 * still owes Google. Entries are coalesced by user/plan/day and survive a
 * close that happens before debounce, retry backoff, or Firestore flush.
 */
export type CalendarSyncOutboxEntry = {
  uid: string
  groupId: string
  dayKey: string
  fingerprint: string
  calendarIds: string[]
  snapshot: CalendarSyncOutboxSnapshot
  updatedAt: string
}

function normalizeCalendarIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const ids = [
    ...new Set(
      raw.filter(
        (calendarId): calendarId is string =>
          typeof calendarId === 'string' && calendarId.length > 0,
      ),
    ),
  ].sort()
  return ids.length > 0 ? ids : null
}

function validSnapshot(raw: unknown): CalendarSyncOutboxSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<CalendarSyncOutboxSnapshot>
  if (!Array.isArray(value.tasks)) return null
  const rawTasks = value.tasks as unknown[]
  if (
    rawTasks.some(
      (task) =>
        !task ||
        typeof task !== 'object' ||
        typeof (task as Task).id !== 'string' ||
        typeof (task as Task).title !== 'string' ||
        typeof (task as Task).durationMinutes !== 'number',
    )
  ) {
    return null
  }
  const anchorRaw = value.anchor
  if (
    !anchorRaw ||
    typeof anchorRaw !== 'object' ||
    ((anchorRaw as StackAnchor).kind !== 'start' &&
      (anchorRaw as StackAnchor).kind !== 'end') ||
    typeof (anchorRaw as StackAnchor).at !== 'string' ||
    Number.isNaN(Date.parse((anchorRaw as StackAnchor).at))
  ) {
    return null
  }
  const calendarGuests = normalizeCalendarGuests(value.calendarGuests)
  return {
    tasks: normalizeTasks(rawTasks),
    anchor: normalizeAnchor(anchorRaw),
    ...(calendarGuests ? { calendarGuests } : {}),
  }
}

function validEntry(raw: unknown): CalendarSyncOutboxEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<CalendarSyncOutboxEntry>
  const calendarIds = normalizeCalendarIds(value.calendarIds)
  const snapshot = validSnapshot(value.snapshot)
  if (
    typeof value.uid !== 'string' ||
    !value.uid ||
    typeof value.groupId !== 'string' ||
    !value.groupId ||
    typeof value.dayKey !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.dayKey) ||
    typeof value.fingerprint !== 'string' ||
    !value.fingerprint ||
    !calendarIds ||
    !snapshot ||
    typeof value.updatedAt !== 'string' ||
    Number.isNaN(Date.parse(value.updatedAt))
  ) {
    return null
  }
  return {
    uid: value.uid,
    groupId: value.groupId,
    dayKey: value.dayKey,
    fingerprint: value.fingerprint,
    calendarIds,
    snapshot,
    updatedAt: value.updatedAt,
  }
}

function writeCalendarSyncOutbox(entries: CalendarSyncOutboxEntry[]): void {
  try {
    if (entries.length === 0) globalThis.localStorage.removeItem(STORAGE_KEY)
    else globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {}
}

export function loadCalendarSyncOutbox(now = Date.now()): CalendarSyncOutboxEntry[] {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const cutoff = now - RETAIN_MS
    const entries = parsed
      .map(validEntry)
      .filter(
        (entry): entry is CalendarSyncOutboxEntry =>
          entry != null && Date.parse(entry.updatedAt) >= cutoff,
      )
      .slice(-MAX_ENTRIES)
    if (entries.length !== parsed.length) writeCalendarSyncOutbox(entries)
    return entries
  } catch {
    return []
  }
}

export function saveCalendarSyncOutbox(entries: CalendarSyncOutboxEntry[]): void {
  const valid = entries
    .map(validEntry)
    .filter((entry): entry is CalendarSyncOutboxEntry => entry != null)
    .slice(-MAX_ENTRIES)
  writeCalendarSyncOutbox(valid)
}

function sameEntry(
  entry: CalendarSyncOutboxEntry,
  uid: string,
  groupId: string,
  dayKey: string,
): boolean {
  return entry.uid === uid && entry.groupId === groupId && entry.dayKey === dayKey
}

export function upsertCalendarSyncOutboxEntry(
  entry: CalendarSyncOutboxEntry,
): CalendarSyncOutboxEntry[] {
  const valid = validEntry(entry)
  if (!valid) return loadCalendarSyncOutbox()
  const next = [
    ...loadCalendarSyncOutbox().filter(
      (candidate) =>
        !sameEntry(candidate, valid.uid, valid.groupId, valid.dayKey),
    ),
    valid,
  ]
  saveCalendarSyncOutbox(next)
  return next
}

export function removeCalendarSyncOutboxEntry(
  uid: string,
  groupId: string,
  dayKey: string,
): CalendarSyncOutboxEntry[] {
  const next = loadCalendarSyncOutbox().filter(
    (entry) => !sameEntry(entry, uid, groupId, dayKey),
  )
  saveCalendarSyncOutbox(next)
  return next
}

export function calendarSyncOutboxForUid(uid: string): CalendarSyncOutboxEntry[] {
  return loadCalendarSyncOutbox().filter((entry) => entry.uid === uid)
}
