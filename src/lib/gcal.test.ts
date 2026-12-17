import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  isAuthError,
  isNotFoundError,
  isRateLimitError,
} from './calendarApi'
import { gcalCalendar } from './gcal'
import { readGoogleAccessToken } from './google'
import { isIOS } from './platform'

// Force the iOS REST path — gapi does not run inside WKWebView, so gcal.ts
// talks straight to the Calendar REST API when isIOS() is true.
vi.mock('./platform', () => ({
  isIOS: vi.fn(() => true),
  seedPlatform: () => undefined,
}))

// The token comes from the Google session — controlled per test.
vi.mock('./google', () => ({
  readGoogleAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
}))

let fetchMock: Mock

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string }

/** Plain-object Response double — restRequest only reads ok/status/text/json. */
function jsonResponse(status: number, body: unknown, statusText = ''): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

function errorResponse(status: number, body: unknown, statusText = ''): Response {
  return {
    ok: false,
    status,
    statusText,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  } as Response
}

function lastCall(): [URL, FetchInit] {
  const call = fetchMock.mock.calls.at(-1)
  expect(call).toBeDefined()
  return call as unknown as [URL, FetchInit]
}

describe('gcal REST facade (iOS restRequest)', () => {
  beforeEach(() => {
    vi.mocked(isIOS).mockReset().mockReturnValue(true)
    vi.mocked(readGoogleAccessToken)
      .mockReset()
      .mockReturnValue('test-access-token')
    fetchMock = vi.fn(async () => jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the bearer token and serializes query params into the URL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { items: [] }))

    await gcalCalendar.events.list({
      calendarId: 'team@group.calendar.google.com',
      timeMin: '2026-07-20T00:00:00.000Z',
      timeMax: '2026-07-27T00:00:00.000Z',
      singleEvents: true,
      maxResults: 2500,
      pageToken: undefined,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = lastCall()
    expect(url.origin).toBe('https://www.googleapis.com')
    expect(url.pathname).toBe(
      '/calendar/v3/calendars/team%40group.calendar.google.com/events',
    )
    expect(url.searchParams.get('timeMin')).toBe('2026-07-20T00:00:00.000Z')
    expect(url.searchParams.get('timeMax')).toBe('2026-07-27T00:00:00.000Z')
    expect(url.searchParams.get('singleEvents')).toBe('true')
    expect(url.searchParams.get('maxResults')).toBe('2500')
    // undefined params are dropped; routing params never leak into the query.
    expect(url.searchParams.has('pageToken')).toBe(false)
    expect(url.searchParams.has('calendarId')).toBe(false)
    expect(url.searchParams.has('eventId')).toBe(false)

    expect(init.method).toBe('GET')
    expect(init.headers?.Authorization).toBe('Bearer test-access-token')
    expect(init.headers?.['Content-Type']).toBeUndefined()
    expect(init.body).toBeUndefined()
  })

  it('posts the resource as JSON and keeps it out of the query string', async () => {
    const resource = {
      summary: 'Focus',
      start: { dateTime: '2026-07-23T15:00:00.000Z' },
      end: { dateTime: '2026-07-23T16:00:00.000Z' },
    } as gapi.client.calendar.Event
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'evt-1' }))

    const res = await gcalCalendar.events.insert({
      calendarId: 'primary',
      sendUpdates: 'all',
      resource,
    })

    const [url, init] = lastCall()
    expect(url.pathname).toBe('/calendar/v3/calendars/primary/events')
    expect(url.searchParams.get('sendUpdates')).toBe('all')
    expect(url.searchParams.has('resource')).toBe(false)
    expect(init.method).toBe('POST')
    expect(init.headers?.['Content-Type']).toBe('application/json')
    expect(init.body).toBe(JSON.stringify(resource))
    expect(res).toEqual({ result: { id: 'evt-1' }, status: 200 })
  })

  it('lists the calendar list with its params as the query', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { items: [{ id: 'primary', summary: 'Main' }] }),
    )

    const res = await gcalCalendar.calendarList.list({ minAccessRole: 'reader' })

    const [url] = lastCall()
    expect(url.pathname).toBe('/calendar/v3/users/me/calendarList')
    expect(url.searchParams.get('minAccessRole')).toBe('reader')
    expect(res.status).toBe(200)
    expect(res.result).toEqual({ items: [{ id: 'primary', summary: 'Main' }] })
  })

  it('returns an empty result for HTTP 204 without reading the body', async () => {
    const json = vi.fn()
    const text = vi.fn()
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 204,
      statusText: 'No Content',
      json,
      text,
    } as unknown as Response)

    const res = await gcalCalendar.events.delete({
      calendarId: 'primary',
      eventId: 'evt 1',
    })

    expect(res).toEqual({ result: {}, status: 204 })
    expect(json).not.toHaveBeenCalled()
    const [url, init] = lastCall()
    // event ids are percent-encoded in the path.
    expect(url.pathname).toBe('/calendar/v3/calendars/primary/events/evt%201')
    expect(init.method).toBe('DELETE')
  })

  it('throws before calling fetch when there is no access token', async () => {
    vi.mocked(readGoogleAccessToken).mockReturnValue(undefined)

    await expect(
      gcalCalendar.events.get({ calendarId: 'primary', eventId: 'evt-1' }),
    ).rejects.toThrow('No Google access token')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws a gapi-shaped 401 envelope that isAuthError accepts', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        401,
        {
          error: {
            code: 401,
            message: 'Request had invalid authentication credentials.',
            status: 'UNAUTHENTICATED',
          },
        },
        'Unauthorized',
      ),
    )

    const err = await gcalCalendar.events
      .get({ calendarId: 'primary', eventId: 'evt-1' })
      .catch((e) => e)

    expect(err).toMatchObject({
      status: 401,
      statusCode: 401,
      message: 'Request had invalid authentication credentials.',
    })
    expect(isAuthError(err)).toBe(true)
    expect(isNotFoundError(err)).toBe(false)
    expect(isRateLimitError(err)).toBe(false)
  })

  it('throws a gapi-shaped 404 envelope that isNotFoundError accepts', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        404,
        { error: { code: 404, message: 'Not Found' } },
        'Not Found',
      ),
    )

    const err = await gcalCalendar.events
      .get({ calendarId: 'primary', eventId: 'gone' })
      .catch((e) => e)

    expect(err).toMatchObject({ status: 404, statusCode: 404 })
    expect(isNotFoundError(err)).toBe(true)
    expect(isAuthError(err)).toBe(false)
    expect(isRateLimitError(err)).toBe(false)
  })

  it('throws a gapi-shaped 429 envelope that isRateLimitError accepts', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        429,
        {
          error: {
            code: 429,
            message: 'Quota exceeded for quota metric',
            errors: [{ reason: 'rateLimitExceeded' }],
          },
        },
        'Too Many Requests',
      ),
    )

    const err = await gcalCalendar.events
      .get({ calendarId: 'primary', eventId: 'evt-1' })
      .catch((e) => e)

    expect(err).toMatchObject({ status: 429, statusCode: 429 })
    expect(isRateLimitError(err)).toBe(true)
    expect(isAuthError(err)).toBe(false)
    expect(isNotFoundError(err)).toBe(false)
  })

  it('classifies a quota-reason 403 as rate-limited, not auth', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        403,
        {
          error: {
            code: 403,
            message: 'Rate Limit Exceeded',
            errors: [{ reason: 'userRateLimitExceeded' }],
          },
        },
        'Forbidden',
      ),
    )

    const err = await gcalCalendar.calendarList.list({}).catch((e) => e)

    expect(isRateLimitError(err)).toBe(true)
    expect(isAuthError(err)).toBe(false)
  })

  it('keeps the raw body and statusText when the error body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(502, 'upstream blew up', 'Bad Gateway'),
    )

    const err = await gcalCalendar.calendarList.list({}).catch((e) => e)

    expect(err).toMatchObject({
      status: 502,
      statusCode: 502,
      body: 'upstream blew up',
      message: 'Bad Gateway',
    })
    expect(err.result).toBeUndefined()
    expect(isAuthError(err)).toBe(false)
    expect(isNotFoundError(err)).toBe(false)
    expect(isRateLimitError(err)).toBe(false)
  })

  it('still throws a shaped envelope when the error body cannot be read', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      text: async () => {
        throw new Error('stream gone')
      },
    } as unknown as Response)

    const err = await gcalCalendar.calendarList.list({}).catch((e) => e)

    expect(err).toMatchObject({
      status: 500,
      statusCode: 500,
      body: '',
      message: 'Internal Server Error',
    })
  })
})
