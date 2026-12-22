import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppOpenRevision } from './useAppOpenRevision'

const capacitorApp = vi.hoisted(() => ({
  listeners: [] as Array<(state: { isActive: boolean }) => void>,
  remove: vi.fn(async () => {}),
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(
      async (
        _event: string,
        callback: (state: { isActive: boolean }) => void,
      ) => {
        capacitorApp.listeners.push(callback)
        return { remove: capacitorApp.remove }
      },
    ),
  },
}))

function RevisionProbe({ active }: { active: boolean }) {
  const revision = useAppOpenRevision(active)
  return <output data-testid="revision">{revision}</output>
}

function renderProbe(active: boolean) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = (nextActive: boolean) => {
    act(() => {
      root.render(<RevisionProbe active={nextActive} />)
    })
  }
  render(active)
  return {
    container,
    render,
    revision() {
      return Number(
        container.querySelector<HTMLOutputElement>('[data-testid="revision"]')
          ?.textContent,
      )
    },
    async unmount() {
      await act(async () => {
        root.unmount()
        await Promise.resolve()
      })
      container.remove()
    },
  }
}

describe('useAppOpenRevision', () => {
  beforeEach(() => {
    capacitorApp.listeners.length = 0
    capacitorApp.remove.mockClear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays dormant while inactive and increments when the app first becomes presentable', () => {
    const view = renderProbe(false)
    try {
      expect(view.revision()).toBe(0)
      expect(capacitorApp.listeners).toHaveLength(0)

      view.render(true)
      expect(view.revision()).toBe(1)
    } finally {
      void view.unmount()
    }
  })

  it('coalesces the focus and visibility events fired by one reopen', () => {
    const view = renderProbe(true)
    try {
      expect(view.revision()).toBe(1)

      vi.setSystemTime(new Date('2026-12-22T12:00:01Z'))
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
        window.dispatchEvent(new Event('focus'))
      })
      expect(view.revision()).toBe(2)

      vi.setSystemTime(new Date('2026-12-22T12:00:02Z'))
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(view.revision()).toBe(3)
    } finally {
      void view.unmount()
    }
  })

  it('increments for a native app activation even when the webview visibility event is unavailable', async () => {
    const view = renderProbe(true)
    try {
      await act(async () => Promise.resolve())
      expect(view.revision()).toBe(1)
      expect(capacitorApp.listeners).toHaveLength(1)

      vi.setSystemTime(new Date('2026-12-22T12:00:02Z'))
      act(() => {
        capacitorApp.listeners[0]?.({ isActive: true })
      })
      expect(view.revision()).toBe(2)
    } finally {
      await view.unmount()
    }
  })
})
