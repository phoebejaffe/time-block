import { beforeEach, describe, expect, it } from 'vitest'
import {
  calendarSyncOutboxForUid,
  loadCalendarSyncOutbox,
  removeCalendarSyncOutboxEntry,
  saveCalendarSyncOutbox,
  upsertCalendarSyncOutboxEntry,
} from './calendarSyncOutbox'

function entry(
  overrides: Partial<Parameters<typeof upsertCalendarSyncOutboxEntry>[0]> = {},
): Parameters<typeof upsertCalendarSyncOutboxEntry>[0] {
  return {
    uid: 'uid-1',
    groupId: 'group-1',
    dayKey: '2026-10-15',
    fingerprint: 'fp-1',
    calendarIds: ['calendar-b', 'calendar-a', 'calendar-a'],
    snapshot: {
      tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
      anchor: { kind: 'start', at: '2026-10-15T16:00:00.000Z' },
    },
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

beforeEach(() => {
  saveCalendarSyncOutbox([])
})

describe('calendarSyncOutbox', () => {
  it('coalesces entries by user, group, and day while sorting calendar ids', () => {
    upsertCalendarSyncOutboxEntry(entry())
    upsertCalendarSyncOutboxEntry(entry({ fingerprint: 'fp-2' }))
    upsertCalendarSyncOutboxEntry(entry({ groupId: 'group-2', fingerprint: 'fp-3' }))

    const entries = calendarSyncOutboxForUid('uid-1')
    expect(entries).toHaveLength(2)
    expect(entries.find((item) => item.groupId === 'group-1')).toMatchObject({
      fingerprint: 'fp-2',
      calendarIds: ['calendar-a', 'calendar-b'],
      snapshot: {
        tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
        anchor: { kind: 'start', at: '2026-10-15T16:00:00.000Z' },
      },
    })
  })

  it('removes only the matching user plan-day entry', () => {
    upsertCalendarSyncOutboxEntry(entry())
    upsertCalendarSyncOutboxEntry(entry({ uid: 'uid-2' }))

    removeCalendarSyncOutboxEntry('uid-1', 'group-1', '2026-10-15')

    expect(calendarSyncOutboxForUid('uid-1')).toEqual([])
    expect(calendarSyncOutboxForUid('uid-2')).toHaveLength(1)
  })

  it('drops entries whose reconstruction snapshot is malformed', () => {
    saveCalendarSyncOutbox([
      entry({
        snapshot: {
          tasks: [{ id: 'task-1' } as never],
          anchor: { kind: 'start', at: '2026-10-15T16:00:00.000Z' },
        },
      }),
    ])

    expect(loadCalendarSyncOutbox()).toEqual([])
  })

  it('drops malformed entries and entries older than push-history retention', () => {
    saveCalendarSyncOutbox([
      entry({ fingerprint: 'recent' }),
      entry({
        groupId: 'old-group',
        fingerprint: 'old',
        updatedAt: new Date(Date.now() - 32 * 24 * 60 * 60 * 1000).toISOString(),
      }),
    ])
    globalThis.localStorage.setItem(
      'time-block:calendar-sync-outbox:v1',
      JSON.stringify([
        ...loadCalendarSyncOutbox(),
        { uid: 'uid-1', groupId: 'broken' },
      ]),
    )

    expect(loadCalendarSyncOutbox().map((item) => item.fingerprint)).toEqual([
      'recent',
    ])
    const stored = JSON.parse(
      globalThis.localStorage.getItem('time-block:calendar-sync-outbox:v1') ?? '[]',
    ) as Array<{ fingerprint?: string }>
    expect(stored.map((item) => item.fingerprint)).toEqual(['recent'])
  })
})
