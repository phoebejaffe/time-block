import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { Task } from '../lib/tasks'
import { TaskFieldsForm } from './TaskFieldsForm'

const actEnvironment = globalThis as {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

function renderForm() {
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
})
