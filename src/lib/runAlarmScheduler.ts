import {
  crossPlanSuppressedAlarmKeys,
  resolveBlockAlarms,
  type ResolvedBlockAlarm,
  type ResolveBlockAlarmsOptions,
} from './blockAlarms'
import { logDiagnostic } from './appDiagnostics'
import {
  getDeviceIdentity,
  getLocalDeviceIdentity,
  type DeviceIdentity,
} from './deviceIdentity'
import type { RunAlarmView } from './iosAlarms'
import type { RunAlarmRecord } from './alarmRunStorage'
import type { AlarmCapabilities, AlarmDelivery } from './nativeBridge'
import {
  adoptedRunAlarmRecord,
  canAdoptRunAlarmOwnership,
  executionOwnerMatchesDevice,
  runAlarmOwnershipMatches,
  runAlarmOwnershipSkipReasons,
  type RunAlarmOwnershipContext,
} from './runAlarmOwnership'
import {
  createIOSRunAlarmPlatform,
  createWebRunAlarmPlatform,
  type RunAlarmSchedulerPlatform,
} from './runAlarmPlatform'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'

const RECONCILE_DEBOUNCE_MS = 350
const CLOCK_INTERVAL_MS = 30_000
const FIRE_REFRESH_DELAY_MS = 250
const SYNC_RETRY_DELAYS_MS = [5_000, 15_000, 60_000]

export type RunAlarmSchedulerInput = {
  group: BlockGroup | undefined
  executingGroupId: string | null
  executionOwner: ExecutionOwner | null
  /** Immutable execution id when the input represents one synced run. */
  executionRunId?: string | null
  signedIn: boolean
  syncLoading: boolean
  ownershipReady: boolean
  defaultSoundId: string
  /** Settings-derived lazy auto-end horizon shared with lifecycle validation; alarms strictly after the deadline are suppressed. */
  autoEndAfterMs?: number
  /** Other concurrently running plans whose exact-instant alarms participate in global suppression. */
  concurrentGroups?: readonly BlockGroup[]
  onDeliveryChange?: (
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
  /**
   * The owner's run-only alarm switches changed — mirror them onto the
   * synced owner record so non-owners render the true armed set.
   */
  onRunControlsChange?: (
    deviceId: string,
    disabledAlarmKeys: string[],
    muteAllForRun: boolean,
  ) => void
}

export type RunAlarmOwnershipState =
  | 'owner'
  | 'this-device-unowned'
  | 'other-ios-device'
  | 'web'
  | 'missing-owner'
  | 'inactive'

export type RunAlarmSchedulerSnapshot = {
  isOwner: boolean
  /** Whether this app instance may create device-local alarm effects. */
  isDeliveryLeader: boolean
  ownershipState: RunAlarmOwnershipState
  delivery: AlarmDelivery
  capabilities: AlarmCapabilities | null
  schedulingWarning: string | null
  upcomingAlarms: RunAlarmView[]
  enabledUpcomingAlarms: RunAlarmView[]
  allAlarms: RunAlarmView[]
  enabledAllAlarms: RunAlarmView[]
  disabledAlarmKeys: string[]
  /** Upcoming/all alarm keys never armed because they land after auto-end. */
  autoEndSuppressedAlarmKeys: string[]
}

function alarmLogDetails(alarm: RunAlarmView) {
  return {
    key: alarm.key.split(':').at(-1) ?? alarm.key,
    fireAt: new Date(alarm.fireAt).toISOString(),
    title: alarm.taskTitle,
    timing: alarm.timingLabel,
    sound: alarm.effectiveSoundId,
  }
}

function alarmListLogDetails(alarms: RunAlarmView[]) {
  return alarms.slice(0, 24).map(alarmLogDetails)
}

export function groupHasAlarmRules(group: BlockGroup): boolean {
  return group.tasks.some(
    (task) => task.alarms?.some((alarm) => alarm.disabled !== true) ?? false,
  )
}

function schedulingOwner(owner: ExecutionOwner | null) {
  if (!owner) return null
  return {
    deviceId: owner.deviceId,
    platform: owner.platform,
    label: owner.label,
    startedAt: owner.startedAt,
    // Non-owners render these synced switches directly. They must participate
    // in the input fingerprint or a control-only update would update the
    // scheduler's input object without notifying React subscribers.
    disabledAlarmKeys: owner.disabledAlarmKeys ?? null,
    muteAllForRun: owner.muteAllForRun === true,
    generation: owner.generation ?? null,
  }
}

function shortLogId(value: string | null | undefined): string | null {
  return value ? value.slice(0, 8) : null
}

function executionOwnerLogDetails(owner: ExecutionOwner | null) {
  if (!owner) return null
  return {
    deviceId: shortLogId(owner.deviceId),
    platform: owner.platform,
    label: owner.label,
    startedAt: owner.startedAt,
  }
}

function inputFingerprint(input: RunAlarmSchedulerInput): string {
  return JSON.stringify({
    group: input.group,
    executingGroupId: input.executingGroupId,
    executionOwner: schedulingOwner(input.executionOwner),
    executionRunId: input.executionRunId ?? null,
    signedIn: input.signedIn,
    syncLoading: input.syncLoading,
    ownershipReady: input.ownershipReady,
    defaultSoundId: input.defaultSoundId,
    autoEndAfterMs: input.autoEndAfterMs,
    concurrentGroups: input.concurrentGroups ?? [],
  })
}

/**
 * Framework-independent run-alarm state machine. React only mirrors this
 * object's snapshot; ordering-sensitive native work is serialized here so
 * effects cannot interleave schedule/cancel operations.
 */
export class RunAlarmScheduler {
  private listeners = new Set<() => void>()
  private input: RunAlarmSchedulerInput = {
    group: undefined,
    executingGroupId: null,
    executionOwner: null,
    signedIn: false,
    syncLoading: true,
    ownershipReady: false,
    defaultSoundId: '',
  }
  private inputSignature = ''
  private record: RunAlarmRecord | null
  private readonly localIdentity: DeviceIdentity
  private identity: DeviceIdentity
  private identityReady: boolean
  private capabilities: AlarmCapabilities | null = null
  private delivery: AlarmDelivery = 'unknown'
  private schedulingWarning: string | null = null
  private nowMs = Date.now()
  private snapshot: RunAlarmSchedulerSnapshot
  destroyed = false
  private operationGeneration = 0
  private operationQueue: Promise<void> = Promise.resolve()
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null
  private syncRetryTimer: ReturnType<typeof setTimeout> | null = null
  private syncRetryAttempts = 0
  private cancelRetryTimer: ReturnType<typeof setTimeout> | null = null
  private cancelRetryAttempts = 0
  private cancelGeneration = 0
  private cancellationInFlight = false
  private immediateReconcileRequested = false
  private clockInterval: ReturnType<typeof setInterval> | null = null
  private fireTimer: ReturnType<typeof setTimeout> | null = null
  private passedLogKeys = new Set<string>()
  private diagnosticOnceKeys = new Set<string>()
  private lastLifecycleState: string | null = null
  private readonly onForeground = () => {
    const visible = document.visibilityState === 'visible'
    const state = visible ? 'foreground' : 'background'
    if (state !== this.lastLifecycleState) {
      this.lastLifecycleState = state
      logDiagnostic('alarm', `app-${state}`)
    }
    if (visible) {
      this.tickClock()
      this.scheduleReconcile()
    }
  }

  private readonly platform: RunAlarmSchedulerPlatform
  private unsubscribeLeadership: (() => void) | null = null

  /**
   * The boolean argument preserves the original app/test constructor: true
   * selects the native iOS platform, false the web platform. An explicit
   * platform may be supplied instead (or as the second argument); that seam
   * keeps ownership logic independent of native or browser delivery.
   */
  constructor(nativeIOS: boolean, platform?: RunAlarmSchedulerPlatform)
  constructor(platform: RunAlarmSchedulerPlatform)
  constructor(
    nativeIOSOrPlatform: boolean | RunAlarmSchedulerPlatform,
    platform?: RunAlarmSchedulerPlatform,
  ) {
    this.platform =
      typeof nativeIOSOrPlatform === 'boolean'
        ? platform ??
          (nativeIOSOrPlatform
            ? createIOSRunAlarmPlatform()
            : createWebRunAlarmPlatform())
        : nativeIOSOrPlatform
    this.localIdentity = getLocalDeviceIdentity()
    this.identity = this.localIdentity
    this.identityReady = !this.platform.requiresResolvedDeviceIdentity
    this.record = this.platform.canOwn
      ? this.platform.ownershipStore.load()
      : null
    this.snapshot = this.computeSnapshot()
    this.installClock()

    if (this.platform.requiresResolvedDeviceIdentity) {
      void getDeviceIdentity().then((identity) => {
        if (this.destroyed) return
        this.identity = identity
        this.identityReady = true
        this.reconcileOwnership()
        this.emit()
      })
    }

    this.unsubscribeLeadership =
      this.platform.leadership?.subscribe(() => this.onLeadershipChange()) ?? null
  }

  private isDeliveryLeader(): boolean {
    return this.platform.leadership?.isLeader() ?? true
  }

  /** Leadership only arbitrates local effects; synced ownership is unchanged. */
  private onLeadershipChange(): void {
    if (this.destroyed) return
    const leader = this.isDeliveryLeader()
    logDiagnostic('alarm', leader ? 'delivery-leadership-acquired' : 'delivery-leadership-lost')
    this.operationGeneration += 1
    if (!leader) {
      if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
      this.reconcileTimer = null
      this.enqueueOperation(async () => {
        await this.platform.delivery.cancelAll()
      })
    } else {
      this.reconcileOwnership()
    }
    this.emit()
  }

  async requestDeliveryPermission(): Promise<boolean> {
    if (!this.platform.requestDeliveryPermission) return false
    const granted = await this.platform.requestDeliveryPermission()
    if (this.destroyed) return granted
    // Permission is part of delivery preparation, so a grant/denial is a new
    // scheduling intent even when the desired alarm set itself did not change.
    this.operationGeneration += 1
    this.reconcileOwnership()
    this.emit()
    return granted
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): RunAlarmSchedulerSnapshot => this.snapshot

  /** Test/pool seam: resolves after currently enqueued native work settles. */
  whenIdle(): Promise<void> {
    return this.operationQueue
  }

  /** True while a hard cancellation or one of its retries is still owed to the OS. */
  hasPendingCancellation(): boolean {
    return this.cancellationInFlight || this.cancelRetryTimer != null
  }

  setInput(input: RunAlarmSchedulerInput): void {
    const nextSignature = inputFingerprint(input)
    this.input = input
    if (nextSignature !== this.inputSignature) {
      this.inputSignature = nextSignature
      this.operationGeneration += 1
      this.clearSyncRetryTimer()
      // A changed input is a new scheduling intent — a spent retry budget
      // must not leave alarms unretried for the rest of the run.
      this.syncRetryAttempts = 0
      this.reconcileOwnership()
      this.emit()
    }
  }

  armRun(
    groupId: string,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
    executionRunId?: string,
  ): void {
    if (
      !this.platform.canOwn ||
      owner.platform !== this.platform.ownerPlatform ||
      !groupId
    ) {
      return
    }
    this.record = {
      groupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ...(owner.label ? { ownerLabel: owner.label } : {}),
      disabledAlarmKeys: [],
    }
    this.platform.ownershipStore.save(this.record)
    // A fresh run gets a fresh sync-retry budget — a previous run's spent
    // retries must not carry over.
    this.clearSyncRetryTimer()
    this.syncRetryAttempts = 0
    this.cancelGeneration += 1
    this.clearCancelRetryTimer()
    logDiagnostic('alarm', 'run-armed', {
      groupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ownerLabel: owner.label,
    })
    // Keep the new owner visible until React's effect publishes the same state.
    this.input = {
      ...this.input,
      group: initialGroup,
      executingGroupId: groupId,
      executionOwner: owner,
      executionRunId: executionRunId ?? null,
    }
    this.inputSignature = inputFingerprint(this.input)
    this.nowMs = Date.now()
    this.operationGeneration += 1
    this.immediateReconcileRequested = true
    this.reconcileOwnership()
    this.emit()
  }

  cancelNow(): void {
    this.clearLocalRun('explicit-local-cancel')
  }

  setDisabledForRun(key: string, disabled: boolean): void {
    if (!this.computeIsOwner() || !key || !this.record) return
    if (this.record.muteAllForRun && !disabled) {
      // Re-enabling one alarm while muted swaps the blanket mute for an
      // explicit set so that alarm — and only it — comes back.
      const { muteAllForRun: _muted, ...rest } = this.record
      const allKeys = this.input.group
        ? this.resolveAlarms(this.input.group, {
            nowMs: this.nowMs,
            defaultSoundId: this.input.defaultSoundId,
            autoEndAfterMs: this.input.autoEndAfterMs,
          }).map((alarm) => alarm.key)
        : []
      this.record = {
        ...rest,
        disabledAlarmKeys: allKeys.filter((k) => k !== key),
      }
    } else {
      const keys = new Set(this.record.disabledAlarmKeys)
      if (disabled) keys.add(key)
      else keys.delete(key)
      this.record = { ...this.record, disabledAlarmKeys: [...keys] }
    }
    this.platform.ownershipStore.save(this.record)
    logDiagnostic('alarm', disabled ? 'run-alarm-disabled' : 'run-alarm-enabled', {
      key: key.split(':').at(-1) ?? key,
    })
    this.publishRunControls()
    this.operationGeneration += 1
    this.scheduleReconcile()
    this.emit()
  }

  /**
   * Run-only blanket mute. Per-key disables are kept, so un-muting restores
   * exactly the individual switches the user had before.
   */
  setMutedForRun(muted: boolean): void {
    if (!this.computeIsOwner() || !this.record) return
    const { muteAllForRun: _muted, ...rest } = this.record
    this.record = muted ? { ...rest, muteAllForRun: true } : rest
    this.platform.ownershipStore.save(this.record)
    logDiagnostic(
      'alarm',
      muted ? 'run-alarms-muted-all' : 'run-alarms-unmuted-all',
    )
    this.publishRunControls()
    this.operationGeneration += 1
    this.scheduleReconcile()
    this.emit()
  }

  /** Mirror the run's controls onto the synced owner so non-owners see them. */
  private publishRunControls(): void {
    const record = this.record
    if (!record || !this.computeIsOwner()) return
    this.input.onRunControlsChange?.(
      record.ownerDeviceId,
      record.disabledAlarmKeys,
      record.muteAllForRun === true,
    )
  }

  destroy(): void {
    this.destroyed = true
    this.unsubscribeLeadership?.()
    this.platform.leadership?.stop()
    this.operationGeneration += 1
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.clearSyncRetryTimer()
    this.clearCancelRetryTimer()
    if (this.clockInterval) clearInterval(this.clockInterval)
    if (this.fireTimer) clearTimeout(this.fireTimer)
    document.removeEventListener('visibilitychange', this.onForeground)
    window.removeEventListener('focus', this.onForeground)
    this.listeners.clear()
  }

  private installClock(): void {
    this.clockInterval = setInterval(() => this.tickClock(), CLOCK_INTERVAL_MS)
    document.addEventListener('visibilitychange', this.onForeground)
    window.addEventListener('focus', this.onForeground)
    this.updateFireTimer()
  }

  private tickClock(): void {
    if (this.destroyed) return
    this.nowMs = Date.now()
    this.logNewlyPassedAlarms()
    this.emit()
  }

  private resolveAlarms(
    group: BlockGroup,
    options: ResolveBlockAlarmsOptions,
  ): ResolvedBlockAlarm[] {
    const crossPlanSuppressed = crossPlanSuppressedAlarmKeys(
      group,
      this.input.concurrentGroups,
    )
    if (crossPlanSuppressed.size === 0) return resolveBlockAlarms(group, options)
    return resolveBlockAlarms(group, options).filter(
      (alarm) => !crossPlanSuppressed.has(alarm.key),
    )
  }

  /** Recorded per-key disables plus every resolved alarm when blanket-muted. */
  private effectiveDisabledKeys(): Set<string> {
    const keys = new Set(this.record?.disabledAlarmKeys ?? [])
    if (this.record?.muteAllForRun && this.input.group) {
      for (const alarm of this.resolveAlarms(this.input.group, {
        nowMs: this.nowMs,
        defaultSoundId: this.input.defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
      })) {
        keys.add(alarm.key)
      }
    }
    return keys
  }

  private logNewlyPassedAlarms(): void {
    const group = this.input.group
    if (!group || !this.computeIsOwner()) return
    const disabled = this.effectiveDisabledKeys()
    for (const alarm of this.resolveAlarms(group, {
      nowMs: this.nowMs,
      defaultSoundId: this.input.defaultSoundId,
      autoEndAfterMs: this.input.autoEndAfterMs,
    })) {
      if (alarm.fireAt > this.nowMs || this.passedLogKeys.has(alarm.key)) continue
      this.passedLogKeys.add(alarm.key)
      logDiagnostic('alarm', 'fire-time-passed', {
        ...alarmLogDetails(alarm),
        secondsSinceFire: Math.round((this.nowMs - alarm.fireAt) / 1000),
        disabledForRun: disabled.has(alarm.key),
        visible: document.visibilityState === 'visible',
        delivery: this.delivery,
      })
    }
  }

  private updateFireTimer(): void {
    if (this.fireTimer) clearTimeout(this.fireTimer)
    this.fireTimer = null
    const next = this.snapshot.enabledUpcomingAlarms[0]?.fireAt
    if (!next || this.destroyed) return
    this.fireTimer = setTimeout(
      () => this.tickClock(),
      Math.max(FIRE_REFRESH_DELAY_MS, next - Date.now() + FIRE_REFRESH_DELAY_MS),
    )
  }

  private effectiveExecutionOwner(): ExecutionOwner | null {
    return this.input.executionOwner
  }

  private ownershipContext(): RunAlarmOwnershipContext {
    return {
      canOwn: this.platform.canOwn,
      ownerPlatform: this.platform.ownerPlatform,
      requiresResolvedDeviceIdentity:
        this.platform.requiresResolvedDeviceIdentity,
      identityReady: this.identityReady,
      ownershipReady: this.input.ownershipReady,
      signedIn: this.input.signedIn,
      syncLoading: this.input.syncLoading,
      groupId: this.input.group?.id ?? null,
      executingGroupId: this.input.executingGroupId,
      executionOwner: this.effectiveExecutionOwner(),
      localDeviceIds: [this.identity.deviceId, this.localIdentity.deviceId],
      record: this.record,
    }
  }

  private ownerDeviceMatches(): boolean {
    return executionOwnerMatchesDevice(this.effectiveExecutionOwner(), [
      this.identity.deviceId,
      this.localIdentity.deviceId,
    ])
  }

  private computeIsOwner(): boolean {
    return runAlarmOwnershipMatches(this.ownershipContext())
  }

  private ownershipSkipReasons(): string[] {
    return runAlarmOwnershipSkipReasons(this.ownershipContext())
  }

  private logDiagnosticOnce(
    event: string,
    key: string,
    details: Record<string, unknown>,
  ): void {
    const fingerprint = `${event}:${key}`
    if (this.diagnosticOnceKeys.has(fingerprint)) return
    this.diagnosticOnceKeys.add(fingerprint)
    logDiagnostic('alarm', event, details)
  }

  private logNonOwnerExecution(context: string): void {
    const { executingGroupId, executionOwner, signedIn, ownershipReady } = this.input
    if (!executingGroupId || !signedIn || !ownershipReady || this.computeIsOwner()) return
    const reasons = this.ownershipSkipReasons()
    const ownerDetails = executionOwnerLogDetails(executionOwner)
    const key = JSON.stringify({ executingGroupId, ownerDetails, reasons, context })
    const group = this.input.group
    const upcomingCount = group
      ? this.resolveAlarms(group, {
          nowMs: this.nowMs,
          includePast: false,
          defaultSoundId: this.input.defaultSoundId,
          autoEndAfterMs: this.input.autoEndAfterMs,
        }).length
      : null
    this.logDiagnosticOnce('nonowner-executing', key, {
      context,
      groupId: executingGroupId,
      owner: ownerDetails,
      localRecord: this.record
        ? {
            groupId: this.record.groupId,
            ownerDeviceId: shortLogId(this.record.ownerDeviceId),
            startedAt: this.record.startedAt,
          }
        : null,
      reasons,
      hasGroup: Boolean(group),
      upcomingCount,
    })
    this.logDiagnosticOnce('reconcile-skipped', key, {
      context,
      groupId: executingGroupId,
      reasons,
    })
  }

  /**
   * Non-owner view of the armed set — the owner's last synced run controls.
   * Blanket-mute expands over the locally resolved alarms.
   */
  private syncedDisabledKeys(allAlarms: RunAlarmView[]): string[] {
    const owner = this.input.executionOwner
    if (!owner) return []
    const keys = new Set(owner.disabledAlarmKeys ?? [])
    if (owner.muteAllForRun) {
      for (const alarm of allAlarms) keys.add(alarm.key)
    }
    return [...keys]
  }

  private computeOwnershipState(isOwner: boolean): RunAlarmOwnershipState {
    if (isOwner) return 'owner'
    if (!this.input.executingGroupId) return 'inactive'
    const owner = this.effectiveExecutionOwner()
    if (!owner) return 'missing-owner'
    if (owner.platform === 'web') return 'web'
    if (this.ownerDeviceMatches()) return 'this-device-unowned'
    return 'other-ios-device'
  }

  private autoEndSuppressedKeys(allAlarms: RunAlarmView[]): Set<string> {
    return new Set(
      allAlarms
        .filter((alarm) => alarm.suppressedReason === 'after-auto-end')
        .map((alarm) => alarm.key),
    )
  }

  private computeSnapshot(): RunAlarmSchedulerSnapshot {
    const isOwner = this.computeIsOwner()
    const group = this.input.group
    const hasRules = group ? groupHasAlarmRules(group) : false
    const allAlarms =
      group && hasRules
        ? this.resolveAlarms(group, {
            nowMs: this.nowMs,
            defaultSoundId: this.input.defaultSoundId,
            autoEndAfterMs: this.input.autoEndAfterMs,
            includeAutoEndSuppressed: true,
          })
        : []
    const upcomingAlarms =
      group && hasRules
        ? this.resolveAlarms(group, {
            nowMs: this.nowMs,
            includePast: false,
            defaultSoundId: this.input.defaultSoundId,
            autoEndAfterMs: this.input.autoEndAfterMs,
            includeAutoEndSuppressed: true,
          })
        : []
    const disabledAlarmKeys = isOwner
      ? [...this.effectiveDisabledKeys()]
      : this.syncedDisabledKeys(allAlarms)
    const autoEndSuppressed = this.autoEndSuppressedKeys(allAlarms)
    const disabled = new Set(disabledAlarmKeys)
    const enabledUpcomingAlarms = upcomingAlarms.filter(
      (alarm) => !disabled.has(alarm.key) && !autoEndSuppressed.has(alarm.key),
    )
    const enabledAllAlarms = allAlarms.filter(
      (alarm) => !disabled.has(alarm.key) && !autoEndSuppressed.has(alarm.key),
    )
    return {
      isOwner,
      isDeliveryLeader: this.isDeliveryLeader(),
      ownershipState: this.computeOwnershipState(isOwner),
      delivery: this.delivery,
      capabilities: this.capabilities,
      schedulingWarning: this.schedulingWarning,
      upcomingAlarms,
      enabledUpcomingAlarms,
      allAlarms,
      enabledAllAlarms,
      disabledAlarmKeys,
      autoEndSuppressedAlarmKeys: [...autoEndSuppressed],
    }
  }

  private emit(): void {
    if (this.destroyed) return
    this.snapshot = this.computeSnapshot()
    this.updateFireTimer()
    this.listeners.forEach((listener) => listener())
  }

  private enqueueOperation(operation: () => Promise<void>): void {
    this.operationQueue = this.operationQueue
      .then(() => (this.destroyed ? undefined : operation()))
      .catch((err) => {
        console.warn('[TimeBlock] run alarm operation failed', err)
      })
  }

  private clearLocalRun(reason = 'unspecified'): void {
    const hadRecord = Boolean(this.record)
    if (hadRecord) {
      logDiagnostic('alarm', 'local-run-cleared', {
        reason,
        groupId: this.record?.groupId,
      })
    }
    this.passedLogKeys.clear()
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = null
    this.clearSyncRetryTimer()
    this.syncRetryAttempts = 0
    this.clearCancelRetryTimer()
    this.cancelGeneration += 1
    const cancelGeneration = this.cancelGeneration
    this.operationGeneration += 1
    this.platform.ownershipStore.clear()
    this.record = null
    this.capabilities = null
    this.delivery = 'unknown'
    this.schedulingWarning = null
    this.cancellationInFlight = true
    this.enqueueOperation(async () => {
      try {
        await this.platform.delivery.cancelAll()
        this.cancelRetryAttempts = 0
        if (cancelGeneration === this.cancelGeneration) {
          this.cancellationInFlight = false
        }
      } catch (err) {
        logDiagnostic('alarm', 'cancel-error', {
          message: err instanceof Error ? err.message : String(err),
        })
        if (cancelGeneration === this.cancelGeneration) {
          this.scheduleCancelRetry(cancelGeneration)
        } else {
          this.cancellationInFlight = false
        }
        throw err
      }
    })
    this.emit()
  }

  private recoverOwnershipRecord(): void {
    const context = this.ownershipContext()
    const owner = context.executionOwner
    if (
      !canAdoptRunAlarmOwnership(context) ||
      !owner ||
      !context.executingGroupId
    ) {
      return
    }
    this.cancelGeneration += 1
    this.clearCancelRetryTimer()
    this.record = adoptedRunAlarmRecord(context.executingGroupId, owner)
    this.platform.ownershipStore.save(this.record)
    logDiagnostic('alarm', 'ownership-recovered', {
      groupId: context.executingGroupId,
      startedAt: owner.startedAt,
      ownerDeviceId: shortLogId(owner.deviceId),
      disabledAlarmKeyCount: this.record.disabledAlarmKeys.length,
      muteAllForRun: this.record.muteAllForRun === true,
    })
  }

  private reconcileOwnership(): void {
    this.recoverOwnershipRecord()
    if (this.record && !this.computeIsOwner()) {
      if (this.platform.requiresResolvedDeviceIdentity && !this.identityReady) return
      if (!this.input.ownershipReady) return
      {
        const record = this.record
        const reasons = this.ownershipSkipReasons()
        this.logDiagnosticOnce(
          'ownership-mismatch',
          JSON.stringify({
            groupId: this.input.executingGroupId,
            owner: executionOwnerLogDetails(this.effectiveExecutionOwner()),
            record,
            reasons,
          }),
          {
            groupId: this.input.executingGroupId,
            owner: executionOwnerLogDetails(this.effectiveExecutionOwner()),
            localRecord: record
              ? {
                  groupId: record.groupId,
                  ownerDeviceId: shortLogId(record.ownerDeviceId),
                  startedAt: record.startedAt,
                }
              : null,
            reasons,
          },
        )
        this.clearLocalRun('ownership-no-longer-matches')
      }
      return
    }

    this.logNonOwnerExecution('reconcile')

    const { group, signedIn, syncLoading } = this.input
    if (!this.computeIsOwner() || !this.isDeliveryLeader() || !group || !signedIn || syncLoading) return
    if (!groupHasAlarmRules(group)) {
      if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
      this.enqueueOperation(() => this.reconcileNow())
      return
    }
    this.scheduleReconcile()
  }

  private scheduleReconcile(): void {
    if (!this.computeIsOwner() || !this.isDeliveryLeader() || this.destroyed) return
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    const delayMs = this.immediateReconcileRequested ? 0 : RECONCILE_DEBOUNCE_MS
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null
      this.immediateReconcileRequested = false
      this.enqueueOperation(() => this.reconcileNow())
    }, delayMs)
  }

  private clearSyncRetryTimer(): void {
    if (this.syncRetryTimer) clearTimeout(this.syncRetryTimer)
    this.syncRetryTimer = null
  }

  private clearCancelRetryTimer(): void {
    if (this.cancelRetryTimer) clearTimeout(this.cancelRetryTimer)
    this.cancelRetryTimer = null
    this.cancelRetryAttempts = 0
  }

  /**
   * A thrown sync error is transient: publish nothing (the last-known
   * delivery stays authoritative) and retry briefly. Persistent causes —
   * denied permission, a native warning — never reach the catch; they take
   * the explicit 'unavailable'/'partial' paths in reconcileNow instead.
   */
  private scheduleSyncRetry(): void {
    if (this.destroyed) return
    if (this.syncRetryAttempts >= SYNC_RETRY_DELAYS_MS.length) {
      logDiagnostic('alarm', 'sync-retry-exhausted')
      return
    }
    const delayMs = SYNC_RETRY_DELAYS_MS[this.syncRetryAttempts]!
    this.syncRetryAttempts += 1
    this.clearSyncRetryTimer()
    this.syncRetryTimer = setTimeout(() => {
      this.syncRetryTimer = null
      this.enqueueOperation(() => this.reconcileNow())
    }, delayMs)
    logDiagnostic('alarm', 'sync-retry-scheduled', {
      attempt: this.syncRetryAttempts,
      delayMs,
    })
  }

  private scheduleCancelRetry(cancelGeneration: number): void {
    if (this.destroyed || cancelGeneration !== this.cancelGeneration) return
    if (this.cancelRetryAttempts >= SYNC_RETRY_DELAYS_MS.length) {
      this.cancellationInFlight = false
      logDiagnostic('alarm', 'cancel-retry-exhausted')
      this.emit()
      return
    }
    const delayMs = SYNC_RETRY_DELAYS_MS[this.cancelRetryAttempts]!
    this.cancelRetryAttempts += 1
    if (this.cancelRetryTimer) clearTimeout(this.cancelRetryTimer)
    this.cancelRetryTimer = setTimeout(() => {
      this.cancelRetryTimer = null
      if (cancelGeneration !== this.cancelGeneration) return
      this.enqueueOperation(async () => {
        if (cancelGeneration !== this.cancelGeneration) return
        try {
          await this.platform.delivery.cancelAll()
          this.cancelRetryAttempts = 0
          if (cancelGeneration === this.cancelGeneration) {
            this.cancellationInFlight = false
          }
          logDiagnostic('alarm', 'cancel-retry-success')
          this.emit()
        } catch (err) {
          logDiagnostic('alarm', 'cancel-retry-fail', {
            message: err instanceof Error ? err.message : String(err),
          })
          if (cancelGeneration === this.cancelGeneration) {
            this.scheduleCancelRetry(cancelGeneration)
          }
          throw err
        }
      })
    }, delayMs)
    logDiagnostic('alarm', 'cancel-retry-scheduled', {
      attempt: this.cancelRetryAttempts,
      delayMs,
    })
    this.emit()
  }

  private markAuthorizationRequested(): void {
    if (!this.record) return
    this.record = { ...this.record, authorizationRequested: true }
    this.platform.ownershipStore.save(this.record)
  }

  private publishDelivery(next: AlarmDelivery, caps: AlarmCapabilities | null): void {
    this.delivery = next
    this.capabilities = caps
    const owner = this.effectiveExecutionOwner()
    if (
      next !== 'unknown' &&
      owner?.platform === this.platform.ownerPlatform &&
      owner.alarmDelivery !== next &&
      this.ownerDeviceMatches()
    ) {
      this.input.onDeliveryChange?.(owner.deviceId, next)
    }
    this.emit()
  }

  private operationIsCurrent(generation: number): boolean {
    return (
      !this.destroyed &&
      generation === this.operationGeneration &&
      this.computeIsOwner() &&
      this.isDeliveryLeader() &&
      Boolean(this.record)
    )
  }

  /** Clear device-local alarms, then let platforms that can honestly
   * evaluate an empty desired set publish their declarative capability. */
  private async reconcileEmpty(generation: number): Promise<void> {
    await this.platform.delivery.syncEmpty()
    if (!this.operationIsCurrent(generation)) return
    const emptyResult = await this.platform.delivery.emptyDeliveryResult?.()
    if (!this.operationIsCurrent(generation)) return
    this.syncRetryAttempts = 0
    if (emptyResult) {
      this.schedulingWarning = emptyResult.warning
      this.publishDelivery(emptyResult.delivery, emptyResult.capabilities)
    } else {
      this.schedulingWarning = null
      this.emit()
    }
  }

  private async reconcileNow(): Promise<void> {
    const generation = this.operationGeneration
    const { group, signedIn, syncLoading, defaultSoundId } = this.input
    if (!this.computeIsOwner() || !group || !signedIn || syncLoading) return
    try {
      if (!groupHasAlarmRules(group)) {
        await this.reconcileEmpty(generation)
        return
      }

      const resolveNowMs = Date.now()
      const desiredBeforeAutoEnd = this.resolveAlarms(group, {
        nowMs: resolveNowMs,
        includePast: false,
        disabledAlarmKeys: [...this.effectiveDisabledKeys()],
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
      })
      const allForSummary = this.resolveAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        disabledAlarmKeys: [...this.effectiveDisabledKeys()],
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
        includeAutoEndSuppressed: true,
      })
      const autoEndSuppressed = this.autoEndSuppressedKeys(allForSummary)
      const desired = desiredBeforeAutoEnd.filter(
        (alarm) => !autoEndSuppressed.has(alarm.key),
      )
      const configuredCount = this.resolveAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
        includeAutoEndSuppressed: true,
      }).length
      const anomalous = desired.filter(
        (alarm) => alarm.fireAt - resolveNowMs > 30 * 24 * 60 * 60 * 1000,
      )
      if (anomalous.length > 0) {
        this.logDiagnosticOnce(
          'anomalous-fire-date',
          JSON.stringify(anomalous.map((alarm) => [alarm.key, alarm.fireAt])),
          {
            groupId: group.id,
            now: new Date(resolveNowMs).toISOString(),
            alarms: alarmListLogDetails(anomalous),
          },
        )
      }
      if (desired.length === 0) {
        await this.reconcileEmpty(generation)
        return
      }

      logDiagnostic('alarm', 'reconcile-start', {
        desiredCount: desired.length,
        configuredCount,
        omittedPastCount: allForSummary.length - desired.length,
        disabledForRunCount: this.effectiveDisabledKeys().size,
        autoEndSuppressedCount: autoEndSuppressed.size,
        firstFireAt: desired[0] ? new Date(desired[0].fireAt).toISOString() : null,
        lastFireAt: desired.at(-1)
          ? new Date(desired.at(-1)!.fireAt).toISOString()
          : null,
        desired: alarmListLogDetails(desired),
      })
      const currentRecord = this.record
      if (!currentRecord) return
      const preparation = await this.platform.delivery.prepareDelivery(
        currentRecord,
        () => this.markAuthorizationRequested(),
      )
      this.capabilities = preparation.capabilities
      if (!this.operationIsCurrent(generation)) return

      const result = await this.platform.delivery.sync(desired, preparation)
      if (!this.operationIsCurrent(generation)) return
      this.schedulingWarning = result.warning
      this.publishDelivery(result.delivery, result.capabilities)
      this.syncRetryAttempts = 0
      this.emit()
    } catch (err) {
      if (!this.operationIsCurrent(generation)) return
      console.warn('[TimeBlock] run alarm sync failed', err)
      logDiagnostic('alarm', 'sync-error', {
        message: err instanceof Error ? err.message : String(err),
      })
      this.schedulingWarning =
        err instanceof Error ? err.message : 'Could not sync alarms'
      this.scheduleSyncRetry()
      this.emit()
    }
  }
}
