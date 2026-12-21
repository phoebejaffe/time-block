import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { syncGroupToCalendars } from '../lib/calendarApi'
import { logDiagnostic } from '../lib/appDiagnostics'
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
import { diagnosticErrorText, formatError, isNetworkError } from '../lib/errors'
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

function autoSyncDiagnostic(
  event: string,
  details?: Record<string, unknown>,
): void {
  logDiagnostic('sync', `calendar-auto-sync-${event}`, details)
}

const NETWORK_RETRY_DELAYS_MS = [5_000, 15_000, 60_000]

type NetworkRetryState = {
  groupId: string
  dayKey: string
  attempts: number
  phase: 'backing-off' | 'running' | 'exhausted'
}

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
  const activePointerIdsRef = useRef<Map<number, string> | null>(null)
  if (!activePointerIdsRef.current) activePointerIdsRef.current = new Map()
  const activePointerIds = activePointerIdsRef.current
  const calendarWritesRef = useRef<CalendarAutoSyncCoordinator | null>(null)
  if (!calendarWritesRef.current) {
    calendarWritesRef.current = new CalendarAutoSyncCoordinator({
      canStart: () => activePointerIds.size === 0,
      perform: (groupId, dayKey) => autoSyncPerformRef.current(groupId, dayKey),
      onUnhandledError: (error, groupId, dayKey) => {
        autoSyncDiagnostic('unhandled-error', {
          groupId: groupId.slice(0, 8),
          dayKey,
          error: diagnosticErrorText(error),
        })
      },
      onDiagnostic: autoSyncDiagnostic,
    })
  }
  const calendarWrites = calendarWritesRef.current
  const networkRetriesRef = useRef<Map<string, NetworkRetryState> | null>(null)
  if (!networkRetriesRef.current) networkRetriesRef.current = new Map()
  const networkRetries = networkRetriesRef.current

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

  function scheduleNetworkRetry(
    key: string,
    groupId: string,
    dayKey: string,
  ): boolean {
    const current = networkRetries.get(key)
    const attempts = current?.attempts ?? 0
    if (attempts >= NETWORK_RETRY_DELAYS_MS.length) {
      networkRetries.set(key, {
        groupId,
        dayKey,
        attempts,
        phase: 'exhausted',
      })
      autoSyncDiagnostic('write-pass-retry-exhausted', {
        groupId: groupId.slice(0, 8),
        dayKey,
        attempts,
      })
      return false
    }
    const delayMs = NETWORK_RETRY_DELAYS_MS[attempts]!
    networkRetries.set(key, {
      groupId,
      dayKey,
      attempts: attempts + 1,
      phase: 'backing-off',
    })
    autoSyncDiagnostic('write-pass-retry-scheduled', {
      groupId: groupId.slice(0, 8),
      dayKey,
      attempt: attempts + 1,
      delayMs,
    })
    calendarWrites.queue(groupId, dayKey, delayMs)
    clearAutoSyncState(key)
    return true
  }

  function markNetworkRetryRunning(key: string) {
    const current = networkRetries.get(key)
    if (current?.phase === 'backing-off') {
      networkRetries.set(key, { ...current, phase: 'running' })
    }
  }

  function recoverNetworkRetries(reason: string) {
    const networkRecovered = reason === 'online' || reason === 'session-online'
    if (!networkRecovered && document.visibilityState !== 'visible') return
    const context = contextRef.current
    if (!context.signedIn || context.offline || context.userDataLoading) return
    for (const [key, retry] of networkRetries) {
      const pending = calendarWrites.hasPendingWork(retry.groupId, retry.dayKey)
      const running =
        calendarWrites.hasWork(retry.groupId, retry.dayKey) && !pending
      if (running) continue
      const attempts = retry.phase === 'exhausted' ? 0 : retry.attempts
      networkRetries.set(key, {
        ...retry,
        attempts,
        phase: 'backing-off',
      })
      autoSyncDiagnostic('network-retry-recovery', {
        groupId: retry.groupId.slice(0, 8),
        dayKey: retry.dayKey,
        reason,
        attempts,
      })
      calendarWrites.queue(retry.groupId, retry.dayKey, 0)
    }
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
    autoSyncDiagnostic('evaluate-start', {
      pace,
      revision: localEditRevision,
      instances: context.calendarAutoSyncs.length,
    })
    if (!context.signedIn || context.offline || context.userDataLoading) {
      autoSyncDiagnostic('evaluate-skip', {
        pace,
        reason: !context.signedIn
          ? 'signed-out'
          : context.offline
            ? 'offline'
            : 'user-data-loading',
      })
      return
    }

    let queuedAny = false
    for (const instance of context.calendarAutoSyncs) {
      const group = context.plan.groups.find((g) => g.id === instance.groupId)
      if (!group) {
        autoSyncDiagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'group-missing',
        })
        continue
      }
      if (hasUntitledCalendarSyncBlock(group.tasks)) {
        autoSyncDiagnostic('evaluate-cancel', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'untitled-draft',
        })
        calendarWrites.cancel(instance.groupId, instance.dayKey)
        networkRetries.delete(
          calendarAutoSyncKey(instance.groupId, instance.dayKey),
        )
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
      if (dayKey !== instance.dayKey) {
        autoSyncDiagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          targetDayKey: dayKey,
          reason: 'day-mismatch',
        })
        continue
      }
      const calendarIds = calendarAutoSyncTargetCalendarIds(
        context.pushedEvents,
        context.pushSnapshots,
        instance.groupId,
        instance.dayKey,
      )
      if (calendarIds.length === 0) {
        autoSyncDiagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'no-target-calendars',
        })
        continue
      }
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
        queuedAny = true
        autoSyncDiagnostic('evaluate-queue', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          pace,
        })
        networkRetries.delete(key)
        queueCalendarAutoSync(instance.groupId, instance.dayKey, pace)
      } else {
        autoSyncDiagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'no-drift',
        })
        if (!calendarWrites.hasWork(instance.groupId, instance.dayKey)) {
          clearAutoSyncState(key)
        }
      }
    }
    if (!queuedAny) autoSyncDiagnostic('evaluate-no-writes', { pace })
  }

  async function performCalendarAutoSync(groupId: string, dayKey: string) {
    const key = calendarAutoSyncKey(groupId, dayKey)
    const context = contextRef.current
    const clearState = () => {
      networkRetries.delete(key)
      clearAutoSyncState(key)
    }
    const exitPass = (reason: string) => {
      autoSyncDiagnostic('write-pass-exit', {
        groupId: groupId.slice(0, 8),
        dayKey,
        reason,
      })
      clearState()
    }
    const finishWithError = (err: unknown, preserveNetworkRetry = false) => {
      const message = formatError(err)
      if (!preserveNetworkRetry) networkRetries.delete(key)
      autoSyncDiagnostic('write-pass-error', {
        groupId: groupId.slice(0, 8),
        dayKey,
        error: diagnosticErrorText(message),
      })
      setAutoSyncState(key, { status: 'error', message })
      show('error', `Couldn't auto-sync calendar: ${message}`)
    }
    const retryNetworkFailure = () => {
      if (
        calendarWrites.hasPendingWork(groupId, dayKey) ||
        calendarWrites.hasManualWork(groupId, dayKey)
      ) {
        networkRetries.delete(key)
        autoSyncDiagnostic('write-pass-retry-superseded', {
          groupId: groupId.slice(0, 8),
          dayKey,
        })
        clearAutoSyncState(key)
        return true
      }
      return scheduleNetworkRetry(key, groupId, dayKey)
    }
    autoSyncDiagnostic('write-pass-start', {
      groupId: groupId.slice(0, 8),
      dayKey,
    })
    markNetworkRetryRunning(key)
    setAutoSyncState(key, { status: 'syncing' })
    try {
      if (!context.signedIn || context.offline) {
        const retry = networkRetries.get(key)
        if (context.offline && retry?.phase === 'running') {
          networkRetries.set(key, { ...retry, phase: 'backing-off' })
          autoSyncDiagnostic('write-pass-retry-waiting-offline', {
            groupId: groupId.slice(0, 8),
            dayKey,
          })
          clearAutoSyncState(key)
          return
        }
        throw new Error('Reconnect to sync this plan to Google Calendar.')
      }
      if (!context.calendarAutoSyncs.some(
        (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
      )) {
        exitPass('setting-removed')
        return
      }
      const group = context.plan.groups.find((g) => g.id === groupId)
      if (!group) {
        exitPass('group-missing')
        return
      }
      if (hasUntitledCalendarSyncBlock(group.tasks)) {
        exitPass('untitled-draft')
        return
      }
      const { anchor, dayKey: currentDayKey } = resolveCalendarActionTarget(
        group,
        new Date(),
        context.executingGroupId,
      )
      if (currentDayKey !== dayKey) {
        exitPass(`day-mismatch:${currentDayKey}`)
        return
      }
      const calendarIds = calendarAutoSyncTargetCalendarIds(
        context.pushedEvents,
        context.pushSnapshots,
        groupId,
        dayKey,
      )
      if (calendarIds.length === 0) {
        exitPass('no-target-calendars')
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
        exitPass('no-drift')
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
        const transientNetwork = result.failures.some(
          (failure) => failure.transientNetwork === true,
        )
        autoSyncDiagnostic('write-pass-failure', {
          groupId: groupId.slice(0, 8),
          dayKey,
          updated: result.updated,
          created: result.created,
          removed: result.removed,
          failures: result.failures.length,
          firstAction: result.failures[0]?.action,
          transientNetwork,
          firstError: result.failures[0]?.message == null
            ? undefined
            : diagnosticErrorText(result.failures[0].message),
        })
        if (transientNetwork && retryNetworkFailure()) {
          return
        }
        const first = result.failures[0]!
        finishWithError(
          new Error(
            `Couldn't update “${first.title}” (${first.action}): ${first.message}`,
          ),
          transientNetwork,
        )
        return
      }
      autoSyncDiagnostic('write-pass-complete', {
        groupId: groupId.slice(0, 8),
        dayKey,
        updated: result.updated,
        created: result.created,
        removed: result.removed,
        refreshOk: !refreshError,
      })
      clearState()
      if (refreshError) {
        show(
          'error',
          `Calendar updated, but couldn't refresh the calendar view: ${formatError(refreshError)}`,
        )
      }
    } catch (err) {
      if (isNetworkError(err)) {
        if (retryNetworkFailure()) return
        finishWithError(err, true)
        return
      }
      finishWithError(err)
    }
  }

  autoSyncPerformRef.current = performCalendarAutoSync

  const recoverNetworkRetriesRef = useRef(recoverNetworkRetries)
  recoverNetworkRetriesRef.current = recoverNetworkRetries

  useEffect(() => {
    const retry = (reason: string) => recoverNetworkRetriesRef.current(reason)
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry('visible')
    }
    const onFocus = () => retry('focus')
    const onOnline = () => retry('online')
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
    }
  }, [])

  useEffect(() => {
    if (!offline) recoverNetworkRetriesRef.current('session-online')
  }, [offline])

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
      activePointerIds.set(event.pointerId, event.pointerType)
    }
    function handlePointerEnd(event: PointerEvent) {
      activePointerIds.delete(event.pointerId)
    }
    function handlePointerMove(event: PointerEvent) {
      if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return
      if ((event.buttons & 1) !== 0) return
      clearPointerType(event.pointerType)
    }
    function clearPointerType(pointerType: string) {
      for (const [pointerId, activeType] of activePointerIds) {
        if (activeType === pointerType) activePointerIds.delete(pointerId)
      }
    }
    function handleMouseUp(event: MouseEvent) {
      if (event.button === 0) clearPointerType('mouse')
    }
    function handleNativeDragEnd() {
      clearPointerType('mouse')
      clearPointerType('pen')
    }
    function clearPointers() {
      activePointerIds.clear()
    }
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('pointermove', handlePointerMove, true)
    window.addEventListener('pointerup', handlePointerEnd, true)
    window.addEventListener('pointercancel', handlePointerEnd, true)
    window.addEventListener('mouseup', handleMouseUp, true)
    window.addEventListener('dragend', handleNativeDragEnd, true)
    window.addEventListener('drop', handleNativeDragEnd, true)
    window.addEventListener('blur', clearPointers)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('pointermove', handlePointerMove, true)
      window.removeEventListener('pointerup', handlePointerEnd, true)
      window.removeEventListener('pointercancel', handlePointerEnd, true)
      window.removeEventListener('mouseup', handleMouseUp, true)
      window.removeEventListener('dragend', handleNativeDragEnd, true)
      window.removeEventListener('drop', handleNativeDragEnd, true)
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
    for (const key of new Set([
      ...Object.keys(calendarAutoSyncStates),
      ...networkRetries.keys(),
    ])) {
      if (!enabledKeys.has(key)) {
        calendarWrites.cancelKey(key)
        networkRetries.delete(key)
      }
    }
    setCalendarAutoSyncStates((current) => {
      const entries = Object.entries(current).filter(([key]) =>
        enabledKeys.has(key),
      )
      return entries.length === Object.keys(current).length
        ? current
        : Object.fromEntries(entries)
    })
  }, [calendarAutoSyncs, calendarAutoSyncStates, calendarWrites, networkRetries])

  useEffect(() => () => calendarWrites.dispose(), [calendarWrites])

  return {
    calendarWrites,
    calendarAutoSyncStates,
    getContext: () => contextRef.current,
    queueCalendarAutoSync,
    clearCalendarAutoSyncState(groupId: string, dayKey: string) {
      const key = calendarAutoSyncKey(groupId, dayKey)
      networkRetries.delete(key)
      clearAutoSyncState(key)
    },
    setCalendarAutoSyncError(groupId: string, dayKey: string, message: string) {
      const key = calendarAutoSyncKey(groupId, dayKey)
      networkRetries.delete(key)
      setAutoSyncState(key, {
        status: 'error',
        message,
      })
    },
  }
}
