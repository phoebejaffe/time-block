import { act, StrictMode, useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  syncGroupToCalendars: vi.fn(),
  hasWriteScope: vi.fn(),
}))

const platformMocks = vi.hoisted(() => ({
  isIOS: vi.fn(() => false),
}))

const bridgeMocks = vi.hoisted(() => ({
  appendDiag: vi.fn(() => Promise.resolve()),
  setCalendarSyncBackgroundWork: vi.fn(() => Promise.resolve()),
}))

const capacitorAppMocks = vi.hoisted(() => {
  const listeners = new Set<(state: { isActive: boolean }) => void>()
  return {
    listeners,
    addListener: vi.fn(
      (
        _eventName: string,
        listener: (state: { isActive: boolean }) => void,
      ) => {
        listeners.add(listener)
        return Promise.resolve({
          remove: () => {
            listeners.delete(listener)
            return Promise.resolve()
          },
        })
      },
    ),
  }
})

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: capacitorAppMocks.addListener,
  },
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

vi.mock('../lib/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/platform')>()
  return {
    ...actual,
    isIOS: platformMocks.isIOS,
  }
})

vi.mock('../lib/nativeBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/nativeBridge')>()
  return {
    ...actual,
    TimeBlockBridge: {
      appendDiag: bridgeMocks.appendDiag,
      setCalendarSyncBackgroundWork: bridgeMocks.setCalendarSyncBackgroundWork,
    },
  }
})

import type { SyncGroupCalendarsResult } from '../lib/calendarApi'
import {
  calendarAutoSyncKey,
  removeCalendarAutoSync,
  upsertCalendarAutoSync,
  type CalendarAutoSync,
} from '../lib/calendarAutoSync'
import {
  calendarSyncOutboxForUid,
  saveCalendarSyncOutbox,
  upsertCalendarSyncOutboxEntry,
} from '../lib/calendarSyncOutbox'
import {
  clearGroupDayCalendarPushSnapshot,
  mergePushedEvents,
  stackPushFingerprint,
  upsertPushSnapshot,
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
  initialProps = {},
}: {
  strictMode?: boolean
  initialProps?: Partial<UseCalendarAutoSyncOptions>
} = {}) {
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
      prepareManualWrite: async () => {},
      applyCalendarSync,
      applyCalendarDelete: vi.fn(),
      setCalendarAutoSyncEnabled: vi.fn(),
      setCalendarGuests: vi.fn(),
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
          <Probe {...initialProps} />
        </StrictMode>
      ) : (
        <Probe {...initialProps} />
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
): SyncGroupCalendarsResult {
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

function outboxSnapshotForGroup(group: BlockGroup) {
  return {
    tasks: group.tasks,
    anchor: group.anchor,
    ...(group.calendarGuests ? { calendarGuests: group.calendarGuests } : {}),
  }
}

function networkFailureSyncResult(
  events: PushedEvent[],
  group: BlockGroup,
  dayKey: string,
): SyncGroupCalendarsResult {
  return {
    ...successfulSyncResult(events, group, dayKey),
    failures: [
      {
        taskId: 'task-1',
        title: 'Write spec',
        action: 'update' as const,
        message: 'Load failed',
        transientNetwork: true,
      },
    ],
    pushSnapshots: [],
    successfulCalendarIds: [],
  }
}

afterEach(() => {
  saveCalendarSyncOutbox([])
  vi.useRealTimers()
  vi.clearAllMocks()
  platformMocks.isIOS.mockReturnValue(false)
  capacitorAppMocks.listeners.clear()
  bridgeMocks.appendDiag.mockImplementation(() => Promise.resolve())
  bridgeMocks.setCalendarSyncBackgroundWork.mockImplementation(() => Promise.resolve())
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

function focusFieldMarkup(markup: string) {
  const host = document.createElement('div')
  host.innerHTML = markup
  document.body.appendChild(host)
  const field = host.querySelector<HTMLElement>('input, textarea, select')
  if (!field) throw new Error('test markup did not create a field')
  field.focus()
  return {
    field,
    cleanup() {
      field.blur()
      host.remove()
    },
  }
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
        await vi.advanceTimersByTimeAsync(1_999)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'pending',
      })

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

  it('retries a transient network failure before surfacing an error', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const success = successfulSyncResult(view.events, view.group, view.dayKey)
    apiMocks.syncGroupToCalendars
      .mockResolvedValueOnce(
        networkFailureSyncResult(view.events, view.group, view.dayKey),
      )
      .mockResolvedValueOnce(success)
    try {
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(view.show).not.toHaveBeenCalledWith(
        'error',
        expect.stringContaining("Couldn't auto-sync calendar"),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await act(async () => {})
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'pending',
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_999)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()
      expect(view.show).not.toHaveBeenCalledWith(
        'error',
        expect.stringContaining("Couldn't auto-sync calendar"),
      )
    } finally {
      view.unmount()
    }
  })

  it('lets a newer queued edit supersede network retry backoff', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const resolvers: Array<
      (value: SyncGroupCalendarsResult) => void
    > = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      const editedGroup = {
        ...view.group,
        tasks: [{ ...view.group.tasks[0]!, durationMinutes: 45 }],
      }
      view.rerender({
        localEditRevision: 2,
        localEditPace: 'instant',
        plan: { groups: [editedGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      resolvers.shift()!(
        networkFailureSyncResult(view.events, view.group, view.dayKey),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(view.show).not.toHaveBeenCalledWith(
        'error',
        expect.stringContaining("Couldn't auto-sync calendar"),
      )

      resolvers.shift()!(successfulSyncResult(view.events, editedGroup, view.dayKey))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
    } finally {
      view.unmount()
    }
  })

  it('lets a queued manual write supersede network retry backoff', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const resolvers: Array<(value: SyncGroupCalendarsResult) => void> = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      let manual!: ReturnType<typeof view.current.commitPlanDay>
      await act(async () => {
        manual = view.current.commitPlanDay({
          groupId: view.group.id,
          calendarIds: ['calendar-1'],
          autoSyncEnabled: true,
        })
        await Promise.resolve()
        await Promise.resolve()
      })

      resolvers.shift()!(
        networkFailureSyncResult(view.events, view.group, view.dayKey),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      resolvers.shift()!(
        successfulSyncResult(view.events, view.group, view.dayKey),
      )
      await act(async () => {
        await manual
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(view.show).not.toHaveBeenCalledWith(
        'error',
        expect.stringContaining("Couldn't auto-sync calendar"),
      )
    } finally {
      view.unmount()
    }
  })

  it('waits out offline time during a network retry and resumes when online', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars
      .mockResolvedValueOnce(
        networkFailureSyncResult(view.events, view.group, view.dayKey),
      )
      .mockResolvedValueOnce(
        successfulSyncResult(view.events, view.group, view.dayKey),
      )
    try {
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      view.rerender({
        localEditRevision: 1,
        localEditPace: 'instant',
        offline: true,
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()

      view.rerender({
        localEditRevision: 1,
        localEditPace: 'instant',
        offline: false,
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()
    } finally {
      view.unmount()
    }
  })

  it('stops after three network retries and then surfaces one persistent error', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      networkFailureSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(3)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(4)

      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'error',
        message: expect.stringContaining('Load failed'),
      })
      expect(
        view.show.mock.calls.filter(([kind]) => kind === 'error'),
      ).toHaveLength(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(4)
    } finally {
      view.unmount()
    }
  })

  it('does not retry permission and API failures automatically', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const failure = networkFailureSyncResult(view.events, view.group, view.dayKey)
    apiMocks.syncGroupToCalendars.mockResolvedValue({
      ...failure,
      failures: [
        {
          ...failure.failures[0]!,
          message: 'Insufficient permission (403)',
          transientNetwork: false,
        },
      ],
    })
    try {
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(view.show).toHaveBeenCalledWith(
        'error',
        expect.stringContaining('Insufficient permission'),
      )
    } finally {
      view.unmount()
    }
  })

  it('uses focus recovery to retry an exhausted network failure', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const failure = networkFailureSyncResult(view.events, view.group, view.dayKey)
    apiMocks.syncGroupToCalendars
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(failure)
      .mockResolvedValue(successfulSyncResult(view.events, view.group, view.dayKey))
    try {
      const key = calendarAutoSyncKey(view.group.id, view.dayKey)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(81_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(4)
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'error',
      })

      window.dispatchEvent(new Event('focus'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(5)
      expect(view.current.calendarAutoSyncStates[key]).toBeUndefined()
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

  it('persists pending automatic sync before the debounce and clears it after success', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1 })
      const pending = calendarSyncOutboxForUid('uid-1')
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({
        uid: 'uid-1',
        groupId: view.group.id,
        dayKey: view.dayKey,
        calendarIds: ['calendar-1'],
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('flushes a debounced automatic sync when the page hides', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      window.dispatchEvent(new Event('pagehide'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })


  it('flushes a debounced automatic sync on pagehide even while a field is focused', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const input = document.createElement('input')
    input.className = 'task-form-name'
    document.body.appendChild(input)
    try {
      input.focus()
      view.rerender({ localEditRevision: 1, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      window.dispatchEvent(new Event('pagehide'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      input.remove()
      view.unmount()
    }
  })

  it('flushes a focused-field pending write when the iOS app resigns active', async () => {
    vi.useFakeTimers()
    platformMocks.isIOS.mockReturnValue(true)
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const input = document.createElement('input')
    input.className = 'task-form-name'
    document.body.appendChild(input)
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      input.focus()
      view.rerender({ localEditRevision: 1, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      for (const listener of capacitorAppMocks.listeners) {
        listener({ isActive: false })
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      for (const listener of capacitorAppMocks.listeners) {
        listener({ isActive: true })
      }
      view.rerender({ localEditRevision: 2, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      input.remove()
      view.unmount()
    }
  })

  it('marks iOS background work active for a focused-field pagehide flush', async () => {
    vi.useFakeTimers()
    platformMocks.isIOS.mockReturnValue(true)
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const input = document.createElement('input')
    input.className = 'task-form-name'
    document.body.appendChild(input)
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      bridgeMocks.setCalendarSyncBackgroundWork.mockClear()
      input.focus()
      view.rerender({ localEditRevision: 1, localEditPace: 'text' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(bridgeMocks.setCalendarSyncBackgroundWork).toHaveBeenLastCalledWith({
        active: true,
      })

      window.dispatchEvent(new Event('pagehide'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(bridgeMocks.setCalendarSyncBackgroundWork).toHaveBeenLastCalledWith({
        active: false,
      })
    } finally {
      input.remove()
      view.unmount()
    }
  })

  it('keeps iOS background work active for a syncing write offline flip', async () => {
    vi.useFakeTimers()
    platformMocks.isIOS.mockReturnValue(true)
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const resolvers: Array<
      (value: SyncGroupCalendarsResult) => void
    > = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      bridgeMocks.setCalendarSyncBackgroundWork.mockClear()
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(bridgeMocks.setCalendarSyncBackgroundWork).toHaveBeenLastCalledWith({
        active: true,
      })

      view.rerender({
        localEditRevision: 1,
        localEditPace: 'instant',
        offline: true,
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(bridgeMocks.setCalendarSyncBackgroundWork).toHaveBeenLastCalledWith({
        active: true,
      })

      resolvers.shift()!(successfulSyncResult(view.events, view.group, view.dayKey))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(bridgeMocks.setCalendarSyncBackgroundWork).toHaveBeenLastCalledWith({
        active: false,
      })
    } finally {
      view.unmount()
    }
  })

  it('records edits made offline and drains them when connectivity returns', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1, offline: true })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(calendarSyncOutboxForUid('uid-1')).toHaveLength(1)

      view.rerender({ localEditRevision: 1, offline: false })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('does not clear a newer persisted edit when an older write finishes', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    const resolvers: Array<(value: SyncGroupCalendarsResult) => void> = []
    apiMocks.syncGroupToCalendars.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      const editedGroup = {
        ...view.group,
        tasks: [{ ...view.group.tasks[0]!, title: 'Newer title' }],
      }
      view.rerender({
        localEditRevision: 2,
        localEditPace: 'instant',
        plan: { groups: [editedGroup] },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      const newerFingerprint = stackPushFingerprint(
        resolveStack(editedGroup.tasks, editedGroup.anchor),
      )
      expect(calendarSyncOutboxForUid('uid-1')[0]?.fingerprint).toBe(
        newerFingerprint,
      )

      resolvers.shift()!(successfulSyncResult(view.events, view.group, view.dayKey))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(calendarSyncOutboxForUid('uid-1')[0]?.fingerprint).toBe(
        newerFingerprint,
      )

      resolvers.shift()!(successfulSyncResult(view.events, editedGroup, view.dayKey))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('reconstructs an unpersisted edit from the outbox snapshot on startup', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const seed = renderController()
    const editedGroup = {
      ...seed.group,
      tasks: [{ ...seed.group.tasks[0]!, title: 'Recovered title' }],
    }
    const baselineSnapshot: PushSnapshot = {
      calendarId: 'calendar-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(seed.group.tasks, seed.group.anchor),
      ),
      savedAt: new Date().toISOString(),
    }
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(editedGroup.tasks, editedGroup.anchor),
      ),
      calendarIds: ['calendar-1'],
      snapshot: outboxSnapshotForGroup(editedGroup),
      updatedAt: new Date().toISOString(),
    })
    seed.unmount()

    const view = renderController({
      initialProps: {
        plan: { groups: [seed.group] },
        pushSnapshots: [baselineSnapshot],
      },
    })
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, editedGroup, view.dayKey),
    )
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(apiMocks.syncGroupToCalendars.mock.calls[0]?.[2]).toMatchObject([
        { title: 'Recovered title' },
      ])
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('does not replay an outbox snapshot over a divergent current plan', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const seed = renderController()
    const editedGroup = {
      ...seed.group,
      tasks: [{ ...seed.group.tasks[0]!, title: 'Recovered title' }],
    }
    const divergentGroup = {
      ...seed.group,
      tasks: [{ ...seed.group.tasks[0]!, title: 'Different current title' }],
    }
    const baselineSnapshot: PushSnapshot = {
      calendarId: 'calendar-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(seed.group.tasks, seed.group.anchor),
      ),
      savedAt: new Date().toISOString(),
    }
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(editedGroup.tasks, editedGroup.anchor),
      ),
      calendarIds: ['calendar-1'],
      snapshot: outboxSnapshotForGroup(editedGroup),
      updatedAt: new Date().toISOString(),
    })
    seed.unmount()

    const view = renderController({
      initialProps: {
        plan: { groups: [divergentGroup] },
        pushSnapshots: [baselineSnapshot],
      },
    })
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('abandons a delayed reconstruction when a divergent plan arrives before it starts', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const seed = renderController()
    const editedGroup = {
      ...seed.group,
      tasks: [{ ...seed.group.tasks[0]!, title: 'Recovered title' }],
    }
    const divergentGroup = {
      ...seed.group,
      tasks: [{ ...seed.group.tasks[0]!, title: 'Remote current title' }],
    }
    const baselineSnapshot: PushSnapshot = {
      calendarId: 'calendar-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(seed.group.tasks, seed.group.anchor),
      ),
      savedAt: new Date().toISOString(),
    }
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint: stackPushFingerprint(
        resolveStack(editedGroup.tasks, editedGroup.anchor),
      ),
      calendarIds: ['calendar-1'],
      snapshot: outboxSnapshotForGroup(editedGroup),
      updatedAt: new Date().toISOString(),
    })
    seed.unmount()

    const input = document.createElement('input')
    input.className = 'task-form-name'
    document.body.appendChild(input)
    const view = renderController({
      initialProps: {
        plan: { groups: [seed.group] },
        pushSnapshots: [baselineSnapshot],
      },
    })
    try {
      input.focus()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      view.rerender({
        plan: { groups: [divergentGroup] },
        pushSnapshots: [baselineSnapshot],
      })
      input.blur()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      input.remove()
      view.unmount()
    }
  })

  it('keeps the persisted pending sync after a failed write', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      networkFailureSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      view.rerender({ localEditRevision: 1 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(calendarSyncOutboxForUid('uid-1')).toHaveLength(1)
    } finally {
      view.unmount()
    }
  })

  it('drains a persisted pending automatic sync on startup without a new edit', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const seed = renderController()
    const fingerprint = stackPushFingerprint(
      resolveStack(seed.group.tasks, seed.group.anchor),
    )
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint,
      calendarIds: ['calendar-1'],
      snapshot: outboxSnapshotForGroup(seed.group),
      updatedAt: new Date().toISOString(),
    })
    seed.unmount()

    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('verifies a persisted outbox entry even when push snapshots already match', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const seed = renderController()
    const fingerprint = stackPushFingerprint(
      resolveStack(seed.group.tasks, seed.group.anchor),
    )
    const matchingSnapshot: PushSnapshot = {
      calendarId: 'calendar-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint,
      savedAt: new Date().toISOString(),
    }
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: seed.group.id,
      dayKey: seed.dayKey,
      fingerprint,
      calendarIds: ['calendar-1'],
      snapshot: outboxSnapshotForGroup(seed.group),
      updatedAt: new Date().toISOString(),
    })
    seed.unmount()

    const view = renderController({
      initialProps: { pushSnapshots: [matchingSnapshot] },
    })
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('holds automatic writes until active mouse and touch pointers are released', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController({ strictMode: true })
    const resolvers: Array<
      (value: SyncGroupCalendarsResult) => void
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
      expect(view.current.calendarAutoSyncStates[key]).toMatchObject({
        status: 'pending',
      })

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


  it.each([
    ['block name', '<input class="task-form-name">'],
    ['duration hours', '<div class="task-form-duration"><input></div>'],
    [
      'duration minutes',
      '<div class="task-form-duration"><input class="task-form-duration-mins"></div>',
    ],
    ['location', '<input class="task-form-location">'],
    ['note', '<textarea class="task-form-note"></textarea>'],
    [
      'plan anchor time',
      '<label class="plan-anchor-time"><input type="text"></label>',
    ],
  ])('holds automatic writes while the %s field is focused', async (_label, markup) => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const { field, cleanup } = focusFieldMarkup(markup)
    try {
      expect(document.activeElement).toBe(field)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()

      field.blur()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
      view.unmount()
    }
  })

  it('does not hold automatic writes behind a disconnected field whose blur was swallowed', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const field = document.createElement('input')
    field.className = 'task-form-name'
    document.body.appendChild(field)
    field.focus()
    field.remove()
    // If a browser loses the blur when a close button unmounts the focused
    // editor field, it can leave this stale active element behind.
    const activeElementSpy = vi
      .spyOn(document, 'activeElement', 'get')
      .mockReturnValue(field)
    try {
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    } finally {
      activeElementSpy.mockRestore()
      field.remove()
      view.unmount()
    }
  })

  it.each([
    ['alarm name', '<input class="task-form-alarm-name">'],
    [
      'alarm minutes',
      '<div class="task-form-alarm-timing"><input type="number"></div>',
    ],
    [
      'alarm timing',
      '<div class="task-form-alarm-timing"><select><option>before</option></select></div>',
    ],
    ['plan name', '<input class="plan-name-input">'],
    ['unrelated input', '<input>'],
    ['unrelated textarea', '<textarea></textarea>'],
  ])('does not hold automatic writes while the %s field is focused', async (_label, markup) => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const view = renderController()
    apiMocks.syncGroupToCalendars.mockResolvedValue(
      successfulSyncResult(view.events, view.group, view.dayKey),
    )
    const { field, cleanup } = focusFieldMarkup(markup)
    try {
      expect(document.activeElement).toBe(field)
      view.rerender({ localEditRevision: 1, localEditPace: 'instant' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(field)
    } finally {
      cleanup()
      view.unmount()
    }
  })

  it('makes React write mutations visible to the trailing automatic write', async () => {
    vi.useFakeTimers()
    apiMocks.hasWriteScope.mockReturnValue(true)
    const group = testGroup()
    const dayKey = stackDayKey(group.tasks, group.anchor)
    const event = pushedEvent(group, dayKey)
    const firstResult = successfulSyncResult([event], group, dayKey)
    firstResult.pushSnapshots = [
      { ...firstResult.pushSnapshots[0]!, fingerprint: 'stale' },
    ]
    apiMocks.syncGroupToCalendars
      .mockResolvedValueOnce(firstResult)
      .mockResolvedValueOnce(successfulSyncResult([event], group, dayKey))

    const applyCalendarDelete = vi.fn()
    const setCalendarGuests = vi.fn()
    const show = vi.fn()
    let current: ReturnType<typeof useCalendarAutoSync>
    function StatefulProbe() {
      const [events, setEvents] = useState<PushedEvent[]>([])
      const [snapshots, setSnapshots] = useState<PushSnapshot[]>([])
      const [syncs, setSyncs] = useState<CalendarAutoSync[]>([])
      const applyCalendarSync = useCallback<UseCalendarAutoSyncOptions['applyCalendarSync']>(
        (baseEvents, nextEvents, nextSnapshots, removedCalendarIds = []) => {
          setEvents((currentEvents) =>
            mergePushedEvents(baseEvents, nextEvents, currentEvents),
          )
          setSnapshots((currentSnapshots) => {
            let next = currentSnapshots
            for (const removed of removedCalendarIds) {
              next = clearGroupDayCalendarPushSnapshot(
                next,
                removed.calendarId,
                removed.groupId,
                removed.dayKey,
              )
            }
            for (const snapshot of nextSnapshots) {
              next = upsertPushSnapshot(
                next,
                snapshot.calendarId,
                snapshot.groupId,
                snapshot.dayKey,
                snapshot.fingerprint,
              )
            }
            return next
          })
        },
        [],
      )
      const setCalendarAutoSyncEnabled = useCallback(
        (groupId: string, targetDayKey: string, enabled: boolean) => {
          setSyncs((currentSyncs) =>
            enabled
              ? upsertCalendarAutoSync(currentSyncs, groupId, targetDayKey)
              : removeCalendarAutoSync(currentSyncs, groupId, targetDayKey),
          )
        },
        [],
      )
      current = useCalendarAutoSync({
        plan: { groups: [group] },
        localEditRevision: 0,
        pushedEvents: events,
        pushSnapshots: snapshots,
        calendarAutoSyncs: syncs,
        executingGroupId: null,
        firebaseUid: 'uid-1',
        signedIn: true,
        offline: false,
        userDataLoading: false,
        refreshEvents: async () => {},
        prepareManualWrite: async () => {},
        applyCalendarSync,
        applyCalendarDelete,
        setCalendarAutoSyncEnabled,
        setCalendarGuests,
        show,
      })
      return null
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => root.render(<StatefulProbe />))
      await act(async () => {
        const outcome = await current!.commitPlanDay({
          groupId: group.id,
          calendarIds: ['calendar-1'],
          autoSyncEnabled: true,
        })
        expect(outcome.kind).toBe('completed')
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
      expect(apiMocks.syncGroupToCalendars.mock.calls[1]?.[4]).toEqual(
        expect.arrayContaining([event]),
      )
    } finally {
      act(() => root.unmount())
      container.remove()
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
      (value: SyncGroupCalendarsResult) => void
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
        await vi.advanceTimersByTimeAsync(2_000)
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
        await vi.advanceTimersByTimeAsync(2_000)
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
        await vi.advanceTimersByTimeAsync(4_999)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)

      view.rerender({ localEditRevision: 3, localEditPace: 'number' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_999)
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
        await vi.advanceTimersByTimeAsync(4_999)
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
