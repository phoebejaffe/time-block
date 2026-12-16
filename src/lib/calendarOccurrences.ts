import { calendarSlotBounds } from './calendarFit'
import {
  anchorOnDay,
  isGroupEnabled,
  isTaskDisabled,
  localDateKey,
  resolveStack,
  startOfLocalDay,
  type BlockGroup,
  type StackAnchor,
} from './tasks'

/** Day views currently expose at most one adjacent day on either side. */
export const DAY_VIEW_OVERFLOW_DAYS = 1

const DAY_MS = 24 * 60 * 60_000

export type CalendarPlanOccurrence = {
  /** Unique occurrence instance key within the rendered day view. */
  key: string
  group: BlockGroup
  /** The group with `anchor` replaced by this occurrence's concrete anchor. */
  occurrenceGroup: BlockGroup
  anchor: StackAnchor
  startMs: number
  endMs: number
}

export type CalendarDayOccurrenceLayout = {
  occurrences: CalendarPlanOccurrence[]
  /** Visible occupied minutes relative to the logical viewed day's midnight. */
  range: { startMinutes: number; endMinutes: number } | null
}

function addLocalDays(day: Date, days: number): Date {
  const next = startOfLocalDay(day)
  next.setDate(next.getDate() + days)
  return next
}

/**
 * Minutes on FullCalendar's wall-clock slot timeline. Calendar days are
 * counted as whole local days even across DST, then the clock time within the
 * event's own day is added. This intentionally differs from elapsed-ms math:
 * 23:00 is always slot minute 23 × 60, including on a 23-hour spring-forward
 * day.
 */
export function wallClockMinutesFromDay(
  dateInput: Date | number,
  baseDay: Date,
): number {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput)
  const base = startOfLocalDay(baseDay)
  const dayOffset =
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
      Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())) /
    DAY_MS
  return (
    dayOffset * 24 * 60 +
    date.getHours() * 60 +
    date.getMinutes() +
    date.getSeconds() / 60 +
    date.getMilliseconds() / 60_000
  )
}

function occurrenceMinuteSpan(
  occurrence: CalendarPlanOccurrence,
  viewDay: Date,
): { startMinutes: number; endMinutes: number } {
  return {
    startMinutes: wallClockMinutesFromDay(occurrence.startMs, viewDay),
    endMinutes: wallClockMinutesFromDay(occurrence.endMs, viewDay),
  }
}

function intersectsMinuteRange(
  span: { startMinutes: number; endMinutes: number },
  startMinutes: number,
  endMinutes: number,
): boolean {
  return span.startMinutes < endMinutes && span.endMinutes > startMinutes
}

function activeSpan(
  group: BlockGroup,
  anchor: StackAnchor,
): { startMs: number; endMs: number } | null {
  const active = resolveStack(group.tasks, anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  if (active.length === 0) return null
  const startMs = active[0]!.start.getTime()
  const endMs = active[active.length - 1]!.end.getTime()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null
  }
  return { startMs, endMs }
}

function makeOccurrence(
  group: BlockGroup,
  anchor: StackAnchor,
): CalendarPlanOccurrence | null {
  const span = activeSpan(group, anchor)
  if (!span) return null
  const occurrenceDayKey = localDateKey(anchor.at)
  return {
    key: `${group.id}:${occurrenceDayKey}`,
    group,
    occurrenceGroup: { ...group, anchor },
    anchor,
    startMs: span.startMs,
    endMs: span.endMs,
  }
}

function floatingOccurrenceScanDays(
  group: BlockGroup,
  maxOverflowDays: number,
): number {
  const base = makeOccurrence(group, group.anchor)
  if (!base) return 0
  const spanDays = Math.max(
    1,
    Math.ceil((base.endMs - base.startMs) / DAY_MS),
  )
  // A long occurrence can reach the viewed day from several anchor days back,
  // while overflow can reveal occurrences several anchor days forward.
  return spanDays + Math.max(0, maxOverflowDays) + 1
}

/**
 * Resolve the enabled plan occurrences shown by a continuous Day-view
 * timeline, plus the occupied range that determines how far that timeline
 * extends before/after the logical day.
 *
 * Floating templates are daily wall-clock occurrences here: an overnight
 * template can therefore show both the tail of the occurrence that began on
 * the previous day and the occurrence that begins on the viewed day. Pinned
 * and executing groups remain single concrete occurrences.
 *
 * Expansion starts from the logical day and iterates to a fixed point: every
 * occurrence intersecting the current timeline is rendered in full, which can
 * reveal further occurrences. The configurable overflow horizon bounds that
 * iteration, so long or overlapping floating occurrences cannot expand the
 * timeline without limit.
 */
export function resolveCalendarDayOccurrences(
  groups: BlockGroup[],
  viewDate: Date,
  maxOverflowDays = DAY_VIEW_OVERFLOW_DAYS,
  concreteGroupId?: string | null,
): CalendarDayOccurrenceLayout {
  const viewDay = startOfLocalDay(viewDate)
  const candidates: CalendarPlanOccurrence[] = []

  for (const group of groups) {
    if (!isGroupEnabled(group)) continue

    if (group.anchor.pinned === true || group.id === concreteGroupId) {
      const occurrence = makeOccurrence(group, group.anchor)
      if (!occurrence) continue
      candidates.push(occurrence)
      continue
    }

    const scanDays = floatingOccurrenceScanDays(group, maxOverflowDays)
    for (let offset = -scanDays; offset <= scanDays; offset += 1) {
      const anchor = anchorOnDay(group.anchor, addLocalDays(viewDay, offset))
      const occurrence = makeOccurrence(group, anchor)
      if (!occurrence) continue
      candidates.push(occurrence)
    }
  }

  let renderStartMinutes = 0
  let renderEndMinutes = 24 * 60

  // Widening the timeline can reveal another occurrence just inside the new
  // edge. Include that occurrence in full too, stopping at the configured
  // horizon. Each iteration monotonically widens the range, so this terminates.
  // The range is rounded through the same slot-bound calculation FullCalendar
  // receives, so occurrences in the rounded hour margin are not accidentally
  // omitted even though Google events at those times can render there.
  for (;;) {
    const included = candidates.filter((occurrence) =>
      intersectsMinuteRange(
        occurrenceMinuteSpan(occurrence, viewDay),
        renderStartMinutes,
        renderEndMinutes,
      ),
    )
    if (included.length === 0) {
      return { occurrences: [], range: null }
    }
    const nextBounds = calendarSlotBounds(
      {
        startMinutes: Math.min(
          0,
          ...included.map(
            (occurrence) =>
              occurrenceMinuteSpan(occurrence, viewDay).startMinutes,
          ),
        ),
        endMinutes: Math.max(
          24 * 60,
          ...included.map(
            (occurrence) => occurrenceMinuteSpan(occurrence, viewDay).endMinutes,
          ),
        ),
      },
      maxOverflowDays,
    )
    if (
      nextBounds.minMinutes === renderStartMinutes &&
      nextBounds.maxMinutes === renderEndMinutes
    ) {
      break
    }
    renderStartMinutes = nextBounds.minMinutes
    renderEndMinutes = nextBounds.maxMinutes
  }

  const occurrences = candidates
    .filter((occurrence) =>
      intersectsMinuteRange(
        occurrenceMinuteSpan(occurrence, viewDay),
        renderStartMinutes,
        renderEndMinutes,
      ),
    )
    .sort((a, b) => a.startMs - b.startMs || a.key.localeCompare(b.key))

  let occupiedStartMinutes = Infinity
  let occupiedEndMinutes = -Infinity
  for (const occurrence of occurrences) {
    const span = occurrenceMinuteSpan(occurrence, viewDay)
    occupiedStartMinutes = Math.min(
      occupiedStartMinutes,
      Math.max(span.startMinutes, renderStartMinutes),
    )
    occupiedEndMinutes = Math.max(
      occupiedEndMinutes,
      Math.min(span.endMinutes, renderEndMinutes),
    )
  }

  return {
    occurrences,
    range: {
      startMinutes: occupiedStartMinutes,
      endMinutes: occupiedEndMinutes,
    },
  }
}
