import { useCallback, useEffect, useRef } from 'react'

/**
 * Publishes --run-dock-top on :root — px from the viewport bottom to the
 * dock's top edge, including the alarms peek — so the plan-list scroll
 * spacer and floating chrome clear the tray by an exact gap. The compact
 * variant freezes while the sheet is expanded so the plan lane keeps its
 * ambient-tray geometry underneath the scrim.
 */
export function useRunDockMetrics() {
  const observerRef = useRef<ResizeObserver | null>(null)

  const dockRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!el) {
      document.documentElement.style.removeProperty('--run-dock-top')
      document.documentElement.style.removeProperty('--run-dock-compact-top')
      return
    }
    const publish = () => {
      const px = window.innerHeight - el.getBoundingClientRect().top
      document.documentElement.style.setProperty(
        '--run-dock-top',
        `${px.toFixed(1)}px`,
      )
      if (!el.querySelector('.run-tray.is-expanded')) {
        document.documentElement.style.setProperty(
          '--run-dock-compact-top',
          `${px.toFixed(1)}px`,
        )
      }
    }
    publish()
    observerRef.current = new ResizeObserver(publish)
    observerRef.current.observe(el)
  }, [])

  useEffect(
    () => () => {
      observerRef.current?.disconnect()
      document.documentElement.style.removeProperty('--run-dock-top')
      document.documentElement.style.removeProperty('--run-dock-compact-top')
    },
    [],
  )

  return dockRef
}
