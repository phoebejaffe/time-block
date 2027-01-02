import { useEffect, useMemo, useRef, useState } from 'react'
import { logDiagnostic } from '../lib/appDiagnostics'
import {
  foregroundAlarmOccurrenceKey,
  type ForegroundAlarmOccurrence,
} from '../lib/blockAlarms'
import { RECENTLY_DUE_ALARM_GRACE_MS } from '../lib/iosAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { WEB_RUN_ALARM_NOTIFICATION_EVENT } from '../lib/webRunAlarmDelivery'

export type ForegroundRunAlarmInput = {
  isOwner: boolean
  isDeliveryLeader: boolean
  allAlarms: RunAlarmView[]
  disabledAlarmKeys: string[]
  autoEndSuppressedAlarmKeys: string[]
}

export type ForegroundRunAlarmRunInput = ForegroundRunAlarmInput & {
  /** Immutable execution-run id. Multi-run callers provide this so alert
   * state for one run survives unrelated runs starting or ending. */
  runId?: string
  runStartedAt?: string
}

function scopedRunPrefix(runId: string): string {
  return `run:${runId}\n`
}

function occurrenceKeyFor(
  input: ForegroundRunAlarmRunInput,
  alarm: RunAlarmView,
): string {
  const occurrenceKey = foregroundAlarmOccurrenceKey(alarm)
  return input.runId ? `${scopedRunPrefix(input.runId)}${occurrenceKey}` : occurrenceKey
}

/**
 * Owner-leader foreground alarm presentation. This is shared by the real app
 * and the browser e2e harness so web Stop/Delay behavior exercises the same
 * fire-time, dismissal, auto-end-suppression, and notification-click rules.
 */
export function useForegroundRunAlarm({
  runAlarms,
  runStartedAt,
  resetKey,
}: {
  runAlarms: ForegroundRunAlarmInput | readonly ForegroundRunAlarmRunInput[]
  runStartedAt?: string
  /** Run-identity key whose change forgets active/dismissed occurrences. */
  resetKey: string
}): {
  foregroundAlarm: ForegroundAlarmOccurrence | null
  dismissForegroundAlarm: (occurrenceKey: string) => void
} {
  const [activeForegroundAlarmKeys, setActiveForegroundAlarmKeys] = useState<string[]>([])
  const [dismissedForegroundAlarmKeys, setDismissedForegroundAlarmKeys] = useState<string[]>([])
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === 'visible' ? Date.now() : null,
  )
  const runAlarmInputs = useMemo<readonly ForegroundRunAlarmRunInput[]>(
    () =>
      Array.isArray(runAlarms)
        ? (runAlarms as readonly ForegroundRunAlarmRunInput[])
        : [{ ...(runAlarms as ForegroundRunAlarmInput), runStartedAt }],
    [runAlarms, runStartedAt],
  )


  useEffect(() => {
    function trackVisibility() {
      visibleSinceRef.current =
        document.visibilityState === 'visible' ? Date.now() : null
    }
    document.addEventListener('visibilitychange', trackVisibility)
    return () => document.removeEventListener('visibilitychange', trackVisibility)
  }, [])

  useEffect(() => {
    setActiveForegroundAlarmKeys([])
    setDismissedForegroundAlarmKeys([])
  }, [resetKey])

  // Multi-run alert state is run-scoped. A new sibling run must not clear an
  // alert that is already ringing for an existing run; conversely, a run
  // ending (or restarting under a new run id) prunes only its own entries.
  const activeRunScopeKey = runAlarmInputs
    .map((input) => input.runId)
    .filter((runId): runId is string => typeof runId === 'string' && runId.length > 0)
    .join('|')
  useEffect(() => {
    const activePrefixes = activeRunScopeKey
      .split('|')
      .filter(Boolean)
      .map(scopedRunPrefix)
    const keep = (key: string) =>
      !key.startsWith('run:') ||
      activePrefixes.some((prefix) => key.startsWith(prefix))
    setActiveForegroundAlarmKeys((current) => {
      const next = current.filter(keep)
      return next.length === current.length ? current : next
    })
    setDismissedForegroundAlarmKeys((current) => {
      const next = current.filter(keep)
      return next.length === current.length ? current : next
    })
  }, [activeRunScopeKey])

  // A clicked hidden-tab notification is an explicit alarm action: focus is
  // best-effort browser behavior, while this same-tab event reopens the
  // in-page ringing surface even when the fire-time crossing happened hidden.
  useEffect(() => {
    function onWebAlarmNotification(event: Event) {
      const detail = (event as CustomEvent<{ key?: unknown; fireAt?: unknown }>).detail
      if (typeof detail?.key !== 'string' || typeof detail.fireAt !== 'number') return
      let occurrenceKey = `${detail.key}:${detail.fireAt}`
      for (const input of runAlarmInputs) {
        const alarm = input.allAlarms.find(
          (candidate) => candidate.key === detail.key && candidate.fireAt === detail.fireAt,
        )
        if (alarm) {
          occurrenceKey = occurrenceKeyFor(input, alarm)
          break
        }
      }
      logDiagnostic('alarm', 'web-notification-clicked', {
        key: detail.key,
        fireAt: new Date(detail.fireAt).toISOString(),
      })
      setDismissedForegroundAlarmKeys((current) =>
        current.filter((key) => key !== occurrenceKey),
      )
      setActiveForegroundAlarmKeys((current) =>
        current.includes(occurrenceKey) ? current : [...current, occurrenceKey],
      )
    }
    window.addEventListener(WEB_RUN_ALARM_NOTIFICATION_EVENT, onWebAlarmNotification)
    return () =>
      window.removeEventListener(WEB_RUN_ALARM_NOTIFICATION_EVENT, onWebAlarmNotification)
  }, [runAlarmInputs])

  useEffect(() => {
    const visibleSince = visibleSinceRef.current
    if (visibleSince == null) return
    const now = Date.now()
    const newlyDue: Array<{ input: ForegroundRunAlarmRunInput; alarm: RunAlarmView }> = []
    for (const input of runAlarmInputs) {
      if (!input.isOwner || !input.isDeliveryLeader) continue
      const disabled = new Set(input.disabledAlarmKeys)
      const runStartedAtMs = Date.parse(input.runStartedAt ?? '')
      newlyDue.push(
        ...input.allAlarms.filter((alarm) => {
          const age = now - alarm.fireAt
          return (
            age >= 0 &&
            // Match the native/fallback recently-due grace so an alarm whose
            // fire timer ran late in a throttled-but-visible webview still
            // alerts in-app.
            age <= RECENTLY_DUE_ALARM_GRACE_MS &&
            // An alarm already in the past when the run began never alerts —
            // the start prompt reports it instead.
            (!Number.isFinite(runStartedAtMs) ||
              alarm.fireAt > runStartedAtMs) &&
            alarm.fireAt >= visibleSince - 1_000 &&
            !disabled.has(alarm.key) &&
            !input.autoEndSuppressedAlarmKeys.includes(alarm.key) &&
            !dismissedForegroundAlarmKeys.includes(occurrenceKeyFor(input, alarm))
          )
        }).map((alarm) => ({ input, alarm })),
      )
    }
    if (newlyDue.length === 0) return
    for (const { alarm } of newlyDue) {
      logDiagnostic('alarm', 'foreground-alert-shown', {
        key: alarm.key,
        fireAt: new Date(alarm.fireAt).toISOString(),
        title: alarm.taskTitle,
      })
    }
    const occurrenceKeys = newlyDue.map(({ input, alarm }) =>
      occurrenceKeyFor(input, alarm),
    )
    setActiveForegroundAlarmKeys((current) => {
      const additions = occurrenceKeys.filter((key) => !current.includes(key))
      return additions.length === 0 ? current : [...current, ...additions]
    })
  }, [runAlarmInputs, dismissedForegroundAlarmKeys])

  const foregroundAlarm = useMemo(() => {
    const dismissed = new Set(dismissedForegroundAlarmKeys)
    for (const occurrenceKey of activeForegroundAlarmKeys) {
      if (dismissed.has(occurrenceKey)) continue
      for (const input of runAlarmInputs) {
        if (!input.isDeliveryLeader) continue
        const disabled = new Set(input.disabledAlarmKeys)
        const alarm = input.allAlarms.find(
          (candidate) => occurrenceKeyFor(input, candidate) === occurrenceKey,
        )
        if (
          alarm &&
          !disabled.has(alarm.key) &&
          !input.autoEndSuppressedAlarmKeys.includes(alarm.key)
        ) {
          return {
            alarm,
            occurrenceKey,
            ...(input.runId ? { runId: input.runId } : {}),
          }
        }
      }
    }
    return null
  }, [
    runAlarmInputs,
    activeForegroundAlarmKeys,
    dismissedForegroundAlarmKeys,
  ])

  function dismissForegroundAlarm(occurrenceKey: string) {
    setDismissedForegroundAlarmKeys((current) =>
      current.includes(occurrenceKey) ? current : [...current, occurrenceKey],
    )
  }

  return { foregroundAlarm, dismissForegroundAlarm }
}
