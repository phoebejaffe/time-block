import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { defaultPlan } from '../lib/tasks'
import { usePlan } from './usePlan'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function renderUsePlan() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  let current: ReturnType<typeof usePlan>
  function Probe() {
    current = usePlan()
    return null
  }
  act(() => root.render(<Probe />))
  return {
    get current() {
      return current!
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

describe('usePlan localEditRevision', () => {
  it('bumps for local mutations but not remote replacement', () => {
    const view = renderUsePlan()
    try {
      const initial = view.current.localEditRevision
      act(() => view.current.addGroup())
      const afterLocalEdit = view.current.localEditRevision
      expect(afterLocalEdit).toBeGreaterThan(initial)

      act(() => view.current.replacePlan(defaultPlan()))
      expect(view.current.localEditRevision).toBe(afterLocalEdit)
    } finally {
      view.unmount()
    }
  })

  it('does not treat calendar guest bookkeeping as a content edit', () => {
    const view = renderUsePlan()
    try {
      const groupId = view.current.plan.groups[0]!.id
      const revision = view.current.localEditRevision
      act(() =>
        view.current.setCalendarGuests(groupId, {
          'calendar-1': [{ name: 'Ada', email: 'ada@example.com' }],
        }),
      )
      expect(view.current.plan.groups[0]!.calendarGuests?.['calendar-1']).toHaveLength(1)
      expect(view.current.localEditRevision).toBe(revision)
    } finally {
      view.unmount()
    }
  })
})
