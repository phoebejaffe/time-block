import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'

/** Slides the mobile separator and bottom calendar pane up into place as
    one surface after the floating Calendar button reopens them. */
export function useMobileCalendarEntryAnimation({
  bodyRef,
  enabled,
  visible,
}: {
  bodyRef: RefObject<HTMLElement | null>
  enabled: boolean
  visible: boolean
}) {
  const [entryNonce, setEntryNonce] = useState(0)
  const requestEntryAnimation = useCallback(() => {
    setEntryNonce((current) => current + 1)
  }, [])

  useLayoutEffect(() => {
    if (entryNonce === 0 || !enabled || !visible) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const body = bodyRef.current
    const split = body?.querySelector<HTMLElement>('.mobile-split')
    const panel = body?.querySelector<HTMLElement>('.main-panel')
    if (!split || !panel) return

    const splitTop = split.getBoundingClientRect().top
    const entryDistance = Math.max(18, window.innerHeight - splitTop + 1)
    const duration = Math.min(340, Math.max(250, entryDistance * 0.5))
    const keyframes = [
      { transform: `translate3d(0, ${entryDistance}px, 0)` },
      { transform: 'translate3d(0, 0, 0)' },
    ]
    const options: KeyframeAnimationOptions = {
      duration,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
    }
    const animations = [split, panel].map((element) =>
      element.animate(keyframes, options),
    )

    return () => {
      for (const animation of animations) animation.cancel()
    }
  }, [bodyRef, enabled, entryNonce, visible])

  return requestEntryAnimation
}
