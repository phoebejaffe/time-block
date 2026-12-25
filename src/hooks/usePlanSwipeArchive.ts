import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import {
  PLAN_SWIPE_ACTION_WIDTH_PX,
  clampPlanSwipeOffset,
  resolvePlanSwipeRelease,
  shouldCancelPlanSwipe,
  shouldEngagePlanSwipe,
} from '../lib/planSwipe'
import { isAnyMenuOpen } from '../lib/menuDismiss'

const PLAN_SWIPE_IGNORE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '.task-new-trigger',
  '[data-plan-swipe-ignore]',
].join(',')

type PlanSwipeGesture = {
  pointerId: number
  cleanup: () => void
}

export function usePlanSwipeArchive({
  enabled,
  onArchive,
}: {
  enabled: boolean
  onArchive: () => void
}) {
  const [offset, setOffsetState] = useState(0)
  const [swiping, setSwiping] = useState(false)
  const offsetRef = useRef(0)
  const enabledRef = useRef(enabled)
  const onArchiveRef = useRef(onArchive)
  const gestureRef = useRef<PlanSwipeGesture | null>(null)
  const suppressClickRef = useRef(false)
  const contentNodeRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    enabledRef.current = enabled
    if (!enabled) {
      gestureRef.current?.cleanup()
      setOffset(0)
    }
  }, [enabled])

  useEffect(() => {
    onArchiveRef.current = onArchive
  }, [onArchive])

  useEffect(() => {
    function closeOnOutsidePointerDown(event: PointerEvent) {
      if (offsetRef.current <= 0) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (contentNodeRef.current?.contains(target)) return
      setOffset(0)
    }

    document.addEventListener('pointerdown', closeOnOutsidePointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true)
      gestureRef.current?.cleanup()
    }
  }, [])

  function setOffset(next: number) {
    offsetRef.current = next
    setOffsetState(next)
  }

  function suppressNextClick() {
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 400)
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    suppressClickRef.current = false
    if (!enabledRef.current || event.pointerType !== 'touch') return
    if (isAnyMenuOpen()) return
    if (event.button !== 0 && event.button !== -1) return
    const target = event.target as HTMLElement | null
    if (target?.closest(PLAN_SWIPE_IGNORE_SELECTOR)) return
    if (gestureRef.current) return

    const handle = event.currentTarget
    contentNodeRef.current = handle
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const startOffset = offsetRef.current
    const measuredWidth = handle.getBoundingClientRect().width
    const width = measuredWidth > 0 ? measuredWidth : 320
    let active = false
    let finished = false
    let lastX = startX
    let lastTime = event.timeStamp
    let velocityX = 0

    function capturePointer() {
      try {
        handle.setPointerCapture(pointerId)
      } catch {
        /* Pointer capture is best-effort in embedded webviews. */
      }
    }

    function removeListeners() {
      document.removeEventListener('pointermove', handlePointerMove)
      document.removeEventListener('pointerup', handlePointerEnd)
      document.removeEventListener('pointercancel', handlePointerCancel)
    }

    function cleanup() {
      if (finished) return
      finished = true
      removeListeners()
      if (gestureRef.current?.pointerId === pointerId) {
        gestureRef.current = null
      }
      setSwiping(false)
    }

    function finish(ev: PointerEvent, cancelled: boolean) {
      if (!active) {
        cleanup()
        return
      }
      const outcome = resolvePlanSwipeRelease({
        offset: offsetRef.current,
        width,
        velocityX: ev.timeStamp - lastTime > 80 ? 0 : velocityX,
        cancelled,
      })
      suppressNextClick()
      cleanup()
      if (outcome === 'archive' && enabledRef.current) {
        onArchiveRef.current()
      } else {
        setOffset(
          outcome === 'open' && enabledRef.current
            ? PLAN_SWIPE_ACTION_WIDTH_PX
            : 0,
        )
      }
      if (cancelled) return
      ev.preventDefault()
    }

    function handlePointerMove(ev: PointerEvent) {
      if (ev.pointerId !== pointerId || finished) return
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      const elapsed = ev.timeStamp - lastTime
      if (elapsed > 0) {
        const instantaneous = (ev.clientX - lastX) / elapsed
        velocityX = velocityX * 0.65 + instantaneous * 0.35
      }
      lastX = ev.clientX
      lastTime = ev.timeStamp

      if (!active) {
        if (document.body.classList.contains('is-task-reordering')) {
          cleanup()
          return
        }
        if (shouldCancelPlanSwipe(dx, dy)) {
          if (startOffset > 0) setOffset(0)
          cleanup()
          return
        }
        if (!shouldEngagePlanSwipe(dx, dy, startOffset)) return
        active = true
        setSwiping(true)
        capturePointer()
      }

      ev.preventDefault()
      setOffset(clampPlanSwipeOffset(startOffset - dx, width))
    }

    function handlePointerEnd(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      finish(ev, false)
    }

    function handlePointerCancel(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      finish(ev, true)
    }

    document.addEventListener('pointermove', handlePointerMove, { passive: false })
    document.addEventListener('pointerup', handlePointerEnd)
    document.addEventListener('pointercancel', handlePointerCancel)
    gestureRef.current = { pointerId, cleanup }
  }

  function handleClickCapture(event: React.MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement | null
    if (target?.closest('.plan-swipe-action')) return
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (offsetRef.current > 0) {
      setOffset(0)
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const isOpen = offset >= PLAN_SWIPE_ACTION_WIDTH_PX
  const hiddenActionPx = Math.max(0, PLAN_SWIPE_ACTION_WIDTH_PX - offset)
  const contentStyle: CSSProperties = {
    transform: offset > 0 ? `translate3d(${-offset}px, 0, 0)` : undefined,
  }
  const actionStyle: CSSProperties = {
    width: Math.max(PLAN_SWIPE_ACTION_WIDTH_PX, offset),
    clipPath: `inset(0 0 0 ${hiddenActionPx}px)`,
    transform: `translate3d(${offset}px, 0, 0)`,
  }

  return {
    actionProps: {
      'aria-hidden': !isOpen,
    },
    actionButtonProps: {
      tabIndex: isOpen ? 0 : -1,
      onClick: () => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false
          return
        }
        if (!enabledRef.current) return
        onArchiveRef.current()
      },
    },
    actionStyle,
    contentClassName: [
      swiping ? 'plan-swipe-is-swiping' : '',
      isOpen ? 'plan-swipe-is-open' : '',
    ]
      .filter(Boolean)
      .join(' '),
    contentProps: {
      onPointerDown: handlePointerDown,
      onClickCapture: handleClickCapture,
    },
    contentStyle,
  }
}
