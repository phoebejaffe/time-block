import { describe, expect, it } from 'vitest'
import { isPendingActionStale } from './nativeBridge'

const GRACE = 10 * 60_000
const NOW = Date.parse('2026-10-01T12:00:00.000Z')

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
