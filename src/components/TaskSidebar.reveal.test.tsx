import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  const anchor = new Date('2026-12-22T09:00:00')
  return {
    id,
    tasks: [{ id: `${id}-task`, title: 'Write spec', durationMinutes: 30 }],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

type ScrollCall = {
  element: HTMLElement
  arg?: boolean | ScrollIntoViewOptions
}

const scrollCalls: ScrollCall[] = []
let originalScrollIntoView: typeof HTMLElement.prototype.scrollIntoView
let rafCallbacks: Map<number, FrameRequestCallback>
let nextRafId = 0

function flushAnimationFrames() {
  for (let i = 0; i < 8; i += 1) {
    const callbacks = [...rafCallbacks.values()]
    rafCallbacks.clear()
    if (callbacks.length === 0) return
    act(() => {
      callbacks.forEach((callback) => callback(0))
    })
  }
}

function sidebarElement({
  groupsValue,
  executingGroupId = 'group-2',
  revealRevision = 0,
}: {
  groupsValue: BlockGroup[]
  executingGroupId?: string | null
  revealRevision?: number
}) {
  const noop = () => {}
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
      onAddGroup={noop}
      onSetGroupEnabled={noop}
      onSetGroupName={noop}
      onSetGroupColor={noop}
      onCommit={async () => true}
      onDeleteFromCalendar={async () => {}}
      onTaskEditPreview={noop}
      editingId={null}
      onEditingIdChange={noop}
      executingGroupId={executingGroupId}
      revealExecutingPlanRevision={revealRevision}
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

function renderSidebar({
  groupsValue = [group('group-1'), group('group-2')],
  executingGroupId = 'group-2',
  revealRevision = 0,
}: {
  groupsValue?: BlockGroup[]
  executingGroupId?: string | null
  revealRevision?: number
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = (revealRevisionNext: number) => {
    act(() => {
      root.render(
        sidebarElement({ groupsValue, executingGroupId, revealRevision: revealRevisionNext }),
      )
    })
  }
  render(revealRevision)
  return {
    container,
    render,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

describe('TaskSidebar running-plan reveal', () => {
  beforeEach(() => {
    scrollCalls.length = 0
    rafCallbacks = new Map()
    nextRafId = 0
    originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: function (
        this: HTMLElement,
        arg?: boolean | ScrollIntoViewOptions,
      ) {
        scrollCalls.push({ element: this, arg })
      },
    })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      nextRafId += 1
      rafCallbacks.set(nextRafId, callback)
      return nextRafId
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: originalScrollIntoView,
    })
  })

  it('centers the running plan each time the open revision advances', () => {
    const view = renderSidebar({ revealRevision: 1 })
    try {
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(1)
      expect(scrollCalls[0]?.element.dataset.groupId).toBe('group-2')
      expect(scrollCalls[0]?.arg).toEqual({
        behavior: 'smooth',
        block: 'center',
      })

      scrollCalls.length = 0
      view.render(1)
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(0)

      view.render(2)
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(1)
      expect(scrollCalls[0]?.element.dataset.groupId).toBe('group-2')
    } finally {
      view.unmount()
    }
  })

  it('leaves the list position alone when no plan is running', () => {
    const view = renderSidebar({ executingGroupId: null, revealRevision: 1 })
    try {
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(0)
    } finally {
      view.unmount()
    }
  })
})
