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
})
