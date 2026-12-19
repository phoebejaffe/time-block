/**
 * Shared stateful in-memory Google Calendar fake for vitest.
 *
 * The fake deliberately models the Calendar API shapes used by production
 * (rather than a convenient subset): events are stored per calendar in the
 * same dateTime/extendedProperties/attendees shape gapi returns, reads are
 * full resources, writes replace/store those resources, and lookups on
 * absent events raise gapi-shaped 404s.
 */

export type MockStoredEvent = gapi.client.calendar.Event & {
  id: string
  status: string
}

export type MockGapiOperation =
  | 'calendarList.list'
  | 'events.list'
  | 'events.get'
  | 'events.insert'
  | 'events.update'
  | 'events.delete'

export type MockGapiRequest = {
  operation: MockGapiOperation
  params: Record<string, unknown>
}

/** Compact write/read log retained for assertions about API intent. */
export type MockGapiCall = {
  method:
    | 'calendarList.list'
    | 'events.list'
    | 'get'
    | 'insert'
    | 'update'
    | 'delete'
  calendarId?: string
  eventId?: string
  sendUpdates?: string
  attendees?: gapi.client.calendar.EventAttendee[]
  extendedProperties?: gapi.client.calendar.Event['extendedProperties']
  privateExtendedProperty?: string[]
}

export type MockGapiFailure = {
  /** Error object thrown verbatim, matching the many shapes gapi can throw. */
  error: unknown
  /** Number of matching calls to fail. Defaults to every matching call. */
  times?: number
  /** Optional request predicate for failures scoped to one calendar/event/write. */
  when?: (request: MockGapiRequest) => boolean
}

export type MockGapiCalendarOptions = {
  calendarListItems?: gapi.client.calendar.CalendarListEntry[]
  failures?: Partial<
    Record<MockGapiOperation, MockGapiFailure | MockGapiFailure[]>
  >
  /** Calendars whose inserts always fail with a quota-shaped error. */
  failInsertOn?: string[]
  afterInsert?: (
    calendar: MockGapiCalendar,
    inserted: MockStoredEvent,
    request: MockGapiRequest,
  ) => void
}

export type MockGapiCalendar = {
  /** Compact operation log; write entries expose sendUpdates/attendees/markers. */
  calls: MockGapiCall[]
  /** Full request log, including resource bodies and query parameters. */
  requests: MockGapiRequest[]
  /** Live per-operation attempt counts (failures count as attempts). */
  counts: {
    readonly list: number
    readonly eventList: number
    readonly get: number
    readonly insert: number
    readonly update: number
    readonly delete: number
  }
  /** Mutable so a test can arm/disarm insert failures between sync attempts. */
  failInsertOn: Set<string>
  seedEvent: (
    calendarId: string,
    event: gapi.client.calendar.Event & { id: string },
  ) => MockStoredEvent
  getEvent: (calendarId: string, eventId: string) => MockStoredEvent | undefined
  hasEvent: (calendarId: string, eventId: string) => boolean
  deleteEvent: (calendarId: string, eventId: string) => boolean
  eventIds: (calendarId: string) => string[]
  storedEvents: (calendarId: string) => MockStoredEvent[]
}

type EventRecord = {
  calendarId: string
  event: MockStoredEvent
}

type ActiveFailure = {
  error: unknown
  remaining: number
  when?: (request: MockGapiRequest) => boolean
}

const OPERATIONS: MockGapiOperation[] = [
  'calendarList.list',
  'events.list',
  'events.get',
  'events.insert',
  'events.update',
  'events.delete',
]

function cloneValue<T>(value: T): T {
  if (value === undefined) return value
  return structuredClone(value)
}

function notFoundError(eventId: string) {
  return {
    status: 404,
    statusCode: 404,
    message: 'Not Found',
    result: {
      error: {
        code: 404,
        message: 'Not Found',
        errors: [
          {
            domain: 'calendar',
            reason: 'notFound',
            message: `Event not found: ${eventId}`,
          },
        ],
      },
    },
  }
}

function eventTimeMs(
  value: gapi.client.calendar.EventDateTime | undefined,
): number | null {
  const raw = value?.dateTime ?? value?.date
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? time : null
}

/** Install a fresh in-memory Calendar API on globalThis.gapi. */
export function mockGapiCalendar(
  options: MockGapiCalendarOptions = {},
): MockGapiCalendar {
  const records = new Map<string, EventRecord>()
  const calls: MockGapiCall[] = []
  const requests: MockGapiRequest[] = []
  const failInsertOn = new Set(options.failInsertOn ?? [])
  const failures = new Map<MockGapiOperation, ActiveFailure[]>()
  let nextId = 1

  for (const operation of OPERATIONS) {
    const configured = options.failures?.[operation]
    const plans = configured
      ? Array.isArray(configured)
        ? configured
        : [configured]
      : []
    failures.set(
      operation,
      plans.map((plan) => ({
        error: plan.error,
        remaining: plan.times ?? Number.POSITIVE_INFINITY,
        ...(plan.when ? { when: plan.when } : {}),
      })),
    )
  }

  const key = (calendarId: string, eventId: string) =>
    `${calendarId}\u0000${eventId}`

  const recordRequest = (
    operation: MockGapiOperation,
    params: Record<string, unknown>,
  ): MockGapiRequest => {
    const request = {
      operation,
      params: cloneValue({ ...params }),
    }
    requests.push(request)
    return request
  }

  const recordCompactCall = (
    method: MockGapiCall['method'],
    params: Record<string, unknown>,
  ) => {
    const calendarId =
      typeof params.calendarId === 'string' ? params.calendarId : undefined
    if (method === 'calendarList.list') {
      calls.push({ method })
      return
    }
    if (method === 'events.list') {
      calls.push({
        method,
        calendarId,
        ...(Array.isArray(params.privateExtendedProperty)
          ? {
              privateExtendedProperty: [
                ...params.privateExtendedProperty,
              ] as string[],
            }
          : {}),
      })
      return
    }
    if (method === 'get') {
      calls.push({
        method,
        calendarId,
        eventId:
          typeof params.eventId === 'string' ? params.eventId : undefined,
      })
      return
    }
    if (method === 'delete') {
      calls.push({
        method,
        calendarId,
        sendUpdates:
          typeof params.sendUpdates === 'string'
            ? params.sendUpdates
            : undefined,
      })
      return
    }
    const resource = params.resource as gapi.client.calendar.Event | undefined
    calls.push({
      method,
      calendarId,
      sendUpdates:
        typeof params.sendUpdates === 'string' ? params.sendUpdates : undefined,
      attendees: cloneValue(resource?.attendees),
      extendedProperties: cloneValue(resource?.extendedProperties),
    })
  }

  const countOperation = (operation: MockGapiOperation) =>
    requests.filter((request) => request.operation === operation).length

  const throwConfiguredFailure = (
    operation: MockGapiOperation,
    request: MockGapiRequest,
  ) => {
    for (const failure of failures.get(operation) ?? []) {
      if (failure.remaining <= 0) continue
      if (failure.when && !failure.when(request)) continue
      failure.remaining -= 1
      throw failure.error
    }
  }

  const normalizeEvent = (
    event: gapi.client.calendar.Event & { id: string },
  ): MockStoredEvent => ({
    ...cloneValue(event),
    id: event.id,
    status: event.status ?? 'confirmed',
  })

  const apiEvent = (event: MockStoredEvent): MockStoredEvent =>
    cloneValue(event)

  let calendarApi: MockGapiCalendar

  const seedEvent = (
    calendarId: string,
    event: gapi.client.calendar.Event & { id: string },
  ): MockStoredEvent => {
    const stored = normalizeEvent(event)
    records.set(key(calendarId, event.id), { calendarId, event: stored })
    return stored
  }

  const findRecord = (calendarId: string, eventId: string) =>
    records.get(key(calendarId, eventId))

  const listEvents = async (params: Record<string, unknown>) => {
    const request = recordRequest('events.list', params)
    recordCompactCall('events.list', params)
    throwConfiguredFailure('events.list', request)

    const calendarId = String(params.calendarId ?? '')
    const privateFilters = (
      Array.isArray(params.privateExtendedProperty)
        ? params.privateExtendedProperty
        : []
    ).map((entry) => {
      const text = String(entry)
      const separator = text.indexOf('=')
      return [text.slice(0, separator), text.slice(separator + 1)] as const
    })
    const timeMin =
      typeof params.timeMin === 'string' ? Date.parse(params.timeMin) : null
    const timeMax =
      typeof params.timeMax === 'string' ? Date.parse(params.timeMax) : null

    let items = [...records.values()]
      .filter((record) => record.calendarId === calendarId)
      .map((record) => record.event)
      .filter((event) => {
        if (event.status === 'cancelled' && params.showDeleted !== true) {
          return false
        }
        if (
          !privateFilters.every(
            ([prop, value]) =>
              event.extendedProperties?.private?.[prop] === value,
          )
        ) {
          return false
        }
        const startsAt = eventTimeMs(event.start)
        const endsAt = eventTimeMs(event.end)
        if (timeMin !== null && endsAt !== null && endsAt <= timeMin) return false
        if (timeMax !== null && startsAt !== null && startsAt >= timeMax) {
          return false
        }
        return true
      })

    if (params.orderBy === 'startTime') {
      items = [...items].sort(
        (a, b) => (eventTimeMs(a.start) ?? 0) - (eventTimeMs(b.start) ?? 0),
      )
    }

    const maxResults =
      typeof params.maxResults === 'number' && params.maxResults >= 0
        ? Math.floor(params.maxResults)
        : items.length
    const offset =
      typeof params.pageToken === 'string' && params.pageToken
        ? Number.parseInt(params.pageToken, 10)
        : 0
    const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0
    const pageItems = items.slice(safeOffset, safeOffset + maxResults)
    const nextOffset = safeOffset + pageItems.length
    const nextPageToken = nextOffset < items.length ? String(nextOffset) : undefined

    return {
      result: {
        items: pageItems.map(apiEvent),
        ...(nextPageToken ? { nextPageToken } : {}),
      },
      status: 200,
    }
  }

  const events = {
    list: listEvents,
    get: async (params: Record<string, unknown>) => {
      const request = recordRequest('events.get', params)
      recordCompactCall('get', params)
      throwConfiguredFailure('events.get', request)

      const calendarId = String(params.calendarId ?? '')
      const eventId = String(params.eventId ?? '')
      const record = findRecord(calendarId, eventId)
      if (!record) throw notFoundError(eventId)
      return { result: apiEvent(record.event), status: 200 }
    },
    insert: async (params: Record<string, unknown>) => {
      const request = recordRequest('events.insert', params)
      recordCompactCall('insert', params)
      throwConfiguredFailure('events.insert', request)

      const calendarId = String(params.calendarId ?? '')
      if (failInsertOn.has(calendarId)) {
        throw { message: 'quota exceeded' }
      }
      const resource = (params.resource ?? {}) as gapi.client.calendar.Event
      const id = `evt-${nextId++}`
      const inserted = normalizeEvent({
        ...cloneValue(resource),
        id,
        status: resource.status ?? 'confirmed',
      })
      records.set(key(calendarId, id), { calendarId, event: inserted })
      options.afterInsert?.(calendarApi, inserted, request)
      return { result: apiEvent(inserted), status: 200 }
    },
    update: async (params: Record<string, unknown>) => {
      const request = recordRequest('events.update', params)
      recordCompactCall('update', params)
      throwConfiguredFailure('events.update', request)

      const calendarId = String(params.calendarId ?? '')
      const eventId = String(params.eventId ?? '')
      const existing = findRecord(calendarId, eventId)
      if (!existing) throw notFoundError(eventId)
      const resource = (params.resource ?? {}) as gapi.client.calendar.Event
      // Calendar's PUT update replaces the editable resource; id/status remain
      // server-owned when the client omits them.
      const updated: MockStoredEvent = {
        ...cloneValue(resource),
        id: eventId,
        status: resource.status ?? existing.event.status ?? 'confirmed',
      }
      records.set(key(calendarId, eventId), { calendarId, event: updated })
      return { result: apiEvent(updated), status: 200 }
    },
    delete: async (params: Record<string, unknown>) => {
      const request = recordRequest('events.delete', params)
      recordCompactCall('delete', params)
      throwConfiguredFailure('events.delete', request)

      const calendarId = String(params.calendarId ?? '')
      const eventId = String(params.eventId ?? '')
      if (!records.delete(key(calendarId, eventId))) {
        throw notFoundError(eventId)
      }
      return { result: {}, status: 204 }
    },
  }

  const calendarList = {
    list: async (params: Record<string, unknown>) => {
      const request = recordRequest('calendarList.list', params)
      recordCompactCall('calendarList.list', params)
      throwConfiguredFailure('calendarList.list', request)
      return {
        result: {
          items: cloneValue(
            options.calendarListItems ?? [
              {
                id: 'cal-1',
                summary: 'Main',
                primary: true,
                selected: true,
                accessRole: 'owner',
                backgroundColor: '#4285f4',
                foregroundColor: '#ffffff',
              },
            ],
          ),
        },
        status: 200,
      }
    },
  }

  calendarApi = {
    calls,
    requests,
    counts: {
      get list() {
        return countOperation('calendarList.list')
      },
      get eventList() {
        return countOperation('events.list')
      },
      get get() {
        return countOperation('events.get')
      },
      get insert() {
        return countOperation('events.insert')
      },
      get update() {
        return countOperation('events.update')
      },
      get delete() {
        return countOperation('events.delete')
      },
    },
    failInsertOn,
    seedEvent,
    getEvent: (calendarId, eventId) => findRecord(calendarId, eventId)?.event,
    hasEvent: (calendarId, eventId) => Boolean(findRecord(calendarId, eventId)),
    deleteEvent: (calendarId, eventId) => records.delete(key(calendarId, eventId)),
    eventIds: (calendarId) =>
      [...records.values()]
        .filter((record) => record.calendarId === calendarId)
        .map((record) => record.event.id),
    storedEvents: (calendarId) =>
      [...records.values()]
        .filter((record) => record.calendarId === calendarId)
        .map((record) => record.event),
  }

  ;(globalThis as unknown as { gapi: unknown }).gapi = {
    client: { calendar: { events, calendarList } },
  }

  return calendarApi
}
