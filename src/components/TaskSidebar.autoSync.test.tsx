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

import {
  calendarAutoSyncKey,
  type CalendarAutoSync,
  type CalendarAutoSyncStateMap,
} from '../lib/calendarAutoSync'
import {
  defaultBlockLibrary,
  stackDayKey,
  type BlockGroup,
} from '../lib/tasks'
import { defaultPlanArchive } from '../lib/planArchive'
import {
  defaultUserSettings,
  type UserSettings,
} from '../lib/userSettings'
import type { PushedEvent } from '../lib/pushedEvents'
import { BlockGroupPanel, TaskSidebar } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date()
  anchor.setHours(9, 0, 0, 0)
  return {
    id: 'group-1',
    tasks: [
      { id: 'task-1', title: 'Write spec', durationMinutes: 30 },
    ],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function autoSyncFor(g: BlockGroup): CalendarAutoSync {
  return {
    groupId: g.id,
    dayKey: stackDayKey(g.tasks, g.anchor),
    enabledAt: new Date().toISOString(),
  }
}

function renderPanel({
  groupValue = group(),
  autoSyncs = [],
  states = {},
}: {
  groupValue?: BlockGroup
  autoSyncs?: CalendarAutoSync[]
  states?: CalendarAutoSyncStateMap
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
        calendarAutoSyncs={autoSyncs}
        calendarAutoSyncStates={states}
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
        onRenameGroup={noop}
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

describe('BlockGroupPanel calendar auto-sync indicators', () => {
  it('labels the calendar action as Auto-sync with a checkmark when the plan-day is enabled', () => {
    const groupValue = group()
    const view = renderPanel({
      groupValue,
      autoSyncs: [autoSyncFor(groupValue)],
    })
    try {
      const button = view.container.querySelector('.task-new-commit')
      expect(button?.textContent).toContain('Auto-sync')
      expect(button?.textContent).not.toContain('Auto-sync on')
      expect(button?.textContent).not.toContain('Add to calendar')
      expect(button?.querySelector('.auto-sync-complete-icon')).not.toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('shows the in-button spinner while a sync is pending or running', () => {
    const groupValue = group()
    const key = calendarAutoSyncKey(
      groupValue.id,
      stackDayKey(groupValue.tasks, groupValue.anchor),
    )
    const view = renderPanel({
      groupValue,
      autoSyncs: [autoSyncFor(groupValue)],
      states: { [key]: { status: 'syncing' } },
    })
    try {
      const button = view.container.querySelector('.task-new-commit')
      expect(button?.querySelector('.spinner')).not.toBeNull()
      expect(button?.classList.contains('btn-ghost')).toBe(true)
      expect(button?.classList.contains('btn-primary')).toBe(false)
      expect(button?.querySelector('.auto-sync-complete-icon')).toBeNull()
      expect(view.container.querySelector('.commit-progress')).toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('shows a pending indicator while Google Calendar is behind', () => {
    const groupValue = group()
    const key = calendarAutoSyncKey(
      groupValue.id,
      stackDayKey(groupValue.tasks, groupValue.anchor),
    )
    const view = renderPanel({
      groupValue,
      autoSyncs: [autoSyncFor(groupValue)],
      states: { [key]: { status: 'pending' } },
    })
    try {
      const button = view.container.querySelector('.task-new-commit')
      expect(button?.querySelector('.auto-sync-pending-icon')).not.toBeNull()
      expect(button?.querySelector('.auto-sync-complete-icon')).toBeNull()
      expect(button?.getAttribute('title')).toContain('Google Calendar is behind')
    } finally {
      view.unmount()
    }
  })

  it('shows a persistent error note after automatic sync fails', () => {
    const groupValue = group()
    const key = calendarAutoSyncKey(
      groupValue.id,
      stackDayKey(groupValue.tasks, groupValue.anchor),
    )
    const view = renderPanel({
      groupValue,
      autoSyncs: [autoSyncFor(groupValue)],
      states: {
        [key]: { status: 'error', message: 'Google Calendar write permission is needed.' },
      },
    })
    try {
      expect(view.container.textContent).toContain('Automatic sync failed')
      expect(view.container.textContent).toContain('write permission')
      expect(view.container.querySelector('.auto-sync-error-note')).not.toBeNull()
      expect(view.container.querySelector('.auto-sync-complete-icon')).toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('carries the auto-sync badge into the collapsed plan header', () => {
    const enabledGroup = group()
    const collapsedGroup = group({ enabled: false })
    const view = renderPanel({
      groupValue: collapsedGroup,
      autoSyncs: [autoSyncFor(enabledGroup)],
    })
    try {
      expect(view.container.querySelector('.collapsed-auto-sync')).not.toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('keeps the ordinary calendar label when auto-sync is not enabled', () => {
    const view = renderPanel()
    try {
      const button = view.container.querySelector('.task-new-commit')
      expect(button?.textContent).toContain('Add to calendar')
      expect(button?.textContent).not.toContain('Auto-sync')
      expect(button?.querySelector('.auto-sync-complete-icon')).toBeNull()
    } finally {
      view.unmount()
    }
  })
})

function renderSidebar({
  groupValue = group(),
  autoSyncs = [],
  pushedEvents = [],
  settings = defaultUserSettings(),
}: {
  groupValue?: BlockGroup
  autoSyncs?: CalendarAutoSync[]
  pushedEvents?: PushedEvent[]
  settings?: UserSettings
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}
  const onCommit = vi.fn(async () => true)
  act(() => {
    root.render(
      <TaskSidebar
        groups={[groupValue]}
        canDeleteGroup={true}
        writableCalendars={[
          {
            id: 'calendar-1',
            summary: 'Personal',
            backgroundColor: '#4285f4',
            foregroundColor: '#ffffff',
            primary: true,
          },
        ]}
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
        onCommit={onCommit}
        onDeleteFromCalendar={async () => {}}
        onTaskEditPreview={noop}
        editingId={null}
        onEditingIdChange={noop}
        targetCalendarId="calendar-1"
        onTargetCalendarChange={noop}
        pushedEvents={pushedEvents}
        pushSnapshots={[]}
        calendarAutoSyncs={autoSyncs}
        settings={settings}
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
    onCommit,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

describe('TaskSidebar commit modal auto-sync choice', () => {
  it('stays outside the calendar list and submits the checked state with a successful commit', async () => {
    const view = renderSidebar()
    try {
      act(() => {
        view.container
          .querySelector<HTMLButtonElement>('.block-group .task-new-commit')!
          .click()
      })
      const dialog = view.container.querySelector('[role="dialog"]')!
      const choice = dialog.querySelector<HTMLElement>('.auto-sync-choice')!
      const input = choice.querySelector<HTMLInputElement>('input')!

      expect(choice.textContent).toContain('Keep calendar up to date with this plan')
      expect(choice.previousElementSibling?.classList.contains('calendar-multi-select')).toBe(true)
      expect(input.checked).toBe(false)
      expect(choice.classList.contains('is-enabled')).toBe(false)

      act(() => {
        input.click()
      })
      expect(input.checked).toBe(true)
      expect(choice.classList.contains('is-enabled')).toBe(true)

      await act(async () => {
        dialog
          .querySelector<HTMLButtonElement>('.modal-actions .task-new-commit')!
          .click()
        await Promise.resolve()
      })

      expect(view.onCommit).toHaveBeenCalledWith(
        groupValueId(view.container),
        ['calendar-1'],
        {},
        true,
      )
    } finally {
      view.unmount()
    }
  })

  it('checks the auto-sync choice by default for a first-time Add when Settings enables it', () => {
    const view = renderSidebar({
      settings: {
        ...defaultUserSettings(),
        calendarAutoSyncDefaultEnabled: true,
      },
    })
    try {
      act(() => {
        view.container
          .querySelector<HTMLButtonElement>('.block-group .task-new-commit')!
          .click()
      })
      const input = view.container.querySelector<HTMLInputElement>(
        '[role="dialog"] .auto-sync-choice input',
      )!
      expect(input.checked).toBe(true)
    } finally {
      view.unmount()
    }
  })

  it('does not reapply the default after the plan-day has already been added', () => {
    const groupValue = group()
    const view = renderSidebar({
      groupValue,
      pushedEvents: [
        {
          calendarId: 'calendar-1',
          eventId: 'event-1',
          taskId: groupValue.tasks[0]!.id,
          groupId: groupValue.id,
          dayKey: stackDayKey(groupValue.tasks, groupValue.anchor),
          pushedAt: new Date().toISOString(),
        },
      ],
      settings: {
        ...defaultUserSettings(),
        calendarAutoSyncDefaultEnabled: true,
      },
    })
    try {
      act(() => {
        view.container
          .querySelector<HTMLButtonElement>('.block-group .task-new-commit')!
          .click()
      })
      const input = view.container.querySelector<HTMLInputElement>(
        '[role="dialog"] .auto-sync-choice input',
      )!
      expect(input.checked).toBe(false)
    } finally {
      view.unmount()
    }
  })

  it('initializes the checkbox from the synced plan-day setting', () => {
    const groupValue = group()
    const view = renderSidebar({
      groupValue,
      autoSyncs: [autoSyncFor(groupValue)],
    })
    try {
      act(() => {
        view.container
          .querySelector<HTMLButtonElement>('.block-group .task-new-commit')!
          .click()
      })
      const input = view.container.querySelector<HTMLInputElement>(
        '[role="dialog"] .auto-sync-choice input',
      )!
      expect(input.checked).toBe(true)
    } finally {
      view.unmount()
    }
  })
})

function groupValueId(container: HTMLElement): string {
  return container.querySelector<HTMLElement>('[data-group-id]')!.dataset.groupId!
}
