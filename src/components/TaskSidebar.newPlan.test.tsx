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

import { defaultBlockLibrary, type BlockGroup } from '../lib/tasks'
import { defaultPlanArchive } from '../lib/planArchive'
import { defaultUserSettings } from '../lib/userSettings'
import { TaskSidebar } from './TaskSidebar'

function group(id: string, overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date('2026-12-28T09:00:00')
  return {
    id,
    tasks: [],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function renderSidebar() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}

  function Harness() {
    const [groupsValue, setGroupsValue] = useState<BlockGroup[]>([
      group('group-1', {
        tasks: [{ id: 'task-1', title: 'Existing block', durationMinutes: 30 }],
      }),
    ])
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
        onAddGroup={() => {
          const id = `group-${groupsValue.length + 1}`
          setGroupsValue((current) => [...current, group(id)])
          return id
        }}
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
        blockLibrary={defaultBlockLibrary()}
        onReplaceBlockLibrary={noop}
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

describe('TaskSidebar new plan naming', () => {
  it('opens the new plan name editor focused with example placeholder copy', () => {
    const view = renderSidebar()
    try {
      const newPlanButton = [
        ...view.container.querySelectorAll<HTMLButtonElement>('.task-new-group'),
      ].find((button) => button.textContent === 'New plan +')
      expect(newPlanButton).toBeDefined()
      click(newPlanButton!)

      const newPlan = view.container.querySelector<HTMLElement>(
        '[data-group-id="group-2"]',
      )
      expect(newPlan).not.toBeNull()
      const input = newPlan!.querySelector<HTMLInputElement>('.plan-name-input')
      expect(input).not.toBeNull()
      expect(input!.placeholder).toBe('ex. "Workday Morning"')
      expect(document.activeElement).toBe(input)
      expect(view.container.querySelectorAll('.plan-name-editor')).toHaveLength(1)
    } finally {
      view.unmount()
    }
  })
})
