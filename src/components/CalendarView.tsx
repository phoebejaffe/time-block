import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import FullCalendar from '@fullcalendar/react'
import type {
  AllowFunc,
  CalendarRef,
  DatesSetInfo,
  EventClickInfo,
  EventDisplayInfo,
  EventInput,
  MountInfo,
  SlotHeaderInfo,
} from '@fullcalendar/react'
import timeGridPlugin from '@fullcalendar/react/timegrid'
import interactionPlugin from '@fullcalendar/react/interaction'
import classicThemePlugin from '@fullcalendar/react/themes/classic'
import '@fullcalendar/react/skeleton.css'
import '@fullcalendar/react/themes/classic/palette.css'
import '@fullcalendar/react/themes/classic/theme.css'
import type { CalendarEvent, GoogleCalendar } from '../lib/calendarApi'
import {
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'
import type { BlockGroup, StackAnchor } from '../lib/tasks'
import {
  isTodayOrTomorrow,
  isGroupEnabled,
  isTaskDisabled,
  isTaskEmpty,
  groupEventColors,
  calendarEventColors,
  desaturateEventColors,
  formatCalendarRange,
  pickViewDate,
  longWeekday,
  resolveStack,
  shiftAnchor,
  startOfLocalDay,
} from '../lib/tasks'
import {
  findTimegridScroller,
  useCalendarZoom,
} from '../hooks/useCalendarZoom'
import { useFitEnabledPlans } from '../hooks/useFitEnabledPlans'
import {
  CALENDAR_SLOT_MINUTES,
  calendarSlotBounds,
  enabledPlansTimeRange,
  measuredContentYForMinutes,
  scrollTopForSlotMinChange,
} from '../lib/calendarFit'
import {
  DAY_VIEW_OVERFLOW_DAYS,
  resolveCalendarDayOccurrences,
  wallClockMinutesFromDay,
} from '../lib/calendarOccurrences'
import {
  TASK_ALARM_LINE_CLASS,
  TASK_STACK_CLASS,
  useTaskStackDrag,
} from '../hooks/useTaskStackDrag'
import { resolveBlockAlarms } from '../lib/blockAlarms'
import {
  CalendarToolbar,
  type CalendarViewType,
} from './CalendarToolbar'
import { TaskTitle } from './TaskTitle'

const NARROW_BREAKPOINT = 560
/** Touch: hold before stack drag so vertical swipes scroll the calendar. */
const TASK_EVENT_LONG_PRESS_MS = 400
/** 15-min slat row height at zoom 1 — matches the old 1.6em slot rule. */
const SLOT_BASE_PX = 25.6
/** Event classes whose labels may overflow the box; mirrored onto the
 * positioning harness so overflow:visible can reach the clipped parent. */
const COMPACT_EVENT_CLASSES = [
  'event-xxs',
  'event-compact-10',
  'event-compact-15',
  'event-compact-20',
] as const

function mergeMinuteRanges(
  base: { startMinutes: number; endMinutes: number } | null,
  extra: { startMinutes: number; endMinutes: number } | null,
): { startMinutes: number; endMinutes: number } | null {
  if (!base) return extra
  if (!extra) return base
  return {
    startMinutes: Math.min(base.startMinutes, extra.startMinutes),
    endMinutes: Math.max(base.endMinutes, extra.endMinutes),
  }
}

// Bell glyph matching BellIcon — emitted as a string because axis alarm
// markers are injected imperatively into FullCalendar-owned label cells.
const AXIS_BELL_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><circle cx="12" cy="20" r="3" fill="currentColor" stroke="none"/></svg>'

function setCalendarDragging(active: boolean) {
  document.body.classList.toggle('is-calendar-dragging', active)
}

type CalendarViewProps = {
  googleEvents: CalendarEvent[]
  calendars: GoogleCalendar[]
  visibleCalendarIds: Set<string>
  onToggleCalendar: (calendarId: string) => void
  /** Plans already resolved to their pinned/executing/inferred occurrence. */
  groups: BlockGroup[]
  viewDate: Date
  onDatesSet: (
    start: Date,
    end: Date,
    activeStart: Date,
    activeEnd: Date,
  ) => void
  /** Commit a new stack anchor for a group (same path as editing start/end). */
  onAnchorCommit: (groupId: string, anchor: StackAnchor) => void
  /** Live stack time shift while dragging (null group/delta when drag ends). */
  onStackShiftPreview?: (
    groupId: string | null,
    deltaMs: number | null,
  ) => void
  onTaskClick: (taskId: string) => void
  busy?: boolean
  calendarsLoading?: boolean
  /** Fit the initial enabled plan into the grid when rendered standalone. */
  fitOnMount?: boolean
  /** Additional local Day-view minutes to keep visible when fitting enabled plans. */
  fitTimeRange?: { startMinutes: number; endMinutes: number } | null
  /** Synced clock render style; falls back to the device locale. */
  clockFormat?: ClockFormat
  /** Increment when the app/page returns to the foreground; recenters now without zooming. */
  scrollToNowRevision?: number
  /**
   * Move the grid to this local day (e.g. a Starts/Ends toggle that lands the
   * anchor on another day). New object identity re-triggers the navigation.
   */
  focusDay?: { day: Date } | null
  /**
   * Execution-mode alarm rendering: alarms on the running group that are
   * disabled for this run are hidden, and past/ignored alarms render faded.
   * Planning view omits this prop — all configured lines keep full emphasis.
   */
  executionAlarmStates?: Array<{
    groupId: string
    disabledAlarmKeys: string[]
  }>
}

type ResolvedTaskEvent = {
  eventId: string
  taskId: string
  groupId: string
  title: string
  start: Date
  end: Date
  empty?: boolean
  /** Effective fill color — the block's own color, else the group's. */
  color?: string
  /** Plan-color accent for the left bar (desaturated for empty blocks). */
  planAccent: string
}

type TaskEventSource = {
  /** Unique per rendered occurrence; each group renders at most one. */
  key: string
  group: BlockGroup
}

/** Lay out visible occurrence instances once; calendar UI reads times from here. */
function buildResolvedTaskEvents(
  sources: TaskEventSource[],
): ResolvedTaskEvent[] {
  return sources.flatMap((source) => {
    const group = source.group
    return resolveStack(group.tasks, group.anchor)
      .filter((task) => !isTaskDisabled(task))
      .map((task) => {
        const color = task.color ?? group.color
        const empty = isTaskEmpty(task)
        const groupColors = groupEventColors(group.color)
        return {
          eventId: `${source.key}:${task.id}`,
          taskId: task.id,
          groupId: group.id,
          title: task.title,
          start: task.start,
          end: task.end,
          ...(empty ? { empty: true } : {}),
          ...(color ? { color } : {}),
          planAccent: empty
            ? desaturateEventColors(groupColors, 0.5).backgroundColor
            : groupColors.backgroundColor,
        }
      })
  })
}

function resolvedTaskEventMap(
  events: ResolvedTaskEvent[],
): Map<string, ResolvedTaskEvent> {
  return new Map(events.map((event) => [event.eventId, event]))
}

/** Tighter layout for short events: <30 min, with compact labels by duration. */
function durationClass(start: Date | string, end: Date | string): string[] {
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (!Number.isFinite(ms) || ms <= 0) return []
  const minutes = ms / 60_000
  if (minutes <= 5) return ['event-xs', 'event-xxs']
  if (minutes <= 10) return ['event-xs', 'event-compact-10']
  if (minutes <= 15) return ['event-sm', 'event-compact-15']
  if (minutes <= 20) return ['event-sm', 'event-compact-20']
  if (minutes < 30) return ['event-sm']
  return []
}

/** Width for task-event time labels (≈ longest en-US 12h string, slightly tight). */
const TASK_EVENT_TIME_CHARS = 6.5

function formatTaskEventTime(date: Date, clockFormat: ClockFormat): string {
  return formatClockTime(date, clockFormat, { tight: true })
}

/** FullCalendar axis/event time formats for each clock-format choice. */
function fullCalendarTimeFormat(clockFormat: ClockFormat) {
  if (clockFormat === '24h') {
    return {
      hour: '2-digit' as const,
      minute: '2-digit' as const,
      meridiem: false as const,
      hour12: false as const,
    }
  }
  return {
    hour: 'numeric' as const,
    minute: '2-digit' as const,
    // Compact keeps ":00" (formatClockTime renders "9:00a"); 12h still
    // drops it for FC-rendered labels.
    ...(clockFormat === 'compact' ? {} : { omitZeroMinute: true }),
    meridiem: (clockFormat === 'compact' ? 'narrow' : 'short') as
      | 'narrow'
      | 'short',
  }
}

function slotHeaderMinutes(arg: SlotHeaderInfo): number {
  // FullCalendar's slot-header `date` is anchored at epoch day zero; `time` is
  // the actual duration on the continuous slot timeline.
  const time = arg.time
  return (time?.days ?? 0) * 24 * 60 + (time?.milliseconds ?? 0) / 60_000
}

function slotHeaderDayDirection(arg: SlotHeaderInfo): -1 | 0 | 1 {
  const minutes = slotHeaderMinutes(arg)
  if (minutes < 0) return -1
  if (minutes >= 24 * 60) return 1
  return 0
}

function shouldRenderAdjacentDayLabel(
  minutes: number,
  minMinutes: number,
  maxMinutes: number,
): boolean {
  if (minutes % 60 !== 0) return false
  const dayIndex = Math.floor(minutes / (24 * 60))
  if (dayIndex === 0) return false

  const rangeStart = Math.max(dayIndex * 24 * 60, minMinutes)
  const rangeEnd = Math.min((dayIndex + 1) * 24 * 60, maxMinutes)
  return minutes >= rangeStart && minutes + 60 <= rangeEnd
}

function slotDayLabels(viewDay: Date, minutes: number): {
  full: string
  short: string
} {
  const day = new Date(viewDay)
  day.setDate(day.getDate() + Math.floor(minutes / (24 * 60)))
  const full = longWeekday(day).toUpperCase()
  return { full, short: full.slice(0, 3) }
}

function formatSlotMinutes(minutes: number): string {
  const sign = minutes < 0 ? '-' : ''
  const absolute = Math.abs(minutes)
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}:00`
}

function hexToRgb(hex: string): [number, number, number] | null {
  const normalized = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(normalized)) return null
  const expanded =
    normalized.length === 3
      ? normalized
          .split('')
          .map((c) => c + c)
          .join('')
      : normalized
  return [
    parseInt(expanded.slice(0, 2), 16),
    parseInt(expanded.slice(2, 4), 16),
    parseInt(expanded.slice(4, 6), 16),
  ]
}

function srgbChannel(value: number): number {
  const s = value / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function contrastingTextColor(
  backgroundColor: string,
): '#000000' | '#ffffff' {
  const rgb = hexToRgb(backgroundColor)
  if (!rgb) return '#ffffff'
  const [r, g, b] = rgb.map(srgbChannel)
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 0.45 ? '#000000' : '#ffffff'
}

function oppositeTextColor(
  color: '#000000' | '#ffffff',
): '#000000' | '#ffffff' {
  return color === '#000000' ? '#ffffff' : '#000000'
}

function textOutlineShadow(
  color: '#000000' | '#ffffff',
  px = 1,
  blur = 2,
  opacity = 0.1,
): string {
  const shadowColor =
    color === '#000000'
      ? `rgba(0, 0, 0, ${opacity})`
      : `rgba(255, 255, 255, ${opacity})`
  const coords: Array<[number, number]> = [
    [-px, -px],
    [0, -px],
    [px, -px],
    [-px, 0],
    [px, 0],
    [-px, px],
    [0, px],
    [px, px],
  ]
  const outline = coords
    .map(([x, y]) => `${x}px ${y}px ${blur}px ${shadowColor}`)
    .join(', ')
  return `${outline}, 0 0 ${blur * 2}px ${shadowColor}`
}

function taskEventTextStyle(groupBackgroundColor: string): {
  color: '#000000' | '#ffffff'
  textShadow: string
} {
  const color = contrastingTextColor(groupBackgroundColor)
  return {
    color,
    textShadow: textOutlineShadow(oppositeTextColor(color)),
  }
}

function measuredNowPosition({
  body,
  zoom,
  viewDay,
  slotMinMinutes,
  slotMaxMinutes,
}: {
  body: HTMLElement
  zoom: number
  viewDay: Date
  slotMinMinutes: number
  slotMaxMinutes: number
}): { scroller: HTMLElement; nowY: number } | null {
  const scroller = findTimegridScroller(body)
  const rows = Array.from(
    scroller?.querySelectorAll<HTMLElement>('.tb-slat-lane') ?? [],
  )
  if (!scroller || rows.length === 0) return null
  const first = rows[0]!.getBoundingClientRect()
  const last = rows[rows.length - 1]!.getBoundingClientRect()
  // v7 mounts slat lanes with placeholder heights and assigns their real
  // heights in a follow-up commit once the scroller size is known —
  // measuring then would read collapsed rows.
  const expectedSpan = rows.length * SLOT_BASE_PX * zoom * 0.9
  if (last.bottom - first.top < expectedSpan) return null

  const originTop = first.top
  const nowY = measuredContentYForMinutes(
    wallClockMinutesFromDay(new Date(), viewDay),
    slotMinMinutes,
    slotMaxMinutes,
    CALENDAR_SLOT_MINUTES,
    rows.length,
    (index) => {
      const row = rows[index]
      if (!row) return null
      const rect = row.getBoundingClientRect()
      return { top: rect.top - originTop, height: rect.height }
    },
  )
  if (nowY == null) return null
  return { scroller, nowY }
}

/**
 * Task event label: time floats left so the title starts beside it on the
 * first line, wraps to subsequent full-width lines, then ellipsizes once it
 * runs out of the event box's height. Below zoom 1.7, `event-xxs` (≤5min)
 * CSS lets the label overflow above the tiny box instead of clamping.
 */
function TaskEventLabel({
  timeText,
  title,
  clamp,
  textStyle,
}: {
  timeText: string
  title: string
  clamp: boolean
  textStyle: { color: '#000000' | '#ffffff'; textShadow: string }
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!clamp) return
    const frame = frameRef.current
    const titleEl = titleRef.current
    if (!frame || !titleEl) return

    function applyClamp() {
      if (!frame || !titleEl) return
      const availableHeight = frame.clientHeight
      if (availableHeight <= 0) return
      const style = window.getComputedStyle(titleEl)
      const fontSize = parseFloat(style.fontSize) || 11
      const lineHeight =
        style.lineHeight === 'normal'
          ? fontSize * 1.2
          : parseFloat(style.lineHeight) || fontSize * 1.2
      const lines = Math.max(1, Math.floor(availableHeight / lineHeight))
      titleEl.style.setProperty('--title-lines', String(lines))
    }

    applyClamp()
    const observer = new ResizeObserver(applyClamp)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [clamp])

  return (
    <div className="task-event-frame" ref={frameRef}>
      {timeText ? (
        <div className="task-event-time" style={textStyle}>
          {timeText}
        </div>
      ) : null}
      <div className="task-event-title" ref={titleRef} style={textStyle}>
        <TaskTitle title={title} />
      </div>
    </div>
  )
}

export function CalendarView({
  googleEvents,
  calendars,
  visibleCalendarIds,
  onToggleCalendar,
  groups,
  viewDate,
  onDatesSet,
  onAnchorCommit,
  onStackShiftPreview,
  onTaskClick,
  busy,
  calendarsLoading = false,
  fitOnMount = false,
  fitTimeRange = null,
  clockFormat,
  scrollToNowRevision,
  focusDay = null,
  executionAlarmStates,
}: CalendarViewProps) {
  const calendarRef = useRef<CalendarRef>(null)
  const clockFmt = resolveClockFormat(clockFormat)
  const clockFmtRef = useRef(clockFmt)
  clockFmtRef.current = clockFmt
  const fcTimeFormat = useMemo(() => fullCalendarTimeFormat(clockFmt), [clockFmt])
  const shellRef = useRef<HTMLDivElement>(null)
  const calendarBodyRef = useRef<HTMLDivElement>(null)
  const slotScrollSnapshotRef = useRef<{
    minMinutes: number
    maxMinutes: number
    scrollTop: number
    slotHeight: number
  } | null>(null)
  /** Latched once first layout centers the now-indicator. */
  const centeredNowRef = useRef(false)
  const lastNowScrollRevisionRef = useRef<number | null>(null)
  /** Pixel height — `height="100%"` breaks after the OAuth gate; numeric height sticks across re-renders. */
  const [calendarHeight, setCalendarHeight] = useState(0)
  const [viewType, setViewType] = useState<CalendarViewType>('timeGridDay')
  const dragOriginStartRef = useRef<number | null>(null)
  /** First FC span.start during a drag — cancels useEventCenter jump. */
  const dragSpanOriginRef = useRef<number | null>(null)
  /** originStart − spanOrigin — nudges FC's grid mirror onto the sibling timeline. */
  const mirrorNudgeMsRef = useRef(0)
  const dragOriginAnchorRef = useRef<StackAnchor | null>(null)
  const dragGroupIdRef = useRef<string | null>(null)
  const dragTaskIdRef = useRef<string | null>(null)
  const dragEventIdRef = useRef<string | null>(null)
  const pendingDeltaRef = useRef<number | null>(null)
  const dragFinalizedRef = useRef(false)
  /** Pinch started mid-drag — discard any pending stack move on drop. */
  const discardDragRef = useRef(false)
  const onAnchorCommitRef = useRef(onAnchorCommit)
  const onStackShiftPreviewRef = useRef(onStackShiftPreview)
  onAnchorCommitRef.current = onAnchorCommit
  onStackShiftPreviewRef.current = onStackShiftPreview

  /**
   * Measure the flex parent and feed FullCalendar an integer height.
   * Percentage height is unreliable after the sign-in gate mounts the grid,
   * and React re-renders would reset `height="100%"` after updateSize().
   */
  function syncCalendarHeight() {
    const el = calendarBodyRef.current
    if (!el) return
    const next = Math.floor(el.getBoundingClientRect().height)
    if (next < 2) return
    setCalendarHeight((prev) => (prev === next ? prev : next))
  }

  function scheduleCalendarHeightSync() {
    syncCalendarHeight()
    requestAnimationFrame(() => {
      syncCalendarHeight()
      requestAnimationFrame(syncCalendarHeight)
    })
    window.setTimeout(syncCalendarHeight, 50)
    window.setTimeout(syncCalendarHeight, 150)
    window.setTimeout(syncCalendarHeight, 400)
  }

  const viewDay = useMemo(() => startOfLocalDay(viewDate), [viewDate])
  const dayOccurrenceLayout = useMemo(
    () =>
      viewType === 'timeGridDay'
        ? resolveCalendarDayOccurrences(
            groups,
            viewDay,
            DAY_VIEW_OVERFLOW_DAYS,
          )
        : null,
    [groups, viewDay, viewType],
  )
  const taskEventSources = useMemo((): TaskEventSource[] => {
    if (dayOccurrenceLayout) {
      return dayOccurrenceLayout.occurrences.map((occurrence) => ({
        key: occurrence.key,
        group: occurrence.occurrenceGroup,
      }))
    }
    return groups
      .filter((group) => isGroupEnabled(group))
      .map((group) => ({ key: `${group.id}:primary`, group }))
  }, [dayOccurrenceLayout, groups])

  const dayRenderedGroups = useMemo(() => {
    if (!dayOccurrenceLayout) return groups
    const renderedIds = new Set(
      dayOccurrenceLayout.occurrences.map((occurrence) => occurrence.group.id),
    )
    return groups.filter((group) => renderedIds.has(group.id))
  }, [dayOccurrenceLayout, groups])

  const resolvedTaskEvents = useMemo(
    () => buildResolvedTaskEvents(taskEventSources),
    [taskEventSources],
  )
  /**
   * Resolved fire times for visible enabled groups. Same resolveStack
   * geometry as blocks (inside resolveBlockAlarms), so marks follow
   * duration edits, delays, and anchor moves. Rendered as gutter lines in
   * the axis column by the row pass below; groupId lets stack drags
   * translate them with the blocks.
   */
  const axisAlarms = useMemo(() => {
    const axis: {
      key: string
      fireAt: number
      fired: boolean
      groupId: string
    }[] = []
    const nowMs = Date.now()
    const disabledKeysByGroup = new Map(
      (executionAlarmStates ?? []).map((state) => [
        state.groupId,
        new Set(state.disabledAlarmKeys),
      ]),
    )

    for (const source of taskEventSources) {
      const group = source.group
      if (!isGroupEnabled(group)) continue
      const disabledKeys = disabledKeysByGroup.get(group.id)
      for (const alarm of resolveBlockAlarms(group)) {
        const inExecution = disabledKeys != null
        // Run-disabled alarms are hidden outright in execution.
        if (disabledKeys?.has(alarm.key)) continue
        axis.push({
          key: alarm.key,
          fireAt: alarm.fireAt,
          fired: inExecution && alarm.fireAt <= nowMs,
          groupId: group.id,
        })
      }
    }
    return axis
  }, [taskEventSources, executionAlarmStates])

  const resolvedTaskEventsRef = useRef(resolvedTaskEvents)
  resolvedTaskEventsRef.current = resolvedTaskEvents

  const [narrow, setNarrow] = useState(false)
  const [title, setTitle] = useState('')
  // Bumped on every datesSet so the slat-row pass (axis markers, adjacent
  // day classes) re-runs on day navigation — the rest of its deps don't
  // change when the view moves between days.
  const [datesSetTick, setDatesSetTick] = useState(0)
  const viewRangeRef = useRef<{ start: Date; end: Date } | null>(null)
  const [viewRange, setViewRange] = useState<{ start: Date; end: Date } | null>(
    null,
  )
  const [showAllDay, setShowAllDay] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [calendarsOpen, setCalendarsOpen] = useState(false)
  const dismissMenus = useCallback(() => {
    setMenuOpen(false)
    setCalendarsOpen(false)
  }, [])
  const [isOnToday, setIsOnToday] = useState(true)
  const [farFromTodayOrTomorrow, setFarFromTodayOrTomorrow] = useState(false)
  const { handleEventDragStart, handleEventDragStop, cancelStackDrag, syncStackDragTransforms } =
    useTaskStackDrag({
      shellRef,
      getVisual: () => ({
        deltaMs: pendingDeltaRef.current,
        mirrorNudgeMs: mirrorNudgeMsRef.current,
      }),
      onDragFrame: () => syncTaskEventTimes(),
    })
  // Unstable function identity — the marker pass calls it post-injection
  // without wanting it as a layout-effect dep.
  const syncStackDragTransformsRef = useRef(syncStackDragTransforms)
  syncStackDragTransformsRef.current = syncStackDragTransforms

  const visiblePlanGroups = useMemo(() => {
    if (!viewRange) return groups
    return groups.filter((group) =>
      resolveStack(group.tasks, group.anchor).some(
        (task) =>
          !isTaskDisabled(task) &&
          task.start < viewRange.end &&
          task.end > viewRange.start,
      ),
    )
  }, [groups, viewRange])

  const slotRange = useMemo(() => {
    const occupiedRange =
      viewType === 'timeGridDay'
        ? (dayOccurrenceLayout?.range ?? null)
        : enabledPlansTimeRange(visiblePlanGroups)
    const bounds = calendarSlotBounds(
      occupiedRange,
      DAY_VIEW_OVERFLOW_DAYS,
    )
    return {
      ...bounds,
      min: formatSlotMinutes(bounds.minMinutes),
      max: formatSlotMinutes(bounds.maxMinutes),
    }
  }, [dayOccurrenceLayout, visiblePlanGroups, viewType])

  const { zoom, pinchingRef, setZoomUnanchored } = useCalendarZoom({
    bodyRef: calendarBodyRef,
    onAnchoredZoom: ({ targetScrollTop, zoom: zoomAtCommit }) => {
      const slotHeight = Math.round(SLOT_BASE_PX * zoomAtCommit)
      if (slotHeight <= 0) return
      const borderlessScrollTop =
        targetScrollTop > 0 ? targetScrollTop - 1 : targetScrollTop
      const topMinutes =
        slotRange.minMinutes +
        (borderlessScrollTop / slotHeight) * CALENDAR_SLOT_MINUTES
      calendarRef.current
        ?.getApi()
        .scrollToTime(topMinutes * 60_000)
    },
    onPinchStart: () => {
      // Two fingers: zoom only — never create or commit a stack move.
      discardDragRef.current = true
      pendingDeltaRef.current = 0
      mirrorNudgeMsRef.current = 0
      cancelStackDrag()
      syncTaskEventTimes()
      onStackShiftPreviewRef.current?.(null, null)
    },
  })

  useFitEnabledPlans({
    groups: viewType === 'timeGridDay' ? dayRenderedGroups : visiblePlanGroups,
    bodyRef: calendarBodyRef,
    zoom,
    setZoomUnanchored,
    pinchingRef,
    calendarHeight,
    fitOnMount,
    includeNow: isOnToday,
    rangeBaseDay: viewType === 'timeGridDay' ? viewDate : undefined,
    occupiedTimeRange:
      viewType === 'timeGridDay'
        ? mergeMinuteRanges(dayOccurrenceLayout?.range ?? null, fitTimeRange)
        : undefined,
    maxOverflowDays: DAY_VIEW_OVERFLOW_DAYS,
  })

  /**
   * Keep task block time labels aligned with the resolved stack. During a
   * drag, calendar siblings move via DOM transform (not shifted `groups`), so
   * apply the pending delta to labels for the dragged group.
   */
  function syncTaskEventTimes() {
    const shell = shellRef.current
    const resolvedByTaskId = resolvedTaskEventsRef.current
    if (!shell || resolvedByTaskId.length === 0) return

    const timesByEventId = resolvedTaskEventMap(resolvedByTaskId)
    const deltaMs = pendingDeltaRef.current
    const previewGroupId = dragGroupIdRef.current

    shell.querySelectorAll<HTMLElement>(`.${TASK_STACK_CLASS}`).forEach((el) => {
      const elGroupId = el.dataset.groupId
      const eventId =
        el.dataset.eventId ??
        (el.classList.contains('task-event-mirror')
          ? dragEventIdRef.current
          : null)
      if (!eventId) return
      const resolved = timesByEventId.get(eventId)
      if (!resolved) return

      const startMs = resolved.start.getTime()
      el.dataset.startMs = String(startMs)

      const timeEl = el.querySelector('.task-event-time')
      if (!timeEl) return

      const applyDelta =
        previewGroupId != null &&
        deltaMs != null &&
        deltaMs !== 0 &&
        elGroupId === previewGroupId
      const next = applyDelta ? startMs + deltaMs : startMs
      timeEl.textContent = formatTaskEventTime(
        new Date(next),
        clockFmtRef.current,
      )
    })
  }

  function publishPreview(deltaMs: number | null) {
    if (pendingDeltaRef.current === deltaMs) return
    pendingDeltaRef.current = deltaMs
    syncStackDragTransforms()
    syncTaskEventTimes()
    onStackShiftPreviewRef.current?.(dragGroupIdRef.current, deltaMs)
  }

  /** Apply the pending drag delta once — same as setting start/end. */
  function finalizeStackDrag(deltaMs: number | null) {
    if (dragFinalizedRef.current) return
    dragFinalizedRef.current = true

    const origin = dragOriginAnchorRef.current
    const groupId = dragGroupIdRef.current
    const discard = discardDragRef.current
    cancelStackDrag()
    pendingDeltaRef.current = null
    dragOriginAnchorRef.current = null
    dragOriginStartRef.current = null
    dragSpanOriginRef.current = null
    mirrorNudgeMsRef.current = 0
    dragGroupIdRef.current = null
    dragTaskIdRef.current = null
    dragEventIdRef.current = null
    discardDragRef.current = false
    setCalendarDragging(false)

    if (!discard && origin && groupId && deltaMs != null && deltaMs !== 0) {
      // Leave preview times in place until FC remounts with the commit.
      onAnchorCommitRef.current(groupId, shiftAnchor(origin, deltaMs))
    } else {
      syncTaskEventTimes()
      onStackShiftPreviewRef.current?.(null, null)
    }
  }

  function handleDragStart(arg: Parameters<typeof handleEventDragStart>[0]) {
    if (pinchingRef.current) return
    setCalendarDragging(true)
    const groupId = arg.event.extendedProps.groupId as string | undefined
    const taskId = arg.event.extendedProps.taskId as string | undefined
    const eventId = arg.event.extendedProps.eventId as string | undefined
    const group = groups.find((g) => g.id === groupId)
    dragFinalizedRef.current = false
    discardDragRef.current = false
    dragOriginStartRef.current = arg.event.start?.getTime() ?? null
    dragSpanOriginRef.current = null
    mirrorNudgeMsRef.current = 0
    dragOriginAnchorRef.current = group?.anchor ?? null
    dragGroupIdRef.current = groupId ?? null
    dragTaskIdRef.current = taskId ?? null
    dragEventIdRef.current = eventId ?? null
    pendingDeltaRef.current = null
    handleEventDragStart(arg)
  }

  function handleDragStop(arg: Parameters<typeof handleEventDragStop>[0]) {
    // dragStop runs before drop. Capture delta now; finalize after drop has
    // had a chance to run (or on its own if FC skips eventDrop).
    handleEventDragStop(arg)
    const deltaAtStop = pendingDeltaRef.current
    queueMicrotask(() => {
      finalizeStackDrag(deltaAtStop)
    })
  }

  function handleDrop(arg: {
    event: { start: Date | null }
    oldEvent: { start: Date | null }
    revert: () => void
  }) {
    // Prefer the grab-corrected preview delta over FC's event/oldEvent delta.
    const deltaMs = pendingDeltaRef.current ?? 0
    // Undo FC's single-event mutation; we commit the whole stack via anchor.
    arg.revert()
    finalizeStackDrag(deltaMs)
  }

  function handleEventResize(arg: { revert: () => void }) {
    // Durations are owned by the plan; never accept calendar resize.
    arg.revert()
  }

  const handleEventAllow: AllowFunc = (span, movingEvent) => {
    if (pinchingRef.current || discardDragRef.current) return false
    if (movingEvent?.extendedProps.source !== 'task') return true
    const originMs = dragOriginStartRef.current
    if (originMs == null || !span.start) return true

    // Day view's overflow slots are a continuation of the same vertical
    // timeline, so crossing midnight is a valid stack shift. In multi-day
    // views, retain the column-change guard and keep movement vertical.
    if (viewType !== 'timeGridDay') {
      const origin = new Date(originMs)
      if (
        span.start.getFullYear() !== origin.getFullYear() ||
        span.start.getMonth() !== origin.getMonth() ||
        span.start.getDate() !== origin.getDate()
      ) {
        return false
      }
    }

    // Refuse duration changes (resize hits have a different end delta).
    if (span.end && movingEvent.end) {
      const originEnd = movingEvent.end.getTime()
      const originStart = movingEvent.start?.getTime()
      if (originStart != null) {
        const originDur = originEnd - originStart
        const nextDur = span.end.getTime() - span.start.getTime()
        if (Math.abs(nextDur - originDur) > 500) return false
      }
    }

    // Anchor preview/commit to the first allowed span so only pointer movement
    // counts. Nudge the FC mirror back by any first-frame snap/center jump so
    // it stays aligned with siblings. Deltas are snapped via snapDuration.
    if (dragSpanOriginRef.current == null) {
      dragSpanOriginRef.current = span.start.getTime()
      mirrorNudgeMsRef.current = originMs - span.start.getTime()
    }
    publishPreview(span.start.getTime() - dragSpanOriginRef.current)
    return true
  }

  useEffect(() => {
    const range = viewRangeRef.current
    if (!range) return
    setTitle(formatCalendarRange(range.start, range.end, viewType))
  }, [viewType])

  useEffect(() => {
    const el = shellRef.current
    if (!el) return

    const update = (width: number) => {
      setNarrow(width < NARROW_BREAKPOINT)
    }

    update(el.clientWidth)
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (typeof width === 'number') update(width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    scheduleCalendarHeightSync()

    const el = calendarBodyRef.current
    if (!el) return

    const observer = new ResizeObserver(() => {
      syncCalendarHeight()
    })
    observer.observe(el)
    if (shellRef.current) observer.observe(shellRef.current)

    function onShow() {
      if (document.visibilityState === 'hidden') return
      scheduleCalendarHeightSync()
    }
    window.addEventListener('focus', onShow)
    window.addEventListener('resize', syncCalendarHeight)
    document.addEventListener('visibilitychange', onShow)

    return () => {
      observer.disconnect()
      window.removeEventListener('focus', onShow)
      window.removeEventListener('resize', syncCalendarHeight)
      document.removeEventListener('visibilitychange', onShow)
      setCalendarDragging(false)
    }
  }, [])

  useEffect(() => {
    if (!narrow) return
    if (viewType !== 'timeGridWeek') return
    const api = calendarRef.current?.getApi()
    api?.changeView('timeGridThreeDay')
    setViewType('timeGridThreeDay')
  }, [narrow, viewType])

  // FullCalendar can keep stale start/end on existing task ids after reorder or
  // anchor edits. Reconcile FC's internal dates and DOM labels from resolveStack.
  useEffect(() => {
    if (dragGroupIdRef.current != null) return

    const api = calendarRef.current?.getApi()
    if (api) {
      for (const task of resolvedTaskEvents) {
        const event = api.getEventById(`task:${task.eventId}`)
        if (!event?.start || !event.end) continue
        if (
          event.start.getTime() !== task.start.getTime() ||
          event.end.getTime() !== task.end.getTime()
        ) {
          event.setDates(task.start, task.end)
        }
      }
    }

    const frame = requestAnimationFrame(() => {
      syncTaskEventTimes()
    })
    return () => cancelAnimationFrame(frame)
  }, [resolvedTaskEvents])

  const logicalViewDay = useCallback((): Date => viewDay, [viewDay])

  // `--now-top-px` owns the now-indicator's `top` (index.css overrides FC's
  // inline style): it pins the line to `now` in measured slot coordinates so
  // it stays exact at every zoom even if FC's slat coords lag a commit.
  useLayoutEffect(() => {
    let raf = 0
    function syncNowTop() {
      const body = calendarBodyRef.current
      if (!body) return
      const measured = measuredNowPosition({
        body,
        zoom,
        viewDay: logicalViewDay(),
        slotMinMinutes: slotRange.minMinutes,
        slotMaxMinutes: slotRange.maxMinutes,
      })
      if (!measured) {
        raf = requestAnimationFrame(syncNowTop)
        return
      }
      body.style.setProperty('--now-top-px', `${measured.nowY}px`)
    }
    syncNowTop()
    const id = window.setInterval(syncNowTop, 30_000)
    return () => {
      window.clearInterval(id)
      cancelAnimationFrame(raf)
    }
  }, [
    zoom,
    calendarHeight,
    slotRange.minMinutes,
    slotRange.maxMinutes,
    datesSetTick,
    logicalViewDay,
  ])

  /**
   * Center now once the slat rows have their real heights. FullCalendar v7
   * first mounts placeholder-height rows and applies the fixed 6am scrollTime
   * afterward, so consuming the initial-open scroll before the rows settle
   * loses the race and leaves the calendar parked at 6am. The same measured
   * path serves foreground returns; it only writes scrollTop and never zoom.
   */
  useLayoutEffect(() => {
    const revisionDue =
      scrollToNowRevision != null &&
      scrollToNowRevision !== lastNowScrollRevisionRef.current
    const initialDue = !centeredNowRef.current
    if (!initialDue && !revisionDue) return
    if (calendarHeight < 2) return

    let retryFrame = 0
    let confirmFrame = 0
    let attempts = 0

    function measuredNowScroll(): {
      scroller: HTMLElement
      target: number
    } | null {
      const body = calendarBodyRef.current
      if (!body) return null
      const measured = measuredNowPosition({
        body,
        zoom,
        viewDay,
        slotMinMinutes: slotRange.minMinutes,
        slotMaxMinutes: slotRange.maxMinutes,
      })
      if (!measured || measured.scroller.clientHeight < 2) return null
      const { scroller, nowY } = measured
      const maxScroll = Math.max(
        0,
        scroller.scrollHeight - scroller.clientHeight,
      )
      return {
        scroller,
        target: Math.max(
          0,
          Math.min(maxScroll, nowY - scroller.clientHeight / 2),
        ),
      }
    }

    function applyNowScroll(): boolean {
      const measured = measuredNowScroll()
      if (!measured) return false
      measured.scroller.scrollTop = measured.target
      // One post-commit correction covers any late FullCalendar scroll-time
      // restoration without touching zoom or starting a fit animation.
      confirmFrame = requestAnimationFrame(() => {
        const next = measuredNowScroll()
        if (next) next.scroller.scrollTop = next.target
      })
      return true
    }

    function consume() {
      centeredNowRef.current = true
      if (scrollToNowRevision != null) {
        lastNowScrollRevisionRef.current = scrollToNowRevision
      }
    }

    function attempt() {
      const range = viewRangeRef.current
      const now = new Date()
      if (range && !(now >= range.start && now < range.end)) {
        // The now-indicator isn't rendered on a range that excludes today.
        consume()
        return
      }
      if (applyNowScroll()) {
        consume()
        return
      }
      attempts += 1
      if (attempts < 40) retryFrame = requestAnimationFrame(attempt)
    }

    attempt()
    return () => {
      cancelAnimationFrame(retryFrame)
      cancelAnimationFrame(confirmFrame)
    }
  }, [
    calendarHeight,
    scrollToNowRevision,
    slotRange.minMinutes,
    slotRange.maxMinutes,
    viewDay,
    zoom,
  ])

  useLayoutEffect(() => {
    const body = calendarBodyRef.current
    if (!body) return
    const scroller = findTimegridScroller(body)
    const slot = scroller?.querySelector<HTMLElement>('.tb-slat-lane')
    if (!scroller || !slot) return
    const slotHeight = slot.getBoundingClientRect().height
    if (slotHeight <= 0) return

    const previous = slotScrollSnapshotRef.current
    const rangeChanged =
      previous &&
      (previous.minMinutes !== slotRange.minMinutes ||
        previous.maxMinutes !== slotRange.maxMinutes)
    if (rangeChanged) {
      scroller.scrollTop = scrollTopForSlotMinChange(
        previous.scrollTop,
        previous.minMinutes,
        slotRange.minMinutes,
        CALENDAR_SLOT_MINUTES,
        previous.slotHeight,
        slotHeight,
      )
    }

    const capture = () => {
      slotScrollSnapshotRef.current = {
        minMinutes: slotRange.minMinutes,
        maxMinutes: slotRange.maxMinutes,
        scrollTop: scroller.scrollTop,
        slotHeight,
      }
    }
    capture()
    scroller.addEventListener('scroll', capture, { passive: true })
    return () => scroller.removeEventListener('scroll', capture)
  }, [calendarHeight, slotRange.maxMinutes, slotRange.minMinutes, zoom])

  // One pass over the slat header cells: adjacent-day cell classes plus
  // axis alarm markers. Each header anchors markers for alarms whose
  // fire time lands in that 15-minute slot (top = fraction of the row).
  // Minutes are relative to logicalViewDay, same as the class pass, so
  // marks only mean anything while the view shows the plan's day —
  // browsing other days must not inherit plan-day positions.
  useLayoutEffect(() => {
    const body = calendarBodyRef.current
    if (!body) return
    const labels = body.querySelectorAll<HTMLElement>('.tb-slot-header')
    const dayStartMs = startOfLocalDay(logicalViewDay()).getTime()
    const viewStart = viewRangeRef.current?.start
    const onPlanDay =
      viewType === 'timeGridDay' &&
      viewStart != null &&
      startOfLocalDay(viewStart).getTime() === dayStartMs
    labels.forEach((label, index) => {
      const minutes =
        slotRange.minMinutes + index * CALENDAR_SLOT_MINUTES
      const previousDay = minutes < 0
      const nextDay = minutes >= 24 * 60
      label.classList.toggle(
        'calendar-adjacent-slot-label-cell',
        previousDay || nextDay,
      )
      label.classList.toggle(
        'calendar-previous-day-slot-label-cell',
        previousDay,
      )
      label.classList.toggle(
        'calendar-next-day-slot-label-cell',
        nextDay,
      )
      label
        .querySelectorAll(':scope > .axis-alarm-marker')
        .forEach((el) => el.remove())
      if (!onPlanDay) return
      for (const alarm of axisAlarms) {
        const offset =
          wallClockMinutesFromDay(alarm.fireAt, logicalViewDay()) - minutes
        if (offset < 0 || offset >= CALENDAR_SLOT_MINUTES) continue
        const marker = document.createElement('div')
        marker.className = `axis-alarm-marker ${TASK_ALARM_LINE_CLASS}${alarm.fired ? ' is-faded' : ''}`
        marker.dataset.groupId = alarm.groupId
        marker.style.top = `calc(${(offset / CALENDAR_SLOT_MINUTES) * 100}% - 1px)`
        marker.setAttribute('aria-hidden', 'true')
        marker.innerHTML = AXIS_BELL_SVG
        label.appendChild(marker)
      }
    })
    // Markers recreated mid-drag need the in-flight translate reapplied —
    // they carry TASK_ALARM_LINE_CLASS + data-group-id for exactly this.
    syncStackDragTransformsRef.current()
  }, [groups, axisAlarms, calendarHeight, slotRange.maxMinutes, slotRange.minMinutes, zoom, viewType, logicalViewDay, datesSetTick])

  function handleSlotHeaderClass(arg: SlotHeaderInfo): string {
    const direction = slotHeaderDayDirection(arg)
    const base = arg.isMinor ? 'tb-slot-header tb-slot-minor' : 'tb-slot-header'
    if (direction < 0) {
      return `${base} calendar-adjacent-slot-label-cell calendar-previous-day-slot-label-cell`
    }
    if (direction > 0) {
      return `${base} calendar-adjacent-slot-label-cell calendar-next-day-slot-label-cell`
    }
    return base
  }

  function handleSlotHeaderDidMount(arg: MountInfo<SlotHeaderInfo>) {
    const direction = slotHeaderDayDirection(arg)
    if (direction !== 0) {
      arg.el.classList.add('calendar-adjacent-slot-label-cell')
      arg.el.classList.add(
        direction < 0
          ? 'calendar-previous-day-slot-label-cell'
          : 'calendar-next-day-slot-label-cell',
      )
    }
  }

  function handleSlotHeaderContent(arg: SlotHeaderInfo) {
    const direction = slotHeaderDayDirection(arg)
    // Render through the app's clock formatter so the gutter matches every
    // other time the app displays (e.g. "9:00 AM" in 12h, not FC's "9 AM").
    const label = formatClockTime(arg.date, clockFmt)
    if (direction === 0) return label

    const minutes = slotHeaderMinutes(arg)
    const dayLabels = slotDayLabels(viewDay, minutes)
    const showDayLabel =
      viewType === 'timeGridDay' &&
      shouldRenderAdjacentDayLabel(
        minutes,
        slotRange.minMinutes,
        slotRange.maxMinutes,
      )
    const directionLabel = direction < 0 ? 'Previous day' : 'Next day'

    return (
      <span
        className="calendar-adjacent-slot-label"
        title={`${directionLabel}, ${dayLabels.full}`}
      >
        {label}
        {showDayLabel && (
          <span
            className={`calendar-adjacent-day-label-window calendar-adjacent-day-label-length-${dayLabels.full.length}`}
            aria-hidden="true"
          >
            <span
              className="calendar-adjacent-day-label"
              data-full={dayLabels.full}
              data-short={dayLabels.short}
            />
          </span>
        )}
      </span>
    )
  }

  const events = useMemo((): EventInput[] => {
    const google: EventInput[] = googleEvents
      .filter((e) => showAllDay || !e.allDay)
      .map((e) => ({
        id: e.id,
        title: e.title,
        start: e.start,
        end: e.end,
        allDay: e.allDay,
        color: e.backgroundColor,
        editable: false,
        order: 1,
        className: e.allDay
          ? ''
          : `cal-tg-event ${durationClass(e.start, e.end).join(' ')}`.trim(),
        extendedProps: { ...e.extendedProps, borderColor: e.borderColor },
      }))

    const local: EventInput[] = resolvedTaskEvents.map((task) => {
      const base = calendarEventColors(task.color)
      const colors = task.empty ? desaturateEventColors(base, 0.5) : base
      return {
        id: `task:${task.eventId}`,
        title: task.title,
        start: task.start.toISOString(),
        end: task.end.toISOString(),
        color: colors.backgroundColor,
        // Move only — `editable: true` would re-enable duration resize.
        // Per-event startEditable overrides calendar eventStartEditable.
        startEditable: true,
        durationEditable: false,
        order: 0,
        className: [
          'cal-tg-event',
          TASK_STACK_CLASS,
          ...durationClass(task.start, task.end),
          ...(task.empty ? ['task-event-empty'] : []),
        ].join(' '),
        extendedProps: {
          source: 'task',
          eventId: task.eventId,
          taskId: task.taskId,
          groupId: task.groupId,
          borderColor: colors.borderColor,
        },
      }
    })

    return [...google, ...local]
  }, [googleEvents, resolvedTaskEvents, showAllDay])

  function handleDatesSet(arg: DatesSetInfo) {
    const type = arg.view.type
    const rangeStart = arg.view.currentStart
    const rangeEnd = arg.view.currentEnd
    viewRangeRef.current = { start: rangeStart, end: rangeEnd }
    setViewRange({ start: rangeStart, end: rangeEnd })
    setDatesSetTick((t) => t + 1)
    if (
      type === 'timeGridDay' ||
      type === 'timeGridThreeDay' ||
      type === 'timeGridWeek'
    ) {
      setViewType(type)
      setTitle(formatCalendarRange(rangeStart, rangeEnd, type))
    } else {
      setTitle(arg.view.title)
    }
    const now = new Date()
    setIsOnToday(now >= rangeStart && now < rangeEnd)
    setFarFromTodayOrTomorrow(
      !isTodayOrTomorrow(
        pickViewDate(rangeStart, rangeEnd, now, focusDay?.day),
      ),
    )
    onDatesSet(rangeStart, rangeEnd, arg.start, arg.end)
    scheduleCalendarHeightSync()
  }

  // Follow requests to move the grid to a specific day (anchor-kind toggle).
  useEffect(() => {
    if (!focusDay) return
    calendarRef.current?.getApi().gotoDate(focusDay.day)
  }, [focusDay])

  function changeView(next: CalendarViewType) {
    calendarRef.current?.getApi().changeView(next)
    setViewType(next)
    setMenuOpen(false)
  }

  function handleEventClick(arg: EventClickInfo) {
    const taskId = arg.event.extendedProps.taskId as string | undefined
    if (taskId) onTaskClick(taskId)
  }

  function handleEventContent(arg: EventDisplayInfo) {
    if (arg.event.extendedProps.source !== 'task') return true

    const eventId = arg.event.extendedProps.eventId as string | undefined
    const resolved = eventId
      ? resolvedTaskEventsRef.current.find((task) => task.eventId === eventId)
      : undefined
    const start = resolved?.start ?? arg.event.start
    const timeText = start ? formatTaskEventTime(start, clockFmt) : ''
    const groupBg = calendarEventColors(resolved?.color).backgroundColor
    const textStyle = taskEventTextStyle(groupBg)

    return (
      <TaskEventLabel
        timeText={timeText}
        title={arg.event.title}
        clamp
        textStyle={textStyle}
      />
    )
  }

  return (
    <div
      className="calendar-shell"
      ref={shellRef}
      style={{
        ['--task-event-time-ch' as string]: String(TASK_EVENT_TIME_CHARS),
      }}
    >
      <CalendarToolbar
        title={title}
        isOnToday={isOnToday}
        farFromTodayOrTomorrow={farFromTodayOrTomorrow}
        viewType={viewType}
        narrow={narrow}
        showAllDay={showAllDay}
        menuOpen={menuOpen}
        calendarsOpen={calendarsOpen}
        calendars={calendars}
        visibleCalendarIds={visibleCalendarIds}
        busy={busy}
        calendarsLoading={calendarsLoading}
        onPrev={() => calendarRef.current?.getApi().prev()}
        onNext={() => calendarRef.current?.getApi().next()}
        onToday={() => calendarRef.current?.getApi().today()}
        onToggleMenu={() => {
          setCalendarsOpen(false)
          setMenuOpen((open) => !open)
        }}
        onToggleCalendars={() => {
          setMenuOpen(false)
          setCalendarsOpen((open) => !open)
        }}
        onToggleAllDay={() => {
          setShowAllDay((v) => !v)
          setMenuOpen(false)
        }}
        onChangeView={changeView}
        onToggleCalendar={onToggleCalendar}
        onDismissMenus={dismissMenus}
      />

      <div
        className={[
          'calendar-body',
          zoom < 1.7 ? 'is-xxs-overflow' : '',
          zoom < 0.9 ? 'is-10m-overflow' : '',
          zoom < 0.5 ? 'is-15m-overflow' : '',
          zoom < 0.4 ? 'is-20m-overflow' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        ref={calendarBodyRef}
        style={{ ['--cal-zoom' as string]: String(zoom) }}
      >
        <FullCalendar
          ref={calendarRef}
          plugins={[classicThemePlugin, timeGridPlugin, interactionPlugin]}
          className="tb-cal"
          initialView="timeGridDay"
          initialDate={viewDate}
          headerToolbar={false}
          views={{
            timeGridThreeDay: {
              type: 'timeGrid',
              duration: { days: 3 },
            },
          }}
          dayHeaders={false}
          height={calendarHeight > 0 ? calendarHeight : '100%'}
          nowIndicator
          nowIndicatorLineClass="tb-now-line"
          nowIndicatorHeaderClass="tb-now-arrow"
          nowIndicatorDotClass="tb-now-dot"
          editable
          selectable={false}
          eventStartEditable
          eventDurationEditable={false}
          eventLongPressDelay={TASK_EVENT_LONG_PRESS_MS}
          events={events}
          eventsSet={(events) => {
            const shell = shellRef.current
            if (!shell) return
            const eventsById = new Map(events.map((event) => [event.id, event]))
            for (const el of shell.querySelectorAll<HTMLElement>('.cal-tg-event')) {
              const event = eventsById.get(el.dataset.fcEventId ?? '')
              if (!event) continue

              const borderColor = event.extendedProps.borderColor
              if (typeof borderColor === 'string') {
                el.style.setProperty('--tb-event-border', borderColor)
              } else {
                el.style.removeProperty('--tb-event-border')
              }

              const eventId = event.extendedProps.eventId
              const accent =
                typeof eventId === 'string'
                  ? resolvedTaskEventsRef.current.find(
                      (task) => task.eventId === eventId,
                    )?.planAccent
                  : undefined
              if (accent) {
                el.style.setProperty('--task-event-plan-accent', accent)
              } else {
                el.style.removeProperty('--task-event-plan-accent')
              }

              const harness = el.parentElement
              if (!harness) continue
              const isTask = event.extendedProps.source === 'task'
              harness.classList.add('cal-event-harness')
              harness.classList.toggle('task-event-harness', isTask)
              for (const cls of COMPACT_EVENT_CLASSES) {
                harness.classList.toggle(
                  `harness-${cls}`,
                  el.classList.contains(cls),
                )
              }
            }
          }}
          datesSet={handleDatesSet}
          eventAllow={handleEventAllow}
          eventDragStart={handleDragStart}
          eventDragStop={handleDragStop}
          eventDrop={handleDrop}
          eventResize={handleEventResize}
          eventClick={handleEventClick}
          eventContent={handleEventContent}
          eventInnerClass={(info) =>
            info.event.extendedProps.source === 'task'
              ? 'cal-event-inner task-event-inner'
              : 'cal-event-inner'
          }
          eventDidMount={(info) => {
            const groupId = info.event.extendedProps.groupId
            const taskId = info.event.extendedProps.taskId
            const eventId = info.event.extendedProps.eventId
            info.el.dataset.fcEventId = info.event.id
            if (info.isMirror) {
              info.el.classList.add('task-event-mirror')
            }
            // Tag the positioning harness (v7 uses hashed internal classes;
            // our own classes keep the rules in index.css version-proof).
            const harness = info.el.parentElement
            if (harness) {
              harness.classList.add('cal-event-harness')
              if (info.event.extendedProps.source === 'task') {
                harness.classList.add('task-event-harness')
              }
              for (const cls of COMPACT_EVENT_CLASSES) {
                if (info.el.classList.contains(cls)) {
                  harness.classList.add(`harness-${cls}`)
                }
              }
            }
            const borderColor = info.event.extendedProps.borderColor
            if (typeof borderColor === 'string') {
              info.el.style.setProperty('--tb-event-border', borderColor)
            }
            if (typeof eventId === 'string') {
              info.el.dataset.eventId = eventId
              const accent = resolvedTaskEventsRef.current.find(
                (task) => task.eventId === eventId,
              )?.planAccent
              if (accent) {
                info.el.style.setProperty('--task-event-plan-accent', accent)
              }
            }
            if (typeof groupId === 'string') {
              info.el.dataset.groupId = groupId
            }
            if (typeof taskId === 'string') {
              info.el.dataset.taskId = taskId
              const resolved = resolvedTaskEventsRef.current.find(
                (task) => task.eventId === eventId,
              )
              if (resolved) {
                info.el.dataset.startMs = String(resolved.start.getTime())
              } else if (info.event.start) {
                info.el.dataset.startMs = String(info.event.start.getTime())
              }
            }
          }}
          slotMinTime={slotRange.min}
          slotMaxTime={slotRange.max}
          slotMinHeight={Math.round(SLOT_BASE_PX * zoom)}
          slotHeaderFormat={fcTimeFormat}
          eventTimeFormat={fcTimeFormat}
          slotHeaderClass={handleSlotHeaderClass}
          slotHeaderDidMount={handleSlotHeaderDidMount}
          slotHeaderContent={handleSlotHeaderContent}
          slotLaneClass="tb-slat-lane"
          scrollTime="06:00:00"
          slotDuration="00:15:00"
          slotHeaderInterval="01:00:00"
          snapDuration="00:05:00"
          eventMinHeight={0}
          eventShortHeight={0}
          eventOrder="order,start,-duration,title"
          eventOrderStrict
          slotEventOverlap
          allDaySlot={showAllDay}
          dayMaxEvents={showAllDay ? false : 0}
          moreLinkClick="popover"
        />
      </div>
    </div>
  )
}
