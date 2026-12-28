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

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function pointerDown(element: Element, clientY = 0) {
  const event = new Event('pointerdown', {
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

function pointerCancel(element: Element) {
  const event = new Event('pointercancel', {
    bubbles: true,
    cancelable: true,
  }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
  })
  act(() => {
    element.dispatchEvent(event)
  })
}

function openMorningFolder(container: HTMLElement) {
  const folder = [...container.querySelectorAll<HTMLButtonElement>('.add-library-folder-option')]
    .find((button) => button.textContent?.includes('Morning'))
  expect(folder).toBeDefined()
  click(folder!)
}

describe('AddToLibraryModal', () => {
  it('asks for a folder before showing insertion lines', () => {
    const view = renderModal()
    try {
      expect(view.container.textContent).toContain('Choose a folder')
      expect(view.container.textContent).toContain('Morning')
      expect(view.container.textContent).toContain('Work')
      expect(
        view.container.querySelectorAll('.add-library-insert-line'),
      ).toHaveLength(0)

      openMorningFolder(view.container)

      expect(view.container.textContent).toContain('where')
      expect(view.container.textContent).toContain('Plan block')
      expect(view.container.textContent).toContain('Wake')
      expect(view.container.textContent).toContain('Stretch')
      expect(
        view.container.querySelectorAll('.add-library-insert-line'),
      ).toHaveLength(3)
    } finally {
      view.unmount()
    }
  })

  it('inserts a copied block at the clicked line', () => {
    const view = renderModal()
    try {
      openMorningFolder(view.container)
      const line = view.container.querySelector<HTMLElement>(
        '[data-insertion-index="1"]',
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

  it('uses the closest insertion line while pressed and marks it active', () => {
    const view = renderModal()
    try {
      openMorningFolder(view.container)
      const lines = [
        ...view.container.querySelectorAll<HTMLButtonElement>(
          '.add-library-insert-line',
        ),
      ]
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
      const list = view.container.querySelector<HTMLElement>(
        '.add-library-placement-list',
      )
      expect(list).not.toBeNull()
      pointerDown(list!, 66)

      expect(lines[2]!.classList.contains('is-active')).toBe(true)
      expect(lines[0]!.classList.contains('is-active')).toBe(false)
      pointerCancel(list!)
      expect(lines[2]!.classList.contains('is-active')).toBe(false)
    } finally {
      view.unmount()
    }
  })
})
