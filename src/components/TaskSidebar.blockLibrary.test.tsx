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

import {
  createSavedBlock,
  type BlockGroup,
  type BlockLibrary,
} from '../lib/tasks'
import { defaultPlanArchive } from '../lib/planArchive'
import { defaultUserSettings } from '../lib/userSettings'
import { TaskSidebar } from './TaskSidebar'

const noop = () => {}

function group(id: string): BlockGroup {
  const anchor = new Date('2026-12-28T09:00:00')
  return {
    id,
    tasks: [{ id: 'task-1', title: 'Existing block', durationMinutes: 30 }],
    anchor: { kind: 'start', at: anchor.toISOString() },
  }
}

function library(): BlockLibrary {
  return {
    updatedAt: '2026-12-28T00:00:00.000Z',
    categories: [
      {
        id: 'morning',
        name: 'Morning',
        blocks: [createSavedBlock({ title: 'Wake', durationMinutes: 15 })],
      },
    ],
  }
}

function renderSidebar() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)

  function Harness() {
    const [groupsValue] = useState<BlockGroup[]>([group('group-1')])
    const [blockLibrary, setBlockLibrary] = useState(library)
    return (
      <TaskSidebar
        groups={groupsValue}
        canDeleteGroup={true}
        writableCalendars={[]}
        onInsertTask={noop}
        onAddBlocks={noop}
        onUpdate={noop}
        onRemove={noop}
        onReorder={noop}
        onAnchorChange={noop}
        onDeleteGroup={noop}
        onDuplicateGroup={noop}
        onArchiveGroup={noop}
        onMoveGroup={noop}
        onSaveCheckpoint={noop}
        onRevertToCheckpoint={noop}
        onAddGroup={() => 'group-2'}
        onSetGroupEnabled={noop}
        onSetGroupName={noop}
        onSetGroupColor={noop}
        onCommit={async () => true}
        onDeleteFromCalendar={async () => {}}
        onTaskEditPreview={noop}
        editingId={null}
        onEditingIdChange={noop}
        executingGroupId={null}
        targetCalendarId=""
        onTargetCalendarChange={noop}
        pushedEvents={[]}
        pushSnapshots={[]}
        calendarAutoSyncs={[]}
        settings={defaultUserSettings()}
        blockLibrary={blockLibrary}
        onReplaceBlockLibrary={setBlockLibrary}
        planArchive={defaultPlanArchive()}
        onReplacePlanArchive={noop}
        onAddArchivedToHome={() => 'archived'}
        savedCalendarUsers={[]}
        onReplaceSavedCalendarUsers={noop}
        plan={{ groups: groupsValue }}
        accountDeletion={{ phase: 'idle' }}
        accountDeletionLocked={false}
        onPreflightAccountDeletion={noop}
        onConfirmAccountDeletion={noop}
        onRetryAccountDeletion={noop}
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
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

describe('TaskSidebar block library access', () => {
  it('opens the block library from a third sidebar footer button', () => {
    const view = renderSidebar()
    try {
      const buttons = [
        ...view.container.querySelectorAll<HTMLButtonElement>(
          '.sidebar-group-actions .task-new-group',
        ),
      ]
      expect(buttons.map((button) => button.textContent)).toEqual([
        'New plan +',
        'Archived plans',
        'Block library',
      ])

      click(buttons[2]!)
      expect(document.body.querySelector('.block-library-dialog')).not.toBeNull()
      expect(document.body.textContent).toContain('Block library')
    } finally {
      view.unmount()
    }
  })

  it('opens the add-to-library placement flow from the block overflow menu', () => {
    const view = renderSidebar()
    try {
      const options = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Existing block options"]',
      )
      expect(options).not.toBeNull()
      click(options!)

      const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((button) => button.textContent?.trim() === 'Add to block library')
      expect(item).toBeDefined()
      click(item!)

      const dialog = document.body.querySelector<HTMLElement>('.add-library-dialog')
      expect(dialog).not.toBeNull()
      expect(dialog!.textContent).toContain('Choose where')
      expect(dialog!.textContent).toContain('Morning')
      expect(dialog!.textContent).toContain('Existing block')
    } finally {
      view.unmount()
    }
  })
})
