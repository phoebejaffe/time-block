import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isRateLimitError,
  listCalendars,
  rateLimitBackoff,
  syncTasksToCalendar,
} from './calendarApi'
import { refreshAccessToken } from './google'
import type { PushedEvent } from './pushedEvents'
import type { Task } from './tasks'
import { mockGapiCalendar } from '../test/mockGapiCalendar'

vi.mock('./google', () => ({
  refreshAccessToken: vi.fn(),
}))

const RATE_LIMIT_403 = {
  status: 403,
  result: {
    error: {
      code: 403,
      message: 'Rate Limit Exceeded',
      errors: [
        {
          domain: 'usageLimits',
          reason: 'rateLimitExceeded',
          message: 'Rate Limit Exceeded',
        },
      ],
    },
  },
}

const realSleep = rateLimitBackoff.sleep

function rateLimited(times: number) {
  return { error: RATE_LIMIT_403, times }
}

const anchor = {
  kind: 'start' as const,
  at: new Date('2026-07-23T15:00:00.000Z').toISOString(),
}
const tasks: Task[] = [{ id: 't1', title: 'Focus', durationMinutes: 60 }]

describe('isRateLimitError', () => {
  it('matches 403/429 quota errors by reason, code, and message', () => {
    expect(isRateLimitError(RATE_LIMIT_403)).toBe(true)
    expect(isRateLimitError({ status: 429 })).toBe(true)
    expect(
      isRateLimitError({
        result: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
      }),
    ).toBe(true)
    expect(isRateLimitError({ status: 403, body: 'User Rate Limit Exceeded' })).toBe(
      true,
    )
    expect(isRateLimitError('Rate Limit Exceeded')).toBe(true)
  })

  it('does not match permission 403s or unrelated errors', () => {
    expect(isRateLimitError({ status: 403 })).toBe(false)
    expect(isRateLimitError({ status: 404 })).toBe(false)
    expect(
      isRateLimitError({
        result: { error: { code: 403, errors: [{ reason: 'forbidden' }] } },
      }),
    ).toBe(false)
    expect(isRateLimitError(null)).toBe(false)
  })
})

describe('gapi rate-limit backoff', () => {
  beforeEach(() => {
    vi.mocked(refreshAccessToken).mockReset().mockResolvedValue(true)
    rateLimitBackoff.sleep = () => Promise.resolve()
  })

  afterEach(() => {
    rateLimitBackoff.sleep = realSleep
  })

  it('retries a throttled call and returns the result', async () => {
    const { counts } = mockGapiCalendar({
      failures: { 'calendarList.list': rateLimited(1) },
    })

    const calendars = await listCalendars()

    expect(calendars.map((c) => c.id)).toEqual(['cal-1'])
    expect(counts.list).toBe(2)
    expect(refreshAccessToken).not.toHaveBeenCalled()
  })

  it('gives up after the retry budget on persistent throttling', async () => {
    const { counts } = mockGapiCalendar({
      failures: { 'calendarList.list': rateLimited(99) },
    })

    await expect(listCalendars()).rejects.toMatchObject({ status: 403 })
    expect(counts.list).toBe(5)
  })

  it('does not retry a non-quota 403', async () => {
    const { counts } = mockGapiCalendar({
      failures: {
        'calendarList.list': {
          error: {
            status: 403,
            result: { error: { code: 403, errors: [{ reason: 'forbidden' }] } },
          },
        },
      },
    })

    await expect(listCalendars()).rejects.toMatchObject({ status: 403 })
    expect(counts.list).toBe(1)
  })

  it('retries an insert during sync so the task still counts as created', async () => {
    const { counts } = mockGapiCalendar({
      failures: { 'events.insert': rateLimited(1) },
    })

    const result = await syncTasksToCalendar('cal-1', 'g1', tasks, anchor, [])

    expect(result.created).toBe(1)
    expect(result.failures).toHaveLength(0)
    expect(counts.insert).toBe(2)
  })

  it('retries an update during sync so the task still counts as updated', async () => {
    const calendar = mockGapiCalendar({
      failures: { 'events.update': rateLimited(1) },
    })
    calendar.seedEvent('cal-1', {
      id: 'evt-1',
      summary: 'Old title',
      start: { dateTime: '2026-07-23T15:00:00.000Z' },
      end: { dateTime: '2026-07-23T16:00:00.000Z' },
    })
    const pushed: PushedEvent[] = [
      {
        calendarId: 'cal-1',
        eventId: 'evt-1',
        taskId: 't1',
        groupId: 'g1',
        dayKey: '2026-07-23',
        pushedAt: '2026-07-23T00:00:00Z',
      },
    ]

    const result = await syncTasksToCalendar(
      'cal-1',
      'g1',
      tasks,
      anchor,
      pushed,
    )

    expect(result.updated).toBe(1)
    expect(result.failures).toHaveLength(0)
    expect(calendar.counts.update).toBe(2)
  })

  it('records a failure only after the retry budget is exhausted', async () => {
    const { counts } = mockGapiCalendar({
      failures: { 'events.insert': rateLimited(99) },
    })

    const result = await syncTasksToCalendar('cal-1', 'g1', tasks, anchor, [])

    expect(result.created).toBe(0)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({
      taskId: 't1',
      action: 'create',
    })
    expect(result.failures[0]!.message).toContain('Rate Limit Exceeded')
    expect(counts.insert).toBe(5)
  })
})
