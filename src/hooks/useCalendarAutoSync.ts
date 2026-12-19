import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { syncGroupToCalendars } from '../lib/calendarApi'
import {
  CalendarAutoSyncCoordinator,
  calendarAutoSyncDebounceMs,
  calendarAutoSyncKey,
  calendarAutoSyncNeedsSync,
  calendarAutoSyncTargetCalendarIds,
  hasUntitledCalendarSyncBlock,
  type CalendarAutoSync,
  type CalendarAutoSyncStateMap,
} from '../lib/calendarAutoSync'
import { logDiagnostic } from '../lib/appDiagnostics'
import { formatError } from '../lib/errors'
import { hasWriteScope } from '../lib/google'
import type { NoticeKind, NoticeOptions } from '../lib/notice'
import {
  stackPushFingerprint,
  type PushSnapshot,
  type PushedEvent,
} from '../lib/pushedEvents'
import {
  resolveCalendarActionTarget,
  resolveStack,
  type Plan,
  type PlanContentEditPace,
} from '../lib/tasks'

type ShowNotice = (
  kind: NoticeKind,
  text: string,
  options?: NoticeOptions,
) => void

type ApplyCalendarSync = (
  baseEvents: PushedEvent[],
  events: PushedEvent[],
  snapshots: PushSnapshot[],
  removedCalendarIds?: { calendarId: string; groupId: string; dayKey: string }[],
) => void

export type UseCalendarAutoSyncOptions = {
  plan: Plan
  localEditRevision: number
  localEditPace?: PlanContentEditPace
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  calendarAutoSyncs: CalendarAutoSync[]
  executingGroupId: string | null
  firebaseUid: string | null
  signedIn: boolean
  offline: boolean
  userDataLoading: boolean
  refreshEvents: () => Promise<void>
  applyCalendarSync: ApplyCalendarSync
  show: ShowNotice
}

/**
 * Owns automatic calendar-write evaluation, feedback, serialization, and
 * close safety. App composes this controller; manual calendar operations
 * enqueue through the same coordinator so Google writes cannot interleave.
 */
export function useCalendarAutoSync(options: UseCalendarAutoSyncOptions) {
  const {
    plan,
    localEditRevision,
    localEditPace = 'number',
    pushedEvents,
    pushSnapshots,
    calendarAutoSyncs,
    executingGroupId,
    firebaseUid,
    signedIn,
    offline,
    userDataLoading,
    refreshEvents,
    applyCalendarSync,
    show,
  } = options
  const [calendarAutoSyncStates, setCalendarAutoSyncStates] =
    useState<CalendarAutoSyncStateMap>({})
  const autoSyncPerformRef = useRef<(groupId: string, dayKey: string) => Promise<void>>(
    async () => {},
  )
  const activePointerIdsRef = useRef<Set<number> | null>(null)
  if (!activePointerIdsRef.current) activePointerIdsRef.current = new Set()
  const activePointerIds = activePointerIdsRef.current
  const calendarWritesRef = useRef<CalendarAutoSyncCoordinator | null>(null)
  if (!calendarWritesRef.current) {
    calendarWritesRef.current = new CalendarAutoSyncCoordinator({
      canStart: () => activePointerIds.size === 0,
      perform: (groupId, dayKey) => autoSyncPerformRef.current(groupId, dayKey),
      onUnhandledError: (error, groupId, dayKey) => {
        logDiagnostic('sync', 'calendar-auto-sync-unhandled-error', {
          groupId,
          dayKey,
          error: error instanceof Error ? error.message : String(error),
        })
      },
    })
  }
  const calendarWrites = calendarWritesRef.current

  const contextRef = useRef({
    plan,
    pushedEvents,
    pushSnapshots,
    calendarAutoSyncs,
    executingGroupId,
    firebaseUid,
    signedIn,
    offline,
    userDataLoading,
    refreshEvents,
  })
  contextRef.current = {
    plan,
    pushedEvents,
    pushSnapshots,
    calendarAutoSyncs,
    executingGroupId,
    firebaseUid,
    signedIn,
    offline,
    userDataLoading,
    refreshEvents,
  }

  function setAutoSyncState(
    key: string,
    state: { status: 'syncing' | 'error'; message?: string },
  ) {
    setCalendarAutoSyncStates((current) => ({ ...current, [key]: state }))
  }

  function clearAutoSyncState(key: string) {
    setCalendarAutoSyncStates((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function queueCalendarAutoSync(
    groupId: string,
    dayKey: string,
    pace: PlanContentEditPace = 'instant',
  ) {
    const debounceMs = calendarAutoSyncDebounceMs(pace)
    if (debounceMs == null) return
    calendarWrites.queue(groupId, dayKey, debounceMs)
  }

  function evaluateCalendarAutoSyncs(pace: PlanContentEditPace = 'instant') {
    const context = contextRef.current
    if (pace === 'none') return
    if (!context.signedIn || context.offline || context.userDataLoading) return

    for (const instance of context.calendarAutoSyncs) {
      const group = context.plan.groups.find((g) => g.id === instance.groupId)
      if (!group) continue
      if (hasUntitledCalendarSyncBlock(group.tasks)) {
        calendarWrites.cancel(instance.groupId, instance.dayKey)
        continue
      }
      const { anchor, dayKey } = resolveCalendarActionTarget(
        group,
        new Date(),
        context.executingGroupId,
      )
      // Auto-sync is deliberately scoped to the concrete day instance that
      // was pushed. A floating template rolling into tomorrow does not carry
      // the setting — or create tomorrow's events — by itself.
      if (dayKey !== instance.dayKey) continue
      const calendarIds = calendarAutoSyncTargetCalendarIds(
        context.pushedEvents,
        context.pushSnapshots,
        instance.groupId,
        instance.dayKey,
      )
      if (calendarIds.length === 0) continue
      const fingerprint = stackPushFingerprint(resolveStack(group.tasks, anchor))
      const key = calendarAutoSyncKey(instance.groupId, instance.dayKey)
      const needsSync = calendarAutoSyncNeedsSync(
        context.pushSnapshots,
        calendarIds,
        instance.groupId,
        instance.dayKey,
        fingerprint,
      )
      if (needsSync) {
        queueCalendarAutoSync(instance.groupId, instance.dayKey, pace)
      } else if (!calendarWrites.hasWork(instance.groupId, instance.dayKey)) {
        clearAutoSyncState(key)
      }
    }
  }

  async function performCalendarAutoSync(groupId: string, dayKey: string) {
    const key = calendarAutoSyncKey(groupId, dayKey)
    const context = contextRef.current
    const clearState = () => clearAutoSyncState(key)
    setAutoSyncState(key, { status: 'syncing' })
    try {
      if (!context.signedIn || context.offline) {
        throw new Error('Reconnect to sync this plan to Google Calendar.')
      }
      if (!context.calendarAutoSyncs.some(
        (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
      )) {
        clearState()
        return
      }
      const group = context.plan.groups.find((g) => g.id === groupId)
      if (!group) {
        clearState()
        return
      }
      if (hasUntitledCalendarSyncBlock(group.tasks)) {
        clearState()
        return
      }
      const { anchor, dayKey: currentDayKey } = resolveCalendarActionTarget(
        group,
        new Date(),
        context.executingGroupId,
      )
      if (currentDayKey !== dayKey) {
        clearState()
        return
      }
      const calendarIds = calendarAutoSyncTargetCalendarIds(
        context.pushedEvents,
        context.pushSnapshots,
        groupId,
        dayKey,
      )
      if (calendarIds.length === 0) {
        clearState()
        return
      }
      const fingerprint = stackPushFingerprint(resolveStack(group.tasks, anchor))
      if (!calendarAutoSyncNeedsSync(
        context.pushSnapshots,
        calendarIds,
        groupId,
        dayKey,
        fingerprint,
      )) {
        clearState()
        return
      }
      if (!hasWriteScope()) {
        throw new Error(
          'Google Calendar write permission is needed. Open Auto-sync and press Update once to continue.',
        )
      }

      const basePushedEvents = context.pushedEvents
      const result = await syncGroupToCalendars(
        calendarIds,
        groupId,
        group.tasks,
        anchor,
        basePushedEvents,
        context.firebaseUid,
        undefined,
        group.calendarGuests ?? {},
      )
      // Flush the tracking render before this serialized write completes so
      // a queued manual/auto write behind it never plans from stale event ids.
      flushSync(() => {
        applyCalendarSync(
          basePushedEvents,
          result.pushedEvents,
          result.pushSnapshots,
          result.removedCalendarIds.map((calendarId) => ({
            calendarId,
            groupId,
            dayKey,
          })),
        )
      })
      let refreshError: unknown = null
      try {
        await context.refreshEvents()
      } catch (err) {
        refreshError = err
      }

      if (result.failures.length > 0) {
        const first = result.failures[0]!
        throw new Error(
          `Couldn't update “${first.title}” (${first.action}): ${first.message}`,
        )
      }
      clearState()
      if (refreshError) {
        show(
          'error',
          `Calendar updated, but couldn't refresh the calendar view: ${formatError(refreshError)}`,
        )
      }
    } catch (err) {
      const message = formatError(err)
      setAutoSyncState(key, { status: 'error', message })
      show('error', `Couldn't auto-sync calendar: ${message}`)
    }
  }

  autoSyncPerformRef.current = performCalendarAutoSync

  // Only local plan mutations trigger automatic writes. Remote Firestore
  // echoes use replacePlan and therefore do not bump localEditRevision —
  // otherwise every open device would race to write the same edit to Google.
  const evaluateCalendarAutoSyncsRef = useRef(evaluateCalendarAutoSyncs)
  evaluateCalendarAutoSyncsRef.current = evaluateCalendarAutoSyncs
  const lastAutoSyncEditRevisionRef = useRef(localEditRevision)
  useEffect(() => {
    if (lastAutoSyncEditRevisionRef.current === localEditRevision) return
    lastAutoSyncEditRevisionRef.current = localEditRevision
    evaluateCalendarAutoSyncsRef.current(localEditPace)
  }, [localEditRevision, localEditPace])

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      activePointerIds.add(event.pointerId)
    }
    function handlePointerEnd(event: PointerEvent) {
      activePointerIds.delete(event.pointerId)
    }
    function clearPointers() {
      activePointerIds.clear()
    }
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('pointerup', handlePointerEnd, true)
    window.addEventListener('pointercancel', handlePointerEnd, true)
    window.addEventListener('blur', clearPointers)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('pointerup', handlePointerEnd, true)
      window.removeEventListener('pointercancel', handlePointerEnd, true)
      window.removeEventListener('blur', clearPointers)
    }
  }, [activePointerIds])

  // Warn before abandoning an in-progress Google write. The browser controls
  // the exact copy; returning a value is the legacy-required trigger.
  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (calendarWrites.writesInFlight === 0) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [calendarWrites])

  // Removing the setting (or deleting the pushed instance) also removes its
  // device-local status and any pending trailing write.
  useEffect(() => {
    const enabledKeys = new Set(
      calendarAutoSyncs.map((instance) =>
        calendarAutoSyncKey(instance.groupId, instance.dayKey),
      ),
    )
    for (const key of Object.keys(calendarAutoSyncStates)) {
      if (!enabledKeys.has(key)) calendarWrites.cancelKey(key)
    }
    setCalendarAutoSyncStates((current) => {
      const entries = Object.entries(current).filter(([key]) =>
        enabledKeys.has(key),
      )
      return entries.length === Object.keys(current).length
        ? current
        : Object.fromEntries(entries)
    })
  }, [calendarAutoSyncs, calendarAutoSyncStates, calendarWrites])

  useEffect(() => () => calendarWrites.dispose(), [calendarWrites])

  return {
    calendarWrites,
    calendarAutoSyncStates,
    getContext: () => contextRef.current,
    queueCalendarAutoSync,
    clearCalendarAutoSyncState(groupId: string, dayKey: string) {
      clearAutoSyncState(calendarAutoSyncKey(groupId, dayKey))
    },
    setCalendarAutoSyncError(groupId: string, dayKey: string, message: string) {
      setAutoSyncState(calendarAutoSyncKey(groupId, dayKey), {
        status: 'error',
        message,
      })
    },
  }
}
