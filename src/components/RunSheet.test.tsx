import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { BlockGroup } from '../lib/tasks'
import { RunSheetContent } from './RunSheet'

const actEnvironment = globalThis as {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

describe('RunSheetContent', () => {
  it('closes from the X beside the plan time range', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            onClose={onClose}
            onEnd={() => {}}
            onGotDelayed={() => {}}
            onUpdateTask={() => {}}
            onEditTask={() => {}}
          />,
        )
      })

      const close = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close run details"]',
      )
      expect(close).not.toBeNull()
      expect(
        close?.previousElementSibling?.classList.contains(
          'run-sheet-plan-meta',
        ),
      ).toBe(true)

      act(() => {
        close?.click()
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})
