import { useEffect, useRef, type RefObject } from 'react'
import {
  clampMobileSplit,
  MOBILE_SPLIT_MAX,
  MOBILE_SPLIT_MIN,
} from '../hooks/useMobileSplit'

type MobileSplitHandleProps = {
  bodyRef: RefObject<HTMLElement | null>
  splitPercent: number
  onSplitChange: (percent: number) => void
}

type DragState = {
  pointerId: number
  startY: number
  startPercent: number
  resizableHeight: number
}

/** Drag handle between the plan and calendar panes on narrow layouts. */
export function MobileSplitHandle({
  bodyRef,
  splitPercent,
  onSplitChange,
}: MobileSplitHandleProps) {
  const draggingRef = useRef<DragState | null>(null)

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
      // The percent measures the bottom calendar pane. Dragging the handle
      // down gives the plan more room and therefore shrinks that share.
      onSplitChange(clampMobileSplit(drag.startPercent - deltaPercent))
    }

    function endDrag() {
      draggingRef.current = null
      document.body.classList.remove('is-split-dragging')
    }

    function onUp(event: PointerEvent) {
      const drag = draggingRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      endDrag()
    }

    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onUp)
    document.addEventListener('lostpointercapture', onUp)
    window.addEventListener('blur', endDrag)
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onUp)
      document.removeEventListener('lostpointercapture', onUp)
      window.removeEventListener('blur', endDrag)
      endDrag()
    }
  }, [onSplitChange])

  return (
    <div
      className="mobile-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize plan and calendar panels"
      aria-valuemin={MOBILE_SPLIT_MIN}
      aria-valuemax={MOBILE_SPLIT_MAX}
      aria-valuenow={Math.round(splitPercent)}
      aria-valuetext={`Calendar uses ${Math.round(splitPercent)} percent of the available space`}
      tabIndex={0}
      onKeyDown={(event) => {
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
    </div>
  )
}
