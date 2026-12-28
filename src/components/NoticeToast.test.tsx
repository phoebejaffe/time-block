import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { notice as makeNotice, type Notice } from '../lib/notice'
import { NoticeToast } from './NoticeToast'

function renderToast(notice: Notice, onDismiss: () => void) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(<NoticeToast notice={notice} onDismiss={onDismiss} />)
  })
  return {
    container,
    cleanup() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

function dismissButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Dismiss notification"]',
  )
  expect(button).not.toBeNull()
  return button!
}

describe('NoticeToast', () => {
  it('shows a dismiss button for success, error, and info notices', () => {
    for (const kind of ['success', 'error', 'info'] as const) {
      const view = renderToast(makeNotice(kind, `${kind} message`), vi.fn())
      try {
        expect(dismissButton(view.container).textContent).toBe('×')
      } finally {
        view.cleanup()
      }
    }
  })

  it('shows a dismiss button alongside actions and progress', () => {
    const view = renderToast(
      makeNotice('info', 'Syncing', {
        actionLabel: 'Undo',
        onAction: vi.fn(),
        persist: true,
        progress: { current: 2, total: 5 },
      }),
      vi.fn(),
    )
    try {
      expect(dismissButton(view.container)).toBeDefined()
      expect(view.container.querySelector('.notice-toast-action')).not.toBeNull()
      expect(view.container.querySelector('[role="progressbar"]')).not.toBeNull()
    } finally {
      view.cleanup()
    }
  })

  it('calls onDismiss when the dismiss button is clicked', () => {
    const onDismiss = vi.fn()
    const view = renderToast(makeNotice('success', 'Saved'), onDismiss)
    try {
      act(() => {
        dismissButton(view.container).click()
      })
      expect(onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      view.cleanup()
    }
  })
})
