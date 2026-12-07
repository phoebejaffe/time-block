import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolveBlockAlarms } from '../lib/blockAlarms'
import {
  getDeviceIdentity,
  getLocalDeviceIdentity,
  type DeviceIdentity,
} from '../lib/deviceIdentity'
import {
  cancelAllRunAlarms,
  checkFallbackAlarmPermission,
  requestFallbackAlarmPermission,
  syncFallbackAlarmNotifications,
  syncNativeRunAlarms,
  type RunAlarmView,
} from '../lib/iosAlarms'
import {
  clearRunAlarmRecord,
  loadRunAlarmRecord,
  saveRunAlarmRecord,
  type RunAlarmRecord,
} from '../lib/alarmRunStorage'
import {
  TimeBlockBridge,
  type AlarmCapabilities,
  type AlarmDelivery,
} from '../lib/nativeBridge'
import { isIOS } from '../lib/platform'
import type { BlockGroup } from '../lib/tasks'
import type { ExecutionOwner } from '../lib/userDataSync'

const RECONCILE_DEBOUNCE_MS = 350

export type RunAlarmsController = {
  isOwner: boolean
  delivery: AlarmDelivery
  capabilities: AlarmCapabilities | null
  schedulingWarning: string | null
  /** Future configured alarms before run-only disabling, so controls can be re-enabled. */
  upcomingAlarms: RunAlarmView[]
  /** Future alarms that remain enabled for this run — the set armed natively. */
  enabledUpcomingAlarms: RunAlarmView[]
  /** Past + future configured alarms, used for read-only context/calendar state. */
  allAlarms: RunAlarmView[]
  disabledAlarmKeys: string[]
  /** Bundled state convenient for calendar renderers; intentionally small/serializable. */
  executionAlarmState: {
    isOwner: boolean
    upcomingAlarms: RunAlarmView[]
    enabledUpcomingAlarms: RunAlarmView[]
    allAlarms: RunAlarmView[]
    disabledAlarmKeys: string[]
  }
  armRun: (groupId: string, owner: ExecutionOwner) => void
  setDisabledForRun: (key: string, disabled: boolean) => void
  cancelNow: () => void
}

type UseRunAlarmsOptions = {
  group: BlockGroup | undefined
  executingGroupId: string | null
  executionOwner: ExecutionOwner | null
  signedIn: boolean
  /** True while the initial synced user document is still loading. */
  syncLoading: boolean
  defaultSoundId?: string
  onDeliveryChange?: (
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
}

function castAlarms(value: unknown): RunAlarmView[] {
  return Array.isArray(value) ? (value as RunAlarmView[]) : []
}

function resolveAlarms(
  group: BlockGroup,
  nowMs: number,
  includePast: boolean,
  disabledAlarmKeys: string[],
  defaultSoundId: string,
): RunAlarmView[] {
  return castAlarms(
    resolveBlockAlarms(group, {
      nowMs,
      includePast,
      disabledAlarmKeys,
      defaultSoundId,
    }),
  )
}

export function groupHasAlarmRules(group: BlockGroup): boolean {
  return group.tasks.some((task) => {
    const alarms = (task as { alarms?: unknown }).alarms
    return (
      Array.isArray(alarms) &&
      alarms.some(
        (alarm) =>
          Boolean(alarm) &&
          typeof alarm === 'object' &&
          (alarm as { disabled?: unknown }).disabled !== true,
      )
    )
  })
}

function authorizationGranted(value: string | undefined): boolean {
  const normalized = value?.toLowerCase() ?? ''
  return ['authorized', 'granted', 'provisional', 'ephemeral'].includes(normalized)
}

function authorizationDenied(value: string | undefined): boolean {
  const normalized = value?.toLowerCase() ?? ''
  return ['denied', 'rejected'].includes(normalized)
}

function deliveryFromCapabilities(capabilities: AlarmCapabilities): AlarmDelivery {
  if (capabilities.delivery !== 'unknown') return capabilities.delivery
  if (capabilities.supported) return 'alarmkit'
  const major = Number.parseInt(capabilities.osVersion.split('.')[0] ?? '', 10)
  if (Number.isFinite(major) && major >= 18 && major < 26) return 'notifications'
  return 'unavailable'
}

/**
 * Owns device-local run-alarm state and the scheduling lifecycle. Arming is
 * deliberately explicit (`armRun`) so merely opening/viewing an existing run
 * never claims ownership or resets run-only disables.
 */
export function useRunAlarms({
  group,
  executingGroupId,
  executionOwner,
  signedIn,
  syncLoading,
  defaultSoundId = '',
  onDeliveryChange,
}: UseRunAlarmsOptions): RunAlarmsController {
  const nativeIOS = isIOS()
  const localIdentityRef = useRef<DeviceIdentity | null>(null)
  if (!localIdentityRef.current) localIdentityRef.current = getLocalDeviceIdentity()
  const [identity, setIdentity] = useState<DeviceIdentity>(
    () => localIdentityRef.current!,
  )
  const [identityReady, setIdentityReady] = useState(() => !nativeIOS)
  const [record, setRecord] = useState<RunAlarmRecord | null>(() =>
    nativeIOS ? loadRunAlarmRecord() : null,
  )
  const [capabilities, setCapabilities] = useState<AlarmCapabilities | null>(null)
  const [delivery, setDelivery] = useState<AlarmDelivery>('unknown')
  const [schedulingWarning, setSchedulingWarning] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const recordRef = useRef(record)
  recordRef.current = record
  const capabilitiesRef = useRef(capabilities)
  capabilitiesRef.current = capabilities
  const deliveryRef = useRef(delivery)
  deliveryRef.current = delivery
  const reconcileSeqRef = useRef(0)
  const [foregroundTick, setForegroundTick] = useState(0)
  const onDeliveryChangeRef = useRef(onDeliveryChange)
  onDeliveryChangeRef.current = onDeliveryChange

  useEffect(() => {
    if (!nativeIOS) return
    let cancelled = false
    void getDeviceIdentity().then((next) => {
      if (cancelled) return
      setIdentity(next)
      setIdentityReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [nativeIOS])

  const ownerDeviceMatches = Boolean(
    executionOwner &&
      (executionOwner.deviceId === identity.deviceId ||
        executionOwner.deviceId === localIdentityRef.current?.deviceId),
  )
  const ownerMatches =
    nativeIOS &&
    signedIn &&
    Boolean(executingGroupId) &&
    executionOwner?.platform === 'ios' &&
    record?.groupId === executingGroupId &&
    record.ownerDeviceId === executionOwner.deviceId &&
    record.startedAt === executionOwner.startedAt &&
    ownerDeviceMatches
  const isOwner = ownerMatches === true

  const clearLocalRun = useCallback(() => {
    reconcileSeqRef.current += 1
    clearRunAlarmRecord()
    recordRef.current = null
    setRecord(null)
    setCapabilities(null)
    capabilitiesRef.current = null
    setDelivery('unknown')
    deliveryRef.current = 'unknown'
    setSchedulingWarning(null)
    void cancelAllRunAlarms()
  }, [])

  // Ownership is synced state. Once loaded, any mismatch/end/sign-out means
  // this device must not leave locally armed alarms behind.
  useEffect(() => {
    if (!record) return
    if (isOwner) return
    if (nativeIOS && !identityReady) return
    if (signedIn && syncLoading) return
    clearLocalRun()
  }, [record, isOwner, nativeIOS, identityReady, signedIn, syncLoading, clearLocalRun])

  const armRun = useCallback(
    (groupId: string, owner: ExecutionOwner) => {
      if (!nativeIOS || owner.platform !== 'ios' || !groupId) return
      const next: RunAlarmRecord = {
        groupId,
        startedAt: owner.startedAt,
        ownerDeviceId: owner.deviceId,
        disabledAlarmKeys: [],
      }
      reconcileSeqRef.current += 1
      saveRunAlarmRecord(next)
      recordRef.current = next
      setRecord(next)
      setNowMs(Date.now())
    },
    [nativeIOS],
  )

  const cancelNow = useCallback(() => {
    clearLocalRun()
  }, [clearLocalRun])

  const updateRecord = useCallback(
    (update: (current: RunAlarmRecord) => RunAlarmRecord) => {
      const current = recordRef.current
      if (!current) return
      const next = update(current)
      recordRef.current = next
      saveRunAlarmRecord(next)
      setRecord(next)
    },
    [],
  )

  const setDisabledForRun = useCallback(
    (key: string, disabled: boolean) => {
      if (!isOwner || !key) return
      updateRecord((current) => {
        const keys = new Set(current.disabledAlarmKeys)
        if (disabled) keys.add(key)
        else keys.delete(key)
        return { ...current, disabledAlarmKeys: [...keys] }
      })
    },
    [isOwner, updateRecord],
  )

  const markAuthorizationRequested = useCallback(() => {
    updateRecord((current) => ({ ...current, authorizationRequested: true }))
  }, [updateRecord])

  const publishDelivery = useCallback(
    (next: AlarmDelivery, caps: AlarmCapabilities | null) => {
      deliveryRef.current = next
      setDelivery(next)
      capabilitiesRef.current = caps
      setCapabilities(caps)
      if (
        next !== 'unknown' &&
        executionOwner?.platform === 'ios' &&
        executionOwner.alarmDelivery !== next &&
        (executionOwner.deviceId === identity.deviceId ||
          executionOwner.deviceId === localIdentityRef.current?.deviceId)
      ) {
        onDeliveryChangeRef.current?.(executionOwner.deviceId, next)
      }
    },
    [executionOwner, identity.deviceId],
  )

  const prepareCapabilities = useCallback(async (): Promise<AlarmDelivery> => {
    const currentRecord = recordRef.current
    if (!currentRecord || !executionOwner) return 'unavailable'

    let caps: AlarmCapabilities | null = null
    try {
      caps = await TimeBlockBridge.getAlarmCapabilities()
    } catch {
      // Older native builds lack the AlarmKit bridge methods; local
      // notifications remain the pre-iOS-26 fallback surface.
      caps = null
    }

    let nextDelivery: AlarmDelivery = caps
      ? deliveryFromCapabilities(caps)
      : 'notifications'

    if (nextDelivery === 'alarmkit' && caps) {
      if (!authorizationGranted(caps.authorization)) {
        if (!currentRecord.authorizationRequested && !authorizationDenied(caps.authorization)) {
          markAuthorizationRequested()
          try {
            caps = await TimeBlockBridge.requestAlarmAuthorization()
          } catch {
            caps = null
          }
        }
      }
      if (!caps || !authorizationGranted(caps.authorization)) {
        // AlarmKit exists but is denied/unavailable — do not silently use
        // lesser notifications as a substitute.
        nextDelivery = 'unavailable'
      }
    } else if (nextDelivery === 'notifications') {
      let permission = await checkFallbackAlarmPermission().catch(() => 'denied' as const)
      if (permission === 'prompt' && !currentRecord.authorizationRequested) {
        markAuthorizationRequested()
        const granted = await requestFallbackAlarmPermission().catch(() => false)
        permission = granted ? 'granted' : 'denied'
      }
      if (permission !== 'granted') nextDelivery = 'unavailable'
    }

    publishDelivery(nextDelivery, caps)
    return nextDelivery
  }, [executionOwner, markAuthorizationRequested, publishDelivery])

  const disabledAlarmKeys = useMemo(
    () => (isOwner ? (record?.disabledAlarmKeys ?? []) : []),
    [isOwner, record?.disabledAlarmKeys],
  )
  const disabledKeysSignature = disabledAlarmKeys.join('\u001f')

  // Display/state resolution intentionally ignores run-only disables; the
  // toggle would otherwise remove the row needed to turn the alarm back on.
  const allAlarms = useMemo(() => {
    if (!group || !groupHasAlarmRules(group)) return []
    return resolveAlarms(group, nowMs, true, [], defaultSoundId)
  }, [group, nowMs, defaultSoundId])

  const upcomingAlarms = useMemo(() => {
    if (!group || !groupHasAlarmRules(group)) return []
    return resolveAlarms(group, nowMs, false, [], defaultSoundId)
  }, [group, nowMs, defaultSoundId])

  const enabledUpcomingAlarms = useMemo(() => {
    const disabled = new Set(disabledAlarmKeys)
    return upcomingAlarms.filter((alarm) => !disabled.has(alarm.key))
  }, [upcomingAlarms, disabledAlarmKeys])

  // Returning from Settings/app switching is the moment permission changes
  // become visible; nudge the scheduler so a newly granted permission can
  // recover without requiring an unrelated plan edit.
  useEffect(() => {
    const onForeground = () => {
      if (document.visibilityState === 'visible') {
        setForegroundTick((tick) => tick + 1)
      }
    }
    document.addEventListener('visibilitychange', onForeground)
    window.addEventListener('focus', onForeground)
    return () => {
      document.removeEventListener('visibilitychange', onForeground)
      window.removeEventListener('focus', onForeground)
    }
  }, [])

  // Keep “upcoming” honest as alarm times pass. The next-fire timeout gives
  // exact transitions; the slow interval covers clock/resume irregularities.
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(interval)
  }, [])

  useEffect(() => {
    const next = upcomingAlarms[0]?.fireAt
    if (!next) return
    const timeout = window.setTimeout(
      () => setNowMs(Date.now()),
      Math.max(250, next - Date.now() + 250),
    )
    return () => window.clearTimeout(timeout)
  }, [upcomingAlarms])

  // Reconcile desired native/fallback alarms after plan-affecting edits. A
  // sequence token prevents an older overlapping write from winning.
  useEffect(() => {
    if (!isOwner || !group || !signedIn) return
    if (!groupHasAlarmRules(group)) {
      reconcileSeqRef.current += 1
      void cancelAllRunAlarms()
      return
    }

    const timer = window.setTimeout(() => {
      const seq = ++reconcileSeqRef.current
      void (async () => {
        try {
          const desired = resolveAlarms(
            group,
            Date.now(),
            false,
            recordRef.current?.disabledAlarmKeys ?? [],
            defaultSoundId,
          )
          if (desired.length === 0) {
            // Nothing actionable remains (all past, suppressed, or disabled
            // for this run). Don't prompt for alarm permission merely
            // because inert rules exist on the block configuration.
            await cancelAllRunAlarms()
            if (seq !== reconcileSeqRef.current) return
            setSchedulingWarning(null)
            return
          }
          const nextDelivery = await prepareCapabilities()
          if (seq !== reconcileSeqRef.current) return
          if (nextDelivery === 'alarmkit') {
            const result = await syncNativeRunAlarms(desired)
            if (seq !== reconcileSeqRef.current) {
              // A superseding edit will write the newer desired set. Only an
              // explicit run cancellation (which clears the local record)
              // needs cleanup here.
              if (!recordRef.current) void cancelAllRunAlarms()
              return
            }
            const warning =
              result && typeof result === 'object' && typeof result.warning === 'string'
                ? result.warning
                : null
            setSchedulingWarning(warning)
          } else if (nextDelivery === 'notifications') {
            await syncFallbackAlarmNotifications(desired)
            if (seq !== reconcileSeqRef.current) {
              if (!recordRef.current) void cancelAllRunAlarms()
              return
            }
            setSchedulingWarning(null)
          } else {
            await cancelAllRunAlarms()
            if (seq !== reconcileSeqRef.current) return
            setSchedulingWarning('Alarms are unavailable on this device.')
          }
        } catch (err) {
          if (seq !== reconcileSeqRef.current) return
          console.warn('[TimeBlock] run alarm sync failed', err)
          setSchedulingWarning(
            err instanceof Error ? err.message : 'Could not sync alarms',
          )
          publishDelivery('unavailable', capabilitiesRef.current)
        }
      })()
    }, RECONCILE_DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [
    isOwner,
    group,
    signedIn,
    defaultSoundId,
    disabledKeysSignature,
    prepareCapabilities,
    publishDelivery,
    executionOwner,
    foregroundTick,
  ])

  const executionAlarmState = useMemo(
    () => ({
      isOwner,
      upcomingAlarms,
      enabledUpcomingAlarms,
      allAlarms,
      disabledAlarmKeys,
    }),
    [isOwner, upcomingAlarms, enabledUpcomingAlarms, allAlarms, disabledAlarmKeys],
  )

  return {
    isOwner,
    delivery,
    capabilities,
    schedulingWarning,
    upcomingAlarms,
    enabledUpcomingAlarms,
    allAlarms,
    disabledAlarmKeys,
    executionAlarmState,
    armRun,
    setDisabledForRun,
    cancelNow,
  }
}
