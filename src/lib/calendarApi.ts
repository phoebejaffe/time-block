import { formatError, isNetworkError } from './errors'
import { gcalCalendar } from './gcal'
import { refreshAccessToken } from './google'
import {
  calendarEventDescription,
  prunePushedEvents,
  stackPushFingerprint,
  timeblockPushMarker,
  TIMEBLOCK_EVENT_DESCRIPTION_STAMP_PREFIX,
  type PushSnapshot,
  type PushedEvent,
} from './pushedEvents'
import type { Task } from './tasks'
import { isTaskDisabled, isTaskEmpty, resolveStack, stackDayKey, type StackAnchor } from './tasks'
import type { CalendarGuest } from './savedCalendarUsers'

export type GoogleCalendar = {
  id: string
  summary: string
  backgroundColor: string
  foregroundColor: string
  primary?: boolean
  selected?: boolean
  accessRole?: string
}

export type CalendarEvent = {
  id: string
  calendarId: string
  title: string
  start: string
  end: string
  allDay: boolean
  backgroundColor: string
  borderColor: string
  editable: false
  extendedProps: {
    source: 'google'
    calendarId: string
  }
}

function hexOrFallback(color: string | undefined, fallback: string): string {
  return color && /^#/.test(color) ? color : fallback
}

/** Darken a #rrggbb color so borders stay visible against matching fills. */
function darkenHex(hex: string, amount = 0.28): string {
  const raw = hex.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return hex
  const channel = (i: number) => {
    const n = parseInt(raw.slice(i, i + 2), 16)
    return Math.max(0, Math.round(n * (1 - amount)))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${channel(0)}${channel(2)}${channel(4)}`
}

const RATE_LIMIT_MAX_RETRIES = 4
const RATE_LIMIT_BASE_DELAY_MS = 1000

/** Exported for tests — swap `sleep` so backoff doesn't wait real time. */
export const rateLimitBackoff = {
  sleep: (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * Run one gapi Calendar call. On an auth error, silently refresh the access
 * token and retry once; on a rate-limit error, retry with truncated
 * exponential backoff before surfacing the error. Google throttles bursts of
 * writes to a single calendar below the published per-minute quotas, so
 * pushes must absorb 403/429s rather than fail the whole op.
 */
async function withAuthRetry<T>(call: () => Promise<T>): Promise<T> {
  let authRetried = false
  let rateLimitRetries = 0
  for (;;) {
    try {
      return await call()
    } catch (err) {
      if (isRateLimitError(err) && rateLimitRetries < RATE_LIMIT_MAX_RETRIES) {
        rateLimitRetries += 1
        const backoff = RATE_LIMIT_BASE_DELAY_MS * 2 ** (rateLimitRetries - 1)
        await rateLimitBackoff.sleep(backoff * (1 + Math.random() * 0.5))
        continue
      }
      if (isAuthError(err) && !authRetried) {
        authRetried = true
        if (await refreshAccessToken('retry')) continue
      }
      throw err
    }
  }
}

export async function listCalendars(): Promise<GoogleCalendar[]> {
  const res = await withAuthRetry(() =>
    gcalCalendar.calendarList.list({
      minAccessRole: 'reader',
    }),
  )
  const items = res.result.items ?? []
  return items
    .filter((c): c is NonNullable<typeof c> & { id: string } => Boolean(c.id))
    .map((c) => ({
      id: c.id!,
      summary: c.summaryOverride || c.summary || c.id!,
      backgroundColor: hexOrFallback(c.backgroundColor, '#4285f4'),
      foregroundColor: hexOrFallback(c.foregroundColor, '#ffffff'),
      primary: c.primary,
      selected: c.selected,
      accessRole: c.accessRole,
    }))
    .sort((a, b) => {
      if (a.primary && !b.primary) return -1
      if (!a.primary && b.primary) return 1
      return a.summary.localeCompare(b.summary)
    })
}

function eventTimes(event: gapi.client.calendar.Event): {
  start: string
  end: string
  allDay: boolean
} | null {
  if (event.start?.date && event.end?.date) {
    return {
      start: event.start.date,
      end: event.end.date,
      allDay: true,
    }
  }
  if (event.start?.dateTime && event.end?.dateTime) {
    return {
      start: event.start.dateTime,
      end: event.end.dateTime,
      allDay: false,
    }
  }
  return null
}

export async function listEvents(
  calendarId: string,
  timeMin: Date,
  timeMax: Date,
  color: string,
): Promise<CalendarEvent[]> {
  const res = await withAuthRetry(() =>
    gcalCalendar.events.list({
      calendarId,
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 2500,
    }),
  )

  const items = res.result.items ?? []
  const events: CalendarEvent[] = []

  for (const item of items) {
    if (!item.id || item.status === 'cancelled') continue
    const times = eventTimes(item)
    if (!times) continue
    events.push({
      id: `${calendarId}:${item.id}`,
      calendarId,
      title: item.summary || '(No title)',
      start: times.start,
      end: times.end,
      allDay: times.allDay,
      backgroundColor: color,
      borderColor: darkenHex(color),
      editable: false,
      extendedProps: {
        source: 'google',
        calendarId,
      },
    })
  }

  return events
}

/** Exported for tests — gapi error shapes vary by browser/client version. */
export function isNotFoundError(err: unknown): boolean {
  if (err == null) return false

  if (typeof err === 'string') {
    const lower = err.toLowerCase()
    return lower.includes('not found') || lower.includes('"code": 404')
  }

  if (typeof err !== 'object') return false
  const e = err as {
    status?: number
    statusCode?: number
    message?: string
    body?: string
    error?: {
      code?: number
      message?: string
      errors?: Array<{ reason?: string }>
    }
    result?: {
      error?: {
        code?: number
        message?: string
        errors?: Array<{ reason?: string }>
      }
    }
  }

  const code =
    e.status ?? e.statusCode ?? e.result?.error?.code ?? e.error?.code
  if (code === 404 || code === 410) return true

  const reasons = [
    ...(e.result?.error?.errors ?? []),
    ...(e.error?.errors ?? []),
  ]
  if (
    reasons.some(
      (r) => r.reason === 'notFound' || r.reason === 'deleted',
    )
  ) {
    return true
  }

  const message = [
    e.message,
    e.result?.error?.message,
    e.error?.message,
    e.body,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return (
    message.includes('not found') ||
    message.includes('has been deleted') ||
    message.includes('"code": 404')
  )
}

/**
 * Exported for tests — gapi error shapes vary by browser/client version.
 * Detects 401/UNAUTHENTICATED failures (expired/invalid access token), which
 * a token refresh can fix — deliberately not 403s, which need consent/scope.
 */
export function isAuthError(err: unknown): boolean {
  if (err == null) return false

  if (typeof err === 'string') {
    const lower = err.toLowerCase()
    return (
      lower.includes('invalid credentials') ||
      lower.includes('invalid authentication') ||
      lower.includes('unauthorized') ||
      lower.includes('unauthenticated') ||
      lower.includes('"code": 401')
    )
  }

  if (typeof err !== 'object') return false
  const e = err as {
    status?: number | string
    statusCode?: number
    message?: string
    body?: string
    error?:
      | string
      | {
          code?: number
          status?: string
          message?: string
          errors?: Array<{ reason?: string }>
        }
    result?: {
      error?: {
        code?: number
        status?: string
        message?: string
        errors?: Array<{ reason?: string }>
      }
    }
  }

  const errorObj = typeof e.error === 'object' ? e.error : undefined

  const code =
    e.statusCode ?? e.result?.error?.code ?? errorObj?.code ?? e.status
  if (code === 401) return true

  const statuses = [e.status, e.result?.error?.status, errorObj?.status]
  if (
    statuses.some(
      (s) => typeof s === 'string' && s.toUpperCase() === 'UNAUTHENTICATED',
    )
  ) {
    return true
  }

  const reasons = [
    ...(e.result?.error?.errors ?? []),
    ...(errorObj?.errors ?? []),
  ]
  if (reasons.some((r) => r.reason === 'authError')) return true

  const message = [
    e.message,
    e.result?.error?.message,
    typeof e.error === 'string' ? e.error : errorObj?.message,
    e.body,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return (
    message.includes('invalid credentials') ||
    message.includes('invalid authentication') ||
    message.includes('unauthorized') ||
    message.includes('unauthenticated') ||
    message.includes('"code": 401') ||
    message.includes('login required')
  )
}

const RATE_LIMIT_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
])

/**
 * Exported for tests — gapi error shapes vary by browser/client version.
 * Detects 403/429 quota and rate-limit failures worth backing off on; a bare
 * 403 with no quota reason (permissions, ACLs) is not retryable.
 */
export function isRateLimitError(err: unknown): boolean {
  if (err == null) return false

  if (typeof err === 'string') {
    const lower = err.toLowerCase()
    return (
      lower.includes('rate limit') ||
      lower.includes('ratelimitexceeded') ||
      lower.includes('quota exceeded') ||
      lower.includes('"code": 429')
    )
  }

  if (typeof err !== 'object') return false
  const e = err as {
    status?: number
    statusCode?: number
    message?: string
    body?: string
    error?: {
      code?: number
      message?: string
      errors?: Array<{ reason?: string }>
    }
    result?: {
      error?: {
        code?: number
        message?: string
        errors?: Array<{ reason?: string }>
      }
    }
  }

  const reasons = [
    ...(e.result?.error?.errors ?? []),
    ...(e.error?.errors ?? []),
  ]
  if (reasons.some((r) => r.reason && RATE_LIMIT_REASONS.has(r.reason))) {
    return true
  }

  const code =
    e.status ?? e.statusCode ?? e.result?.error?.code ?? e.error?.code
  if (code === 429) return true

  const message = [
    e.message,
    e.result?.error?.message,
    e.error?.message,
    e.body,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return (
    message.includes('rate limit') ||
    message.includes('ratelimitexceeded') ||
    message.includes('quota exceeded')
  )
}

function eventResource(
  task: {
    title: string
    start: Date
    end: Date
    note?: string
    location?: string
  },
  userId: string | null | undefined,
  guests: CalendarGuest[] = [],
  push: { groupId: string; taskId: string; dayKey: string },
): gapi.client.calendar.Event {
  return {
    summary: task.title,
    description: calendarEventDescription(userId, task.note),
    location: task.location?.trim() || '',
    start: { dateTime: task.start.toISOString() },
    end: { dateTime: task.end.toISOString() },
    attendees: guests.map((guest) => ({
      email: guest.email,
      ...(guest.name ? { displayName: guest.name } : {}),
    })),
    extendedProperties: timeblockPushMarker(
      push.groupId,
      push.taskId,
      push.dayKey,
    ),
  }
}

function eventTimeMs(value: gapi.client.calendar.EventDateTime | undefined): number | null {
  const raw = value?.dateTime ?? value?.date
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? time : null
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function attendeeEmailSet(
  attendees: gapi.client.calendar.EventAttendee[] | undefined,
): string[] {
  return [...new Set(
    (attendees ?? [])
      .map((attendee) => attendee.email?.trim().toLowerCase())
      .filter((email): email is string => Boolean(email)),
  )].sort()
}

function descriptionForComparison(description: string | undefined): string {
  const text = description ?? ''
  const stampIndex = text.lastIndexOf(TIMEBLOCK_EVENT_DESCRIPTION_STAMP_PREFIX)
  if (stampIndex < 0) return text
  return text.slice(0, stampIndex) + TIMEBLOCK_EVENT_DESCRIPTION_STAMP_PREFIX
}

/**
 * True when Google's existing event already carries everything Time Block
 * owns. Google adds per-attendee response metadata and can echo equivalent
 * RFC3339 offsets, so comparison is semantic rather than a resource diff.
 */
function calendarEventMatchesDesired(
  existing: gapi.client.calendar.Event,
  desired: gapi.client.calendar.Event,
): boolean {
  if (!existing.id || existing.status === 'cancelled') return false
  if ((existing.summary ?? '') !== (desired.summary ?? '')) return false
  if (
    descriptionForComparison(existing.description) !==
    descriptionForComparison(desired.description)
  ) {
    return false
  }
  if ((existing.location ?? '') !== (desired.location ?? '')) return false
  const existingStart = eventTimeMs(existing.start)
  const desiredStart = eventTimeMs(desired.start)
  const existingEnd = eventTimeMs(existing.end)
  const desiredEnd = eventTimeMs(desired.end)
  if (
    existingStart == null ||
    desiredStart == null ||
    existingEnd == null ||
    desiredEnd == null ||
    existingStart !== desiredStart ||
    existingEnd !== desiredEnd
  ) {
    return false
  }
  if (
    !sameStringArray(
      attendeeEmailSet(existing.attendees),
      attendeeEmailSet(desired.attendees),
    )
  ) {
    return false
  }
  const existingPrivate = existing.extendedProperties?.private ?? {}
  const desiredPrivate = desired.extendedProperties?.private ?? {}
  return Object.entries(desiredPrivate).every(
    ([key, value]) => existingPrivate[key] === value,
  )
}

async function listMarkedPushEvents(
  calendarId: string,
  groupId: string,
  dayKey: string,
): Promise<gapi.client.calendar.Event[]> {
  const items: gapi.client.calendar.Event[] = []
  let pageToken: string | undefined
  do {
    const res = await withAuthRetry(() =>
      gcalCalendar.events.list({
        calendarId,
        privateExtendedProperty: [
          'timeblock=1',
          `timeblockGroupId=${groupId}`,
          `timeblockDayKey=${dayKey}`,
        ],
        showDeleted: false,
        maxResults: 2500,
        ...(pageToken ? { pageToken } : {}),
      }),
    )
    items.push(...(res.result.items ?? []))
    pageToken = res.result.nextPageToken ?? undefined
  } while (pageToken)
  return items
}

function markerTrackingRow(
  event: gapi.client.calendar.Event,
  calendarId: string,
  groupId: string,
  dayKey: string,
): PushedEvent | null {
  const privateProps = event.extendedProperties?.private
  if (
    !event.id ||
    event.status === 'cancelled' ||
    privateProps?.timeblock !== '1' ||
    privateProps.timeblockGroupId !== groupId ||
    privateProps.timeblockDayKey !== dayKey ||
    !privateProps.timeblockTaskId
  ) {
    return null
  }
  return {
    calendarId,
    eventId: event.id,
    taskId: privateProps.timeblockTaskId,
    groupId,
    dayKey,
    pushedAt: new Date().toISOString(),
  }
}

function upsertMarkerTracking(
  tracked: PushedEvent[],
  marker: PushedEvent,
): PushedEvent[] {
  const existing = tracked.find(
    (event) =>
      event.calendarId === marker.calendarId &&
      event.groupId === marker.groupId &&
      event.dayKey === marker.dayKey &&
      event.eventId === marker.eventId,
  )
  return [
    ...tracked.filter(
      (event) =>
        !(
          event.calendarId === marker.calendarId &&
          event.groupId === marker.groupId &&
          event.dayKey === marker.dayKey &&
          event.eventId === marker.eventId
        ),
    ),
    { ...marker, pushedAt: existing?.pushedAt ?? marker.pushedAt },
  ]
}

/** Returns the event if it exists and is not cancelled/trashed. */
async function getActiveCalendarEvent(
  calendarId: string,
  eventId: string,
): Promise<gapi.client.calendar.Event | null> {
  try {
    const res = await withAuthRetry(() =>
      gcalCalendar.events.get({
        calendarId,
        eventId,
      }),
    )
    if (!res.result.id || res.result.status === 'cancelled') return null
    return res.result
  } catch (err) {
    if (isNotFoundError(err)) return null
    throw err
  }
}

/** Returns true when the event exists and is not cancelled/trashed. */
async function isActiveCalendarEvent(
  calendarId: string,
  eventId: string,
): Promise<boolean> {
  return Boolean(await getActiveCalendarEvent(calendarId, eventId))
}

export type SyncTaskFailure = {
  taskId: string
  title: string
  action: 'update' | 'create' | 'remove'
  message: string
  transientNetwork?: boolean
}

function syncTaskFailure(
  taskId: string,
  title: string,
  action: SyncTaskFailure['action'],
  err: unknown,
  message = formatError(err),
): SyncTaskFailure {
  return {
    taskId,
    title,
    action,
    message,
    ...(isNetworkError(err) ? { transientNetwork: true } : {}),
  }
}

export type SyncProgress = {
  current: number
  total: number
  label: string
}

export type SyncProgressCallback = (progress: SyncProgress) => void

/** Count create/update/remove attempts for one calendar sync (no API calls). */
export function countTasksSyncOps(
  calendarId: string,
  groupId: string,
  tasks: Task[],
  anchor: StackAnchor,
  pushedEvents: PushedEvent[],
): number {
  const resolved = resolveStack(tasks, anchor)
  const dayKey = stackDayKey(tasks, anchor)
  const unusedDay = pushedEvents.filter(
    (e) =>
      e.calendarId === calendarId &&
      e.groupId === groupId &&
      e.dayKey === dayKey,
  )
  let ops = 0

  for (const task of resolved) {
    if (isTaskEmpty(task) || isTaskDisabled(task)) {
      const matches = pushedEvents.filter(
        (e) =>
          e.calendarId === calendarId &&
          e.groupId === groupId &&
          e.dayKey === dayKey &&
          e.taskId === task.id,
      )
      for (const match of matches) {
        ops += 1
        const unusedIdx = unusedDay.findIndex((e) => e.eventId === match.eventId)
        if (unusedIdx >= 0) unusedDay.splice(unusedIdx, 1)
      }
      continue
    }

    ops += 1
    const match = unusedDay.find((e) => e.taskId === task.id) || unusedDay[0]
    if (match) {
      const idx = unusedDay.indexOf(match)
      if (idx >= 0) unusedDay.splice(idx, 1)
    }
  }

  return ops + unusedDay.length
}

function makeProgressTicker(total: number, onProgress?: SyncProgressCallback) {
  const safeTotal = Math.max(total, 1)
  let current = 0
  onProgress?.({
    current: 0,
    total: safeTotal,
    label: total === 0 ? 'Finishing…' : 'Starting…',
  })
  return (labelPrefix: 'Updating' | 'Adding' | 'Removing') => {
    current = Math.min(current + 1, safeTotal)
    onProgress?.({
      current,
      total: safeTotal,
      label: `${labelPrefix} ${current} of ${safeTotal}…`,
    })
  }
}

/** Bound concurrent Google Calendar writes to stay under typical rate limits. */
const CALENDAR_API_CONCURRENCY = 6

async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  async function worker() {
    for (;;) {
      const index = nextIndex++
      if (index >= items.length) return
      results[index] = await fn(items[index]!, index)
    }
  }
  const pool = Math.min(Math.max(concurrency, 1), items.length)
  await Promise.all(Array.from({ length: pool }, () => worker()))
  return results
}

function replaceCalendarDayEvents(
  base: PushedEvent[],
  calendarId: string,
  groupId: string,
  dayKey: string,
  nextFull: PushedEvent[],
): PushedEvent[] {
  const without = base.filter(
    (e) =>
      !(
        e.calendarId === calendarId &&
        e.groupId === groupId &&
        e.dayKey === dayKey
      ),
  )
  const replacement = nextFull.filter(
    (e) =>
      e.calendarId === calendarId &&
      e.groupId === groupId &&
      e.dayKey === dayKey,
  )
  return prunePushedEvents([...without, ...replacement])
}

export type SyncTasksResult = {
  updated: number
  created: number
  removed: number
  failures: SyncTaskFailure[]
  pushedEvents: PushedEvent[]
  pushSnapshot: PushSnapshot | null
}


/**
 * Push the current stack to Google Calendar.
 * Reconciles marker-tagged events with synced push history, updates/recreates
 * each active block, and removes leftover or duplicate events for that
 * group/day. Continues after individual event failures and reports them.
 * Event API calls for this calendar run concurrently (bounded).
 */
export async function syncTasksToCalendar(
  calendarId: string,
  groupId: string,
  tasks: Task[],
  anchor: StackAnchor,
  pushedEvents: PushedEvent[],
  userId?: string | null,
  onProgress?: SyncProgressCallback,
  tickOverride?: (labelPrefix: 'Updating' | 'Adding' | 'Removing') => void,
  guests: CalendarGuest[] = [],
): Promise<SyncTasksResult> {
  const resolved = resolveStack(tasks, anchor)
  const dayKey = stackDayKey(tasks, anchor)
  let tracked = [...pushedEvents]
  const activeTaskIds = new Set(
    resolved
      .filter((task) => !isTaskEmpty(task) && !isTaskDisabled(task))
      .map((task) => task.id),
  )
  // A marker event is only this device's to act on when it is already in the
  // synced push history, or it belongs to a block this plan still contains
  // (enabled, empty, or disabled — all three are ours to manage). A marker
  // for an unknown block is another device's newer push, and claiming it
  // would let a stale plan delete or repurpose an event it knows nothing
  // about. Unclaimed markers stay untracked so a later push, once the plan
  // has caught up, does not inherit the same false claim.
  const plannedTaskIds = new Set(resolved.map((task) => task.id))
  const ownedEventIds = new Set(
    pushedEvents
      .filter(
        (event) =>
          event.calendarId === calendarId &&
          event.groupId === groupId &&
          event.dayKey === dayKey,
      )
      .map((event) => event.eventId),
  )
  const canAdjudicate = (marker: PushedEvent) =>
    ownedEventIds.has(marker.eventId) || plannedTaskIds.has(marker.taskId)
  let updated = 0
  let created = 0
  let removed = 0
  const failures: SyncTaskFailure[] = []
  const tick =
    tickOverride ??
    makeProgressTicker(
      countTasksSyncOps(calendarId, groupId, tasks, anchor, pushedEvents),
      onProgress,
    )

  let markerEvents: gapi.client.calendar.Event[]
  try {
    markerEvents = await listMarkedPushEvents(calendarId, groupId, dayKey)
  } catch (err) {
    const task = resolved.find(
      (item) => !isTaskEmpty(item) && !isTaskDisabled(item),
    )
    return {
      updated: 0,
      created: 0,
      removed: 0,
      failures: [
        syncTaskFailure(
          task?.id ?? groupId,
          task?.title ?? 'Calendar reconciliation',
          task ? 'update' : 'remove',
          err,
          `Could not check for previously pushed events: ${formatError(err)}`,
        ),
      ],
      pushedEvents: prunePushedEvents(tracked),
      pushSnapshot: null,
    }
  }
  const markerEventsById = new Map(
    markerEvents
      .filter((event) => Boolean(event.id))
      .map((event) => [event.id!, event] as const),
  )

  for (const event of markerEvents) {
    const marker = markerTrackingRow(event, calendarId, groupId, dayKey)
    if (marker && canAdjudicate(marker)) {
      tracked = upsertMarkerTracking(tracked, marker)
    }
  }

  const dayPool = tracked.filter(
    (e) =>
      e.calendarId === calendarId &&
      e.groupId === groupId &&
      e.dayKey === dayKey,
  )
  const unusedDay = [...dayPool]

  type PlannedOp =
    | {
        kind: 'remove'
        taskId: string
        title: string
        event: PushedEvent
      }
    | {
        kind: 'upsert'
        taskId: string
        title: string
        resource: gapi.client.calendar.Event
        match: PushedEvent | null
      }

  const planned: PlannedOp[] = []

  for (const task of resolved) {
    if (isTaskEmpty(task) || isTaskDisabled(task)) {
      const matches = tracked.filter(
        (e) =>
          e.calendarId === calendarId &&
          e.groupId === groupId &&
          e.dayKey === dayKey &&
          e.taskId === task.id,
      )
      for (const match of matches) {
        const unusedIdx = unusedDay.findIndex((e) => e.eventId === match.eventId)
        if (unusedIdx >= 0) unusedDay.splice(unusedIdx, 1)
        planned.push({
          kind: 'remove',
          taskId: task.id,
          title: task.title,
          event: match,
        })
      }
      continue
    }

    // Only ever reuse an event already pushed for this exact group/day —
    // never one from another day, even if the block id matches.
    const match = unusedDay.find((e) => e.taskId === task.id) || unusedDay[0] || null
    if (match) {
      const idx = unusedDay.indexOf(match)
      if (idx >= 0) unusedDay.splice(idx, 1)
    }
    const resource = eventResource(task, userId, guests, {
      groupId,
      taskId: task.id,
      dayKey,
    })
    const existing = match ? markerEventsById.get(match.eventId) : undefined
    if (existing && calendarEventMatchesDesired(existing, resource)) {
      tick('Updating')
      continue
    }
    planned.push({
      kind: 'upsert',
      taskId: task.id,
      title: task.title,
      resource,
      match,
    })
  }

  for (const orphan of unusedDay) {
    planned.push({
      kind: 'remove',
      taskId: orphan.taskId,
      title: 'Previously synced event',
      event: orphan,
    })
  }

  type OpOutcome =
    | { kind: 'removed'; event: PushedEvent }
    | { kind: 'updated'; event: PushedEvent }
    | { kind: 'created'; event: PushedEvent; forgotMatch?: PushedEvent }
    | {
        kind: 'failure'
        failure: SyncTaskFailure
        forget?: PushedEvent
      }

  const outcomes = await mapPool(
    planned,
    CALENDAR_API_CONCURRENCY,
    async (op): Promise<OpOutcome> => {
      const outcome = await (async (): Promise<OpOutcome> => {
        if (op.kind === 'remove') {
          try {
            const stillThere = await isActiveCalendarEvent(
              calendarId,
              op.event.eventId,
            )
            if (stillThere) {
              await withAuthRetry(() =>
                gcalCalendar.events.delete({
                  calendarId,
                  eventId: op.event.eventId,
                  sendUpdates: 'none',
                }),
              )
            }
            return { kind: 'removed', event: op.event }
          } catch (err) {
            if (isNotFoundError(err)) {
              return { kind: 'removed', event: op.event }
            }
            return {
              kind: 'failure',
              failure: syncTaskFailure(op.taskId, op.title, 'remove', err),
            }
          }
        }

        const { match, resource, taskId, title } = op
        if (match) {
          let existing = markerEventsById.get(match.eventId)
          if (!existing) {
            try {
              existing = await getActiveCalendarEvent(calendarId, match.eventId) ?? undefined
            } catch (err) {
              return {
                kind: 'failure',
                failure: syncTaskFailure(taskId, title, 'update', err),
              }
            }
          }
          if (existing && existing.status !== 'cancelled') {
            try {
              // update replaces attendees; patch can leave removed guests.
              await withAuthRetry(() =>
                gcalCalendar.events.update({
                  calendarId,
                  eventId: match.eventId,
                  sendUpdates: 'none',
                  resource: {
                    ...existing,
                    ...resource,
                    attendees: resource.attendees ?? [],
                    extendedProperties: {
                      ...existing.extendedProperties,
                      // Private props are only visible to this OAuth
                      // client, so replacing them wholesale just
                      // refreshes our own marker.
                      private: resource.extendedProperties?.private ?? {},
                    },
                  },
                }),
              )
              return {
                kind: 'updated',
                event: {
                  calendarId,
                  eventId: match.eventId,
                  taskId,
                  groupId,
                  dayKey,
                  pushedAt: new Date().toISOString(),
                },
              }
            } catch (err) {
              if (!isNotFoundError(err)) {
                return {
                  kind: 'failure',
                  failure: syncTaskFailure(taskId, title, 'update', err),
                }
              }
            }
          }
          // Event gone — fall through to create after forgetting the stale row.
        }

        try {
          const res = await withAuthRetry(() =>
            gcalCalendar.events.insert({
              calendarId,
              sendUpdates: 'none',
              resource,
            }),
          )
          const eventId = res.result.id
          if (!eventId) {
            throw new Error('Google Calendar did not return an event id')
          }
          return {
            kind: 'created',
            event: {
              calendarId,
              eventId,
              taskId,
              groupId,
              dayKey,
              pushedAt: new Date().toISOString(),
            },
            forgotMatch: match ?? undefined,
          }
        } catch (err) {
          return {
            kind: 'failure',
            failure: syncTaskFailure(taskId, title, 'create', err),
            forget: match ?? undefined,
          }
        }
      })()

      if (outcome.kind === 'removed') tick('Removing')
      else if (outcome.kind === 'updated') tick('Updating')
      else if (outcome.kind === 'created') tick('Adding')
      else {
        tick(
          outcome.failure.action === 'remove'
            ? 'Removing'
            : outcome.failure.action === 'create'
              ? 'Adding'
              : 'Updating',
        )
      }
      return outcome
    },
  )

  // Apply tracking updates in plan order after concurrent API calls finish.
  function upsertTracked(next: PushedEvent) {
    tracked = tracked.filter(
      (e) =>
        !(
          e.calendarId === next.calendarId &&
          e.groupId === next.groupId &&
          e.dayKey === next.dayKey &&
          (e.eventId === next.eventId || e.taskId === next.taskId)
        ),
    )
    tracked.push(next)
  }

  function forgetTracked(
    event: Pick<PushedEvent, 'calendarId' | 'groupId' | 'eventId'>,
  ) {
    tracked = tracked.filter(
      (e) =>
        !(
          e.calendarId === event.calendarId &&
          e.groupId === event.groupId &&
          e.eventId === event.eventId
        ),
    )
  }

  for (const outcome of outcomes) {
    if (outcome.kind === 'removed') {
      forgetTracked(outcome.event)
      removed += 1
      continue
    }
    if (outcome.kind === 'updated') {
      upsertTracked(outcome.event)
      updated += 1
      continue
    }
    if (outcome.kind === 'created') {
      if (outcome.forgotMatch) forgetTracked(outcome.forgotMatch)
      upsertTracked(outcome.event)
      created += 1
      continue
    }
    if (outcome.forget) forgetTracked(outcome.forget)
    failures.push(outcome.failure)
  }

  try {
    const finalMarkerEvents = await listMarkedPushEvents(
      calendarId,
      groupId,
      dayKey,
    )
    const byTask = new Map<string, PushedEvent[]>()
    for (const event of finalMarkerEvents) {
      const marker = markerTrackingRow(event, calendarId, groupId, dayKey)
      if (!marker || !canAdjudicate(marker)) continue
      tracked = upsertMarkerTracking(tracked, marker)
      const rows = byTask.get(marker.taskId) ?? []
      rows.push(marker)
      byTask.set(marker.taskId, rows)
    }

    const duplicates: PushedEvent[] = []
    for (const [taskId, events] of byTask) {
      events.sort((a, b) =>
        a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0,
      )
      if (!activeTaskIds.has(taskId)) {
        duplicates.push(...events)
      } else {
        duplicates.push(...events.slice(1))
      }
    }
    const removals = await mapPool(
      duplicates,
      CALENDAR_API_CONCURRENCY,
      async (event) => {
        try {
          await withAuthRetry(() =>
            gcalCalendar.events.delete({
              calendarId,
              eventId: event.eventId,
              sendUpdates: 'none',
            }),
          )
          return { event, error: null }
        } catch (err) {
          return isNotFoundError(err) ? { event, error: null } : { event, error: err }
        }
      },
    )
    for (const result of removals) {
      if (!result.error) {
        forgetTracked(result.event)
        removed += 1
        continue
      }
      failures.push(syncTaskFailure(
        result.event.taskId,
        resolved.find((task) => task.id === result.event.taskId)?.title ??
          'Previously synced event',
        'remove',
        result.error,
      ))
    }
  } catch (err) {
    failures.push(syncTaskFailure(
      groupId,
      'Calendar reconciliation',
      'update',
      err,
      `Could not verify pushed events after syncing: ${formatError(err)}`,
    ))
  }

  const pruned = prunePushedEvents(tracked)
  let pushSnapshot: PushSnapshot | null = null
  if (failures.length === 0) {
    pushSnapshot = {
      calendarId,
      groupId,
      dayKey,
      fingerprint: stackPushFingerprint(
        resolved.filter((task) => !isTaskEmpty(task) && !isTaskDisabled(task)),
      ),
      savedAt: new Date().toISOString(),
    }
  }
  return {
    updated,
    created,
    removed,
    failures,
    pushedEvents: pruned,
    pushSnapshot,
  }
}

export type CalendarWriteResultSummary = {
  calendarId: string
  operation: 'sync' | 'delete'
  updated: number
  created: number
  removed: number
  failures: number
}

export type DeleteFromCalendarResult = {
  removed: number
  failures: SyncTaskFailure[]
  pushedEvents: PushedEvent[]
  calendarResults?: CalendarWriteResultSummary[]
}

/** Human-readable calendar names for events pushed on this group/day. */
export function calendarNamesForPushedGroupDay(
  pushedEvents: PushedEvent[],
  calendars: GoogleCalendar[],
  groupId: string,
  dayKey: string,
): string[] {
  const ids = [
    ...new Set(
      pushedEvents
        .filter((e) => e.groupId === groupId && e.dayKey === dayKey)
        .map((e) => e.calendarId),
    ),
  ]
  return ids.map((id) => calendars.find((c) => c.id === id)?.summary ?? id)
}

export type SyncGroupCalendarsResult = {
  updated: number
  created: number
  removed: number
  failures: SyncTaskFailure[]
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  removedCalendarIds: string[]
  successfulCalendarIds: string[]
  calendarResults?: CalendarWriteResultSummary[]
}

/** Sync a group to multiple calendars; delete from deselected calendars. */
export async function syncGroupToCalendars(
  calendarIds: string[],
  groupId: string,
  tasks: Task[],
  anchor: StackAnchor,
  pushedEvents: PushedEvent[],
  userId?: string | null,
  onProgress?: SyncProgressCallback,
  guestsByCalendar: Record<string, CalendarGuest[]> = {},
): Promise<SyncGroupCalendarsResult> {
  const dayKey = stackDayKey(tasks, anchor)
  const previouslyPushed = [
    ...new Set(
      pushedEvents
        .filter((e) => e.groupId === groupId && e.dayKey === dayKey)
        .map((e) => e.calendarId),
    ),
  ]
  const removedCalendarIds = previouslyPushed.filter(
    (id) => !calendarIds.includes(id),
  )

  let totalOps = 0
  for (const calendarId of removedCalendarIds) {
    totalOps += pushedEvents.filter(
      (e) =>
        e.groupId === groupId &&
        e.dayKey === dayKey &&
        e.calendarId === calendarId,
    ).length
  }
  for (const calendarId of calendarIds) {
    totalOps += countTasksSyncOps(
      calendarId,
      groupId,
      tasks,
      anchor,
      pushedEvents,
    )
  }

  const tick = makeProgressTicker(totalOps, onProgress)

  let updated = 0
  let created = 0
  let removed = 0
  const failures: SyncTaskFailure[] = []
  const pushSnapshots: PushSnapshot[] = []
  const calendarResults: CalendarWriteResultSummary[] = []
  let tracked = [...pushedEvents]

  const removeResults = await Promise.all(
    removedCalendarIds.map((calendarId) =>
      deleteGroupFromCalendarOnCalendar(
        groupId,
        dayKey,
        calendarId,
        pushedEvents,
        () => tick('Removing'),
      ),
    ),
  )
  for (let i = 0; i < removedCalendarIds.length; i++) {
    const calendarId = removedCalendarIds[i]!
    const result = removeResults[i]!
    tracked = replaceCalendarDayEvents(
      tracked,
      calendarId,
      groupId,
      dayKey,
      result.pushedEvents,
    )
    removed += result.removed
    failures.push(...result.failures)
    calendarResults.push({
      calendarId,
      operation: 'delete',
      updated: 0,
      created: 0,
      removed: result.removed,
      failures: result.failures.length,
    })
  }

  const syncBase = tracked
  const syncResults = await Promise.all(
    calendarIds.map((calendarId) =>
      syncTasksToCalendar(
        calendarId,
        groupId,
        tasks,
        anchor,
        syncBase,
        userId,
        undefined,
        tick,
        guestsByCalendar[calendarId] ?? [],
      ),
    ),
  )
  const successfulCalendarIds: string[] = []
  for (let i = 0; i < calendarIds.length; i++) {
    const calendarId = calendarIds[i]!
    const result = syncResults[i]!
    tracked = replaceCalendarDayEvents(
      tracked,
      calendarId,
      groupId,
      dayKey,
      result.pushedEvents,
    )
    updated += result.updated
    created += result.created
    removed += result.removed
    failures.push(...result.failures)
    calendarResults.push({
      calendarId,
      operation: 'sync',
      updated: result.updated,
      created: result.created,
      removed: result.removed,
      failures: result.failures.length,
    })
    if (result.failures.length === 0) successfulCalendarIds.push(calendarId)
    if (result.pushSnapshot) {
      pushSnapshots.push(result.pushSnapshot)
    }
  }

  return {
    updated,
    created,
    removed,
    failures,
    pushedEvents: prunePushedEvents(tracked),
    pushSnapshots,
    removedCalendarIds,
    successfulCalendarIds,
    calendarResults,
  }
}

/** Delete pushed events for this group/day on one calendar. */
export async function deleteGroupFromCalendarOnCalendar(
  groupId: string,
  dayKey: string,
  calendarId: string,
  pushedEvents: PushedEvent[],
  onOp?: () => void,
): Promise<DeleteFromCalendarResult> {
  const toDelete = pushedEvents.filter(
    (e) =>
      e.groupId === groupId &&
      e.dayKey === dayKey &&
      e.calendarId === calendarId,
  )
  let tracked = [...pushedEvents]
  let removed = 0
  const failures: SyncTaskFailure[] = []

  function forgetTracked(
    event: Pick<PushedEvent, 'calendarId' | 'groupId' | 'eventId'>,
  ) {
    tracked = tracked.filter(
      (e) =>
        !(
          e.calendarId === event.calendarId &&
          e.groupId === event.groupId &&
          e.eventId === event.eventId
        ),
    )
  }

  const outcomes = await mapPool(
    toDelete,
    CALENDAR_API_CONCURRENCY,
    async (event) => {
      try {
        const stillThere = await isActiveCalendarEvent(
          event.calendarId,
          event.eventId,
        )
        if (stillThere) {
          await withAuthRetry(() =>
            gcalCalendar.events.delete({
              calendarId: event.calendarId,
              eventId: event.eventId,
              sendUpdates: 'none',
            }),
          )
        }
        onOp?.()
        return { ok: true as const, event }
      } catch (err) {
        onOp?.()
        if (isNotFoundError(err)) {
          return { ok: true as const, event }
        }
        return {
          ok: false as const,
          event,
          failure: syncTaskFailure(event.taskId, 'Calendar event', 'remove', err),
        }
      }
    },
  )

  for (const outcome of outcomes) {
    if (outcome.ok) {
      forgetTracked(outcome.event)
      removed += 1
    } else {
      failures.push(outcome.failure)
    }
  }

  return {
    removed,
    failures,
    pushedEvents: prunePushedEvents(tracked),
    calendarResults: [
      {
        calendarId,
        operation: 'delete',
        updated: 0,
        created: 0,
        removed,
        failures: failures.length,
      },
    ],
  }
}

/** Delete all calendar events we previously pushed for this group on this day. */
export async function deleteGroupFromCalendar(
  groupId: string,
  dayKey: string,
  pushedEvents: PushedEvent[],
  onProgress?: SyncProgressCallback,
): Promise<DeleteFromCalendarResult> {
  const toDelete = pushedEvents.filter(
    (e) => e.groupId === groupId && e.dayKey === dayKey,
  )
  const tick = makeProgressTicker(toDelete.length, onProgress)
  let tracked = [...pushedEvents]
  let removed = 0
  const failures: SyncTaskFailure[] = []

  function forgetTracked(
    event: Pick<PushedEvent, 'calendarId' | 'groupId' | 'eventId'>,
  ) {
    tracked = tracked.filter(
      (e) =>
        !(
          e.calendarId === event.calendarId &&
          e.groupId === event.groupId &&
          e.eventId === event.eventId
        ),
    )
  }

  const outcomes = await mapPool(
    toDelete,
    CALENDAR_API_CONCURRENCY,
    async (event) => {
      try {
        const stillThere = await isActiveCalendarEvent(
          event.calendarId,
          event.eventId,
        )
        if (stillThere) {
          await withAuthRetry(() =>
            gcalCalendar.events.delete({
              calendarId: event.calendarId,
              eventId: event.eventId,
              sendUpdates: 'none',
            }),
          )
        }
        tick('Removing')
        return { ok: true as const, event }
      } catch (err) {
        tick('Removing')
        if (isNotFoundError(err)) {
          return { ok: true as const, event }
        }
        return {
          ok: false as const,
          event,
          failure: syncTaskFailure(event.taskId, 'Calendar event', 'remove', err),
        }
      }
    },
  )

  const calendarResultMap = new Map<string, CalendarWriteResultSummary>()
  for (const event of toDelete) {
    calendarResultMap.set(event.calendarId, {
      calendarId: event.calendarId,
      operation: 'delete',
      updated: 0,
      created: 0,
      removed: 0,
      failures: 0,
    })
  }
  for (const outcome of outcomes) {
    const summary = calendarResultMap.get(outcome.event.calendarId)
    if (outcome.ok) {
      forgetTracked(outcome.event)
      removed += 1
      if (summary) summary.removed += 1
    } else {
      failures.push(outcome.failure)
      if (summary) summary.failures += 1
    }
  }

  return {
    removed,
    failures,
    pushedEvents: prunePushedEvents(tracked),
    calendarResults: [...calendarResultMap.values()],
  }
}

export function isCalendarWritable(
  calendar: Pick<GoogleCalendar, 'accessRole'>,
): boolean {
  const role = (calendar.accessRole || '').toLowerCase()
  return role === 'owner' || role === 'writer'
}

export function calendarsWritable(calendars: GoogleCalendar[]): GoogleCalendar[] {
  return calendars.filter(isCalendarWritable)
}
