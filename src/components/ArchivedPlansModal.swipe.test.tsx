import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLAN_SWIPE_EXIT_MS } from '../lib/planSwipe'
import {
  addArchivedPlan,
  defaultPlanArchive,
  type ArchivedPlan,
  type PlanArchive,
  type PlanArchiveUpdate,
} from '../lib/planArchive'
import { ArchivedPlansModal } from './ArchivedPlansModal'

function archivedPlan(): ArchivedPlan {
  return {
    id: 'archived-plan-1',
    name: 'Exam week',
    tasks: [{ title: 'Write spec', durationMinutes: 30 }],
    anchor: { kind: 'start', at: new Date().toISOString() },
    archivedAt: new Date().toISOString(),
  }
}

function renderModal() {
  const plan = archivedPlan()
  const archive = addArchivedPlan(defaultPlanArchive(), plan)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  act(() => {
    root.render(
      <ArchivedPlansModal
        archive={archive}
        onChange={onChange}
        onAddToHome={() => {}}
        onClose={() => {}}
      />,
    )
  })
  return {
    archive,
    container,
    onChange,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function pointerEvent(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'touch' },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    clientX: { value: x },
    clientY: { value: y },
  })
  return event
}

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
) {
  act(() => {
    target.dispatchEvent(pointerEvent(type, x, y))
  })
}

function swipe(target: Element, points: Array<[number, number]>) {
  const [first, ...rest] = points
  dispatchPointer(target, 'pointerdown', first![0], first![1])
  for (const [x, y] of rest) {
    dispatchPointer(document, 'pointermove', x, y)
  }
  const last = points[points.length - 1]!
  dispatchPointer(document, 'pointerup', last[0], last[1])
}

function flushSwipeExit() {
  act(() => {
    vi.advanceTimersByTime(PLAN_SWIPE_EXIT_MS)
  })
}

function applyChange(
  archive: PlanArchive,
  update: PlanArchiveUpdate,
): PlanArchive {
  return typeof update === 'function' ? update(archive) : update
}

describe('ArchivedPlansModal swipe to delete', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reveals Delete after a short swipe and deletes after the exit animation when tapped', () => {
    const view = renderModal()
    try {
      const row = view.container.querySelector('.archived-plan-row')!
      swipe(row, [[300, 40], [260, 42], [230, 43]])

      expect(row.className).toContain('plan-swipe-is-open')
      const action = view.container.querySelector<HTMLButtonElement>(
        '.plan-swipe-action-button',
      )!
      expect(action.textContent).toBe('Delete')
      expect(view.onChange).not.toHaveBeenCalled()

      dispatchPointer(action, 'pointerdown', 300, 40)
      act(() => {
        action.click()
      })
      expect(row.className).toContain('plan-swipe-is-committing')
      expect(view.onChange).not.toHaveBeenCalled()

      flushSwipeExit()
      expect(view.onChange).toHaveBeenCalledTimes(1)
      const [update, options] = view.onChange.mock.calls[0]!
      expect(options).toEqual({ allowDestructive: true })
      const next = applyChange(view.archive, update)
      expect(next.folders.flatMap((folder) => folder.plans)).toHaveLength(0)
    } finally {
      view.unmount()
    }
  })

  it('deletes directly after a full swipe', () => {
    const view = renderModal()
    try {
      const row = view.container.querySelector('.archived-plan-row')!
      swipe(row, [[300, 40], [190, 42], [80, 43]])

      expect(row.className).toContain('plan-swipe-is-committing')
      expect(view.onChange).not.toHaveBeenCalled()
      flushSwipeExit()
      expect(view.onChange).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })
})
