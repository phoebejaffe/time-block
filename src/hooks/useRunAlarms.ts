import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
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
  /** True only after auth and the synced execution state are authoritative. */
  ownershipReady: boolean
  defaultSoundId?: string
  onDeliveryChange?: (
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
  onOwnershipRestore?: (groupId: string, owner: ExecutionOwner) => void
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
  onDeliveryChange,
  onOwnershipRestore,
}: UseRunAlarmsOptions): RunAlarmsController {
  const schedulerRef = useRef<RunAlarmScheduler | null>(null)
  if (!schedulerRef.current) {
    schedulerRef.current = new RunAlarmScheduler(isIOS())
  }
  const scheduler = schedulerRef.current

  useEffect(() => () => scheduler.destroy(), [scheduler])

  useEffect(() => {
    scheduler.setInput({
      group,
      executingGroupId,
      executionOwner,
      signedIn,
      syncLoading,
      ownershipReady,
      defaultSoundId,
      ...(onDeliveryChange ? { onDeliveryChange } : {}),
      ...(onOwnershipRestore ? { onOwnershipRestore } : {}),
    })
  }, [
    scheduler,
    group,
    executingGroupId,
    executionOwner,
    signedIn,
    syncLoading,
    ownershipReady,
    defaultSoundId,
    onDeliveryChange,
    onOwnershipRestore,
  ])

  const snapshot = useSyncExternalStore(
    scheduler.subscribe,
    scheduler.getSnapshot,
    scheduler.getSnapshot,
  )

  return useMemo(
    () => ({
      ...snapshot,
      armRun: scheduler.armRun.bind(scheduler),
      setDisabledForRun: scheduler.setDisabledForRun.bind(scheduler),
      cancelNow: scheduler.cancelNow.bind(scheduler),
    }),
    [snapshot, scheduler],
  )
}
