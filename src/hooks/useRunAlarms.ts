import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { isIOS } from '../lib/platform'
import {
  RunAlarmScheduler,
  groupHasAlarmRules,
  type RunAlarmSchedulerSnapshot,
} from '../lib/runAlarmScheduler'
import type { BlockGroup } from '../lib/tasks'
import type { ExecutionOwner } from '../lib/userDataSync'

export { groupHasAlarmRules }

export type RunAlarmsController = RunAlarmSchedulerSnapshot & {
  armRun: (
    groupId: string,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
  ) => void
  setDisabledForRun: (key: string, disabled: boolean) => void
  setMutedForRun: (muted: boolean) => void
  cancelNow: () => void
}

type UseRunAlarmsOptions = {
  group: BlockGroup | undefined
  executingGroupId: string | null
  executionOwner: ExecutionOwner | null
  signedIn: boolean
  /** True while the initial synced user document is still loading. */
  syncLoading: boolean
  /** True only after auth and the synced execution state are authoritative. */
  ownershipReady: boolean
  defaultSoundId?: string
  autoEndAfterMs?: number
  onDeliveryChange?: (
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
  onRunControlsChange?: (
    deviceId: string,
    disabledAlarmKeys: string[],
    muteAllForRun: boolean,
  ) => void
}

/**
 * Thin React binding for RunAlarmScheduler. The scheduler owns ordering,
 * timers, ownership, and native side effects; these two effects only publish
 * inputs and destroy the controller when the app composition unmounts.
 */
export function useRunAlarms({
  group,
  executingGroupId,
  executionOwner,
  signedIn,
  syncLoading,
  ownershipReady,
  defaultSoundId = '',
  autoEndAfterMs,
  onDeliveryChange,
  onRunControlsChange,
}: UseRunAlarmsOptions): RunAlarmsController {
  const schedulerRef = useRef<RunAlarmScheduler | null>(null)
  if (!schedulerRef.current) {
    schedulerRef.current = new RunAlarmScheduler(isIOS())
  }

  // StrictMode's simulated unmount destroys the ref-held scheduler without
  // re-rendering; recreate it before inputs are republished on the remount
  // pass so the ref always holds a live instance.
  useEffect(() => {
    if (schedulerRef.current!.destroyed) {
      schedulerRef.current = new RunAlarmScheduler(isIOS())
    }
    const scheduler = schedulerRef.current!
    return () => scheduler.destroy()
  }, [])

  useEffect(() => {
    schedulerRef.current!.setInput({
      group,
      executingGroupId,
      executionOwner,
      signedIn,
      syncLoading,
      ownershipReady,
      defaultSoundId,
      autoEndAfterMs,
      onDeliveryChange,
      onRunControlsChange,
    })
  }, [
    group,
    executingGroupId,
    executionOwner,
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
    () => schedulerRef.current!.getSnapshot(),
    [],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  return useMemo(
    () => ({
      ...snapshot,
      armRun: (
        groupId: string,
        owner: ExecutionOwner,
        initialGroup?: BlockGroup,
      ) => schedulerRef.current?.armRun(groupId, owner, initialGroup),
      setDisabledForRun: (key: string, disabled: boolean) =>
        schedulerRef.current?.setDisabledForRun(key, disabled),
      setMutedForRun: (muted: boolean) =>
        schedulerRef.current?.setMutedForRun(muted),
      cancelNow: () => schedulerRef.current?.cancelNow(),
    }),
    [snapshot],
  )
}
