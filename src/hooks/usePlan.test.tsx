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

describe('usePlan', () => {
  it('gives the replacement group a fresh id when removing the last group', () => {
    const view = renderUsePlan()
    try {
      const removedId = view.current.plan.groups[0]!.id
      act(() => view.current.removeGroup(removedId))

      expect(view.current.plan.groups).toHaveLength(1)
      expect(view.current.plan.groups[0]!.id).not.toBe(removedId)
    } finally {
      view.unmount()
    }
  })
})

describe('usePlan lastBlockEditAt', () => {
  it('tracks local block mutations without treating sync as an edit', () => {
    const view = renderUsePlan()
    try {
      expect(view.current.lastBlockEditAt).toBeNull()
      const groupId = view.current.plan.groups[0]!.id

      act(() =>
        view.current.insertTaskAt(
          groupId,
          { id: 'task-1', title: 'Focus', durationMinutes: 30 },
          0,
        ),
      )
      const editedAt = view.current.lastBlockEditAt
      expect(typeof editedAt).toBe('number')

      act(() => view.current.setGroupName(groupId, 'Morning'))
      expect(view.current.lastBlockEditAt).toBe(editedAt)

      act(() => view.current.replacePlan(defaultPlan()))
      expect(view.current.lastBlockEditAt).toBe(editedAt)

      act(() => view.current.clear())
      expect(view.current.lastBlockEditAt).toBeNull()
    } finally {
      view.unmount()
    }
  })
})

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

describe('usePlan local edit pacing', () => {
  it('classifies event text, numeric, structural, and non-event edits', () => {
    const view = renderUsePlan()
    try {
      const groupId = view.current.plan.groups[0]!.id
      const task = { id: 'task-1', title: 'Focus', durationMinutes: 30 }

      act(() => view.current.insertTaskAt(groupId, task, 0))
      expect(view.current.localEditPace).toBe('instant')

      act(() =>
        view.current.updateTask(groupId, { ...task, title: 'Focus deeply' }),
      )
      expect(view.current.localEditPace).toBe('text')

      act(() =>
        view.current.updateTask(groupId, {
          ...task,
          title: 'Focus deeply',
          note: 'Bring keys',
        }),
      )
      expect(view.current.localEditPace).toBe('text')

      act(() =>
        view.current.updateTask(groupId, {
          ...task,
          title: 'Focus deeply',
          note: 'Bring keys',
          durationMinutes: 45,
        }),
      )
      expect(view.current.localEditPace).toBe('number')

      act(() =>
        view.current.updateTask(groupId, {
          ...task,
          title: 'Focus deeply',
          note: 'Bring keys',
          durationMinutes: 45,
          disabled: true,
        }),
      )
      expect(view.current.localEditPace).toBe('instant')

      act(() =>
        view.current.updateTask(groupId, {
          ...task,
          title: 'Focus deeply',
          note: 'Bring keys',
          durationMinutes: 45,
          disabled: true,
          color: '#ff0000',
        }),
      )
      expect(view.current.localEditPace).toBe('none')
    } finally {
      view.unmount()
    }
  })

  it('marks alarm-only and plan-name edits as non-event pacing', () => {
    const view = renderUsePlan()
    try {
      const groupId = view.current.plan.groups[0]!.id
      const task = { id: 'task-1', title: 'Focus', durationMinutes: 30 }
      act(() => view.current.insertTaskAt(groupId, task, 0))

      act(() =>
        view.current.updateTask(groupId, {
          ...task,
          alarms: [{ id: 'alarm-1', pin: 'start', offsetMinutes: 5 }],
        }),
      )
      expect(view.current.localEditPace).toBe('none')

      act(() => view.current.setGroupName(groupId, 'Morning'))
      expect(view.current.localEditPace).toBe('none')
    } finally {
      view.unmount()
    }
  })

  it('uses explicit anchor pacing and one-second duration helper pacing', () => {
    const view = renderUsePlan()
    try {
      const groupId = view.current.plan.groups[0]!.id
      const anchor = view.current.plan.groups[0]!.anchor
      const later = new Date(new Date(anchor.at).getTime() + 15 * 60_000)

      act(() =>
        view.current.setAnchor(
          groupId,
          { ...anchor, at: later.toISOString() },
          { editPace: 'number' },
        ),
      )
      expect(view.current.localEditPace).toBe('number')

      act(() => view.current.setTaskDuration(groupId, 'missing-task', 45))
      expect(view.current.localEditPace).toBe('number')

      act(() =>
        view.current.setAnchor(
          groupId,
          { ...anchor, kind: anchor.kind === 'start' ? 'end' : 'start' },
          { editPace: 'none' },
        ),
      )
      expect(view.current.localEditPace).toBe('none')
    } finally {
      view.unmount()
    }
  })
})
