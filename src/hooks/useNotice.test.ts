import { act, createElement, StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNotice } from './useNotice'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function renderAutoShownNotice(progressMs: number) {
  let current!: ReturnType<typeof useNotice>
  let shown = false
  function Harness() {
    const noticeApi = useNotice()
    current = noticeApi
    const { show } = noticeApi
    useEffect(() => {
      // Mirrors the app-update effect: StrictMode replays the effect, but the
      // one-shot update check means only the first pass shows the notice.
      if (shown) return
      shown = true
      show('success', 'App updated', { progressMs })
    }, [show])
    return null
  }

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(createElement(StrictMode, null, createElement(Harness)))
  })
  return {
    get current() {
      return current
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

const mounted: ReturnType<typeof renderAutoShownNotice>[] = []

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
  vi.useRealTimers()
})

describe('useNotice', () => {
  it('still auto-dismisses a timed notice shown from an effect in StrictMode', () => {
    vi.useFakeTimers()
    const view = renderAutoShownNotice(1_000)
    mounted.push(view)

    expect(view.current.notice?.text).toBe('App updated')

    act(() => {
      vi.advanceTimersByTime(900)
    })
    expect(view.current.notice?.text).toBe('App updated')

    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(view.current.notice).toBeNull()
  })
})
