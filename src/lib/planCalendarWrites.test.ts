import { afterEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  syncGroupToCalendars: vi.fn(),
  deleteGroupFromCalendar: vi.fn(),
}))

vi.mock('./calendarApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./calendarApi')>()
  return {
    ...actual,
    syncGroupToCalendars: apiMocks.syncGroupToCalendars,
    deleteGroupFromCalendar: apiMocks.deleteGroupFromCalendar,
  }
})

import {
  calendarSyncOutboxForUid,
  saveCalendarSyncOutbox,
  upsertCalendarSyncOutboxEntry,
} from './calendarSyncOutbox'
import {
  removeCalendarAutoSync,
  upsertCalendarAutoSync,
  type CalendarAutoSync,
} from './calendarAutoSync'
import {
  PlanDayCalendarWriter,
  type PlanCalendarWriteContext,
  type PlanCalendarWriteStore,
} from './planCalendarWrites'
import {
  clearGroupDayCalendarPushSnapshot,
  clearGroupDayPushSnapshots,
  mergePushedEvents,
  stackPushFingerprint,
  upsertPushSnapshot,
  type PushSnapshot,
  type PushedEvent,
} from './pushedEvents'
import { mergeCalendarGuests } from './savedCalendarUsers'
import {
  resolveStack,
  type BlockGroup,
  type Plan,
} from './tasks'

const NOW = new Date(2026, 9, 15, 12, 0, 0)
const DAY_KEY = '2026-10-15'
const CALENDAR_ID = 'calendar-1'

function testGroup(): BlockGroup {
  return {
    id: 'group-1',
    tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
    anchor: {
      kind: 'start',
      at: new Date(2026, 9, 15, 9, 0, 0).toISOString(),
      pinned: true,
      pinnedAt: NOW.toISOString(),
    },
  }
}

function pushedEvent(eventId = 'event-1'): PushedEvent {
  return {
    calendarId: CALENDAR_ID,
    eventId,
    taskId: 'task-1',
    groupId: 'group-1',
    dayKey: DAY_KEY,
    pushedAt: NOW.toISOString(),
  }
}

function pushSnapshot(group: BlockGroup, fingerprint?: string): PushSnapshot {
  return {
    calendarId: CALENDAR_ID,
    groupId: group.id,
    dayKey: DAY_KEY,
    fingerprint: fingerprint ?? stackPushFingerprint(resolveStack(group.tasks, group.anchor)),
    savedAt: NOW.toISOString(),
  }
}

function autoSyncInstance(): CalendarAutoSync {
  return { groupId: 'group-1', dayKey: DAY_KEY, enabledAt: NOW.toISOString() }
}

function syncResult(
  group: BlockGroup,
  events: PushedEvent[],
  fingerprint?: string,
) {
  return {
    updated: 1,
    created: 0,
    removed: 0,
    failures: [],
    pushedEvents: events,
    pushSnapshots: [pushSnapshot(group, fingerprint)],
    removedCalendarIds: [],
    successfulCalendarIds: [CALENDAR_ID],
  }
}

function memoryStore(initial: PlanCalendarWriteContext) {
  let context = initial
  const store: PlanCalendarWriteStore = {
    read: () => context,
    applySyncMutation(mutation) {
      let plan: Plan = context.plan
      if (mutation.calendarGuests) {
        plan = {
          groups: plan.groups.map((group) => {
            if (group.id !== mutation.calendarGuests!.groupId) return group
            const merged = mergeCalendarGuests(
              group.calendarGuests,
              mutation.calendarGuests!.guestsByCalendar,
            )
            const next = { ...group }
            if (merged) next.calendarGuests = merged
            else delete next.calendarGuests
            return next
          }),
        }
      }
      let calendarAutoSyncs = context.calendarAutoSyncs
      if (mutation.automaticSync) {
        calendarAutoSyncs = mutation.automaticSync.enabled
          ? upsertCalendarAutoSync(
              calendarAutoSyncs,
              mutation.automaticSync.groupId,
              mutation.automaticSync.dayKey,
            )
          : removeCalendarAutoSync(
              calendarAutoSyncs,
              mutation.automaticSync.groupId,
              mutation.automaticSync.dayKey,
            )
      }
      let pushSnapshots = context.pushSnapshots
      for (const removed of mutation.removedCalendarIds) {
        pushSnapshots = clearGroupDayCalendarPushSnapshot(
          pushSnapshots,
          removed.calendarId,
          removed.groupId,
          removed.dayKey,
        )
      }
      for (const snapshot of mutation.pushSnapshots) {
        pushSnapshots = upsertPushSnapshot(
          pushSnapshots,
          snapshot.calendarId,
          snapshot.groupId,
          snapshot.dayKey,
          snapshot.fingerprint,
        )
      }
      context = {
        ...context,
        plan,
        calendarAutoSyncs,
        pushedEvents: mergePushedEvents(
          mutation.basePushedEvents,
          mutation.pushedEvents,
          context.pushedEvents,
        ),
        pushSnapshots,
      }
    },
    applyDeleteMutation(mutation) {
      context = {
        ...context,
        pushedEvents: mergePushedEvents(
          mutation.basePushedEvents,
          mutation.pushedEvents,
          context.pushedEvents,
        ),
        pushSnapshots: mutation.pushedEvents.some(
          (event) => event.groupId === mutation.groupId && event.dayKey === mutation.dayKey,
        )
          ? context.pushSnapshots
          : clearGroupDayPushSnapshots(
              context.pushSnapshots,
              mutation.groupId,
              mutation.dayKey,
            ),
        calendarAutoSyncs: removeCalendarAutoSync(
          context.calendarAutoSyncs,
          mutation.groupId,
          mutation.dayKey,
        ),
      }
    },
    setAutomaticSyncEnabled(groupId, dayKey, enabled) {
      context = {
        ...context,
        calendarAutoSyncs: enabled
          ? upsertCalendarAutoSync(context.calendarAutoSyncs, groupId, dayKey)
          : removeCalendarAutoSync(context.calendarAutoSyncs, groupId, dayKey),
      }
    },
  }
  return {
    store,
    setContext(updater: (current: PlanCalendarWriteContext) => PlanCalendarWriteContext) {
      context = updater(context)
    },
    get context() {
      return context
    },
  }
}

function baseContext(overrides: Partial<PlanCalendarWriteContext> = {}): PlanCalendarWriteContext {
  return {
    plan: { groups: [testGroup()] },
    pushedEvents: [],
    pushSnapshots: [],
    calendarAutoSyncs: [],
    executingGroupId: null,
    firebaseUid: 'uid-1',
    signedIn: true,
    offline: false,
    userDataLoading: false,
    ...overrides,
  }
}

function createWriter(store: PlanCalendarWriteStore) {
  return new PlanDayCalendarWriter({
    store,
    refreshEvents: vi.fn(async () => {}),
    hasWriteScope: () => true,
    now: () => NOW,
  })
}

afterEach(() => {
  saveCalendarSyncOutbox([])
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('PlanDayCalendarWriter', () => {
  it('makes committed tracking visible to the next serialized write without React rendering', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({ plan: { groups: [group] } }))
    apiMocks.syncGroupToCalendars
      .mockResolvedValueOnce(syncResult(group, [event], 'stale'))
      .mockResolvedValueOnce(syncResult(group, [event]))
    const writer = createWriter(memory.store)

    const outcome = await writer.commit({
      groupId: group.id,
      calendarIds: [CALENDAR_ID],
      autoSyncEnabled: true,
    })
    expect(outcome.kind).toBe('completed')
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
    expect(apiMocks.syncGroupToCalendars.mock.calls[1]?.[4]).toEqual(
      expect.arrayContaining([event]),
    )
    expect(memory.context.pushedEvents).toEqual([event])
  })

  it('serializes manual and automatic writes for the same plan-day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    let finishManual!: (value: ReturnType<typeof syncResult>) => void
    apiMocks.syncGroupToCalendars
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          finishManual = resolve
        }),
      )
      .mockResolvedValueOnce(syncResult(group, [event]))
    const writer = createWriter(memory.store)

    const manual = writer.commit({
      groupId: group.id,
      calendarIds: [CALENDAR_ID],
      autoSyncEnabled: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

    writer.evaluateAutomatic('instant')
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

    finishManual(syncResult(group, [event], 'stale'))
    await manual
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
  })



  it('queues a trailing write when an edit reverts to the synced state during a write', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const editedGroup = {
      ...group,
      tasks: [{ ...group.tasks[0]!, title: 'Edited title' }],
    }
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
      pushSnapshots: [pushSnapshot(group)],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    let finishFirst!: (value: ReturnType<typeof syncResult>) => void
    apiMocks.syncGroupToCalendars
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          finishFirst = resolve
        }),
      )
      .mockResolvedValueOnce(syncResult(group, [event]))
    const writer = createWriter(memory.store)

    memory.setContext((current) => ({
      ...current,
      plan: { groups: [editedGroup] },
    }))
    writer.evaluateAutomatic('instant')
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)

    memory.setContext((current) => ({
      ...current,
      plan: { groups: [group] },
    }))
    writer.evaluateAutomatic('instant')
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(1)
    expect(calendarSyncOutboxForUid('uid-1')[0]?.fingerprint).toBe(
      stackPushFingerprint(resolveStack(group.tasks, group.anchor)),
    )

    finishFirst(syncResult(editedGroup, [event]))
    await vi.advanceTimersByTimeAsync(0)
    expect(apiMocks.syncGroupToCalendars).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
  })


  it('preserves a reconstruction entry when an unrelated edit evaluates during recovery', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const editedGroup = {
      ...group,
      tasks: [{ ...group.tasks[0]!, title: 'Recovered title' }],
    }
    const recoveredFingerprint = stackPushFingerprint(
      resolveStack(editedGroup.tasks, editedGroup.anchor),
    )
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: group.id,
      dayKey: DAY_KEY,
      fingerprint: recoveredFingerprint,
      calendarIds: [CALENDAR_ID],
      snapshot: {
        tasks: editedGroup.tasks,
        anchor: editedGroup.anchor,
      },
      updatedAt: NOW.toISOString(),
    })
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [pushedEvent()],
      pushSnapshots: [pushSnapshot(group)],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    const writer = createWriter(memory.store)

    expect(writer.recoverPendingAutomaticSyncs('startup')).toBe(1)
    writer.evaluateAutomatic('number')

    expect(calendarSyncOutboxForUid('uid-1')[0]?.fingerprint).toBe(
      recoveredFingerprint,
    )
    writer.dispose()
  })


  it('keeps a valid outbox entry dormant while an untitled draft exists', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const untitledGroup = {
      ...group,
      tasks: [
        ...group.tasks,
        { id: 'draft-task', title: '', durationMinutes: 15 },
      ],
    }
    const owedGroup = {
      ...group,
      tasks: [{ ...group.tasks[0]!, title: 'Owed title' }],
    }
    const fingerprint = stackPushFingerprint(
      resolveStack(owedGroup.tasks, owedGroup.anchor),
    )
    upsertCalendarSyncOutboxEntry({
      uid: 'uid-1',
      groupId: group.id,
      dayKey: DAY_KEY,
      fingerprint,
      calendarIds: [CALENDAR_ID],
      snapshot: {
        tasks: owedGroup.tasks,
        anchor: owedGroup.anchor,
      },
      updatedAt: NOW.toISOString(),
    })
    const memory = memoryStore(baseContext({
      plan: { groups: [untitledGroup] },
      pushedEvents: [pushedEvent()],
      pushSnapshots: [pushSnapshot(group)],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    const writer = createWriter(memory.store)

    writer.evaluateAutomatic('instant')
    expect(calendarSyncOutboxForUid('uid-1')).toHaveLength(1)
    expect(writer.recoverPendingAutomaticSyncs('startup')).toBe(0)
    expect(calendarSyncOutboxForUid('uid-1')).toHaveLength(1)
    writer.dispose()
  })

  it('cancels queued automatic work when the setting disappears before feedback starts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    const writer = createWriter(memory.store)

    writer.evaluateAutomatic('instant')
    memory.store.setAutomaticSyncEnabled(group.id, DAY_KEY, false)
    writer.reconcileAutomaticSettings()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
  })

  it('commits a delete transaction and clears the plan-day automatic setting', async () => {
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
      pushSnapshots: [pushSnapshot(group)],
      calendarAutoSyncs: [autoSyncInstance()],
    }))
    apiMocks.deleteGroupFromCalendar.mockResolvedValue({
      removed: 1,
      failures: [],
      pushedEvents: [],
    })
    const refreshEvents = vi.fn(async () => {})
    const writer = new PlanDayCalendarWriter({
      store: memory.store,
      refreshEvents,
      hasWriteScope: () => true,
      now: () => NOW,
    })

    const outcome = await writer.delete({ groupId: group.id })

    expect(outcome).toMatchObject({ kind: 'completed', dayKey: DAY_KEY })
    expect(memory.context.pushedEvents).toEqual([])
    expect(memory.context.pushSnapshots).toEqual([])
    expect(memory.context.calendarAutoSyncs).toEqual([])
    expect(refreshEvents).toHaveBeenCalledTimes(1)
  })


  it('resolves the concrete occurrence before asking for delete confirmation', async () => {
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
    }))
    const confirm = vi.fn(() => false)
    const writer = createWriter(memory.store)

    const outcome = await writer.delete({ groupId: group.id, confirm })

    expect(outcome).toMatchObject({ kind: 'rejected', reason: 'cancelled', dayKey: DAY_KEY })
    expect(confirm).toHaveBeenCalledWith({ dayKey: DAY_KEY, pushedEvents: [event] })
    expect(apiMocks.deleteGroupFromCalendar).not.toHaveBeenCalled()
  })

  it('rejects a first commit without calendars before accepting the write', async () => {
    const memory = memoryStore(baseContext())
    const prepareManualWrite = vi.fn(async () => {})
    const writer = new PlanDayCalendarWriter({
      store: memory.store,
      refreshEvents: vi.fn(async () => {}),
      hasWriteScope: () => true,
      prepareManualWrite,
      now: () => NOW,
    })
    const onAccepted = vi.fn()
    const outcome = await writer.commit({
      groupId: 'group-1',
      calendarIds: [],
      onAccepted,
    })

    expect(outcome).toMatchObject({ kind: 'rejected', reason: 'no-calendars' })
    expect(onAccepted).not.toHaveBeenCalled()
    expect(prepareManualWrite).not.toHaveBeenCalled()
    expect(apiMocks.syncGroupToCalendars).not.toHaveBeenCalled()
  })
  it('logs manual commit results with pseudonymous per-calendar counts', async () => {
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
    }))
    const result = {
      ...syncResult(group, [event]),
      updated: 2,
      created: 1,
      removed: 1,
      calendarResults: [
        {
          calendarId: CALENDAR_ID,
          operation: 'sync' as const,
          updated: 2,
          created: 1,
          removed: 1,
          failures: 0,
        },
      ],
    }
    apiMocks.syncGroupToCalendars.mockResolvedValue(result)
    const diagnostics: { event: string; details?: Record<string, unknown> }[] = []
    const writer = new PlanDayCalendarWriter({
      store: memory.store,
      refreshEvents: vi.fn(async () => {}),
      hasWriteScope: () => true,
      now: () => NOW,
      onDiagnostic: (event, details) => diagnostics.push({ event, details }),
    })

    const outcome = await writer.commit({
      groupId: group.id,
      calendarIds: [CALENDAR_ID],
    })

    expect(outcome.kind).toBe('completed')
    expect(
      diagnostics.find((entry) => entry.event === 'write-start')?.details,
    ).toMatchObject({ source: 'manual', writeKind: 'commit' })
    const diagnostic = diagnostics.find((entry) => entry.event === 'manual-commit-result')
    expect(diagnostic?.details).toMatchObject({
      dayKey: DAY_KEY,
      operation: 'update',
      outcome: 'success',
      targetCalendarCount: 1,
      successfulCalendarCount: 1,
      updated: 2,
      created: 1,
      removed: 1,
      failures: 0,
      refreshOk: true,
    })
    const calendars = diagnostic?.details?.calendars as Record<string, unknown>[]
    expect(calendars).toHaveLength(1)
    expect(calendars[0]).toMatchObject({
      operation: 'sync',
      updated: 2,
      created: 1,
      removed: 1,
      failures: 0,
    })
    expect(calendars[0]?.calendarKey).toMatch(/^[0-9a-f]{8}$/)
    expect(JSON.stringify(diagnostic?.details)).not.toContain(CALENDAR_ID)
  })

  it('logs manual delete results separately from commits', async () => {
    const group = testGroup()
    const event = pushedEvent()
    const memory = memoryStore(baseContext({
      plan: { groups: [group] },
      pushedEvents: [event],
    }))
    apiMocks.deleteGroupFromCalendar.mockResolvedValue({
      removed: 1,
      failures: [],
      pushedEvents: [],
      calendarResults: [
        {
          calendarId: CALENDAR_ID,
          operation: 'delete' as const,
          updated: 0,
          created: 0,
          removed: 1,
          failures: 0,
        },
      ],
    })
    const diagnostics: { event: string; details?: Record<string, unknown> }[] = []
    const writer = new PlanDayCalendarWriter({
      store: memory.store,
      refreshEvents: vi.fn(async () => {}),
      hasWriteScope: () => true,
      now: () => NOW,
      onDiagnostic: (event, details) => diagnostics.push({ event, details }),
    })

    const outcome = await writer.delete({ groupId: group.id })

    expect(outcome.kind).toBe('completed')
    expect(
      diagnostics.find((entry) => entry.event === 'write-start')?.details,
    ).toMatchObject({ source: 'manual', writeKind: 'delete' })
    const diagnostic = diagnostics.find((entry) => entry.event === 'manual-delete-result')
    expect(diagnostic?.details).toMatchObject({
      dayKey: DAY_KEY,
      outcome: 'success',
      removed: 1,
      failures: 0,
      refreshOk: true,
    })
    expect(diagnostics.some((entry) => entry.event === 'manual-commit-result')).toBe(false)
  })

})
