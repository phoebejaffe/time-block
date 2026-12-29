import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import {
  createSavedBlock,
  createTask,
  type BlockLibrary,
} from '../lib/tasks'
import { AddToLibraryModal } from './AddToLibraryModal'

function library(): BlockLibrary {
  return {
    updatedAt: '2026-12-28T00:00:00.000Z',
    categories: [
      {
        id: 'morning',
        name: 'Morning',
        blocks: [
          createSavedBlock({ id: 'wake', title: 'Wake', durationMinutes: 15 }),
          createSavedBlock({ id: 'stretch', title: 'Stretch', durationMinutes: 10 }),
        ],
      },
      {
        id: 'work',
        name: 'Work',
        blocks: [
          createSavedBlock({ id: 'email', title: 'Email', durationMinutes: 20 }),
        ],
      },
    ],
  }
}

function renderModal() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  const onClose = vi.fn()
  const onShowNotice = vi.fn()
  act(() => {
    root.render(
      <AddToLibraryModal
        task={createTask({
          title: 'Plan block',
          durationMinutes: 25,
          note: 'bring headphones',
        })}
        library={library()}
        onChange={onChange}
        onClose={onClose}
        onShowNotice={onShowNotice}
      />,
    )
  })
  return {
    container,
    onChange,
    onClose,
    onShowNotice,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function click(element: Element, clientY = 0) {
  const event = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
  })
  Object.defineProperties(event, {
    clientX: { value: 20 },
    clientY: { value: clientY },
  })
  act(() => {
    element.dispatchEvent(event)
  })
}

function pointerEvent(type: string, element: Element, clientY: number) {
  const event = new Event(type, {
    bubbles: true,
    cancelable: true,
  }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    button: { value: 0 },
    buttons: { value: 1 },
    clientX: { value: 20 },
    clientY: { value: clientY },
  })
  act(() => {
    element.dispatchEvent(event)
  })
}

function pointerDown(element: Element, clientY = 0) {
  pointerEvent('pointerdown', element, clientY)
}

function pointerMove(element: Element, clientY = 0) {
  pointerEvent('pointermove', element, clientY)
}

function pointerCancel(element: Element) {
  pointerEvent('pointercancel', element, 0)
}

function categoryList(container: HTMLElement, categoryId: string) {
  return container.querySelector<HTMLElement>(`[data-category-id="${categoryId}"]`)
}

function categoryLines(container: HTMLElement, categoryId: string) {
  return [
    ...(categoryList(container, categoryId)?.querySelectorAll<HTMLButtonElement>(
      '.add-library-insert-line',
    ) ?? []),
  ]
}

function mockLinePositions(lines: HTMLButtonElement[]) {
  lines.forEach((line, index) => {
    line.getBoundingClientRect = () =>
      ({
        x: 0,
        y: index * 40,
        top: index * 40,
        bottom: index * 40 + 10,
        left: 0,
        right: 100,
        width: 100,
        height: 10,
        toJSON: () => ({}),
      }) as DOMRect
  })
}

describe('AddToLibraryModal', () => {
  it('shows the full library with expandable folders and insertion lines', () => {
    const view = renderModal()
    try {
      expect(view.container.textContent).toContain('Choose where')
      expect(view.container.textContent).toContain(
        'Click the blue line to place the block in the list.',
      )
      expect(
        view.container.querySelector('.add-library-task-label')?.textContent,
      ).toBe('Plan block')
      expect(view.container.textContent).toContain('Morning')
      expect(view.container.textContent).toContain('Work')
      expect(categoryLines(view.container, 'morning')).toHaveLength(3)
      expect(categoryLines(view.container, 'work')).toHaveLength(2)

      const morningToggle = [
        ...view.container.querySelectorAll<HTMLButtonElement>(
          '.add-library-category-toggle',
        ),
      ].find((button) => button.textContent?.includes('Morning'))
      expect(morningToggle).toBeDefined()
      expect(morningToggle!.getAttribute('aria-expanded')).toBe('true')
      click(morningToggle!)

      expect(morningToggle!.getAttribute('aria-expanded')).toBe('false')
      expect(categoryList(view.container, 'morning')).toBeNull()
      expect(categoryLines(view.container, 'work')).toHaveLength(2)

      click(morningToggle!)
      expect(categoryLines(view.container, 'morning')).toHaveLength(3)
    } finally {
      view.unmount()
    }
  })

  it('inserts a copied block at the clicked line', () => {
    const view = renderModal()
    try {
      const line = view.container.querySelector<HTMLElement>(
        '[data-insertion-category-id="morning"][data-insertion-index="1"]',
      )
      expect(line).not.toBeNull()
      click(line!)

      expect(view.onClose).toHaveBeenCalledTimes(1)
      expect(view.onShowNotice).toHaveBeenCalledWith('Added to block library.')
      expect(view.onChange).toHaveBeenCalledTimes(1)
      const next = view.onChange.mock.calls[0]![0] as BlockLibrary
      const blocks = next.categories[0]!.blocks
      expect(blocks.map((block) => block.title)).toEqual([
        'Wake',
        'Plan block',
        'Stretch',
      ])
      expect(blocks[1]).toMatchObject({
        durationMinutes: 25,
        note: 'bring headphones',
      })
      expect(blocks[1]!.id).not.toBe('wake')
      expect(blocks[1]!.id).not.toBe('stretch')
      expect(next.categories[1]!.blocks.map((block) => block.title)).toEqual([
        'Email',
      ])
    } finally {
      view.unmount()
    }
  })

  it('highlights the closest insertion line on hover before press', () => {
    const view = renderModal()
    try {
      const list = categoryList(view.container, 'morning')
      expect(list).not.toBeNull()
      const lines = categoryLines(view.container, 'morning')
      mockLinePositions(lines)

      pointerMove(list!, 66)
      expect(lines[2]!.classList.contains('is-hovered')).toBe(true)
      expect(lines[2]!.classList.contains('is-active')).toBe(false)
      expect(lines[0]!.classList.contains('is-hovered')).toBe(false)

      pointerCancel(list!)
      expect(lines[2]!.classList.contains('is-hovered')).toBe(false)
    } finally {
      view.unmount()
    }
  })

  it('uses the closest insertion line while pressed and marks it active', () => {
    const view = renderModal()
    try {
      const list = categoryList(view.container, 'morning')
      expect(list).not.toBeNull()
      const lines = categoryLines(view.container, 'morning')
      mockLinePositions(lines)

      pointerDown(list!, 66)
      expect(lines[2]!.classList.contains('is-active')).toBe(true)
      expect(lines[0]!.classList.contains('is-active')).toBe(false)

      pointerCancel(list!)
      expect(lines[2]!.classList.contains('is-active')).toBe(false)
    } finally {
      view.unmount()
    }
  })

  it('inserts at the closest line when the list itself is clicked', () => {
    const view = renderModal()
    try {
      const list = categoryList(view.container, 'morning')
      expect(list).not.toBeNull()
      mockLinePositions(categoryLines(view.container, 'morning'))

      click(list!, 66)
      const next = view.onChange.mock.calls[0]![0] as BlockLibrary
      expect(next.categories[0]!.blocks.map((block) => block.title)).toEqual([
        'Wake',
        'Stretch',
        'Plan block',
      ])
    } finally {
      view.unmount()
    }
  })
})
