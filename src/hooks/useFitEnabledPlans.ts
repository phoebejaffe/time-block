import {
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from 'react'
import {
  CALENDAR_SLOT_MINUTES,
  FIT_DEBOUNCE_MS,
  FIT_PADDING_PX,
  FIT_SCROLL_MS,
  calendarSlotBounds,
  clockMinutes,
  enabledPlanIds,
  enabledPlansFingerprint,
  enabledPlansTimeRange,
  easeOut,
  fitAnimFrame,
  planFit,
} from '../lib/calendarFit'
import type { BlockGroup } from '../lib/tasks'
import { CAL_ZOOM_MIN, findTimegridScroller } from './useCalendarZoom'

const ZOOM_EPS = 1e-4

function interactionBlocked(): boolean {
  return (
    document.body.classList.contains('is-datetime-scrubbing') ||
    document.body.classList.contains('is-calendar-dragging')
  )
}

function slotHeightPx(scroller: HTMLElement): number {
  const slot = scroller.querySelector('.fc-timegrid-slot') as HTMLElement | null
  if (!slot) return 0
  const height = slot.getBoundingClientRect().height
  return height > 0 ? height : 0
}

type AnimRunning = {
  frame: number | null
  cancelled: boolean
}

function animateFit(options: {
  scroller: HTMLElement
  fromZoom: number
  toZoom: number
  fromScroll: number
  toScroll: number
  setZoom: (next: number) => void
  pendingScrollRef: { current: number | null }
  running: AnimRunning
  durationMs: number
}) {
  const {
    scroller,
    fromZoom,
    toZoom,
    fromScroll,
    toScroll,
    setZoom,
    pendingScrollRef,
    running,
    durationMs,
  } = options
  if (running.frame != null) {
    cancelAnimationFrame(running.frame)
    running.frame = null
  }

  const zooming = Math.abs(toZoom - fromZoom) > ZOOM_EPS
  const scrolling = Math.abs(toScroll - fromScroll) >= 1
  if (!zooming && !scrolling) return

  const started = performance.now()
  function frame(now: number) {
    if (running.cancelled) return
    const t = Math.min(1, (now - started) / durationMs)
    const { zoom, scrollTop } = fitAnimFrame(
      easeOut(t),
      fromZoom,
      toZoom,
      fromScroll,
      toScroll,
    )
    if (zooming) {
      pendingScrollRef.current = scrollTop
      setZoom(zoom)
    } else {
      scroller.scrollTop = scrollTop
    }
    if (t < 1) {
      running.frame = requestAnimationFrame(frame)
      return
    }
    running.frame = null
    scroller.scrollTop = scrollTop
  }
  running.frame = requestAnimationFrame(frame)
}

type UseFitEnabledPlansOptions = {
  groups: BlockGroup[]
  bodyRef: RefObject<HTMLElement | null>
  zoom: number
  setZoomUnanchored: (next: number) => void
  pinchingRef: RefObject<boolean>
  calendarHeight: number
  /** When true (execution), fit on first layout instead of keeping scrollTime. */
  fitOnMount?: boolean
  /** Now-bar bias only when today's column is on screen. */
  includeNow?: boolean
  rangeBaseDay?: Date
  /** Precomputed occupied range; undefined means derive it from `groups`. */
  occupiedTimeRange?: { startMinutes: number; endMinutes: number } | null
  /** How many adjacent days the slot timeline may expose. */
  maxOverflowDays?: number
}

/**
 * Scroll (and zoom out if needed) so enabled stacks are in view. Runs only
 * when an existing plan's enabled flag flips on — or on mount for
 * `fitOnMount`; newly added groups, disables, viewport resizes, and
 * today-flips never refit. Debounced; skipped while scrubbing, dragging,
 * or pinching; no-op when already visible.
 */
export function useFitEnabledPlans({
  groups,
  bodyRef,
  zoom,
  setZoomUnanchored,
  pinchingRef,
  calendarHeight,
  fitOnMount = false,
  includeNow = false,
  rangeBaseDay,
  occupiedTimeRange,
  maxOverflowDays,
}: UseFitEnabledPlansOptions) {
  const fingerprint = enabledPlansFingerprint(groups)
  const skippedInitialRef = useRef(false)
  const pendingScrollRef = useRef<number | null>(null)
  const animRef = useRef<AnimRunning>({ frame: null, cancelled: false })
  const groupsRef = useRef(groups)
  groupsRef.current = groups
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const setZoomRef = useRef(setZoomUnanchored)
  setZoomRef.current = setZoomUnanchored
  const includeNowRef = useRef(includeNow)
  includeNowRef.current = includeNow
  const rangeBaseDayRef = useRef(rangeBaseDay)
  rangeBaseDayRef.current = rangeBaseDay
  const occupiedTimeRangeRef = useRef(occupiedTimeRange)
  occupiedTimeRangeRef.current = occupiedTimeRange
  const pinchingRefStable = pinchingRef
  // Enabled ids already accounted for; null until the first measurable pass.
  const seenEnabledIdsRef = useRef<Set<string> | null>(null)
  // All group ids seen last pass — a plan that appears already enabled
  // (new group, unarchive, duplicate, remote sync) must not refit.
  const seenGroupIdsRef = useRef<Set<string> | null>(null)

  useEffect(() => {
    const running = animRef.current
    running.cancelled = false
    return () => {
      running.cancelled = true
      if (running.frame != null) {
        cancelAnimationFrame(running.frame)
        running.frame = null
      }
    }
  }, [])

  // After React commits `--cal-zoom`, pin scroll for this animation frame
  // (updateSize has already run in useCalendarZoom's layout effect).
  useLayoutEffect(() => {
    const next = pendingScrollRef.current
    if (next == null) return
    const body = bodyRef.current
    if (!body) return
    const scroller = findTimegridScroller(body)
    if (!scroller) return
    scroller.scrollTop = next
    pendingScrollRef.current = null
  }, [zoom, bodyRef])

  useEffect(() => {
    if (calendarHeight < 2) return

    const pinching = pinchingRefStable
    const groupsNow = groupsRef
    const zoomNow = zoomRef
    const setZoom = setZoomRef
    const pendingScroll = pendingScrollRef
    const anim = animRef.current
    const bodyEl = bodyRef

    if (seenEnabledIdsRef.current == null) {
      // fitOnMount seeds empty so its initial stack counts as newly enabled.
      seenEnabledIdsRef.current = new Set(
        fitOnMount ? [] : enabledPlanIds(groupsNow.current),
      )
      seenGroupIdsRef.current = new Set(
        groupsNow.current.map((group) => group.id),
      )
    }

    if (!fitOnMount && !skippedInitialRef.current) {
      skippedInitialRef.current = true
      return
    }

    function applyFit(): 'done' | 'retry' {
      if (pinching.current || interactionBlocked()) return 'retry'
      const body = bodyEl.current
      if (!body) return 'retry'
      const scroller = findTimegridScroller(body)
      if (!scroller) return 'retry'

      // Only an enabled-flag flip on an existing group triggers a fit;
      // added/deleted/disabled groups and resize/today-flip reruns just
      // update the seen sets and stop.
      const ids = enabledPlanIds(groupsNow.current)
      const consume = () => {
        seenEnabledIdsRef.current = new Set(ids)
        seenGroupIdsRef.current = new Set(
          groupsNow.current.map((group) => group.id),
        )
      }
      const seenEnabled = seenEnabledIdsRef.current
      const seenAll = seenGroupIdsRef.current
      const newlyEnabled = ids.some(
        (id) => seenAll?.has(id) === true && !seenEnabled?.has(id),
      )
      if (seenEnabled != null && seenAll != null && !newlyEnabled) {
        consume()
        return 'done'
      }

      const range =
        occupiedTimeRangeRef.current !== undefined
          ? occupiedTimeRangeRef.current
          : enabledPlansTimeRange(
              groupsNow.current,
              rangeBaseDayRef.current,
            )
      if (!range) {
        consume()
        return 'done'
      }
      const slotH = slotHeightPx(scroller)
      if (slotH <= 0) return 'retry'
      const slotBounds = calendarSlotBounds(range, maxOverflowDays)

      const fromZoom = zoomNow.current
      const fit = planFit({
        startMinutes: range.startMinutes,
        endMinutes: range.endMinutes,
        slotMinMinutes: slotBounds.minMinutes,
        slotMaxMinutes: slotBounds.maxMinutes,
        slotMinutes: CALENDAR_SLOT_MINUTES,
        slotHeight: slotH,
        scrollTop: scroller.scrollTop,
        viewHeight: scroller.clientHeight,
        zoom: fromZoom,
        minZoom: CAL_ZOOM_MIN,
        paddingPx: FIT_PADDING_PX,
        nowMinutes: includeNowRef.current
          ? clockMinutes(new Date())
          : undefined,
      })

      if (fit.kind === 'visible') {
        consume()
        return 'done'
      }

      const toZoom = fit.kind === 'zoom' ? fit.zoom : fromZoom
      const fromScroll = scroller.scrollTop
      const toScroll = fit.scrollTop

      animateFit({
        scroller,
        fromZoom,
        toZoom,
        fromScroll,
        toScroll,
        setZoom: setZoom.current,
        pendingScrollRef: pendingScroll,
        running: anim,
        durationMs: FIT_SCROLL_MS,
      })
      consume()
      return 'done'
    }

    let timer: ReturnType<typeof setTimeout> | undefined

    function schedule() {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (applyFit() === 'retry') schedule()
      }, FIT_DEBOUNCE_MS)
    }

    schedule()
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [
    fingerprint,
    calendarHeight,
    fitOnMount,
    bodyRef,
    pinchingRefStable,
    maxOverflowDays,
  ])
}
