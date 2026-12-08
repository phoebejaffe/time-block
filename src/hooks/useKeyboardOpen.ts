import { useEffect, useState } from 'react'
import { isIOS } from '../lib/platform'

/**
 * True while a software keyboard is covering a meaningful chunk of the
 * viewport. The layout viewport doesn't shrink when the keyboard opens, but
 * the visual viewport does — WKWebView included. On non-touch desktops this
 * stays off, so pinch-zoom can't trigger it.
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!isIOS() && navigator.maxTouchPoints === 0) return
    const vv = window.visualViewport
    if (!vv) return
    const update = () => {
      setOpen(window.innerHeight - vv.height > 150)
    }
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    update()
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])

  return open
}
