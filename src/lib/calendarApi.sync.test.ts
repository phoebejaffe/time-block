import { beforeEach, describe, expect, it } from 'vitest'
import {
  deleteGroupFromCalendar,
  rateLimitBackoff,
  syncGroupToCalendars,
  syncTasksToCalendar,
} from './calendarApi'
import { toggleAnchorPreservingStack, type Task } from './tasks'
import { mockGapiCalendar } from '../test/mockGapiCalendar'

/** The private extendedProperties marker every pushed event should carry. */
function marker(groupId: string, taskId: string, dayKey: string) {
  return {
    private: {
      timeblock: '1',
      timeblockGroupId: groupId,
      timeblockTaskId: taskId,
      timeblockDayKey: dayKey,
    },
  }
}

describe('syncTasksToCalendar — per-day isolation', () => {
  beforeEach(() => {
    mockGapiCalendar()
  })

  const tasks: Task[] = [
    { id: 't1', title: 'Focus', durationMinutes: 60 },
  ]

  it('pushing the same group to a different day creates new events instead of moving the old ones', async () => {
    const day1Anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const day2Anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-24T15:00:00.000Z').toISOString(),
    }

    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      day1Anchor,
      [],
    )
    expect(first.created).toBe(1)
    expect(first.updated).toBe(0)
    expect(first.pushedEvents).toHaveLength(1)
    const day1Event = first.pushedEvents[0]!
    expect(day1Event.dayKey).toBe('2026-07-23')

    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      day2Anchor,
      first.pushedEvents,
    )

    // Must create a brand new event for the new day, not patch the old one.
    expect(second.created).toBe(1)
    expect(second.updated).toBe(0)
    expect(second.pushedEvents).toHaveLength(2)

    const day1Tracked = second.pushedEvents.find((e) => e.dayKey === '2026-07-23')
    const day2Tracked = second.pushedEvents.find((e) => e.dayKey === '2026-07-24')
    expect(day1Tracked).toBeTruthy()
    expect(day2Tracked).toBeTruthy()
    expect(day1Tracked!.eventId).not.toBe(day2Tracked!.eventId)
  })

  it('writes and tracks a Google event that crosses midnight', async () => {
    const calendar = mockGapiCalendar()
    const anchorAt = new Date(2026, 6, 23, 23, 0, 0)
    const endAt = new Date(2026, 6, 24, 1, 0, 0)
    const anchor = {
      kind: 'start' as const,
      at: anchorAt.toISOString(),
    }
    const result = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      [{ id: 't1', title: 'Late focus', durationMinutes: 120 }],
      anchor,
      [],
    )

    expect(result.created).toBe(1)
    expect(result.pushedEvents).toMatchObject([
      {
        calendarId: 'cal-1',
        groupId: 'group-1',
        taskId: 't1',
        dayKey: '2026-07-23',
      },
    ])
    const event = calendar.storedEvents('cal-1').at(0)
    expect(event).toMatchObject({
      start: { dateTime: anchorAt.toISOString() },
      end: { dateTime: endAt.toISOString() },
    })
  })

  it('pushes an end-anchored occurrence that starts the previous day', async () => {
    const calendar = mockGapiCalendar()
    const endAt = new Date(2026, 6, 24, 1, 0, 0)
    const result = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      [{ id: 't1', title: 'Early focus', durationMinutes: 120 }],
      { kind: 'end', at: endAt.toISOString() },
      [],
    )

    // Keyed by the day the stack starts, not the anchor's day.
    expect(result.pushedEvents[0]).toMatchObject({ dayKey: '2026-07-23' })
    expect(calendar.storedEvents('cal-1')[0]).toMatchObject({
      start: { dateTime: new Date(2026, 6, 23, 23, 0, 0).toISOString() },
      end: { dateTime: endAt.toISOString() },
    })
  })

  it('keeps updating the same events after toggling anchor kind on an overnight stack', async () => {
    const tasks: Task[] = [
      { id: 't1', title: 'Wind down', durationMinutes: 60 },
      { id: 't2', title: 'Sleep prep', durationMinutes: 60 },
    ]
    const endAnchor = {
      kind: 'end' as const,
      at: new Date(2026, 6, 24, 1, 0, 0).toISOString(),
    }
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      endAnchor,
      [],
    )
    expect(first.created).toBe(2)

    // Toggling to "starts at 11pm" keeps the same resolved times but moves
    // the anchor to the previous day — the day key must not change.
    const startAnchor = toggleAnchorPreservingStack(endAnchor, 120)
    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      startAnchor,
      first.pushedEvents,
    )
    expect(second.created).toBe(0)
    expect(second.updated).toBe(0)
    expect(second.removed).toBe(0)
    expect(second.pushedEvents.map((event) => event.eventId).sort()).toEqual(
      first.pushedEvents.map((event) => event.eventId).sort(),
    )
  })

  it('updates and deletes the same spillover occurrence', async () => {
    const calendar = mockGapiCalendar()
    const anchorAt = new Date(2026, 6, 23, 23, 0, 0)
    const anchor = { kind: 'start' as const, at: anchorAt.toISOString() }
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      [{ id: 't1', title: 'Late focus', durationMinutes: 120 }],
      anchor,
      [],
    )
    const eventId = first.pushedEvents[0]!.eventId

    const updated = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      [{ id: 't1', title: 'Late focus updated', durationMinutes: 90 }],
      anchor,
      first.pushedEvents,
    )
    expect(updated.updated).toBe(1)
    expect(updated.created).toBe(0)
    expect(updated.pushedEvents[0]!.eventId).toBe(eventId)
    expect(calendar.getEvent('cal-1', eventId)).toMatchObject({
      summary: 'Late focus updated',
      end: { dateTime: new Date(2026, 6, 24, 0, 30, 0).toISOString() },
    })

    const deleted = await deleteGroupFromCalendar(
      'group-1',
      '2026-07-23',
      updated.pushedEvents,
    )
    expect(deleted.removed).toBe(1)
    expect(deleted.pushedEvents).toEqual([])
    expect(deleted.calendarResults).toEqual([
      {
        calendarId: 'cal-1',
        operation: 'delete',
        updated: 0,
        created: 0,
        removed: 1,
        failures: 0,
      },
    ])
    expect(calendar.hasEvent('cal-1', eventId)).toBe(false)
  })

  it('updating one day does not touch the calendar event on another day', async () => {
    const day1Anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const day2Anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-24T15:00:00.000Z').toISOString(),
    }

    const afterDay1 = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      day1Anchor,
      [],
    )
    const afterDay2 = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      day2Anchor,
      afterDay1.pushedEvents,
    )

    const day1EventIdBefore = afterDay2.pushedEvents.find(
      (e) => e.dayKey === '2026-07-23',
    )!.eventId

    // Update the day-1 stack again (e.g. edited duration) — day 2 must be untouched.
    const updatedTasks: Task[] = [
      { id: 't1', title: 'Focus (renamed)', durationMinutes: 90 },
    ]
    const afterUpdateDay1 = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      updatedTasks,
      day1Anchor,
      afterDay2.pushedEvents,
    )

    expect(afterUpdateDay1.updated).toBe(1)
    expect(afterUpdateDay1.created).toBe(0)

    const day1EventAfter = afterUpdateDay1.pushedEvents.find(
      (e) => e.dayKey === '2026-07-23',
    )!
    const day2EventAfter = afterUpdateDay1.pushedEvents.find(
      (e) => e.dayKey === '2026-07-24',
    )!

    // Same event id reused for day 1 (an in-place update), day 2 unaffected.
    expect(day1EventAfter.eventId).toBe(day1EventIdBefore)
    expect(day2EventAfter.eventId).toBe(
      afterDay2.pushedEvents.find((e) => e.dayKey === '2026-07-24')!.eventId,
    )
  })

  it('skips empty blocks and removes previously pushed events when a block becomes empty', async () => {
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }

    const normalTasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      normalTasks,
      anchor,
      [],
    )
    expect(first.created).toBe(1)
    expect(first.pushedEvents).toHaveLength(1)

    const withEmpty: Task[] = [
      { id: 't1', title: 'Focus', durationMinutes: 60, empty: true },
      { id: 't2', title: 'Next', durationMinutes: 30 },
    ]
    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      withEmpty,
      anchor,
      first.pushedEvents,
    )

    expect(second.removed).toBe(1)
    expect(second.created).toBe(1)
    expect(second.pushedEvents.filter((e) => e.taskId === 't1')).toHaveLength(0)
    expect(second.pushedEvents.find((e) => e.taskId === 't2')).toBeTruthy()
  })

  it('skips disabled blocks and removes previously pushed events when a block is disabled', async () => {
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }

    const normalTasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      normalTasks,
      anchor,
      [],
    )
    expect(first.created).toBe(1)

    const withDisabled: Task[] = [
      { id: 't1', title: 'Focus', durationMinutes: 60, disabled: true },
      { id: 't2', title: 'Next', durationMinutes: 30 },
    ]
    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      withDisabled,
      anchor,
      first.pushedEvents,
    )

    expect(second.removed).toBe(1)
    expect(second.created).toBe(1)
    expect(second.pushedEvents.filter((e) => e.taskId === 't1')).toHaveLength(0)
    expect(second.pushedEvents.find((e) => e.taskId === 't2')).toBeTruthy()
  })
})

describe('syncTasksToCalendar — delta reconciliation', () => {
  const anchor = {
    kind: 'start' as const,
    at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
  }

  it('skips writes and per-event reads when the remote event already matches', async () => {
    const calendar = mockGapiCalendar()
    const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      [],
    )
    expect(first.created).toBe(1)
    const countsBefore = { ...calendar.counts }

    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
    )

    expect(second.updated).toBe(0)
    expect(second.created).toBe(0)
    expect(second.removed).toBe(0)
    expect(calendar.counts.get).toBe(countsBefore.get)
    expect(calendar.counts.insert).toBe(countsBefore.insert)
    expect(calendar.counts.update).toBe(countsBefore.update)
  })

  it('still completes manual progress when every event is unchanged', async () => {
    mockGapiCalendar()
    const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      [],
    )
    const progress: { current: number; total: number; label: string }[] = []

    await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
      null,
      (step) => progress.push(step),
    )

    expect(progress[0]).toMatchObject({ current: 0, total: 1 })
    expect(progress.at(-1)).toMatchObject({ current: 1, total: 1 })
  })

  it('updates only the events whose Google payload changed', async () => {
    const calendar = mockGapiCalendar()
    const tasks: Task[] = [
      { id: 't1', title: 'Focus', durationMinutes: 60 },
      { id: 't2', title: 'Break', durationMinutes: 15 },
      { id: 't3', title: 'Review', durationMinutes: 30 },
    ]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      [],
    )
    expect(first.created).toBe(3)
    const countsBefore = { ...calendar.counts }

    const renamed = tasks.map((task, index) =>
      index === 0 ? { ...task, title: 'Deep focus' } : task,
    )
    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      renamed,
      anchor,
      first.pushedEvents,
    )

    expect(second.updated).toBe(1)
    expect(second.created).toBe(0)
    expect(calendar.counts.update).toBe(countsBefore.update + 1)
    expect(calendar.counts.get).toBe(countsBefore.get)
  })

  it('treats equivalent RFC3339 offsets and Google-added attendee metadata as unchanged', async () => {
    const calendar = mockGapiCalendar()
    const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const guests = [{ email: 'ada@example.com', name: 'Ada' }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      [],
      null,
      undefined,
      undefined,
      guests,
    )
    const stored = calendar.getEvent('cal-1', first.pushedEvents[0]!.eventId)!
    stored.start = { dateTime: '2026-07-23T10:00:00.000-05:00' }
    stored.end = { dateTime: '2026-07-23T11:00:00.000-05:00' }
    stored.attendees = [
      {
        email: 'ada@example.com',
        displayName: 'Ada',
        responseStatus: 'accepted',
        organizer: true,
      },
    ]
    const countsBefore = { ...calendar.counts }

    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
      null,
      undefined,
      undefined,
      guests,
    )

    expect(second.updated).toBe(0)
    expect(calendar.counts.update).toBe(countsBefore.update)
    expect(calendar.counts.get).toBe(countsBefore.get)
  })

  it('does not rewrite an unchanged event only because the love emoji differs', async () => {
    const calendar = mockGapiCalendar()
    const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      [],
    )
    const stored = calendar.getEvent('cal-1', first.pushedEvents[0]!.eventId)!
    stored.description = 'Added via Time Block, with love 💚'
    const countsBefore = { ...calendar.counts }

    const second = await syncTasksToCalendar(
      'cal-1',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
    )

    expect(second.updated).toBe(0)
    expect(calendar.counts.update).toBe(countsBefore.update)
    expect(calendar.counts.get).toBe(countsBefore.get)
  })
})

describe('syncGroupToCalendars — multi-calendar', () => {
  beforeEach(() => {
    mockGapiCalendar()
  })

  const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
  const anchor = {
    kind: 'start' as const,
    at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
  }

  it('syncs the same group to multiple calendars', async () => {
    const result = await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      tasks,
      anchor,
      [],
    )

    expect(result.created).toBe(2)
    expect(result.failures).toHaveLength(0)
    expect(result.pushSnapshots).toHaveLength(2)
    expect(result.pushedEvents).toHaveLength(2)
    expect(
      new Set(result.pushedEvents.map((event) => event.calendarId)),
    ).toEqual(new Set(['cal-a', 'cal-b']))
    expect(result.calendarResults).toEqual([
      {
        calendarId: 'cal-a',
        operation: 'sync',
        updated: 0,
        created: 1,
        removed: 0,
        failures: 0,
      },
      {
        calendarId: 'cal-b',
        operation: 'sync',
        updated: 0,
        created: 1,
        removed: 0,
        failures: 0,
      },
    ])
  })

  it('deletes from calendars removed from the selection', async () => {
    const first = await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      tasks,
      anchor,
      [],
    )
    const second = await syncGroupToCalendars(
      ['cal-a'],
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
    )

    expect(second.removed).toBe(1)
    expect(second.removedCalendarIds).toEqual(['cal-b'])
    expect(second.pushedEvents.every((event) => event.calendarId === 'cal-a')).toBe(
      true,
    )
    expect(second.calendarResults).toEqual([
      {
        calendarId: 'cal-b',
        operation: 'delete',
        updated: 0,
        created: 0,
        removed: 1,
        failures: 0,
      },
      {
        calendarId: 'cal-a',
        operation: 'sync',
        updated: 0,
        created: 0,
        removed: 0,
        failures: 0,
      },
    ])
  })

  it('deletes from every calendar when the selection is empty', async () => {
    const first = await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      tasks,
      anchor,
      [],
    )
    const second = await syncGroupToCalendars(
      [],
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
    )

    expect(second.removed).toBe(2)
    expect(second.created).toBe(0)
    expect(second.updated).toBe(0)
    expect(new Set(second.removedCalendarIds)).toEqual(new Set(['cal-a', 'cal-b']))
    expect(second.pushedEvents).toEqual([])
  })

  it('writes a distinct attendee list per calendar', async () => {
    const { calls } = mockGapiCalendar()
    await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      tasks,
      anchor,
      [],
      null,
      undefined,
      {
        'cal-a': [{ email: 'ada@example.com', name: 'Ada' }],
        'cal-b': [{ email: 'bob@example.com' }],
      },
    )
    const inserts = calls.filter((c) => c.method === 'insert')
    expect(inserts).toHaveLength(2)
    expect(inserts.find((c) => c.calendarId === 'cal-a')).toEqual({
      method: 'insert',
      calendarId: 'cal-a',
      sendUpdates: 'none',
      attendees: [{ email: 'ada@example.com', displayName: 'Ada' }],
      extendedProperties: marker('group-1', 't1', '2026-07-23'),
    })
    expect(inserts.find((c) => c.calendarId === 'cal-b')).toEqual({
      method: 'insert',
      calendarId: 'cal-b',
      sendUpdates: 'none',
      attendees: [{ email: 'bob@example.com' }],
      extendedProperties: marker('group-1', 't1', '2026-07-23'),
    })
  })

  it('omits failed calendars from successfulCalendarIds', async () => {
    const realSleep = rateLimitBackoff.sleep
    rateLimitBackoff.sleep = () => Promise.resolve()
    try {
      mockGapiCalendar({ failInsertOn: ['cal-b'] })
      const result = await syncGroupToCalendars(
        ['cal-a', 'cal-b'],
        'group-1',
        tasks,
        anchor,
        [],
      )
      expect(result.successfulCalendarIds).toEqual(['cal-a'])
      expect(result.created).toBe(1)
      expect(result.failures).toHaveLength(1)
      expect(result.failures[0]?.action).toBe('create')
      expect(result.calendarResults).toEqual([
        {
          calendarId: 'cal-a',
          operation: 'sync',
          updated: 0,
          created: 1,
          removed: 0,
          failures: 0,
        },
        {
          calendarId: 'cal-b',
          operation: 'sync',
          updated: 0,
          created: 0,
          removed: 0,
          failures: 1,
        },
      ])
    } finally {
      rateLimitBackoff.sleep = realSleep
    }
  })

  it('marks transport failures as transient network failures without marking HTTP errors', async () => {
    mockGapiCalendar({
      failures: {
        'events.insert': [
          {
            error: new TypeError('Load failed'),
            times: 1,
            when: (request) => request.params.calendarId === 'cal-a',
          },
          {
            error: { status: 403, message: 'Insufficient permission' },
            times: 1,
            when: (request) => request.params.calendarId === 'cal-b',
          },
        ],
      },
    })

    const result = await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      tasks,
      anchor,
      [],
    )

    expect(result.failures).toHaveLength(2)
    expect(result.failures[0]).toMatchObject({
      action: 'create',
      transientNetwork: true,
    })
    expect(result.failures[1]).toMatchObject({ action: 'create' })
    expect(result.failures[1]?.transientNetwork).not.toBe(true)
  })

  it('reports stepped progress for each sync attempt', async () => {
    const progress: { current: number; total: number; label: string }[] = []
    await syncGroupToCalendars(
      ['cal-a', 'cal-b'],
      'group-1',
      [
        { id: 't1', title: 'Focus', durationMinutes: 60 },
        { id: 't2', title: 'Break', durationMinutes: 15 },
      ],
      anchor,
      [],
      null,
      (step) => progress.push(step),
    )

    expect(progress[0]).toMatchObject({ current: 0, total: 4 })
    expect(progress.at(-1)).toMatchObject({ current: 4, total: 4 })
    expect(progress.some((step) => step.label.startsWith('Adding'))).toBe(true)
    expect(progress.filter((step) => step.current > 0)).toHaveLength(4)
  })
})

describe('deleteGroupFromCalendar — progress', () => {
  beforeEach(() => {
    mockGapiCalendar()
  })

  it('reports stepped remove progress', async () => {
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [
        { id: 't1', title: 'Focus', durationMinutes: 60 },
        { id: 't2', title: 'Break', durationMinutes: 15 },
      ],
      anchor,
      [],
    )
    const progress: { current: number; total: number; label: string }[] = []
    const dayKey = first.pushedEvents[0]!.dayKey
    await deleteGroupFromCalendar(
      'group-1',
      dayKey,
      first.pushedEvents,
      (step) => progress.push(step),
    )

    expect(progress[0]).toMatchObject({ current: 0, total: 2 })
    expect(progress.at(-1)).toMatchObject({ current: 2, total: 2 })
    expect(progress.some((step) => step.label.startsWith('Removing'))).toBe(true)
  })
})

describe('syncTasksToCalendar — attendees', () => {
  it('writes attendees and never emails guests', async () => {
    const { calls } = mockGapiCalendar()
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const guests = [{ email: 'ada@example.com', name: 'Ada' }]
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [{ id: 't1', title: 'Focus', durationMinutes: 60 }],
      anchor,
      [],
      null,
      undefined,
      undefined,
      guests,
    )
    expect(calls.filter((c) => c.method === 'insert')).toEqual([
      {
        method: 'insert',
        calendarId: 'cal-a',
        sendUpdates: 'none',
        attendees: [{ email: 'ada@example.com', displayName: 'Ada' }],
        extendedProperties: marker('group-1', 't1', '2026-07-23'),
      },
    ])

    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [{ id: 't1', title: 'Focus renamed', durationMinutes: 60 }],
      anchor,
      first.pushedEvents,
      null,
      undefined,
      undefined,
      guests,
    )
    expect(calls.filter((c) => c.method === 'update')).toEqual([
      {
        method: 'update',
        calendarId: 'cal-a',
        sendUpdates: 'none',
        attendees: [{ email: 'ada@example.com', displayName: 'Ada' }],
        extendedProperties: marker('group-1', 't1', '2026-07-23'),
      },
    ])

    await deleteGroupFromCalendar(
      'group-1',
      first.pushedEvents[0]!.dayKey,
      first.pushedEvents,
    )
    expect(calls.filter((c) => c.method === 'delete')).toEqual([
      { method: 'delete', calendarId: 'cal-a', sendUpdates: 'none' },
    ])
  })

  it('replaces attendees on update so removed guests are uninvited', async () => {
    const calendar = mockGapiCalendar()
    const { calls } = calendar
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const tasks = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
      null,
      undefined,
      undefined,
      [
        { email: 'ada@example.com', name: 'Ada' },
        { email: 'bob@example.com', name: 'Bob' },
      ],
    )

    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
      null,
      undefined,
      undefined,
      [{ email: 'bob@example.com', name: 'Bob' }],
    )
    expect(calls.filter((c) => c.method === 'update')).toEqual([
      {
        method: 'update',
        calendarId: 'cal-a',
        sendUpdates: 'none',
        attendees: [{ email: 'bob@example.com', displayName: 'Bob' }],
        extendedProperties: marker('group-1', 't1', '2026-07-23'),
      },
    ])
    expect(calendar.getEvent('cal-a', first.pushedEvents[0]!.eventId)?.attendees).toEqual([
      { email: 'bob@example.com', displayName: 'Bob' },
    ])

    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
      null,
      undefined,
      undefined,
      [],
    )
    expect(calls.filter((c) => c.method === 'update').at(-1)).toEqual({
      method: 'update',
      calendarId: 'cal-a',
      sendUpdates: 'none',
      attendees: [],
      extendedProperties: marker('group-1', 't1', '2026-07-23'),
    })
    expect(calendar.getEvent('cal-a', first.pushedEvents[0]!.eventId)?.attendees).toEqual([])
  })

  it('omits displayName when the guest has no name', async () => {
    const { calls } = mockGapiCalendar()
    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [{ id: 't1', title: 'Focus', durationMinutes: 60 }],
      {
        kind: 'start',
        at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
      },
      [],
      null,
      undefined,
      undefined,
      [{ email: 'ada@example.com' }],
    )
    expect(calls.filter((c) => c.method === 'insert')).toEqual([
      {
        method: 'insert',
        calendarId: 'cal-a',
        sendUpdates: 'none',
        attendees: [{ email: 'ada@example.com' }],
        extendedProperties: marker('group-1', 't1', '2026-07-23'),
      },
    ])
  })

  it('does not create events (or attendees) for empty or disabled blocks', async () => {
    const { calls } = mockGapiCalendar()
    const guests = [{ email: 'ada@example.com', name: 'Ada' }]
    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [
        { id: 't1', title: 'Gap', durationMinutes: 15, empty: true },
        { id: 't2', title: 'Skip', durationMinutes: 20, disabled: true },
        { id: 't3', title: 'Focus', durationMinutes: 60 },
      ],
      {
        kind: 'start',
        at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
      },
      [],
      null,
      undefined,
      undefined,
      guests,
    )
    expect(calls.filter((c) => c.method === 'insert')).toEqual([
      {
        method: 'insert',
        calendarId: 'cal-a',
        sendUpdates: 'none',
        attendees: [{ email: 'ada@example.com', displayName: 'Ada' }],
        extendedProperties: marker('group-1', 't3', '2026-07-23'),
      },
    ])
  })

  it('writes the block note into the Google event description', async () => {
    const calendar = mockGapiCalendar()
    const result = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [
        {
          id: 't1',
          title: 'Focus',
          durationMinutes: 60,
          note: 'bring keys',
        },
      ],
      {
        kind: 'start',
        at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
      },
      [],
    )
    const event = calendar.getEvent('cal-a', result.pushedEvents[0]!.eventId)
    expect(event?.description).toBe(
      'bring keys\n\nAdded via Time Block, with love ❤️',
    )
  })

  it('writes the block location into the Google event location', async () => {
    const calendar = mockGapiCalendar()
    const result = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [
        {
          id: 't1',
          title: 'Focus',
          durationMinutes: 60,
          location: '  Rocketship  ',
        },
      ],
      {
        kind: 'start',
        at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
      },
      [],
    )
    const event = calendar.getEvent('cal-a', result.pushedEvents[0]!.eventId)
    expect(event?.location).toBe('Rocketship')
  })
})

describe('syncTasksToCalendar — event markers', () => {
  const anchor = {
    kind: 'start' as const,
    at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
  }
  const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]

  it('stamps created events with the group/task/day marker', async () => {
    const calendar = mockGapiCalendar()
    const { calls } = calendar
    const result = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    const insert = calls.find((c) => c.method === 'insert')
    expect(insert?.extendedProperties).toEqual(
      marker('group-1', 't1', '2026-07-23'),
    )
    expect(
      calendar.getEvent('cal-a', result.pushedEvents[0]!.eventId)?.extendedProperties,
    ).toEqual(marker('group-1', 't1', '2026-07-23'))
  })

  it('recovers an event from its marker when local push history is missing', async () => {
    const { calls } = mockGapiCalendar()
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    const recovered = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    expect(recovered.created).toBe(0)
    expect(recovered.updated).toBe(0)
    expect(recovered.pushedEvents.map((event) => event.eventId)).toEqual([
      first.pushedEvents[0]!.eventId,
    ])
    expect(calls.filter((call) => call.method === 'insert')).toHaveLength(1)
  })

  it('deterministically removes a duplicate created by a concurrent device', async () => {
    const calendar = mockGapiCalendar({
      afterInsert: (fake, inserted) => {
        fake.seedEvent('cal-a', {
          ...inserted,
          id: 'evt-0-concurrent',
          summary: 'Concurrent device copy',
        })
      },
    })
    const { calls } = calendar

    const result = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    expect(result.failures).toEqual([])
    expect(result.created).toBe(1)
    expect(result.removed).toBe(1)
    expect(calendar.eventIds('cal-a')).toEqual(['evt-0-concurrent'])
    expect(result.pushedEvents.map((event) => event.eventId)).toEqual([
      'evt-0-concurrent',
    ])
    expect(calls.filter((call) => call.method === 'delete')).toHaveLength(1)
  })

  it('leaves marker-tagged events from another group or day untouched', async () => {
    const calendar = mockGapiCalendar()
    calendar.seedEvent('cal-a', {
      id: 'evt-other-group',
      summary: 'Other group',
      start: { dateTime: '2026-07-23T15:00:00.000Z' },
      end: { dateTime: '2026-07-23T16:00:00.000Z' },
      extendedProperties: marker('group-2', 't1', '2026-07-23'),
    })
    calendar.seedEvent('cal-a', {
      id: 'evt-other-day',
      summary: 'Other day',
      start: { dateTime: '2026-07-24T15:00:00.000Z' },
      end: { dateTime: '2026-07-24T16:00:00.000Z' },
      extendedProperties: marker('group-1', 't1', '2026-07-24'),
    })

    await syncTasksToCalendar('cal-a', 'group-1', tasks, anchor, [])

    expect(calendar.hasEvent('cal-a', 'evt-other-group')).toBe(true)
    expect(calendar.hasEvent('cal-a', 'evt-other-day')).toBe(true)
  })

  it('does not delete or repurpose a marker event for a block this plan does not know', async () => {
    // Another device added block t9 and pushed it, but this device's plan
    // has not caught up. The foreign event must survive verbatim: deleting
    // or repurposing it would destroy a newer device's real calendar event.
    const calendar = mockGapiCalendar()
    const { calls } = calendar
    calendar.seedEvent('cal-a', {
      id: 'evt-foreign',
      summary: 'Other device push',
      start: { dateTime: '2026-07-23T15:00:00.000Z' },
      end: { dateTime: '2026-07-23T16:00:00.000Z' },
      extendedProperties: marker('group-1', 't9', '2026-07-23'),
    })

    const result = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    expect(calendar.getEvent('cal-a', 'evt-foreign')?.summary).toBe('Other device push')
    expect(calls.filter((call) => call.method === 'delete')).toHaveLength(0)
    expect(result.removed).toBe(0)
    // t1 got its own fresh event instead of repurposing the foreign one,
    // and the foreign event is not adopted into push tracking.
    expect(result.created).toBe(1)
    expect(result.pushedEvents.map((event) => event.eventId)).not.toContain(
      'evt-foreign',
    )
  })

  it('still removes an event this device pushed for a block that is gone', async () => {
    // Regression guard for the adjudication claim: events already in the
    // synced push history ARE ours to clean up. t2 was pushed before and
    // the user has since deleted the block, so its event must be removed.
    const calendar = mockGapiCalendar()
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [
        { id: 't1', title: 'Focus', durationMinutes: 60 },
        { id: 't2', title: 'Gone', durationMinutes: 30 },
      ],
      anchor,
      [],
    )
    const t2EventId = first.pushedEvents.find(
      (event) => event.taskId === 't2',
    )!.eventId

    const second = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      first.pushedEvents,
    )

    expect(calendar.hasEvent('cal-a', t2EventId)).toBe(false)
    expect(second.removed).toBe(1)
    expect(second.pushedEvents.map((event) => event.taskId)).toEqual(['t1'])
  })

  it('re-stamps a reused event on update, following the new task id', async () => {
    const { calls } = mockGapiCalendar()
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )

    // A different block id reuses the tracked event — the marker must
    // re-tag it to the block it now represents.
    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [{ id: 't2', title: 'Focus', durationMinutes: 60 }],
      anchor,
      first.pushedEvents,
    )

    const update = calls.find((c) => c.method === 'update')
    expect(update?.extendedProperties).toEqual(
      marker('group-1', 't2', '2026-07-23'),
    )
  })

  it('preserves shared extended properties when refreshing the marker', async () => {
    const calendar = mockGapiCalendar()
    const { calls } = calendar
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )
    const stored = calendar.getEvent('cal-a', first.pushedEvents[0]!.eventId)!
    stored.extendedProperties = {
      ...stored.extendedProperties,
      shared: { otherApp: 'keep-me' },
    }

    await syncTasksToCalendar(
      'cal-a',
      'group-1',
      [{ id: 't1', title: 'Focus v2', durationMinutes: 90 }],
      anchor,
      first.pushedEvents,
    )

    const update = calls.find((c) => c.method === 'update')
    expect(update?.extendedProperties).toEqual({
      shared: { otherApp: 'keep-me' },
      private: marker('group-1', 't1', '2026-07-23').private,
    })
  })
})

describe('syncTasksToCalendar — failure recovery', () => {
  it('forgets a deleted event after failed recreation and creates it on retry', async () => {
    const calendar = mockGapiCalendar()
    const { failInsertOn } = calendar
    const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]
    const anchor = {
      kind: 'start' as const,
      at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
    }
    const first = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      [],
    )
    calendar.deleteEvent('cal-a', first.pushedEvents[0]!.eventId)
    failInsertOn.add('cal-a')

    const realSleep = rateLimitBackoff.sleep
    rateLimitBackoff.sleep = () => Promise.resolve()
    let failed: Awaited<ReturnType<typeof syncTasksToCalendar>>
    try {
      failed = await syncTasksToCalendar(
        'cal-a',
        'group-1',
        tasks,
        anchor,
        first.pushedEvents,
      )
    } finally {
      rateLimitBackoff.sleep = realSleep
    }

    expect(failed.created).toBe(0)
    expect(failed.failures.map((failure) => failure.action)).toEqual(['create'])
    expect(failed.pushedEvents).toEqual([])
    expect(failed.pushSnapshot).toBeNull()

    failInsertOn.delete('cal-a')
    const recovered = await syncTasksToCalendar(
      'cal-a',
      'group-1',
      tasks,
      anchor,
      failed.pushedEvents,
    )
    expect(recovered.failures).toEqual([])
    expect(recovered.created).toBe(1)
    expect(recovered.pushedEvents).toHaveLength(1)
    expect(recovered.pushSnapshot).not.toBeNull()
  })
})
