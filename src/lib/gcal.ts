import { isIOS } from './platform'
import { readGoogleAccessToken } from './google'

/**
 * Calendar API facade. Web delegates to gapi.client; iOS goes straight to
 * the REST API because gapi does not support WKWebView — gapi.load and
 * gapi.client.init can silently hang there. Both sides resolve to the same
 * { result, status } envelope and throw gapi-shaped errors so
 * isAuthError/isRateLimitError/isNotFoundError keep working unchanged.
 */
type GcalResponse<T> = { result: T; status: number }

type QueryValue = string | number | boolean | undefined
type QueryParams = Record<string, QueryValue>

const CAL_API = 'https://www.googleapis.com/calendar/v3'

async function restRequest<T>(
  method: string,
  path: string,
  query: QueryParams = {},
  body?: unknown,
): Promise<GcalResponse<T>> {
  const token = readGoogleAccessToken()
  if (!token) throw new Error('No Google access token available')

  const url = new URL(`${CAL_API}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let parsed: { error?: { message?: string } } | undefined
    try {
      parsed = JSON.parse(text)
    } catch {
      /* keep the raw body as the message source */
    }
    throw {
      status: res.status,
      statusCode: res.status,
      result: parsed,
      body: text,
      message: parsed?.error?.message ?? res.statusText,
    }
  }

  if (res.status === 204) return { result: {} as T, status: res.status }
  return { result: (await res.json()) as T, status: res.status }
}

/**
 * Params are loose Records — the call sites were already passing exactly
 * these object literals to gapi, so the shape is the same contract.
 */
type CalListParams = Record<string, unknown>
type ListParams = { calendarId: string } & Record<string, unknown>
type EventParams = { calendarId: string; eventId: string } & Record<
  string,
  unknown
>
type InsertParams = {
  calendarId: string
  resource: gapi.client.calendar.Event
} & Record<string, unknown>
type UpdateParams = {
  calendarId: string
  eventId: string
  resource: gapi.client.calendar.Event
} & Record<string, unknown>

/** Call a gapi method and normalize the Response envelope. */
async function callWith<T>(
  fn: (...args: never[]) => gapi.client.Request<T>,
  params: Record<string, unknown>,
): Promise<GcalResponse<T>> {
  const res = await fn(params as never)
  // Some calls (delete, and test doubles) resolve with no body at all.
  return { result: res?.result as T, status: res?.status ?? 0 }
}

function eventPath(params: { calendarId: string; eventId?: string }): string {
  const base = `/calendars/${encodeURIComponent(params.calendarId)}/events`
  return params.eventId
    ? `${base}/${encodeURIComponent(params.eventId)}`
    : base
}

function eventsQuery(params: Record<string, unknown>): QueryParams {
  const {
    calendarId: _calendarId,
    eventId: _eventId,
    resource: _resource,
    ...query
  } = params
  return query as QueryParams
}

export const gcalCalendar = {
  calendarList: {
    list: (
      params: CalListParams,
    ): Promise<GcalResponse<gapi.client.calendar.CalendarList>> =>
      isIOS()
        ? restRequest('GET', '/users/me/calendarList', params as QueryParams)
        : callWith(gapi.client.calendar.calendarList.list, params),
  },
  events: {
    list: (
      params: ListParams,
    ): Promise<GcalResponse<gapi.client.calendar.Events>> =>
      isIOS()
        ? restRequest('GET', eventPath(params), eventsQuery(params))
        : callWith(gapi.client.calendar.events.list, params),
    get: (
      params: EventParams,
    ): Promise<GcalResponse<gapi.client.calendar.Event>> =>
      isIOS()
        ? restRequest('GET', eventPath(params))
        : callWith(gapi.client.calendar.events.get, params),
    insert: (
      params: InsertParams,
    ): Promise<GcalResponse<gapi.client.calendar.Event>> =>
      isIOS()
        ? restRequest(
            'POST',
            eventPath(params),
            eventsQuery(params),
            params.resource,
          )
        : callWith(gapi.client.calendar.events.insert, params),
    update: (
      params: UpdateParams,
    ): Promise<GcalResponse<gapi.client.calendar.Event>> =>
      isIOS()
        ? restRequest(
            'PUT',
            eventPath(params),
            eventsQuery(params),
            params.resource,
          )
        : callWith(gapi.client.calendar.events.update, params),
    delete: (params: EventParams): Promise<GcalResponse<void>> =>
      isIOS()
        ? restRequest('DELETE', eventPath(params), eventsQuery(params))
        : callWith(gapi.client.calendar.events.delete, params),
  },
}
