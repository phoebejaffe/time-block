import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@atlaskit/pragmatic-drag-and-drop-auto-scroll/element', () => ({
  autoScrollForElements: () => () => {},
}))
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: () => () => {},
}))

import { defaultBlockLibrary, type BlockGroup, type Task } from '../lib/tasks'
import { BlockGroupPanel } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date()
  anchor.setHours(9, 0, 0, 0)
  return {
    id: 'group-1',
    tasks: [
      { id: 'existing', title: 'Setup', durationMinutes: 15 },
    ],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function inputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function keyDown(element: Element, init: KeyboardEventInit) {
  element.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
  )
}

function renderPanel() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}

  function Harness() {
    const [groupValue, setGroupValue] = useState(group)
    const [editingId, setEditingId] = useState<string | null>(null)
    return (
      <BlockGroupPanel
        group={groupValue}
        collapsedLabel="Morning routine"
        canDeleteGroup={true}
        canMoveGroupUp={false}
        canMoveGroupDown={false}
        pushedEvents={[]}
        pushSnapshots={[]}
        editingId={editingId}
        onEditingIdChange={setEditingId}
        onInsertTask={(task: Task, index: number) => {
          setGroupValue((current) => {
            const tasks = [...current.tasks]
            tasks.splice(index, 0, task)
            return { ...current, tasks }
          })
        }}
        onUpdate={(task: Task) => {
          setGroupValue((current) => ({
            ...current,
            tasks: current.tasks.map((t) => (t.id === task.id ? task : t)),
          }))
        }}
        onRemove={(id) => {
          setGroupValue((current) => ({
            ...current,
            tasks: current.tasks.filter((t) => t.id !== id),
          }))
        }}
        onReorder={noop}
        onAnchorChange={noop}
        onDeleteGroup={noop}
        onDuplicateGroup={noop}
        onArchiveGroup={noop}
        onMoveGroupUp={noop}
        onMoveGroupDown={noop}
        onSaveCheckpoint={noop}
        onRevertToCheckpoint={noop}
        onSetGroupEnabled={noop}
        onOpenCommit={noop}
        onDeleteFromCalendar={noop}
        onTaskEditPreview={noop}
        onRenameGroup={noop}
        onSetGroupColor={noop}
        blockLibrary={defaultBlockLibrary()}
        onAddFromLibrary={noop}
        onAddToLibrary={noop}
      />
    )
  }

  act(() => {
    root.render(<Harness />)
  })
  return {
    container,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function titleInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Event name"]',
  )
  expect(input).not.toBeNull()
  return input!
}

function visibleTitles(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll('.task-card:not(.task-card-new)'),
  ).map((card) => {
    const editingInput = card.querySelector<HTMLInputElement>(
      'input[aria-label="Event name"]',
    )
    if (editingInput) return editingInput.value
    return card.querySelector('.task-title-text')?.textContent ?? ''
  })
}

describe('BlockGroupPanel custom-block rapid entry', () => {
  it('Cmd-Return saves a new custom block and opens the next one after it', () => {
    const view = renderPanel()
    try {
      const customButton = view.container.querySelector(
        'button[aria-label="Custom"]',
      )
      expect(customButton).not.toBeNull()
      click(customButton!)
      expect(visibleTitles(view.container)).toEqual(['Setup', ''])

      let input = titleInput(view.container)
      act(() => inputValue(input, 'First'))
      act(() => keyDown(input, { key: 'Enter', metaKey: true }))
      expect(visibleTitles(view.container)).toEqual(['Setup', 'First', ''])

      input = titleInput(view.container)
      act(() => inputValue(input, 'Second'))
      act(() => keyDown(input, { key: 'Enter', ctrlKey: true }))
      expect(visibleTitles(view.container)).toEqual([
        'Setup',
        'First',
        'Second',
        '',
      ])
    } finally {
      view.unmount()
    }
  })

  it('leaves a still-blank custom draft open when Cmd-Return is pressed', () => {
    const view = renderPanel()
    try {
      const customButton = view.container.querySelector(
        'button[aria-label="Custom"]',
      )
      expect(customButton).not.toBeNull()
      click(customButton!)
      const input = titleInput(view.container)
      act(() => keyDown(input, { key: 'Enter', metaKey: true }))
      expect(visibleTitles(view.container)).toEqual(['Setup', ''])
      expect(titleInput(view.container).value).toBe('')
    } finally {
      view.unmount()
    }
  })

  it('does not insert another block when Cmd-Return is used while editing an existing block', () => {
    const view = renderPanel()
    try {
      const main = view.container.querySelector('.task-card-main')
      expect(main).not.toBeNull()
      click(main!)
      const input = titleInput(view.container)
      expect(input.value).toBe('Setup')
      act(() => keyDown(input, { key: 'Enter', metaKey: true }))
      expect(visibleTitles(view.container)).toEqual(['Setup'])
    } finally {
      view.unmount()
    }
  })
})
