import { useEffect, useRef, type RefObject } from 'react'
import {
  clampMobileSplit,
  MOBILE_SPLIT_MAX,
  MOBILE_SPLIT_MIN,
} from '../hooks/useMobileSplit'

const COLLAPSE_ZONE_BOTTOM_FRACTION = 0.2
const COLLAPSE_PULL_START_PX = 50
const COLLAPSE_PULL_TRAVEL_MULTIPLIER = 3
const COLLAPSE_DRAG_MIN_PERCENT = 0
const COLLAPSE_PULL_ENTRY_RESPONSE_MS = 90
const COLLAPSE_PULL_RESPONSE_MS = 45
const COLLAPSE_PULL_SPRING_OMEGA = 15
const COLLAPSE_PULL_SPRING_DAMPING = 0.42
const COLLAPSE_PULL_EPSILON = 0.012
const COLLAPSE_PULL_VELOCITY_EPSILON = 0.08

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
  handleEl: HTMLElement
  bodyEl: HTMLElement
}

type CollapsePullState = {
  target: number
  current: number
  rawPercent: number
  armed: boolean
  startPullPercent: number
  velocity: number
  entryComplete: boolean
  motion: 'spring' | 'entry' | 'ease-out' | null
  frame: number | null
  lastFrameAt: number | null
}

function collapseMetrics(clientY: number) {
  const viewportHeight = window.visualViewport?.height ?? window.innerHeight
  const collapseZoneHeight = viewportHeight * COLLAPSE_ZONE_BOTTOM_FRACTION
  const collapseZoneStart = viewportHeight - collapseZoneHeight
  const distance = Math.min(
    collapseZoneHeight,
    Math.max(0, clientY - collapseZoneStart),
  )
  return {
    armed: clientY >= collapseZoneStart,
    distance,
  }
}

function collapsePullTarget(distancePx: number, resizableHeight: number) {
  if (distancePx <= 0 || resizableHeight <= 0) return 0
  return (
    ((COLLAPSE_PULL_START_PX +
      distancePx * (COLLAPSE_PULL_TRAVEL_MULTIPLIER - 1)) /
      resizableHeight) *
    100
  )
}

function collapseMinimum(pullPercent: number, startPullPercent: number) {
  if (pullPercent <= 0 || startPullPercent <= 0) return MOBILE_SPLIT_MIN
  const releaseProgress = Math.min(1, pullPercent / startPullPercent)
  return MOBILE_SPLIT_MIN * (1 - releaseProgress)
}

/** Drag handle between the plan and calendar panes on narrow layouts. */
export function MobileSplitHandle({
  bodyRef,
  splitPercent,
  onSplitChange,
  onCollapse,
}: MobileSplitHandleProps) {
  const draggingRef = useRef<DragState | null>(null)
  const collapseExitAnimationsRef = useRef<Animation[]>([])
  const collapseExitInProgressRef = useRef(false)
  const collapsePullRef = useRef<CollapsePullState>({
    target: 0,
    current: 0,
    rawPercent: splitPercent,
    armed: false,
    startPullPercent: 0,
    velocity: 0,
    entryComplete: false,
    motion: null,
    frame: null,
    lastFrameAt: null,
  })
  const callbacksRef = useRef({ onSplitChange, onCollapse })

  useEffect(() => {
    callbacksRef.current = { onSplitChange, onCollapse }
  })

  useEffect(() => {
    function applyPullSplit() {
      const pull = collapsePullRef.current
      callbacksRef.current.onSplitChange(
        Math.min(
          MOBILE_SPLIT_MAX,
          Math.max(
            collapseMinimum(pull.current, pull.startPullPercent),
            pull.rawPercent - pull.current,
          ),
        ),
      )
    }

    function cancelPullAnimation() {
      const pull = collapsePullRef.current
      if (pull.frame !== null) {
        cancelAnimationFrame(pull.frame)
        pull.frame = null
      }
      pull.lastFrameAt = null
    }

    function animatePull(now: number) {
      const pull = collapsePullRef.current
      pull.frame = null
      const elapsed =
        pull.lastFrameAt === null
          ? 16.7
          : Math.min(64, now - pull.lastFrameAt)
      pull.lastFrameAt = now
      const difference = pull.target - pull.current
      const reduceMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)',
      ).matches

      if (reduceMotion) {
        pull.current = pull.target
        pull.velocity = 0
        pull.entryComplete = pull.target > 0
        pull.motion = null
      } else if (pull.motion === 'spring') {
        const elapsedSeconds = elapsed / 1000
        const acceleration =
          COLLAPSE_PULL_SPRING_OMEGA ** 2 * difference -
          2 *
            COLLAPSE_PULL_SPRING_DAMPING *
            COLLAPSE_PULL_SPRING_OMEGA *
            pull.velocity
        pull.velocity += acceleration * elapsedSeconds
        pull.current += pull.velocity * elapsedSeconds
        if (
          Math.abs(pull.target - pull.current) < COLLAPSE_PULL_EPSILON &&
          Math.abs(pull.velocity) < COLLAPSE_PULL_VELOCITY_EPSILON
        ) {
          pull.current = pull.target
          pull.velocity = 0
          pull.entryComplete = pull.target > 0
          pull.motion = null
        }
      } else {
        const responseMs =
          pull.motion === 'entry'
            ? COLLAPSE_PULL_ENTRY_RESPONSE_MS
            : COLLAPSE_PULL_RESPONSE_MS
        pull.velocity = 0
        pull.current +=
          difference * (1 - Math.exp(-elapsed / responseMs))
        if (Math.abs(pull.target - pull.current) < COLLAPSE_PULL_EPSILON) {
          pull.current = pull.target
          pull.entryComplete = pull.target > 0
          pull.motion = null
        }
      }
      applyPullSplit()

      if (pull.current !== pull.target) {
        pull.frame = requestAnimationFrame(animatePull)
      } else {
        pull.lastFrameAt = null
      }
    }

    function schedulePullAnimation() {
      const pull = collapsePullRef.current
      if (pull.current === pull.target) return
      if (pull.frame === null) {
        pull.lastFrameAt = performance.now()
        pull.frame = requestAnimationFrame(animatePull)
      }
    }

    function resetPullAnimation() {
      cancelPullAnimation()
      const pull = collapsePullRef.current
      pull.target = 0
      pull.current = 0
      pull.velocity = 0
      pull.entryComplete = false
      pull.motion = null
    }

    function setPullTarget(target: number) {
      const pull = collapsePullRef.current
      if (target > pull.target + COLLAPSE_PULL_EPSILON) {
        if (pull.entryComplete) {
          pull.motion = 'spring'
        } else {
          pull.velocity = 0
          pull.motion = 'entry'
        }
      } else if (target < pull.target - COLLAPSE_PULL_EPSILON) {
        pull.velocity = 0
        pull.motion = 'ease-out'
      }
      pull.target = target
    }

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
      const metrics = collapseMetrics(event.clientY)
      const pull = collapsePullRef.current
      drag.collapseArmed = metrics.armed
      pull.rawPercent = drag.startPercent - deltaPercent
      pull.armed = metrics.armed
      setPullTarget(collapsePullTarget(metrics.distance, drag.resizableHeight))

      // The percent measures the bottom calendar pane. Dragging the handle
      // down gives the plan more room and therefore shrinks that share.
      applyPullSplit()
      schedulePullAnimation()

      document.body.classList.toggle(
        'is-split-collapse-armed',
        drag.collapseArmed,
      )
    }

    function cancelDrag(restoreStart: boolean) {
      const drag = draggingRef.current
      draggingRef.current = null
      document.body.classList.remove('is-split-dragging')
      document.body.classList.remove('is-split-collapse-armed')
      resetPullAnimation()
      if (restoreStart && drag) {
        callbacksRef.current.onSplitChange(clampMobileSplit(drag.startPercent))
      }
    }

    function completeCollapseExit(drag: DragState) {
      const exitAnimations = collapseExitAnimationsRef.current
      collapseExitAnimationsRef.current = []
      collapseExitInProgressRef.current = false
      document.body.classList.remove('is-split-collapsing')
      resetPullAnimation()
      callbacksRef.current.onSplitChange(drag.startPercent)
      callbacksRef.current.onCollapse?.()
      requestAnimationFrame(() => {
        for (const animation of exitAnimations) animation.cancel()
      })
    }

    function animateCollapseExit(drag: DragState) {
      const panel = drag.bodyEl.querySelector<HTMLElement>('.main-panel')
      const reduceMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)',
      ).matches
      if (!panel || reduceMotion) {
        completeCollapseExit(drag)
        return
      }

      collapseExitInProgressRef.current = true
      document.body.classList.add('is-split-collapsing')
      cancelPullAnimation()

      const handleTop = drag.handleEl.getBoundingClientRect().top
      const exitDistance = Math.max(18, window.innerHeight - handleTop + 1)
      const duration = Math.min(320, Math.max(170, exitDistance * 0.45))
      const keyframes = [
        { transform: 'translate3d(0, 0, 0)' },
        { transform: `translate3d(0, ${exitDistance}px, 0)` },
      ]
      const options: KeyframeAnimationOptions = {
        duration,
        easing: 'cubic-bezier(0.5, 0, 0.82, 0.32)',
        fill: 'forwards',
      }
      const animations = [drag.handleEl, panel].map((element) =>
        element.animate(keyframes, options),
      )
      collapseExitAnimationsRef.current = animations
      void Promise.all(animations.map((animation) => animation.finished))
        .then(() => completeCollapseExit(drag))
        .catch(() => {})
    }

    function finishDrag(event: PointerEvent, commitCollapse: boolean) {
      const drag = draggingRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const metrics = collapseMetrics(event.clientY)
      const collapse = commitCollapse && metrics.armed
      draggingRef.current = null
      document.body.classList.remove('is-split-dragging')
      document.body.classList.remove('is-split-collapse-armed')

      if (!commitCollapse) {
        resetPullAnimation()
        callbacksRef.current.onSplitChange(clampMobileSplit(drag.startPercent))
        return
      }

      if (collapse) {
        animateCollapseExit(drag)
        return
      }

      const pull = collapsePullRef.current
      const deltaPercent =
        ((event.clientY - drag.startY) / drag.resizableHeight) * 100
      pull.rawPercent = drag.startPercent - deltaPercent
      pull.armed = metrics.armed
      setPullTarget(collapsePullTarget(metrics.distance, drag.resizableHeight))
      applyPullSplit()
      schedulePullAnimation()
    }

    function onUp(event: PointerEvent) {
      finishDrag(event, true)
    }

    function onCancel(event: PointerEvent) {
      finishDrag(event, false)
    }

    function onWindowBlur() {
      cancelDrag(true)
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
      for (const animation of collapseExitAnimationsRef.current) {
        animation.cancel()
      }
      collapseExitAnimationsRef.current = []
      collapseExitInProgressRef.current = false
      document.body.classList.remove('is-split-collapsing')
      cancelDrag(false)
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
        if (collapseExitInProgressRef.current) return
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
        if (
          event.button !== 0 ||
          draggingRef.current ||
          collapseExitInProgressRef.current
        ) {
          return
        }
        const body = bodyRef.current
        if (!body) return
        for (const animation of event.currentTarget.getAnimations()) {
          animation.cancel()
        }
        const panel = body.querySelector<HTMLElement>('.main-panel')
        if (panel) {
          for (const animation of panel.getAnimations()) animation.cancel()
        }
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
        const pull = collapsePullRef.current
        if (pull.frame !== null) {
          cancelAnimationFrame(pull.frame)
          pull.frame = null
        }
        pull.target = 0
        pull.current = 0
        pull.rawPercent = splitPercent
        pull.armed = false
        pull.startPullPercent = (COLLAPSE_PULL_START_PX / resizableHeight) * 100
        pull.velocity = 0
        pull.entryComplete = false
        pull.motion = null
        pull.lastFrameAt = null
        draggingRef.current = {
          pointerId: event.pointerId,
          startY: event.clientY,
          startPercent: splitPercent,
          resizableHeight,
          collapseArmed: false,
          handleEl: event.currentTarget,
          bodyEl: body,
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
