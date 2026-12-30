import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { Task } from '../lib/tasks'
import { TaskFieldsForm } from './TaskFieldsForm'

function renderForm(
  overrides: Partial<ComponentProps<typeof TaskFieldsForm>> = {},
) {
  const applied: Omit<Task, 'id'>[] = []
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <TaskFieldsForm
        initialTitle="Focus"
        initialDuration={45}
        onApply={(draft) => applied.push(draft)}
        onClose={() => {}}
        {...overrides}
      />,
    )
  })
  return {
    container,
    applied,
    cleanup() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function minutesInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Duration minutes"]',
  )
  expect(input).not.toBeNull()
  return input!
}

function inputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('TaskFieldsForm alarm issues', () => {
  it('hides the Add alarm bell once the block has an alarm', () => {
    const empty = renderForm()
    try {
      const button = empty.container.querySelector('.task-form-chip')
      expect(button?.textContent).toContain('Add alarm')
      expect(button?.querySelector('svg')).not.toBeNull()
    } finally {
      empty.cleanup()
    }

    const withAlarm = renderForm({
      initialAlarms: [{ id: 'first', pin: 'start', offsetMinutes: 0 }],
    })
    try {
      const button = withAlarm.container.querySelector('.task-form-chip')
      expect(button?.textContent).toContain('Add alarm')
      expect(button?.querySelector('svg')).toBeNull()
    } finally {
      withAlarm.cleanup()
    }
  })

  it('shows a warning when an alarm fires after the plan has ended', () => {
    const view = renderForm({
      initialAlarms: [{ id: 'late', pin: 'end', offsetMinutes: 10 }],
      alarmIssues: () =>
        new Map([['late', [{ kind: 'after-plan-end' as const }]]]),
    })
    try {
      expect(view.container.textContent).toContain(
        'This alarm fires after the plan has ended',
      )
    } finally {
      view.cleanup()
    }
  })

  it('marks the collapsed alarm summary only when an alarm has an issue', () => {
    const initialAlarms = [
      { id: 'first', pin: 'start' as const, offsetMinutes: 0 },
      { id: 'second', pin: 'end' as const, offsetMinutes: 0 },
    ]
    const healthy = renderForm({
      initialAlarms,
      alarmIssues: () => new Map(),
    })
    try {
      const toggle = healthy.container.querySelector(
        '.task-form-alarms-toggle',
      )
      expect(toggle?.classList.contains('has-issue')).toBe(false)
      expect(toggle?.querySelector('.task-form-alarms-warning')).toBeNull()
    } finally {
      healthy.cleanup()
    }

    const withIssue = renderForm({
      initialAlarms,
      alarmIssues: () =>
        new Map([['second', [{ kind: 'after-plan-end' as const }]]]),
    })
    try {
      const toggle = withIssue.container.querySelector(
        '.task-form-alarms-toggle',
      )
      expect(toggle?.classList.contains('has-issue')).toBe(true)
      const warning = toggle?.querySelector('.task-form-alarms-warning')
      expect(warning).not.toBeNull()
      expect(warning?.getAttribute('aria-label')).toContain(
        'This alarm fires after the plan has ended',
      )

      act(() => {
        toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(
        withIssue.container.querySelector('.task-form-alarms-warning'),
      ).toBeNull()
    } finally {
      withIssue.cleanup()
    }
  })
})

describe('TaskFieldsForm live duration editing', () => {
  it('applies typed duration changes while the field remains focused', () => {
    const view = renderForm()
    try {
      const input = minutesInput(view.container)
      act(() => {
        input.focus()
        inputValue(input, '4')
      })
      expect(view.applied.at(-1)?.durationMinutes).toBe(4)
      expect(document.activeElement).toBe(input)
    } finally {
      view.cleanup()
    }
  })

  it('applies arrow-key duration nudges while the field remains focused', () => {
    const view = renderForm()
    try {
      const input = minutesInput(view.container)
      act(() => {
        input.focus()
      })
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
        )
      })
      expect(view.applied.at(-1)?.durationMinutes).toBe(50)
      expect(document.activeElement).toBe(input)
    } finally {
      view.cleanup()
    }
  })

  it('keeps the last valid duration while a field is blanked for typing', () => {
    const view = renderForm()
    try {
      const input = minutesInput(view.container)
      act(() => {
        input.focus()
        inputValue(input, '')
      })
      expect(view.applied).toEqual([])

      act(() => {
        inputValue(input, '5')
      })
      expect(view.applied.at(-1)?.durationMinutes).toBe(5)
    } finally {
      view.cleanup()
    }
  })

  it('does not double-apply the live duration when closing', () => {
    const view = renderForm()
    try {
      const input = minutesInput(view.container)
      act(() => {
        input.focus()
        inputValue(input, '30')
      })
      const count = view.applied.length
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        )
      })
      expect(view.applied.length).toBe(count)
    } finally {
      view.cleanup()
    }
  })

  it('blurs a focused field when Done closes the editor', () => {
    let closed = false
    const view = renderForm({
      onClose: () => {
        closed = true
      },
    })
    try {
      const input = minutesInput(view.container)
      let blurCount = 0
      input.addEventListener('blur', () => {
        blurCount += 1
      })
      act(() => {
        input.focus()
      })
      expect(document.activeElement).toBe(input)

      const done = [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Done',
      )
      expect(done).toBeDefined()
      act(() => {
        done!.click()
      })

      expect(closed).toBe(true)
      expect(blurCount).toBe(1)
      expect(document.activeElement).not.toBe(input)
    } finally {
      view.cleanup()
    }
  })
})
