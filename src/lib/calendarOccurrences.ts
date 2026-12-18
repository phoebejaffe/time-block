import { calendarSlotBounds } from './calendarFit'
import {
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

/**
 * Resolve the enabled plan occurrences shown by a continuous Day-view
 * timeline, plus the occupied range that determines how far that timeline
 * extends before/after the logical day.
 *
 * Each input group represents at most one concrete occurrence: callers pass
 * the pinned/executing occurrence or the floating template's now-inferred
 * occurrence. An overnight occurrence can spill into an adjacent viewed day,
 * but it is never repeated as another daily instance.
 *
 * Expansion starts from the logical day and iterates to a fixed point: every
 * occurrence intersecting the current timeline is rendered in full, which can
 * reveal further occurrences. The configurable overflow horizon bounds that
 * iteration, so long or overlapping occurrences cannot expand the timeline
 * without limit.
 */
export function resolveCalendarDayOccurrences(
  occurrenceGroups: BlockGroup[],
  viewDate: Date,
  maxOverflowDays = DAY_VIEW_OVERFLOW_DAYS,
): CalendarDayOccurrenceLayout {
  const viewDay = startOfLocalDay(viewDate)
  const candidates: CalendarPlanOccurrence[] = []

  for (const group of occurrenceGroups) {
    if (!isGroupEnabled(group)) continue
    const occurrence = makeOccurrence(group, group.anchor)
    if (occurrence) candidates.push(occurrence)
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
