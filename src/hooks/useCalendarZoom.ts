import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'

export const CAL_ZOOM_MIN = 0.3
export const CAL_ZOOM_MAX = 2.5
const WHEEL_ANCHOR_CONTINUATION_MS = 350
const WHEEL_ANCHOR_MOUSE_TOLERANCE_PX = 2

function clampZoom(value: number): number {
  return Math.min(CAL_ZOOM_MAX, Math.max(CAL_ZOOM_MIN, value))
}

function touchDistance(a: Touch, b: Touch): number {
  const dx = a.clientX - b.clientX
  const dy = a.clientY - b.clientY
  return Math.hypot(dx, dy)
}

function touchMidY(a: Touch, b: Touch): number {
  return (a.clientY + b.clientY) / 2
}

/**
 * Vertical scroller for the time-grid slots (not the all-day row). v7's
 * internal scroller class is hashed, so walk up from a slat lane to the
 * first vertically scrollable ancestor.
 */
export function findTimegridScroller(body: HTMLElement): HTMLElement | null {
  let el = body.querySelector<HTMLElement>('.tb-slat-lane')?.parentElement
  while (el && el !== body) {
    const overflowY = getComputedStyle(el).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return el
    el = el.parentElement
  }
  return null
}

/**
 * ScrollTop that keeps the content under `clientY` fixed when slot heights
 * scale from `oldZoom` to `newZoom`.
 */
export function anchoredScrollTop(
  scrollTop: number,
  clientY: number,
  scrollerTop: number,
  oldZoom: number,
  newZoom: number,
): number {
  if (oldZoom === 0 || oldZoom === newZoom) return scrollTop
  const offsetY = clientY - scrollerTop
  const contentY = scrollTop + offsetY
  return contentY * (newZoom / oldZoom) - offsetY
}

type VerticalRect = {
  top: number
  height: number
}

export function slotPositionAtY(
  rects: VerticalRect[],
  clientY: number,
): number | null {
  let firstIndex = -1
  let lastIndex = -1
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index]!
    if (rect.height <= 0) continue
    if (firstIndex === -1) firstIndex = index
    lastIndex = index
    if (clientY >= rect.top && clientY < rect.top + rect.height) {
      return index + (clientY - rect.top) / rect.height
    }
  }
  if (firstIndex === -1) return null
  const first = rects[firstIndex]!
  if (clientY < first.top) {
    return firstIndex + (clientY - first.top) / first.height
  }
  const last = rects[lastIndex]!
  return lastIndex + (clientY - last.top) / last.height
}

export function slotYForPosition(
  rects: VerticalRect[],
  slotPosition: number,
): number | null {
  if (rects.length === 0) return null
  const index = Math.max(
    0,
    Math.min(rects.length - 1, Math.floor(slotPosition)),
  )
  const rect = rects[index]!
  if (rect.height <= 0) return null
  return rect.top + rect.height * (slotPosition - index)
}

export function scrollTopForSlotAnchor(
  rects: VerticalRect[],
  scrollTop: number,
  clientY: number,
  slotPosition: number,
): number | null {
  const anchorY = slotYForPosition(rects, slotPosition)
  if (anchorY == null) return null
  return scrollTop + anchorY - clientY
}

function slotRects(scroller: HTMLElement): VerticalRect[] {
  return Array.from(
    scroller.querySelectorAll<HTMLElement>('.tb-slat-lane'),
  ).map((row) => {
    const rect = row.getBoundingClientRect()
    return { top: rect.top, height: rect.height }
  })
}

function measuredSlotPositionAtClientY(
  scroller: HTMLElement,
  clientY: number,
): number | null {
  return slotPositionAtY(slotRects(scroller), clientY)
}

function measuredScrollTopForSlotAnchor(
  scroller: HTMLElement,
  clientY: number,
  slotPosition: number,
): number | null {
  return scrollTopForSlotAnchor(
    slotRects(scroller),
    scroller.scrollTop,
    clientY,
    slotPosition,
  )
}

function assignScrollTop(scroller: HTMLElement, target: number): void {
  scroller.scrollTop = target
  if (Math.abs(scroller.scrollTop - target) < 0.01) return
  const rounded = Math.round(target)
  if (scroller.scrollTop !== rounded) scroller.scrollTop = rounded
}

type ZoomAnchor = {
  clientY: number
  /** Content Y under the pointer before this zoom step (oldZoom coordinates). */
  contentY: number
  oldZoom: number
  slotPosition: number | null
  fixedSlotPosition?: number | null
  /** Pinch: content Y locked at gesture start (startZoom coordinates). */
  contentAnchorY?: number
  startZoom?: number
}

type UseCalendarZoomOptions = {
  bodyRef: RefObject<HTMLElement | null>
  /** Remeasure after slot heights change (e.g. FullCalendar updateSize). */
  onZoomChange?: () => void
  onAnchoredZoom?: (details: {
    targetScrollTop: number
    zoom: number
  }) => void
  /** Fired when a two-finger pinch begins (so calendar can cancel drag/select). */
  onPinchStart?: () => void
}

/**
 * Pinch + Ctrl/Cmd-wheel zoom for the calendar body; blocks Safari page gestures.
 * React commits `--cal-zoom`, then a layout effect remeasures and anchors scroll
 * in the same pre-paint pass so events stay aligned and the view does not jump.
 */
export function useCalendarZoom({
  bodyRef,
  onZoomChange,
  onAnchoredZoom,
  onPinchStart,
}: UseCalendarZoomOptions) {
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  const pinchingRef = useRef(false)
  const pinchRef = useRef<{
    startDistance: number
    startZoom: number
    contentAnchorY: number
    contentAnchorSlotPosition: number | null
  } | null>(null)
  const pendingAnchorRef = useRef<ZoomAnchor | null>(null)
  const wheelAnchorRef = useRef<{
    at: number
    clientY: number
    slotPosition: number | null
  } | null>(null)
  const onZoomChangeRef = useRef(onZoomChange)
  const onAnchoredZoomRef = useRef(onAnchoredZoom)
  const onPinchStartRef = useRef(onPinchStart)
  onZoomChangeRef.current = onZoomChange
  onAnchoredZoomRef.current = onAnchoredZoom
  onPinchStartRef.current = onPinchStart

  useLayoutEffect(() => {
    zoomRef.current = zoom
    const anchor = pendingAnchorRef.current
    pendingAnchorRef.current = null

    // Slot heights from React's `--cal-zoom` are in the DOM; remeasure events
    // and pin scroll before the browser paints this frame.
    onZoomChangeRef.current?.()

    if (!anchor || !bodyRef.current) return
    const scroller = findTimegridScroller(bodyRef.current)
    if (!scroller) return

    const rect = scroller.getBoundingClientRect()
    const anchorSlotPosition =
      anchor.fixedSlotPosition !== undefined
        ? anchor.fixedSlotPosition
        : anchor.slotPosition
    const measuredTarget =
      anchorSlotPosition == null
        ? null
        : measuredScrollTopForSlotAnchor(
            scroller,
            anchor.clientY,
            anchorSlotPosition,
          )
    let targetScrollTop: number
    if (measuredTarget != null) {
      targetScrollTop = measuredTarget
    } else if (
      anchor.contentAnchorY != null &&
      anchor.startZoom != null &&
      anchor.startZoom !== 0
    ) {
      targetScrollTop =
        anchor.contentAnchorY * (zoom / anchor.startZoom) -
        (anchor.clientY - rect.top)
    } else {
      targetScrollTop =
        anchor.contentY * (zoom / anchor.oldZoom) - (anchor.clientY - rect.top)
    }

    onAnchoredZoomRef.current?.({ targetScrollTop, zoom })
    assignScrollTop(scroller, targetScrollTop)
    const frame = requestAnimationFrame(() => {
      const remeasuredTarget =
        anchorSlotPosition == null
          ? null
          : measuredScrollTopForSlotAnchor(
              scroller,
              anchor.clientY,
              anchorSlotPosition,
            )
      assignScrollTop(scroller, remeasuredTarget ?? targetScrollTop)
    })
    return () => cancelAnimationFrame(frame)
  }, [zoom, bodyRef])

  useEffect(() => {
    function preventPageGesture(event: Event) {
      event.preventDefault()
    }
    document.addEventListener('gesturestart', preventPageGesture, {
      passive: false,
    })
    document.addEventListener('gesturechange', preventPageGesture, {
      passive: false,
    })
    document.addEventListener('gestureend', preventPageGesture, {
      passive: false,
    })
    return () => {
      document.removeEventListener('gesturestart', preventPageGesture)
      document.removeEventListener('gesturechange', preventPageGesture)
      document.removeEventListener('gestureend', preventPageGesture)
    }
  }, [])

  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    const body: HTMLElement = root

    function applyPinchScrollOnly(clientY: number): void {
      const pinch = pinchRef.current
      if (!pinch || pinch.startZoom === 0) return
      const scroller = findTimegridScroller(body)
      if (!scroller) return
      if (pinch.contentAnchorSlotPosition != null) {
        const measuredTarget = measuredScrollTopForSlotAnchor(
          scroller,
          clientY,
          pinch.contentAnchorSlotPosition,
        )
        if (measuredTarget != null) {
          assignScrollTop(scroller, measuredTarget)
          return
        }
      }
      const rect = scroller.getBoundingClientRect()
      assignScrollTop(
        scroller,
        pinch.contentAnchorY * (zoomRef.current / pinch.startZoom) -
          (clientY - rect.top),
      )
    }

    function requestZoomAroundClientY(
      nextZoom: number,
      clientY: number,
      options?: {
        pinch?: {
          contentAnchorY: number
          contentAnchorSlotPosition: number | null
          startZoom: number
        }
        fixedSlotPosition?: number | null
      },
    ): number | null {
      const clamped = clampZoom(nextZoom)
      const oldZoom = zoomRef.current
      const scroller = findTimegridScroller(body)
      const pinch = options?.pinch

      let contentY = 0
      let slotPosition: number | null = null
      if (scroller) {
        const rect = scroller.getBoundingClientRect()
        contentY = scroller.scrollTop + (clientY - rect.top)
        slotPosition = measuredSlotPositionAtClientY(scroller, clientY)
      }

      if (clamped === oldZoom) {
        // At the zoom clamp, still follow a moving pinch midpoint.
        if (pinch) applyPinchScrollOnly(clientY)
        return slotPosition
      }

      const fixedSlotPosition =
        options?.fixedSlotPosition !== undefined
          ? options.fixedSlotPosition
          : pinch?.contentAnchorSlotPosition
      pendingAnchorRef.current = {
        clientY,
        contentY,
        oldZoom,
        slotPosition,
        fixedSlotPosition,
        contentAnchorY: pinch?.contentAnchorY,
        startZoom: pinch?.startZoom,
      }
      setZoom(clamped)
      return slotPosition
    }

    function onTouchStart(event: TouchEvent) {
      if (event.touches.length < 2) {
        pinchRef.current = null
        return
      }
      event.preventDefault()
      const wasPinching = pinchingRef.current
      pinchingRef.current = true
      const a = event.touches[0]!
      const b = event.touches[1]!
      const scroller = findTimegridScroller(body)
      const midY = touchMidY(a, b)
      let contentAnchorY = 0
      let contentAnchorSlotPosition: number | null = null
      if (scroller) {
        const rect = scroller.getBoundingClientRect()
        contentAnchorY = scroller.scrollTop + (midY - rect.top)
        contentAnchorSlotPosition = measuredSlotPositionAtClientY(
          scroller,
          midY,
        )
      }
      pinchRef.current = {
        startDistance: touchDistance(a, b),
        startZoom: zoomRef.current,
        contentAnchorY,
        contentAnchorSlotPosition,
      }
      if (!wasPinching) onPinchStartRef.current?.()
    }

    function onTouchMove(event: TouchEvent) {
      const pinch = pinchRef.current
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      const a = event.touches[0]!
      const b = event.touches[1]!
      if (pinch.startDistance <= 0) return
      const nextZoom =
        pinch.startZoom * (touchDistance(a, b) / pinch.startDistance)
      requestZoomAroundClientY(nextZoom, touchMidY(a, b), {
        pinch: {
          contentAnchorY: pinch.contentAnchorY,
          contentAnchorSlotPosition: pinch.contentAnchorSlotPosition,
          startZoom: pinch.startZoom,
        },
      })
    }

    function onTouchEnd(event: TouchEvent) {
      if (event.touches.length < 2) {
        pinchRef.current = null
        pinchingRef.current = false
      }
    }

    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * 0.01)
      const now = performance.now()
      const previous = wheelAnchorRef.current
      const continuing =
        previous != null &&
        now - previous.at < WHEEL_ANCHOR_CONTINUATION_MS &&
        Math.abs(event.clientY - previous.clientY) <=
          WHEEL_ANCHOR_MOUSE_TOLERANCE_PX
      const fixedSlotPosition = continuing
        ? previous.slotPosition
        : undefined
      const measuredSlotPosition = requestZoomAroundClientY(
        zoomRef.current * factor,
        event.clientY,
        { fixedSlotPosition },
      )
      wheelAnchorRef.current = {
        at: now,
        clientY: event.clientY,
        slotPosition:
          fixedSlotPosition !== undefined
            ? fixedSlotPosition
            : measuredSlotPosition,
      }
    }

    body.addEventListener('touchstart', onTouchStart, { passive: false })
    body.addEventListener('touchmove', onTouchMove, { passive: false })
    body.addEventListener('touchend', onTouchEnd)
    body.addEventListener('touchcancel', onTouchEnd)
    body.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      body.removeEventListener('touchstart', onTouchStart)
      body.removeEventListener('touchmove', onTouchMove)
      body.removeEventListener('touchend', onTouchEnd)
      body.removeEventListener('touchcancel', onTouchEnd)
      body.removeEventListener('wheel', onWheel)
    }
  }, [bodyRef])

  function setZoomUnanchored(next: number) {
    const clamped = clampZoom(next)
    if (clamped === zoomRef.current) return
    pendingAnchorRef.current = null
    setZoom(clamped)
  }

  return { zoom, pinchingRef, setZoomUnanchored }
}
