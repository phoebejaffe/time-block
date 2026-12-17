import { describe, expect, it } from 'vitest'
import { isPendingActionStale, serializeActivity } from './nativeBridge'
import type { WidgetSnapshot } from './widgetSnapshot'

const GRACE = 10 * 60_000
const NOW = Date.parse('2026-10-01T12:00:00.000Z')

describe('serializeActivity', () => {
  it('carries alarm block ownership through the Live Activity state', () => {
    const group = {
      id: 'group-1',
      name: 'Morning',
      color: '#0f6e56',
      executing: true,
      blocks: [
        {
          id: 'block-1',
          title: 'Focus',
          startAt: '2026-10-01T16:00:00.000Z',
          endAt: '2026-10-01T17:00:00.000Z',
          kind: 'normal',
          done: false,
        },
      ],
    } satisfies WidgetSnapshot['groups'][number]
    const alarm = {
      key: 'group-1:block-1:alarm-1',
      taskId: 'block-1',
      fireAt: '2026-10-01T16:30:00.000Z',
      blockTitle: 'Focus',
    }

    const state = JSON.parse(
      serializeActivity(group, new Date('2026-10-01T15:55:00.000Z'), [alarm]),
    )

    expect(state.upcomingAlarms).toEqual([alarm])
  })

  it('carries the immutable execution run id when present', () => {
    const group = {
      id: 'group-1',
      name: 'Morning',
      color: '#0f6e56',
      executing: true,
      blocks: [],
    } satisfies WidgetSnapshot['groups'][number]

    const state = JSON.parse(
      serializeActivity(
        group,
        new Date('2026-10-01T15:55:00.000Z'),
        [],
        'run-1',
      ),
    )

    expect(state.executionRunId).toBe('run-1')
  })
})

describe('isPendingActionStale', () => {
  it('is fresh when the action just happened', () => {
    expect(
      isPendingActionStale(
        { enqueuedAt: '2026-10-01T11:55:00.000Z' },
        NOW,
        GRACE,
      ),
    ).toBe(false)
  })

  it('is stale past the grace window', () => {
    expect(
      isPendingActionStale(
        { enqueuedAt: '2026-10-01T10:00:00.000Z' },
        NOW,
        GRACE,
      ),
    ).toBe(true)
  })

  it('drops a delay5 tapped on a long-past alarm (notification path)', () => {
    // Notification taps carry only alarmFireAt — acting on a 2h-old
    // alarm would extend whatever block happens to be running now.
    expect(
      isPendingActionStale(
        { alarmFireAt: '2026-10-01T10:00:00.000Z' },
        NOW,
        GRACE,
      ),
    ).toBe(true)
  })

  it('drops a delay5 tapped at fire time but drained hours later', () => {
    // FIFO taps carry both stamps; the later one (the tap) governs.
    expect(
      isPendingActionStale(
        {
          alarmFireAt: '2026-10-01T10:00:00.000Z',
          enqueuedAt: '2026-10-01T10:00:05.000Z',
        },
        NOW,
        GRACE,
      ),
    ).toBe(true)
  })

  it('is permissive when no timestamp exists (legacy native builds)', () => {
    expect(isPendingActionStale({}, NOW, GRACE)).toBe(false)
    expect(
      isPendingActionStale({ alarmFireAt: 'not-a-date' }, NOW, GRACE),
    ).toBe(false)
  })
})
