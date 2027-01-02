import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  calendarsWritable,
  listCalendars,
  listEvents,
  type CalendarEvent,
  type GoogleCalendar,
} from '../lib/calendarApi'
import { formatError } from '../lib/errors'
import {
  googleDefaultVisibleCalendarIds,
  pruneVisibleCalendarIds,
  sameCalendarIdSet,
} from '../lib/userSettings'
import {
  buildScreenshotDemoCalendarData,
  isScreenshotDemoMode,
  screenshotDemoBaseTime,
} from '../lib/screenshotDemo'

type UseCalendarEventsOptions = {
  signedIn: boolean
  onError?: (message: string | null) => void
  hiddenIds?: Set<string>
  storedVisibleIds?: string[]
  settingsReady?: boolean
  onStoredVisibleIdsChange?: (ids: string[]) => void
}

export function useCalendarEvents({
  signedIn,
  onError,
  hiddenIds = new Set(),
  storedVisibleIds,
  settingsReady = false,
  onStoredVisibleIdsChange,
}: UseCalendarEventsOptions) {
  const demoData = useMemo(
    () =>
      isScreenshotDemoMode()
        ? buildScreenshotDemoCalendarData(screenshotDemoBaseTime())
        : null,
    [],
  )
  const [calendars, setCalendars] = useState<GoogleCalendar[]>(
    () => demoData?.calendars ?? [],
  )
  const [visibleIds, setVisibleIds] = useState<Set<string>>(
    () => new Set(demoData?.calendars.map((calendar) => calendar.id) ?? []),
  )
  const [googleEvents, setGoogleEvents] = useState<CalendarEvent[]>(
    () => demoData?.events ?? [],
  )
  const [range, setRange] = useState<{ start: Date; end: Date } | null>(null)
  const [busy, setBusy] = useState(false)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const persistVisibleRef = useRef(onStoredVisibleIdsChange)
  persistVisibleRef.current = onStoredVisibleIdsChange
  const hiddenIdsRef = useRef(hiddenIds)
  hiddenIdsRef.current = hiddenIds

  const writableCalendars = useMemo(
    () => calendarsWritable(calendars),
    [calendars],
  )

  const overlayIdsNext = useMemo(() => {
    const next = new Set<string>()
    for (const id of visibleIds) {
      if (!hiddenIds.has(id)) next.add(id)
    }
    return next
  }, [visibleIds, hiddenIds])
  // Firestore echoes hand us a fresh hiddenIds Set even when unchanged; keep
  // overlayIds referentially stable so refreshEvents doesn't refetch.
  const overlayIdsRef = useRef(overlayIdsNext)
  if (!sameCalendarIdSet(overlayIdsRef.current, overlayIdsNext)) {
    overlayIdsRef.current = overlayIdsNext
  }
  const overlayIds = overlayIdsRef.current

  const reset = useCallback(() => {
    setCalendars([])
    setVisibleIds(new Set())
    setGoogleEvents([])
  }, [])

  const refreshCalendars = useCallback(async () => {
    if (demoData) {
      setCalendars(demoData.calendars)
      return
    }
    const list = await listCalendars()
    setCalendars(list)
  }, [demoData])

  const refreshEvents = useCallback(async () => {
    if (!signedIn || !range || overlayIds.size === 0) {
      setGoogleEvents([])
      return
    }
    if (demoData) {
      const startMs = range.start.getTime()
      const endMs = range.end.getTime()
      setGoogleEvents(
        demoData.events.filter((event) => {
          if (!overlayIds.has(event.calendarId)) return false
          return Date.parse(event.start) < endMs && Date.parse(event.end) > startMs
        }),
      )
      return
    }
    const colorById = new Map(
      calendars.map((c) => [c.id, c.backgroundColor] as const),
    )
    const batches = await Promise.all(
      [...overlayIds].map((id) =>
        listEvents(
          id,
          range.start,
          range.end,
          colorById.get(id) ?? '#4285f4',
        ),
      ),
    )
    setGoogleEvents(batches.flat())
  }, [signedIn, range, overlayIds, calendars, demoData])

  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    ;(async () => {
      try {
        setBusy(true)
        await refreshCalendars()
        if (!cancelled) onErrorRef.current?.(null)
      } catch (err) {
        if (!cancelled) {
          onErrorRef.current?.(formatError(err))
        }
      } finally {
        if (!cancelled) setBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [signedIn, refreshCalendars])

  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    ;(async () => {
      try {
        await refreshEvents()
        if (!cancelled) onErrorRef.current?.(null)
      } catch (err) {
        if (!cancelled) {
          onErrorRef.current?.(formatError(err))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [signedIn, refreshEvents])

  useEffect(() => {
    if (!signedIn || !settingsReady || calendars.length === 0) return
    const available = calendars.map((c) => c.id)
    if (storedVisibleIds) {
      const next = pruneVisibleCalendarIds(storedVisibleIds, available) ?? []
      setVisibleIds((prev) =>
        sameCalendarIdSet(prev, next) ? prev : new Set(next),
      )
      if (!sameCalendarIdSet(storedVisibleIds, next)) {
        persistVisibleRef.current?.(next)
      }
      return
    }
    const listed = calendars.filter((c) => !hiddenIdsRef.current.has(c.id))
    const seeded = googleDefaultVisibleCalendarIds(listed)
    setVisibleIds(new Set(seeded))
    persistVisibleRef.current?.(seeded)
  }, [signedIn, settingsReady, calendars, storedVisibleIds])

  const toggleCalendar = useCallback((calendarId: string) => {
    setVisibleIds((prev) => {
      const next = new Set(prev)
      if (next.has(calendarId)) next.delete(calendarId)
      else next.add(calendarId)
      persistVisibleRef.current?.([...next])
      return next
    })
  }, [])

  const setDates = useCallback((start: Date, end: Date) => {
    setRange((prev) => {
      if (
        prev &&
        prev.start.getTime() === start.getTime() &&
        prev.end.getTime() === end.getTime()
      ) {
        return prev
      }
      return { start, end }
    })
  }, [])

  return {
    calendars,
    visibleIds,
    googleEvents,
    writableCalendars,
    busy,
    toggleCalendar,
    setDates,
    refreshEvents,
    reset,
  }
}
