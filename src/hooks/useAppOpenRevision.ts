import { useEffect, useRef, useState } from 'react'
import { App } from '@capacitor/app'

const OPEN_EVENT_DEDUPE_MS = 400

export function useAppOpenRevision(active: boolean): number {
  const [revision, setRevision] = useState(0)
  const lastOpenAtRef = useRef(Number.NEGATIVE_INFINITY)

  useEffect(() => {
    if (!active) return

    let cancelled = false
    let appListener: { remove: () => Promise<void> } | null = null

    const markOpen = (force = false) => {
      if (!force && document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastOpenAtRef.current < OPEN_EVENT_DEDUPE_MS) return
      lastOpenAtRef.current = now
      setRevision((current) => current + 1)
    }

    const onVisibilityChange = () => markOpen()
    const onFocus = () => markOpen()

    markOpen()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    void App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) markOpen(true)
    })
      .then((handle) => {
        if (cancelled) void handle.remove().catch(() => {})
        else appListener = handle
      })
      .catch(() => {})

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
      if (appListener) void appListener.remove().catch(() => {})
    }
  }, [active])

  return revision
}
