import { useEffect, useRef, useState } from 'react'
import { App } from '@capacitor/app'
import { flushSync } from 'react-dom'
import { logDiagnostic } from '../lib/appDiagnostics'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { isIOS } from '../lib/platform'
import {
  calendarAutoSyncKey,
  type CalendarAutoSync,
  type CalendarAutoSyncState,
  type CalendarAutoSyncStateMap,
} from '../lib/calendarAutoSync'
import { diagnosticErrorText } from '../lib/errors'
import { hasWriteScope } from '../lib/google'
import type { NoticeKind, NoticeOptions } from '../lib/notice'
import {
  PlanDayCalendarWriter,
  type PlanCalendarWriteContext,
  type PlanDayCalendarCommitInput,
  type PlanDayCalendarDeleteInput,
} from '../lib/planCalendarWrites'
import type { PushSnapshot, PushedEvent } from '../lib/pushedEvents'
import type {
  CalendarGuest,
  ExecutingGroupSelection,
  Plan,
  PlanContentEditPace,
} from '../lib/tasks'

function autoSyncDiagnostic(
  event: string,
  details?: Record<string, unknown>,
): void {
  logDiagnostic('sync', `calendar-auto-sync-${event}`, details)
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

type ApplyCalendarDelete = (
  baseEvents: PushedEvent[],
  events: PushedEvent[],
  groupId: string,
  dayKey: string,
) => void

export type UseCalendarAutoSyncOptions = {
  plan: Plan
  localEditRevision: number
  localEditPace?: PlanContentEditPace
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  calendarAutoSyncs: CalendarAutoSync[]
  executingGroupId: ExecutingGroupSelection
  firebaseUid: string | null
  signedIn: boolean
  offline: boolean
  userDataLoading: boolean
  refreshEvents: () => Promise<void>
  prepareManualWrite: () => Promise<void>
  applyCalendarSync: ApplyCalendarSync
  applyCalendarDelete: ApplyCalendarDelete
  setCalendarAutoSyncEnabled: (groupId: string, dayKey: string, enabled: boolean) => void
  setCalendarGuests: (
    groupId: string,
    guestsByCalendar: Record<string, CalendarGuest[]>,
  ) => void
  show: ShowNotice
}

const AUTO_SYNC_FOCUS_HOLD_SELECTOR = [
  '.task-form-name',
  '.task-form-note',
  '.task-form-location',
  '.task-form-duration input',
  '.plan-anchor-time input',
].join(',')

function formFieldHasFocus(): boolean {
  if (document.visibilityState !== 'visible') return false
  const active = document.activeElement
  return (
    active instanceof HTMLElement &&
    active.isConnected &&
    active.matches(AUTO_SYNC_FOCUS_HOLD_SELECTOR)
  )
}

function applyAutomaticState(
  current: CalendarAutoSyncStateMap,
  groupId: string,
  dayKey: string,
  state: CalendarAutoSyncState | null,
): CalendarAutoSyncStateMap {
  const key = calendarAutoSyncKey(groupId, dayKey)
  if (!state) {
    if (!(key in current)) return current
    const next = { ...current }
    delete next[key]
    return next
  }
  return { ...current, [key]: state }
}

/**
 * Thin React binding for plan-day calendar writes. The writer owns the
 * write protocol; this hook supplies rendered state, transactionally commits
 * write mutations back into React, and owns browser-only drag/close signals.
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
    prepareManualWrite,
    applyCalendarSync,
    applyCalendarDelete,
    setCalendarAutoSyncEnabled,
    setCalendarGuests,
    show,
  } = options
  const [calendarAutoSyncStates, setCalendarAutoSyncStates] =
    useState<CalendarAutoSyncStateMap>({})
  const activePointerIdsRef = useRef<Map<number, string> | null>(null)
  if (!activePointerIdsRef.current) activePointerIdsRef.current = new Map()
  const activePointerIds = activePointerIdsRef.current
  const backgroundFlushRef = useRef(false)

  const contextRef = useRef<PlanCalendarWriteContext>({
    plan,
    pushedEvents,
    pushSnapshots,
    calendarAutoSyncs,
    executingGroupId,
    firebaseUid,
    signedIn,
    offline,
    userDataLoading,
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
  }

  const effectsRef = useRef({
    refreshEvents,
    prepareManualWrite,
    applyCalendarSync,
    applyCalendarDelete,
    setCalendarAutoSyncEnabled,
    setCalendarGuests,
    show,
  })
  effectsRef.current = {
    refreshEvents,
    prepareManualWrite,
    applyCalendarSync,
    applyCalendarDelete,
    setCalendarAutoSyncEnabled,
    setCalendarGuests,
    show,
  }

  const writerRef = useRef<PlanDayCalendarWriter | null>(null)
  if (!writerRef.current) {
    writerRef.current = new PlanDayCalendarWriter({
      store: {
        read: () => contextRef.current,
        applySyncMutation(mutation) {
          // The write seam requires the mutation to be visible to the next
          // serialized read before it returns. This React adapter satisfies
          // that contract here; callers no longer participate in the ordering.
          flushSync(() => {
            if (mutation.calendarGuests) {
              effectsRef.current.setCalendarGuests(
                mutation.calendarGuests.groupId,
                mutation.calendarGuests.guestsByCalendar,
              )
            }
            if (mutation.automaticSync) {
              effectsRef.current.setCalendarAutoSyncEnabled(
                mutation.automaticSync.groupId,
                mutation.automaticSync.dayKey,
                mutation.automaticSync.enabled,
              )
            }
            effectsRef.current.applyCalendarSync(
              mutation.basePushedEvents,
              mutation.pushedEvents,
              mutation.pushSnapshots,
              mutation.removedCalendarIds,
            )
          })
        },
        applyDeleteMutation(mutation) {
          flushSync(() => {
            effectsRef.current.applyCalendarDelete(
              mutation.basePushedEvents,
              mutation.pushedEvents,
              mutation.groupId,
              mutation.dayKey,
            )
          })
        },
        setAutomaticSyncEnabled(groupId, dayKey, enabled) {
          effectsRef.current.setCalendarAutoSyncEnabled(groupId, dayKey, enabled)
        },
      },
      refreshEvents: () => effectsRef.current.refreshEvents(),
      prepareManualWrite: () => effectsRef.current.prepareManualWrite(),
      hasWriteScope,
      canStart: () =>
        backgroundFlushRef.current ||
        (activePointerIds.size === 0 && !formFieldHasFocus()),
      onAutomaticStateChange(groupId, dayKey, state) {
        setCalendarAutoSyncStates((current) =>
          applyAutomaticState(current, groupId, dayKey, state),
        )
      },
      onAutomaticError(_groupId, _dayKey, message) {
        effectsRef.current.show('error', `Couldn't auto-sync calendar: ${message}`)
      },
      onAutomaticRefreshError(_groupId, _dayKey, message) {
        effectsRef.current.show(
          'error',
          `Calendar updated, but couldn't refresh the calendar view: ${message}`,
        )
      },
      onUnhandledError(error, groupId, dayKey) {
        autoSyncDiagnostic('unhandled-error', {
          groupId: groupId.slice(0, 8),
          dayKey,
          error: diagnosticErrorText(error),
        })
      },
      onDiagnostic: autoSyncDiagnostic,
    })
  }
  const writer = writerRef.current

  const hasActiveAutomaticWork = Object.values(calendarAutoSyncStates).some(
    (state) =>
      state.status === 'syncing' || (!offline && state.status === 'pending'),
  )
  useEffect(() => {
    if (!isIOS()) return
    void TimeBlockBridge.setCalendarSyncBackgroundWork({
      active: hasActiveAutomaticWork,
    }).catch(() => {})
    return () => {
      if (!hasActiveAutomaticWork) return
      void TimeBlockBridge.setCalendarSyncBackgroundWork({ active: false }).catch(
        () => {},
      )
    }
  }, [hasActiveAutomaticWork])

  const outboxRecoveryKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!signedIn || !firebaseUid) {
      outboxRecoveryKeyRef.current = null
      return
    }
    if (offline || userDataLoading) return
    if (outboxRecoveryKeyRef.current === firebaseUid) return
    outboxRecoveryKeyRef.current = firebaseUid
    writer.recoverPendingAutomaticSyncs('startup')
  }, [signedIn, firebaseUid, offline, userDataLoading, writer])

  useEffect(() => {
    const flushForBackgroundTransition = () => {
      backgroundFlushRef.current = true
      if (!offline) writer.flushPendingAutomaticWrites()
    }
    const flushForBackground = () => {
      if (document.visibilityState === 'hidden') {
        flushForBackgroundTransition()
      } else if (document.visibilityState === 'visible') {
        backgroundFlushRef.current = false
      }
    }
    const endBackgroundFlush = () => {
      backgroundFlushRef.current = false
    }
    let appListener: { remove: () => Promise<void> } | null = null
    let cancelled = false
    document.addEventListener('visibilitychange', flushForBackground)
    window.addEventListener('pagehide', flushForBackgroundTransition)
    window.addEventListener('pageshow', endBackgroundFlush)
    if (isIOS()) {
      void App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) endBackgroundFlush()
        else flushForBackgroundTransition()
      })
        .then((handle) => {
          if (cancelled) void handle.remove().catch(() => {})
          else appListener = handle
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', flushForBackground)
      window.removeEventListener('pagehide', flushForBackgroundTransition)
      window.removeEventListener('pageshow', endBackgroundFlush)
      if (appListener) void appListener.remove().catch(() => {})
    }
  }, [offline, writer])

  useEffect(() => {
    const retry = (reason: string) => {
      const networkRecovered = reason === 'online'
      if (!networkRecovered && document.visibilityState !== 'visible') return
      writer.recoverNetworkRetries(reason)
      writer.recoverPendingAutomaticSyncs(reason)
    }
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
  }, [writer])

  const wasOfflineRef = useRef(offline)
  useEffect(() => {
    const cameOnline = wasOfflineRef.current && !offline
    wasOfflineRef.current = offline
    if (offline) return
    writer.recoverNetworkRetries('session-online')
    if (cameOnline) writer.recoverPendingAutomaticSyncs('session-online')
  }, [offline, writer])

  // Only local plan mutations trigger automatic writes. Remote Firestore
  // echoes use replacePlan and therefore do not bump localEditRevision —
  // otherwise every open device would race to write the same edit to Google.
  const lastAutoSyncEditRevisionRef = useRef(localEditRevision)
  useEffect(() => {
    if (lastAutoSyncEditRevisionRef.current === localEditRevision) return
    lastAutoSyncEditRevisionRef.current = localEditRevision
    writer.evaluateAutomatic(localEditPace, localEditRevision)
  }, [localEditRevision, localEditPace, writer])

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
      if (writer.writesInFlight === 0) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [writer])

  useEffect(() => {
    writer.reconcileAutomaticSettings()
  }, [calendarAutoSyncs, calendarAutoSyncStates, writer])

  useEffect(() => () => writer.dispose(), [writer])

  return {
    calendarAutoSyncStates,
    commitPlanDay: (input: PlanDayCalendarCommitInput) => writer.commit(input),
    deletePlanDay: (input: PlanDayCalendarDeleteInput) => writer.delete(input),
    disableAutomaticSyncForCurrentOccurrence: (groupId: string) =>
      writer.disableAutomaticSyncForCurrentOccurrence(groupId),
  }
}
