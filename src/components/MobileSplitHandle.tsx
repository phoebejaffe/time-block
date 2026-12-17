import { useEffect, useRef, type RefObject } from 'react'
import {
  clampMobileSplit,
  MOBILE_SPLIT_MAX,
  MOBILE_SPLIT_MIN,
} from '../hooks/useMobileSplit'

const COLLAPSE_ZONE_BOTTOM_FRACTION = 0.15
const COLLAPSE_PULL_MAX_PERCENT = 2.5
const COLLAPSE_DRAG_MIN_PERCENT = 0

type MobileSplitHandleProps = {
  bodyRef: RefObject<HTMLElement | null>
  splitPercent: number
  onSplitChange: (percent: number) => void
  onCollapse?: () => void
}

type DragState = {
  pointerId: number
  startY: number
  startPercent: number
  resizableHeight: number
  collapseArmed: boolean
}

/** Drag handle between the plan and calendar panes on narrow layouts. */
export function MobileSplitHandle({
  bodyRef,
  splitPercent,
  onSplitChange,
  onCollapse,
}: MobileSplitHandleProps) {
  const draggingRef = useRef<DragState | null>(null)
  const callbacksRef = useRef({ onSplitChange, onCollapse })

  useEffect(() => {
    callbacksRef.current = { onSplitChange, onCollapse }
  })

  useEffect(() => {
    function onMove(event: PointerEvent) {
      const drag = draggingRef.current
      if (
        !drag ||
        drag.pointerId !== event.pointerId ||
        drag.resizableHeight <= 0
      ) {
        return
      }
      const deltaPercent =
        ((event.clientY - drag.startY) / drag.resizableHeight) * 100
      const rawPercent = drag.startPercent - deltaPercent
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight
      const collapseZoneHeight = viewportHeight * COLLAPSE_ZONE_BOTTOM_FRACTION
      const collapseZoneStart = viewportHeight - collapseZoneHeight
      const collapseProgress =
        collapseZoneHeight <= 0
          ? 0
          : Math.min(
              1,
              Math.max(
                0,
                (event.clientY - collapseZoneStart) / collapseZoneHeight,
              ),
            )
      drag.collapseArmed = event.clientY >= collapseZoneStart

      const collapsePull =
        (1 - Math.pow(1 - collapseProgress, 3)) * COLLAPSE_PULL_MAX_PERCENT
      const minimum = MOBILE_SPLIT_MIN * (1 - collapseProgress)
      // The percent measures the bottom calendar pane. Dragging the handle
      // down gives the plan more room and therefore shrinks that share.
      callbacksRef.current.onSplitChange(
        Math.min(
          MOBILE_SPLIT_MAX,
          Math.max(minimum, rawPercent - collapsePull),
        ),
      )

      document.body.classList.toggle(
        'is-split-collapse-armed',
        drag.collapseArmed,
      )
    }

    function endDrag(restoreStart = false) {
      const drag = draggingRef.current
      draggingRef.current = null
      document.body.classList.remove('is-split-dragging')
      document.body.classList.remove('is-split-collapse-armed')
      if (restoreStart && drag) {
        callbacksRef.current.onSplitChange(clampMobileSplit(drag.startPercent))
      }
    }

    function finishDrag(event: PointerEvent, commitCollapse: boolean) {
      const drag = draggingRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const collapse = commitCollapse && drag.collapseArmed
      endDrag(!commitCollapse)
      if (collapse) {
        callbacksRef.current.onSplitChange(drag.startPercent)
        callbacksRef.current.onCollapse?.()
      }
    }

    function onUp(event: PointerEvent) {
      finishDrag(event, true)
    }

    function onCancel(event: PointerEvent) {
      finishDrag(event, false)
    }

    function onWindowBlur() {
      endDrag(true)
    }

    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onCancel)
    document.addEventListener('lostpointercapture', onCancel)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onCancel)
      document.removeEventListener('lostpointercapture', onCancel)
      window.removeEventListener('blur', onWindowBlur)
      endDrag()
    }
  }, [])

  return (
    <div
      className="mobile-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize plan and calendar panels"
      aria-describedby="mobile-split-hide-hint"
      aria-keyshortcuts="Escape"
      aria-valuemin={
        splitPercent < MOBILE_SPLIT_MIN
          ? COLLAPSE_DRAG_MIN_PERCENT
          : MOBILE_SPLIT_MIN
      }
      aria-valuemax={MOBILE_SPLIT_MAX}
      aria-valuenow={Math.round(splitPercent)}
      aria-valuetext={`Calendar uses ${Math.round(splitPercent)} percent of the available space`}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onCollapse?.()
          return
        }
        if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          onSplitChange(
            event.key === 'Home' ? MOBILE_SPLIT_MIN : MOBILE_SPLIT_MAX,
          )
          return
        }
        const step = event.shiftKey ? 10 : 2
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        // ArrowUp moves the separator upward, enlarging the bottom calendar.
        onSplitChange(
          clampMobileSplit(
            splitPercent + (event.key === 'ArrowUp' ? step : -step),
          ),
        )
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || draggingRef.current) return
        const body = bodyRef.current
        if (!body) return
        const bodyRect = body.getBoundingClientRect()
        const handleHeight = event.currentTarget.offsetHeight
        const sidebar = body.querySelector('.task-sidebar')
        const fixedRowsHeight = sidebar
          ? sidebar.getBoundingClientRect().top - bodyRect.top
          : 0
        const resizableHeight =
          bodyRect.height - fixedRowsHeight - handleHeight
        if (resizableHeight <= 0) return

        event.preventDefault()
        draggingRef.current = {
          pointerId: event.pointerId,
          startY: event.clientY,
          startPercent: splitPercent,
          resizableHeight,
          collapseArmed: false,
        }
        document.body.classList.add('is-split-dragging')
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          /* ignore */
        }
      }}
    >
      <span className="mobile-split-grip" aria-hidden />
      <span id="mobile-split-hide-hint" className="sr-only">
        Press Escape to hide the calendar.
      </span>
    </div>
  )
}
