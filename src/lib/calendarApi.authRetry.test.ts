import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteGroupFromCalendar,
  listCalendars,
} from './calendarApi'
import { refreshAccessToken } from './google'
import type { PushedEvent } from './pushedEvents'
import { mockGapiCalendar } from '../test/mockGapiCalendar'

vi.mock('./google', () => ({
  refreshAccessToken: vi.fn(),
}))

const AUTH_401 = { status: 401, message: 'Invalid Credentials' }

describe('gapi auth-error retry', () => {
  beforeEach(() => {
    vi.mocked(refreshAccessToken).mockReset().mockResolvedValue(true)
  })

  it('refreshes the token and retries once after a 401', async () => {
    const { counts } = mockGapiCalendar({
      failures: {
        'calendarList.list': { error: AUTH_401, times: 1 },
      },
    })

    const calendars = await listCalendars()

    expect(calendars.map((c) => c.id)).toEqual(['cal-1'])
    expect(counts.list).toBe(2)
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(refreshAccessToken).toHaveBeenCalledWith('retry')
  })

  it('surfaces the original error when the refresh fails', async () => {
    vi.mocked(refreshAccessToken).mockResolvedValue(false)
    const { counts } = mockGapiCalendar({
      failures: {
        'calendarList.list': { error: AUTH_401, times: 1 },
      },
    })

    await expect(listCalendars()).rejects.toMatchObject({ status: 401 })
    expect(counts.list).toBe(1)
  })

  it('surfaces the retried error when the call keeps failing', async () => {
    const { counts } = mockGapiCalendar({
      failures: {
        'calendarList.list': { error: AUTH_401 },
      },
    })

    await expect(listCalendars()).rejects.toMatchObject({ status: 401 })
    expect(counts.list).toBe(2)
  })

  it('does not refresh on non-auth errors', async () => {
    const { counts } = mockGapiCalendar({
      failures: {
        'calendarList.list': { error: { status: 403 } },
      },
    })

    await expect(listCalendars()).rejects.toMatchObject({ status: 403 })
    expect(counts.list).toBe(1)
    expect(refreshAccessToken).not.toHaveBeenCalled()
  })

  it('retries inside delete flows after a 401 on the event lookup', async () => {
    const calendar = mockGapiCalendar({
      failures: {
        'events.get': { error: AUTH_401, times: 1 },
      },
    })
    calendar.seedEvent('cal-1', { id: 'evt-1' })
    const pushed: PushedEvent[] = [
      {
        calendarId: 'cal-1',
        eventId: 'evt-1',
        taskId: 't1',
        groupId: 'g1',
        dayKey: '2026-10-26',
        pushedAt: '2026-10-26T00:00:00Z',
      },
    ]

    const result = await deleteGroupFromCalendar('g1', '2026-10-26', pushed)

    expect(result.removed).toBe(1)
    expect(result.failures).toHaveLength(0)
    expect(calendar.counts.get).toBe(2)
    expect(calendar.counts.delete).toBe(1)
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
  })
})
