import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import {
  PLAN_SWIPE_ACTION_WIDTH_PX,
  PLAN_SWIPE_EXIT_EXTRA_PX,
  PLAN_SWIPE_EXIT_MS,
  clampPlanSwipeOffset,
  resolvePlanSwipeRelease,
  shouldCancelPlanSwipe,
  shouldEngagePlanSwipe,
} from '../lib/planSwipe'
import { isAnyMenuOpen } from '../lib/menuDismiss'

const PLAN_SWIPE_EXIT_SLIDE_MS = 240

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

type PlanSwipeExit = {
  collapse: boolean
  height: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  parentRowGap: number
  borderTopWidth: number
  borderBottomWidth: number
}

function cssPx(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function parentRowGapPx(node: HTMLElement): number {
  const parent = node.parentElement
  if (!parent) return 0
  const style = window.getComputedStyle(parent)
  if (style.display.includes('flex') && !style.flexDirection.startsWith('column')) {
    return 0
  }
  if (!/(flex|grid)/.test(style.display)) return 0
  return cssPx(style.rowGap || style.gridRowGap)
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function usePlanSwipeAction({
  enabled,
  onCommit,
}: {
  enabled: boolean
  onCommit: () => void
}) {
  const [offset, setOffsetState] = useState(0)
  const [swiping, setSwiping] = useState(false)
  const [exit, setExitState] = useState<PlanSwipeExit | null>(null)
  const offsetRef = useRef(0)
  const exitRef = useRef<PlanSwipeExit | null>(null)
  const enabledRef = useRef(enabled)
  const onCommitRef = useRef(onCommit)
  const gestureRef = useRef<PlanSwipeGesture | null>(null)
  const suppressClickRef = useRef(false)
  const contentNodeRef = useRef<HTMLElement | null>(null)
  const collapseFrameRef = useRef<number | null>(null)
  const collapseFallbackTimerRef = useRef<number | null>(null)
  const commitTimerRef = useRef<number | null>(null)

  useEffect(() => {
    enabledRef.current = enabled
    if (!enabled) {
      gestureRef.current?.cleanup()
      if (!exitRef.current) setOffset(0)
    }
  }, [enabled])

  useEffect(() => {
    onCommitRef.current = onCommit
  }, [onCommit])

  useEffect(() => {
    function closeOnOutsidePointerDown(event: PointerEvent) {
      if (exitRef.current) return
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
      if (collapseFrameRef.current != null) {
        window.cancelAnimationFrame(collapseFrameRef.current)
      }
      if (collapseFallbackTimerRef.current != null) {
        window.clearTimeout(collapseFallbackTimerRef.current)
      }
      if (commitTimerRef.current != null) {
        window.clearTimeout(commitTimerRef.current)
      }
    }
  }, [])

  function setOffset(next: number) {
    offsetRef.current = next
    setOffsetState(next)
  }

  function setExit(next: PlanSwipeExit | null) {
    exitRef.current = next
    setExitState(next)
  }

  function suppressNextClick() {
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 400)
  }

  function beginExit() {
    if (exitRef.current) return
    if (!enabledRef.current) return
    if (prefersReducedMotion()) {
      onCommitRef.current()
      return
    }

    const node = contentNodeRef.current
    if (!node) {
      onCommitRef.current()
      return
    }
    const rect = node.getBoundingClientRect()
    const computed = window.getComputedStyle(node)
    const width = rect.width > 0 ? rect.width : 320
    const exitOffset = width + PLAN_SWIPE_EXIT_EXTRA_PX
    if (typeof node.animate === 'function') {
      node.animate(
        [
          { transform: `translate3d(${-offsetRef.current}px, 0, 0)` },
          { transform: `translate3d(${-exitOffset}px, 0, 0)` },
        ],
        {
          duration: PLAN_SWIPE_EXIT_SLIDE_MS,
          easing: 'linear',
          fill: 'forwards',
        },
      )
    }
    setExit({
      collapse: false,
      height: rect.height,
      paddingTop: cssPx(computed.paddingTop),
      paddingRight: cssPx(computed.paddingRight),
      paddingBottom: cssPx(computed.paddingBottom),
      paddingLeft: cssPx(computed.paddingLeft),
      marginTop: cssPx(computed.marginTop),
      marginRight: cssPx(computed.marginRight),
      marginBottom: cssPx(computed.marginBottom),
      marginLeft: cssPx(computed.marginLeft),
      parentRowGap: parentRowGapPx(node),
      borderTopWidth: cssPx(computed.borderTopWidth),
      borderBottomWidth: cssPx(computed.borderBottomWidth),
    })
    setOffset(exitOffset)

    function startCollapse() {
      if (collapseFrameRef.current != null) {
        window.cancelAnimationFrame(collapseFrameRef.current)
        collapseFrameRef.current = null
      }
      if (collapseFallbackTimerRef.current != null) {
        window.clearTimeout(collapseFallbackTimerRef.current)
        collapseFallbackTimerRef.current = null
      }
      const current = exitRef.current
      if (current) setExit({ ...current, collapse: true })
    }
    collapseFrameRef.current = window.requestAnimationFrame(startCollapse)
    collapseFallbackTimerRef.current = window.setTimeout(startCollapse, 32)
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null
      onCommitRef.current()
    }, PLAN_SWIPE_EXIT_MS)
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    suppressClickRef.current = false
    if (!enabledRef.current || event.pointerType !== 'touch') return
    if (exitRef.current) return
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
      if (outcome === 'commit' && enabledRef.current) {
        beginExit()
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
    if (!exitRef.current && offsetRef.current > 0) {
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
  if (exit) {
    contentStyle.height = exit.collapse ? 0 : exit.height
    contentStyle.minHeight = exit.collapse ? 0 : undefined
    contentStyle.paddingTop = exit.collapse ? 0 : exit.paddingTop
    contentStyle.paddingRight = exit.collapse ? 0 : exit.paddingRight
    contentStyle.paddingBottom = exit.collapse ? 0 : exit.paddingBottom
    contentStyle.paddingLeft = exit.collapse ? 0 : exit.paddingLeft
    contentStyle.marginTop = exit.collapse ? 0 : exit.marginTop
    contentStyle.marginRight = exit.collapse ? 0 : exit.marginRight
    contentStyle.marginBottom = exit.collapse
      ? exit.marginBottom - exit.parentRowGap
      : exit.marginBottom
    contentStyle.marginLeft = exit.collapse ? 0 : exit.marginLeft
    contentStyle.borderTopWidth = exit.collapse ? 0 : exit.borderTopWidth
    contentStyle.borderBottomWidth = exit.collapse ? 0 : exit.borderBottomWidth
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
        beginExit()
      },
    },
    actionStyle,
    contentClassName: [
      'plan-swipe-host',
      swiping ? 'plan-swipe-is-swiping' : '',
      isOpen ? 'plan-swipe-is-open' : '',
      exit ? 'plan-swipe-is-committing' : '',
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
