import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { isIOS } from '../lib/platform'
import {
  MultiRunAlarmScheduler,
  type MultiRunAlarmRunInput,
  type MultiRunAlarmSchedulerSnapshot,
} from '../lib/multiRunAlarmScheduler'
import {
  groupHasAlarmRules,
  type RunAlarmSchedulerSnapshot,
} from '../lib/runAlarmScheduler'
import type { BlockGroup } from '../lib/tasks'
import type { ExecutionOwner } from '../lib/userDataSync'
import type { ExecutionRunRef } from '../lib/executionSync'

export { groupHasAlarmRules }

/** Per-run facade consumed by run sheets/trays. Method signatures match the
 * former single-run controller, but each facade is already bound to its run. */
export type RunAlarmsController = RunAlarmSchedulerSnapshot & {
  armRun: (
    target: ExecutionRunRef,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
  ) => void
  setDisabledForRun: (key: string, disabled: boolean) => void
  setMutedForRun: (muted: boolean) => void
  cancelNow: () => void
  requestDeliveryPermission: () => Promise<boolean>
}

export type MultiRunAlarmsController = RunAlarmSchedulerSnapshot & {
  byRunId: Record<string, RunAlarmsController>
  armRun: (
    target: ExecutionRunRef,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
  ) => void
  cancelAllNow: () => void
  /** Legacy primary-run facade while consumers complete their per-run migration. */
  cancelNow: () => void
  setDisabledForRun: (key: string, disabled: boolean) => void
  setMutedForRun: (muted: boolean) => void
  requestDeliveryPermission: () => Promise<boolean>
}

type UseRunAlarmsOptions = {
  runs: MultiRunAlarmRunInput[]
  signedIn: boolean
  /** True while the initial synced user document is still loading. */
  syncLoading: boolean
  /** True only after auth and the synced execution state are authoritative. */
  ownershipReady: boolean
  defaultSoundId?: string
  autoEndAfterMs?: number
  onDeliveryChange?: (
    target: ExecutionRunRef,
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
  onRunControlsChange?: (
    target: ExecutionRunRef,
    deviceId: string,
    disabledAlarmKeys: string[],
    muteAllForRun: boolean,
  ) => void
}

const INITIAL_SNAPSHOT: RunAlarmSchedulerSnapshot = {
  isOwner: false,
  isDeliveryLeader: false,
  ownershipState: 'inactive',
  delivery: 'unknown',
  capabilities: null,
  schedulingWarning: null,
  upcomingAlarms: [],
  enabledUpcomingAlarms: [],
  allAlarms: [],
  enabledAllAlarms: [],
  disabledAlarmKeys: [],
  autoEndSuppressedAlarmKeys: [],
}

const EMPTY_MULTI_SNAPSHOT: MultiRunAlarmSchedulerSnapshot = { byRunId: {} }

/**
 * Thin React binding for the multi-run alarm scheduler pool. The pool owns
 * ordering, timers, ownership, and native side effects; these effects only
 * publish inputs and destroy the controller when app composition unmounts.
 */
export function useRunAlarms({
  runs,
  signedIn,
  syncLoading,
  ownershipReady,
  defaultSoundId = '',
  autoEndAfterMs,
  onDeliveryChange,
  onRunControlsChange,
}: UseRunAlarmsOptions): MultiRunAlarmsController {
  const schedulerRef = useRef<MultiRunAlarmScheduler | null>(null)

  // Constructing a scheduler starts locks, timers, and platform listeners, so
  // it must happen in an effect rather than during render. StrictMode may
  // discard render-pass objects without ever cleaning them up; an effect-owned
  // instance cannot leak a competing Web Lock request that way. Its simulated
  // remount destroys and recreates the effect-owned instance before inputs are
  // republished.
  useEffect(() => {
    if (!schedulerRef.current || schedulerRef.current.isDestroyed) {
      schedulerRef.current = new MultiRunAlarmScheduler(isIOS())
    }
    const scheduler = schedulerRef.current
    return () => scheduler.destroy()
  }, [])

  useEffect(() => {
    schedulerRef.current?.setInput({
      runs,
      signedIn,
      syncLoading,
      ownershipReady,
      defaultSoundId,
      autoEndAfterMs,
      onDeliveryChange,
      onRunControlsChange,
    })
  }, [
    runs,
    signedIn,
    syncLoading,
    ownershipReady,
    defaultSoundId,
    autoEndAfterMs,
    onDeliveryChange,
    onRunControlsChange,
  ])

  // Resolve through the ref so a recreated instance (StrictMode remount) is
  // subscribed/dispatched without stale closures.
  const subscribe = useCallback(
    (listener: () => void) => schedulerRef.current!.subscribe(listener),
    [],
  )
  const getSnapshot = useCallback(
    () => schedulerRef.current?.getSnapshot() ?? EMPTY_MULTI_SNAPSHOT,
    [],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  return useMemo(() => {
    const armRun = (
      target: ExecutionRunRef,
      owner: ExecutionOwner,
      initialGroup?: BlockGroup,
    ) => schedulerRef.current?.armRun(target, owner, initialGroup)
    const requestDeliveryPermission = () =>
      schedulerRef.current?.requestDeliveryPermission() ?? Promise.resolve(false)
    const byRunId: Record<string, RunAlarmsController> = {}
    for (const run of runs) {
      const runId = run.target.runId
      byRunId[runId] = {
        ...(snapshot.byRunId[runId] ?? INITIAL_SNAPSHOT),
        armRun,
        setDisabledForRun: (key, disabled) =>
          schedulerRef.current?.setDisabledForRun(runId, key, disabled),
        setMutedForRun: (muted) =>
          schedulerRef.current?.setMutedForRun(runId, muted),
        cancelNow: () => schedulerRef.current?.cancelNow(runId),
        requestDeliveryPermission,
      }
    }
    const primaryRunId = runs[0]?.target.runId
    const primary = primaryRunId ? byRunId[primaryRunId] : undefined
    const cancelAllNow = () => {
      for (const runId of Object.keys(snapshot.byRunId)) {
        schedulerRef.current?.cancelNow(runId)
      }
    }
    return {
      ...(primary ?? INITIAL_SNAPSHOT),
      byRunId,
      armRun,
      cancelAllNow,
      cancelNow: primary?.cancelNow ?? cancelAllNow,
      setDisabledForRun:
        primary?.setDisabledForRun ?? (() => {}),
      setMutedForRun:
        primary?.setMutedForRun ?? (() => {}),
      requestDeliveryPermission,
    }
  }, [snapshot, runs])
}
