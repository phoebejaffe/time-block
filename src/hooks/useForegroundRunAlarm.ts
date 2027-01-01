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
  runAlarms: ForegroundRunAlarmInput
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

  // A clicked hidden-tab notification is an explicit alarm action: focus is
  // best-effort browser behavior, while this same-tab event reopens the
  // in-page ringing surface even when the fire-time crossing happened hidden.
  useEffect(() => {
    function onWebAlarmNotification(event: Event) {
      const detail = (event as CustomEvent<{ key?: unknown; fireAt?: unknown }>).detail
      if (typeof detail?.key !== 'string' || typeof detail.fireAt !== 'number') return
      const occurrenceKey = `${detail.key}:${detail.fireAt}`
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
  }, [])

  useEffect(() => {
    const visibleSince = visibleSinceRef.current
    if (!runAlarms.isOwner || !runAlarms.isDeliveryLeader || visibleSince == null) return
    const now = Date.now()
    const disabled = new Set(runAlarms.disabledAlarmKeys)
    const runStartedAtMs = Date.parse(runStartedAt ?? '')
    const newlyDue = runAlarms.allAlarms.filter((alarm) => {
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
        !runAlarms.autoEndSuppressedAlarmKeys.includes(alarm.key) &&
        !dismissedForegroundAlarmKeys.includes(foregroundAlarmOccurrenceKey(alarm))
      )
    })
    if (newlyDue.length === 0) return
    for (const alarm of newlyDue) {
      logDiagnostic('alarm', 'foreground-alert-shown', {
        key: alarm.key,
        fireAt: new Date(alarm.fireAt).toISOString(),
        title: alarm.taskTitle,
      })
    }
    const occurrenceKeys = newlyDue.map(foregroundAlarmOccurrenceKey)
    setActiveForegroundAlarmKeys((current) => [
      ...current,
      ...occurrenceKeys.filter((key) => !current.includes(key)),
    ])
  }, [
    runAlarms.isOwner,
    runAlarms.isDeliveryLeader,
    runAlarms.allAlarms,
    runAlarms.disabledAlarmKeys,
    runAlarms.autoEndSuppressedAlarmKeys,
    dismissedForegroundAlarmKeys,
    runStartedAt,
  ])

  const foregroundAlarm = useMemo(() => {
    if (!runAlarms.isDeliveryLeader) return null
    const disabled = new Set(runAlarms.disabledAlarmKeys)
    const dismissed = new Set(dismissedForegroundAlarmKeys)
    for (const alarm of runAlarms.allAlarms) {
      const occurrenceKey = foregroundAlarmOccurrenceKey(alarm)
      if (
        activeForegroundAlarmKeys.includes(occurrenceKey) &&
        !disabled.has(alarm.key) &&
        !runAlarms.autoEndSuppressedAlarmKeys.includes(alarm.key) &&
        !dismissed.has(occurrenceKey)
      ) {
        return { alarm, occurrenceKey }
      }
    }
    return null
  }, [
    runAlarms.allAlarms,
    runAlarms.disabledAlarmKeys,
    runAlarms.autoEndSuppressedAlarmKeys,
    runAlarms.isDeliveryLeader,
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
