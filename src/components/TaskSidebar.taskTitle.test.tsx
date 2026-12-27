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
import { defaultPlanArchive } from '../lib/planArchive'
import { defaultUserSettings } from '../lib/userSettings'
import { TaskSidebar } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date('2026-12-27T09:00:00')
  return {
    id: 'group-1',
    tasks: [{ id: 'task-1', title: '', durationMinutes: 30 }],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function renderSidebar(groupValue: BlockGroup) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}
  act(() => {
    root.render(
      <TaskSidebar
        groups={[groupValue]}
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
        onAddGroup={noop}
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
        plan={{ groups: [groupValue] }}
        accountDeletion={{ phase: 'idle' }}
        accountDeletionLocked={false}
        onPreflightAccountDeletion={noop}
        onConfirmAccountDeletion={noop}
        onRetryAccountDeletion={noop}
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

describe('TaskSidebar task titles', () => {
  it.each(['', '   '])('renders a blank task title as italicized untitled text', (titleText) => {
    const view = renderSidebar(group({
      tasks: [{ id: 'task-1', title: titleText, durationMinutes: 30 }],
    }))
    try {
      const title = view.container.querySelector('.task-card .task-title-text')
      expect(title?.textContent).toBe('untitled')
      expect(title?.querySelector('em')?.textContent).toBe('untitled')
    } finally {
      view.unmount()
    }
  })
})
