import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  syncGroupToCalendars: vi.fn(),
  hasWriteScope: vi.fn(),
}))

vi.mock('../lib/calendarApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/calendarApi')>()
  return {
    ...actual,
    syncGroupToCalendars: apiMocks.syncGroupToCalendars,
  }
})

vi.mock('../lib/google', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/google')>()
  return {
    ...actual,
    hasWriteScope: apiMocks.hasWriteScope,
  }
})

import { calendarAutoSyncKey } from '../lib/calendarAutoSync'
import {
  stackPushFingerprint,
  type PushSnapshot,
  type PushedEvent,
} from '../lib/pushedEvents'
import {
  resolveStack,
  stackDayKey,
  type BlockGroup,
} from '../lib/tasks'
import {
  useCalendarAutoSync,
  type UseCalendarAutoSyncOptions,
} from './useCalendarAutoSync'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function testGroup(): BlockGroup {
  const anchor = new Date()
  anchor.setHours(9, 0, 0, 0)
  return {
    id: 'group-1',
    tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
    anchor: {
      kind: 'start',
      at: anchor.toISOString(),
      pinned: true,
      pinnedAt: new Date().toISOString(),
    },
  }
}

function pushedEvent(group: BlockGroup, dayKey: string): PushedEvent {
  return {
    calendarId: 'calendar-1',
    eventId: 'event-1',
    taskId: 'task-1',
    groupId: group.id,
    dayKey,
    pushedAt: new Date().toISOString(),
  }
}

function renderController({
  strictMode = false,
}: { strictMode?: boolean } = {}) {
  const group = testGroup()
  const dayKey = stackDayKey(group.tasks, group.anchor)
  const events = [pushedEvent(group, dayKey)]
  const applyCalendarSync = vi.fn()
  const show = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  let current: ReturnType<typeof useCalendarAutoSync>

  function baseOptions(): UseCalendarAutoSyncOptions {
    return {
      plan: { groups: [group] },
      localEditRevision: 0,
      pushedEvents: events,
      pushSnapshots: [],
      calendarAutoSyncs: [
        { groupId: group.id, dayKey, enabledAt: new Date().toISOString() },
      ],
      executingGroupId: null,
      firebaseUid: 'uid-1',
      signedIn: true,
      offline: false,
      userDataLoading: false,
      refreshEvents: async () => {},
      applyCalendarSync,
      show,
    }
  }

  function Probe(props: Partial<UseCalendarAutoSyncOptions>) {
    current = useCalendarAutoSync({ ...baseOptions(), ...props })
    return null
  }

  act(() =>
    root.render(
      strictMode ? (
        <StrictMode>
          <Probe />
        </StrictMode>
      ) : (
        <Probe />
      ),
    ),
  )
  return {
    group,
    dayKey,
    events,
    applyCalendarSync,
    show,
    get current() {
      return current!
    },
    rerender(props: Partial<UseCalendarAutoSyncOptions>) {
      act(() =>
        root.render(
          strictMode ? (
            <StrictMode>
              <Probe {...props} />
            </StrictMode>
          ) : (
            <Probe {...props} />
          ),
        ),
      )
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function successfulSyncResult(
  events: PushedEvent[],
  group: BlockGroup,
  dayKey: string,
) {
  const fingerprint = stackPushFingerprint(resolveStack(group.tasks, group.anchor))
  const snapshot: PushSnapshot = {
    calendarId: 'calendar-1',
    groupId: group.id,
    dayKey,
    fingerprint,
    savedAt: new Date().toISOString(),
  }
  return {
    updated: 1,
    created: 0,
    removed: 0,
    failures: [],
    pushedEvents: events,
    pushSnapshots: [snapshot],
    removedCalendarIds: [],
    successfulCalendarIds: ['calendar-1'],
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

function dispatchPointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  pointerId: number,
  pointerType: 'mouse' | 'touch',
  buttons = 0,
) {
  const event = new Event(type) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
    button: { value: 0 },
    buttons: { value: buttons },
  })
  window.dispatchEvent(event)
}

describe('useCalendarAutoSync', () => {
  it('does not write for the initially rendered plan, but syncs after a local edit revision', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(999)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(apiMocks.syncGroupToCalendars.mock.calls[0]![0]).toEqual([
        'calendar-1',
      ])
      expect(view.applyCalendarSync).toHaveBeenCalledTimes(1)
      expect(view.show).not.toHaveBeenCalledWith(
        'error',
        expect.stringContaining("Couldn't auto-sync calendar"),
      )
    } finally {
      view.unmount()
    }
  })

  it('records persistent lifecycle diagnostics for an automatic write', async () => {
    vi.useFakeTimers()
    window.localStorage.removeItem('timeblock.appDiagnostics.v1')
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      const log = window.localStorage.getItem('timeblock.appDiagnostics.v1') ?? ''
      for (const event of [
        'calendar-auto-sync-evaluate-start',
        'calendar-auto-sync-evaluate-queue',
        'calendar-auto-sync-queue',
        'calendar-auto-sync-debounce-fire',
        'calendar-auto-sync-write-start',
        'calendar-auto-sync-write-pass-start',
        'calendar-auto-sync-write-pass-complete',
        'calendar-auto-sync-write-end',
      ]) {
        expect(log).toContain(event)
      }
      expect(log).toContain('"pace":"instant"')
      expect(log).toContain(view.dayKey)
    } finally {
      window.localStorage.removeItem('timeblock.appDiagnostics.v1')
      view.unmount()
    }
  })

  it('holds automatic writes until active mouse and touch pointers are released', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController({ strictMode: true })
    const resolvers: Array<
      (value: ReturnType<typeof successfulSyncResult>) => void
    > = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    try {
      dispatchPointer('pointerdown', 1, 'mouse')
      dispatchPointer('pointerdown', 2, 'touch')
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()

      dispatchPointer('pointerup', 1, 'mouse')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      dispatchPointer('pointerup', 2, 'touch')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'syncing',
      })

      resolvers.shift()!(
        successfulSyncResult(view.events, view.group, view.dayKey),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()
    } finally {
      dispatchPointer('pointerup', 1, 'mouse')
      dispatchPointer('pointerup', 2, 'touch')
      view.unmount()
    }
  })

  it('recovers when a mouse release outside the window is missed', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      dispatchPointer('pointerdown', 1, 'mouse', 1)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      dispatchPointer('pointermove', 1, 'mouse', 0)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      dispatchPointer('pointerup', 1, 'mouse')
      view.unmount()
    }
  })

  it('releases mouse suppression when an HTML5 block drag ends without pointerup', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      dispatchPointer('pointerdown', 1, 'mouse', 1)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      const dragSource = document.createElement('div')
      document.body.appendChild(dragSource)
      dragSource.dispatchEvent(new Event('dragend', { bubbles: true }))
      dragSource.remove()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      dispatchPointer('pointerup', 1, 'mouse')
      view.unmount()
    }
  })

  it('keeps the syncing indicator through a trailing write', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const resolvers: Array<
      (value: ReturnType<typeof successfulSyncResult>) => void
    > = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    const key = calendarAutoSyncKey(view.group.id, view.dayKey)
    try {
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'syncing',
      })

      const editedGroup = {
        ...view.group,
        tasks: [{ ...view.group.tasks[0]!, durationMinutes: 45 }],
      }
      view.rerender({
        localEditRevision: 2,
        plan: { groups: [editedGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      resolvers.shift()!(
        successfulSyncResult(view.events, view.group, view.dayKey),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'syncing',
      })

      resolvers.shift()!(successfulSyncResult(view.events, editedGroup, view.dayKey))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  it('fails persistently without opening consent when write scope is absent', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(false)
    const view = renderController()
    try {
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })

      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'error',
        message: expect.stringContaining('write permission'),
      })
      expect(view.show).toHaveBeenCalledWith(
        'error',
        expect.stringContaining('write permission'),
      )
    } finally {
      view.unmount()
    }
  })

  it('paces automatic writes by local edit kind', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      view.rerender({ localEditRevision: 2, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_999)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)

      view.rerender({ localEditRevision: 3, localEditPace: 'number' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(999)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(3)

      view.rerender({ localEditRevision: 4, localEditPace: 'none' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(3)
    } finally {
      view.unmount()
    }
  })

  it('does not sync an untitled draft block until it has a title', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const untitledGroup = {
      ...view.group,
      tasks: [
        ...view.group.tasks,
        { id: 'draft-task', title: '', durationMinutes: 15 },
      ],
    }
    try {
      view.rerender({
        localEditRevision: 1,
        localEditPace: 'instant',
        plan: { groups: [untitledGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      const titledGroup = {
        ...untitledGroup,
        tasks: untitledGroup.tasks.map((task) =>
          task.id === 'draft-task' ? { ...task, title: 'New block' } : task,
        ),
      }
      view.rerender({
        localEditRevision: 2,
        localEditPace: 'text',
        plan: { groups: [titledGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_999)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('cancels a pending write while an untitled draft block exists', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })

      const untitledGroup = {
        ...view.group,
        tasks: [
          ...view.group.tasks,
          { id: 'draft-task', title: '', durationMinutes: 15 },
        ],
      }
      view.rerender({
        localEditRevision: 2,
        localEditPace: 'instant',
        plan: { groups: [untitledGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })

})
