import { act } from 'react'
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

import { defaultBlockLibrary, type BlockGroup } from '../lib/tasks'
import { BlockGroupPanel } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date()
  anchor.setHours(9, 0, 0, 0)
  return {
    id: 'group-1',
    name: 'Morning routine',
    tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function renderPanel({
  groupValue = group(),
  onRenameGroup = vi.fn(),
}: {
  groupValue?: BlockGroup
  onRenameGroup?: (name: string) => void
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}
  act(() => {
    root.render(
      <BlockGroupPanel
        group={groupValue}
        collapsedLabel="Morning routine"
        canDeleteGroup={true}
        canMoveGroupUp={false}
        canMoveGroupDown={false}
        pushedEvents={[]}
        pushSnapshots={[]}
        editingId={null}
        onEditingIdChange={noop}
        onInsertTask={noop}
        onUpdate={noop}
        onRemove={noop}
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
        onRenameGroup={onRenameGroup}
        onSetGroupColor={noop}
        blockLibrary={defaultBlockLibrary()}
        onAddFromLibrary={noop}
        onAddToLibrary={noop}
      />,
    )
  })
  return {
    container,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function click(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set
    setValue?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('BlockGroupPanel inline plan renaming', () => {
  it('opens beside the plan name and saves with Enter', () => {
    const onRenameGroup = vi.fn()
    const view = renderPanel({ onRenameGroup })
    try {
      const editButton = view.container.querySelector('.plan-name-edit-trigger')!
      click(editButton)

      const input = view.container.querySelector<HTMLInputElement>('.plan-name-input')!
      expect(input.value).toBe('Morning routine')
      expect(view.container.querySelector('.plan-name-save')).not.toBeNull()

      typeInto(input, 'Deep work morning')
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        )
      })

      expect(onRenameGroup).toHaveBeenCalledWith('Deep work morning')
      expect(view.container.querySelector('.plan-name-editor')).toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('saves with the primary check button', () => {
    const onRenameGroup = vi.fn()
    const view = renderPanel({ onRenameGroup })
    try {
      click(view.container.querySelector('.plan-name-edit-trigger')!)
      const input = view.container.querySelector<HTMLInputElement>('.plan-name-input')!
      typeInto(input, 'Reset afternoon')

      click(view.container.querySelector('.plan-name-save')!)

      expect(onRenameGroup).toHaveBeenCalledWith('Reset afternoon')
      expect(view.container.querySelector('.plan-name-editor')).toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('offers inline renaming for a collapsed plan', () => {
    const view = renderPanel({ groupValue: group({ enabled: false }) })
    try {
      expect(view.container.querySelector('.block-group-collapsed-title')).not.toBeNull()
      expect(view.container.querySelector('.plan-name-edit-trigger')).not.toBeNull()
    } finally {
      view.unmount()
    }
  })
})
