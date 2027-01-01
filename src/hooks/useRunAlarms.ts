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
  requestDeliveryPermission: () => Promise<boolean>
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

  // Constructing a scheduler starts locks, timers, and platform listeners, so
  // it must happen in an effect rather than during render. StrictMode may
  // discard render-pass objects without ever cleaning them up; an effect-owned
  // instance cannot leak a competing Web Lock request that way. Its simulated
  // remount destroys and recreates the effect-owned instance before inputs are
  // republished.
  useEffect(() => {
    if (!schedulerRef.current || schedulerRef.current.destroyed) {
      schedulerRef.current = new RunAlarmScheduler(isIOS())
    }
    const scheduler = schedulerRef.current
    return () => scheduler.destroy()
  }, [])

  useEffect(() => {
    schedulerRef.current?.setInput({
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
    () => schedulerRef.current?.getSnapshot() ?? INITIAL_SNAPSHOT,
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
      requestDeliveryPermission: () =>
        schedulerRef.current?.requestDeliveryPermission() ?? Promise.resolve(false),
    }),
    [snapshot],
  )
}
