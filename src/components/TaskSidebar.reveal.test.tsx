import { act, StrictMode } from 'react'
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

function runningGroup(id: string): BlockGroup {
  const startMs = Date.now() - 30_000
  return group(id, {
    tasks: [
      { id: `${id}-current`, title: 'Current block', durationMinutes: 1 },
      { id: `${id}-next`, title: 'Next block', durationMinutes: 30 },
    ],
    anchor: { kind: 'start', at: new Date(startMs).toISOString() },
  })
}

function upcomingRunningGroup(id: string): BlockGroup {
  const startMs = Date.now() + 30_000
  return group(id, {
    tasks: [
      { id: `${id}-first`, title: 'First block', durationMinutes: 30 },
      { id: `${id}-second`, title: 'Second block', durationMinutes: 30 },
    ],
    anchor: { kind: 'start', at: new Date(startMs).toISOString() },
  })
}

type ScrollCall = {
  element: HTMLElement
  arg?: boolean | ScrollIntoViewOptions
}

type ScrollToCall = {
  element: HTMLElement
  arg?: ScrollToOptions
}

const scrollCalls: ScrollCall[] = []
const scrollToCalls: ScrollToCall[] = []
let originalScrollIntoView: typeof HTMLElement.prototype.scrollIntoView
let originalScrollTo: typeof HTMLElement.prototype.scrollTo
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
  lastBlockEditAt = null,
  interactionResetAt = 0,
}: {
  groupsValue: BlockGroup[]
  executingGroupId?: string | null
  revealRevision?: number
  lastBlockEditAt?: number | null
  interactionResetAt?: number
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
      lastBlockEditAt={lastBlockEditAt}
      interactionResetAt={interactionResetAt}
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
  lastBlockEditAt = null,
  interactionResetAt = 0,
}: {
  groupsValue?: BlockGroup[]
  executingGroupId?: string | null
  revealRevision?: number
  lastBlockEditAt?: number | null
  interactionResetAt?: number
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = (
    revealRevisionNext: number,
    nextGroupsValue: BlockGroup[] = groupsValue,
    interactionResetAtNext: number = interactionResetAt,
  ) => {
    act(() => {
      root.render(
        sidebarElement({
          groupsValue: nextGroupsValue,
          executingGroupId,
          revealRevision: revealRevisionNext,
          lastBlockEditAt,
          interactionResetAt: interactionResetAtNext,
        }),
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
    scrollToCalls.length = 0
    rafCallbacks = new Map()
    nextRafId = 0
    originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    originalScrollTo = HTMLElement.prototype.scrollTo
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
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      writable: true,
      value: function (
        this: HTMLElement,
        arg?: ScrollToOptions,
      ) {
        scrollToCalls.push({ element: this, arg })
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
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      writable: true,
      value: originalScrollTo,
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

  it('centers the running plan when execution state arrives after the open revision', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => {
        root.render(
          sidebarElement({
            groupsValue: [runningGroup('group-2')],
            executingGroupId: null,
            revealRevision: 1,
          }),
        )
      })
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(0)

      act(() => {
        root.render(
          sidebarElement({
            groupsValue: [runningGroup('group-2')],
            executingGroupId: 'group-2',
            revealRevision: 1,
          }),
        )
      })
      flushAnimationFrames()
      expect(scrollCalls).toHaveLength(1)
      expect(scrollCalls[0]?.element.dataset.groupId).toBe('group-2')
    } finally {
      act(() => root.unmount())
      container.remove()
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

  it('centers the current block in its block list when the reveal revision advances', () => {
    const view = renderSidebar({
      groupsValue: [group('group-1'), runningGroup('group-2')],
      revealRevision: 0,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      expect(scrollToCalls[0]?.element.classList.contains('task-list')).toBe(true)
      expect(
        scrollToCalls[0]?.element.querySelector('[data-task-id="group-2-current"]'),
      ).not.toBeNull()
      expect(scrollToCalls[0]?.arg).toEqual({ top: 0, behavior: 'smooth' })

      scrollToCalls.length = 0
      view.render(0)
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(0)

      const runningPanel = view.container.querySelector<HTMLElement>(
        '[data-group-id="group-2"]',
      )
      const list = runningPanel?.querySelector<HTMLElement>('.task-list')
      const currentCard = runningPanel?.querySelector<HTMLElement>(
        '[data-task-id="group-2-current"]',
      )
      expect(list).not.toBeNull()
      expect(currentCard).not.toBeNull()
      Object.defineProperties(list!, {
        scrollHeight: { configurable: true, value: 1000 },
        clientHeight: { configurable: true, value: 200 },
      })
      list!.getBoundingClientRect = () =>
        ({ top: 100, height: 200 }) as DOMRect
      currentCard!.getBoundingClientRect = () =>
        ({ top: 500, height: 50 }) as DOMRect

      view.render(1)
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      expect(scrollToCalls[0]?.arg).toEqual({ top: 325, behavior: 'smooth' })
    } finally {
      view.unmount()
    }
  })

  it('centers the initial current block when effects are strict-mode replayed', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => {
        root.render(
          <StrictMode>
            {sidebarElement({
              groupsValue: [runningGroup('group-2')],
              revealRevision: 0,
            })}
          </StrictMode>,
        )
      })
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      expect(
        scrollToCalls[0]?.element.querySelector('[data-task-id="group-2-current"]'),
      ).not.toBeNull()
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })

  it('does not center the current block after a recent block edit', () => {
    const view = renderSidebar({
      groupsValue: [runningGroup('group-2')],
      revealRevision: 0,
      lastBlockEditAt: Date.now(),
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(0)
    } finally {
      view.unmount()
    }
  })

  it('ignores a pre-leaving block edit when the app return revision advances', () => {
    const view = renderSidebar({
      groupsValue: [runningGroup('group-2')],
      revealRevision: 0,
      lastBlockEditAt: Date.now() - 1_000,
      interactionResetAt: Date.now(),
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
    } finally {
      view.unmount()
    }
  })

  it('ignores pre-leaving scrolling when the app return revision advances', () => {
    const initial = runningGroup('group-2')
    const view = renderSidebar({
      groupsValue: [initial],
      revealRevision: 0,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      scrollToCalls.length = 0

      const list = view.container.querySelector('.task-list')
      expect(list).not.toBeNull()
      act(() => {
        list!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
        list!.dispatchEvent(new Event('scroll'))
      })
      view.render(1, [initial], Date.now())
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
    } finally {
      view.unmount()
    }
  })

  it('centers the current block once the latest block edit is 10 seconds old', () => {
    const view = renderSidebar({
      groupsValue: [runningGroup('group-2')],
      revealRevision: 0,
      lastBlockEditAt: Date.now() - 10_000,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
    } finally {
      view.unmount()
    }
  })

  it('does not center the current block after the user scrolls the plan lane', () => {
    const view = renderSidebar({
      groupsValue: [runningGroup('group-2')],
      revealRevision: 0,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      scrollToCalls.length = 0

      const lane = view.container.querySelector('.block-groups')
      const list = view.container.querySelector('.task-list')
      expect(lane).not.toBeNull()
      expect(list).not.toBeNull()
      act(() => {
        list!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
        list!.dispatchEvent(new Event('scroll'))
      })
      view.render(1)
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(0)
    } finally {
      view.unmount()
    }
  })

  it('centers the next block when the run crosses a block boundary', () => {
    const initial = runningGroup('group-2')
    const view = renderSidebar({
      groupsValue: [initial],
      revealRevision: 0,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      scrollToCalls.length = 0

      const transitioned: BlockGroup = {
        ...initial,
        anchor: {
          ...initial.anchor,
          at: new Date(Date.parse(initial.anchor.at) - 31_000).toISOString(),
        },
      }
      view.render(0, [transitioned])
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)
      expect(
        scrollToCalls[0]?.element.querySelector('[data-task-id="group-2-next"]'),
      ).not.toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('centers the first block again when it becomes live', () => {
    const initial = upcomingRunningGroup('group-2')
    const view = renderSidebar({
      groupsValue: [initial],
      revealRevision: 0,
    })
    try {
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(1)

      const live: BlockGroup = {
        ...initial,
        anchor: {
          ...initial.anchor,
          at: new Date(Date.parse(initial.anchor.at) - 31_000).toISOString(),
        },
      }
      view.render(0, [live])
      flushAnimationFrames()
      expect(scrollToCalls).toHaveLength(2)
      expect(
        scrollToCalls[1]?.element.querySelector('[data-task-id="group-2-first"]'),
      ).not.toBeNull()
    } finally {
      view.unmount()
    }
  })

})
