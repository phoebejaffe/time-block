import { resolveBlockAlarms } from './blockAlarms'
import { logDiagnostic } from './appDiagnostics'
import {
  getDeviceIdentity,
  getLocalDeviceIdentity,
  type DeviceIdentity,
} from './deviceIdentity'
import {
  cancelAllRunAlarms,
  checkFallbackAlarmPermission,
  requestFallbackAlarmPermission,
  syncEmptyRunAlarmSurfaces,
  syncFallbackAlarmNotifications,
  syncNativeRunAlarms,
  type RunAlarmView,
} from './iosAlarms'
import {
  clearRunAlarmRecord,
  loadRunAlarmRecord,
  saveRunAlarmRecord,
  type RunAlarmRecord,
} from './alarmRunStorage'
import {
  TimeBlockBridge,
  type AlarmCapabilities,
  type AlarmDelivery,
} from './nativeBridge'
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
  signedIn: boolean
  syncLoading: boolean
  ownershipReady: boolean
  defaultSoundId: string
  /** Same lazy auto-end delay used by lifecycle validation, when known. */
  autoEndAfterMs?: number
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
  ownershipState: RunAlarmOwnershipState
  delivery: AlarmDelivery
  capabilities: AlarmCapabilities | null
  schedulingWarning: string | null
  upcomingAlarms: RunAlarmView[]
  enabledUpcomingAlarms: RunAlarmView[]
  allAlarms: RunAlarmView[]
  enabledAllAlarms: RunAlarmView[]
  disabledAlarmKeys: string[]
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

function schedulingOwner(owner: ExecutionOwner | null) {
  if (!owner) return null
  return {
    deviceId: owner.deviceId,
    platform: owner.platform,
    label: owner.label,
    startedAt: owner.startedAt,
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
    signedIn: input.signedIn,
    syncLoading: input.syncLoading,
    ownershipReady: input.ownershipReady,
    defaultSoundId: input.defaultSoundId,
    autoEndAfterMs: input.autoEndAfterMs,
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

  private readonly nativeIOS: boolean

  constructor(nativeIOS: boolean) {
    this.nativeIOS = nativeIOS
    this.localIdentity = getLocalDeviceIdentity()
    this.identity = this.localIdentity
    this.identityReady = !nativeIOS
    this.record = nativeIOS ? loadRunAlarmRecord() : null
    this.snapshot = this.computeSnapshot()
    this.installClock()

    if (nativeIOS) {
      void getDeviceIdentity().then((identity) => {
        if (this.destroyed) return
        this.identity = identity
        this.identityReady = true
        this.reconcileOwnership()
        this.emit()
      })
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): RunAlarmSchedulerSnapshot => this.snapshot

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
    }
    this.emit()
  }

  armRun(
    groupId: string,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
  ): void {
    if (!this.nativeIOS || owner.platform !== 'ios' || !groupId) return
    this.record = {
      groupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ...(owner.label ? { ownerLabel: owner.label } : {}),
      disabledAlarmKeys: [],
    }
    saveRunAlarmRecord(this.record)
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
        ? resolveBlockAlarms(this.input.group, {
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
    saveRunAlarmRecord(this.record)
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
    saveRunAlarmRecord(this.record)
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

  /** Recorded per-key disables plus every resolved alarm when blanket-muted. */
  private effectiveDisabledKeys(): Set<string> {
    const keys = new Set(this.record?.disabledAlarmKeys ?? [])
    if (this.record?.muteAllForRun && this.input.group) {
      for (const alarm of resolveBlockAlarms(this.input.group, {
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
    for (const alarm of resolveBlockAlarms(group, {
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

  private ownerDeviceMatches(): boolean {
    const owner = this.effectiveExecutionOwner()
    return Boolean(
      owner &&
        (owner.deviceId === this.identity.deviceId ||
          owner.deviceId === this.localIdentity.deviceId),
    )
  }

  private computeIsOwner(): boolean {
    const { executingGroupId, signedIn } = this.input
    const executionOwner = this.effectiveExecutionOwner()
    return Boolean(
      this.nativeIOS &&
        signedIn &&
        executingGroupId &&
        executionOwner?.platform === 'ios' &&
        this.record?.groupId === executingGroupId &&
        this.record.ownerDeviceId === executionOwner.deviceId &&
        this.record.startedAt === executionOwner.startedAt &&
        this.ownerDeviceMatches(),
    )
  }

  private ownershipSkipReasons(): string[] {
    const reasons: string[] = []
    const owner = this.effectiveExecutionOwner()
    const record = this.record
    if (!this.nativeIOS) reasons.push('not-native-ios')
    if (this.nativeIOS && !this.identityReady) reasons.push('identity-not-ready')
    if (!this.input.ownershipReady) reasons.push('ownership-not-ready')
    if (!this.input.signedIn) reasons.push('not-signed-in')
    if (this.input.syncLoading) reasons.push('sync-loading')
    if (!this.input.executingGroupId) reasons.push('no-executing-group')
    if (this.input.executingGroupId && !owner) reasons.push('missing-owner')
    if (this.input.executingGroupId && owner) {
      if (!record) reasons.push('missing-local-record')
      if (record && record.groupId !== this.input.executingGroupId) {
        reasons.push('group-mismatch')
      }
      if (record && record.ownerDeviceId !== owner.deviceId) {
        reasons.push('owner-device-mismatch')
      }
      if (record && record.startedAt !== owner.startedAt) {
        reasons.push('startedAt-mismatch')
      }
      if (owner.platform !== 'ios') reasons.push('owner-platform-not-ios')
      if (!this.ownerDeviceMatches()) reasons.push('owner-device-not-local')
    }
    return reasons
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
      ? resolveBlockAlarms(group, {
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

  private computeSnapshot(): RunAlarmSchedulerSnapshot {
    const isOwner = this.computeIsOwner()
    const group = this.input.group
    const hasRules = group ? groupHasAlarmRules(group) : false
    const allAlarms =
      group && hasRules
        ? resolveBlockAlarms(group, {
            nowMs: this.nowMs,
            defaultSoundId: this.input.defaultSoundId,
            autoEndAfterMs: this.input.autoEndAfterMs,
          })
        : []
    const upcomingAlarms =
      group && hasRules
        ? resolveBlockAlarms(group, {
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
    const disabled = new Set(disabledAlarmKeys)
    const enabledUpcomingAlarms = upcomingAlarms.filter(
      (alarm) => !disabled.has(alarm.key) && alarm.suppressedReason == null,
    )
    const enabledAllAlarms = allAlarms.filter(
      (alarm) => !disabled.has(alarm.key),
    )
    return {
      isOwner,
      ownershipState: this.computeOwnershipState(isOwner),
      delivery: this.delivery,
      capabilities: this.capabilities,
      schedulingWarning: this.schedulingWarning,
      upcomingAlarms,
      enabledUpcomingAlarms,
      allAlarms,
      enabledAllAlarms,
      disabledAlarmKeys,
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
    clearRunAlarmRecord()
    this.record = null
    this.capabilities = null
    this.delivery = 'unknown'
    this.schedulingWarning = null
    this.enqueueOperation(async () => {
      try {
        await cancelAllRunAlarms()
        this.cancelRetryAttempts = 0
      } catch (err) {
        logDiagnostic('alarm', 'cancel-error', {
          message: err instanceof Error ? err.message : String(err),
        })
        if (cancelGeneration === this.cancelGeneration) {
          this.scheduleCancelRetry(cancelGeneration)
        }
        throw err
      }
    })
    this.emit()
  }

  private recoverOwnershipRecord(): void {
    if (this.record || !this.nativeIOS || !this.identityReady) return
    const { group, executingGroupId, signedIn, syncLoading, ownershipReady } =
      this.input
    const owner = this.effectiveExecutionOwner()
    if (
      !ownershipReady ||
      !signedIn ||
      syncLoading ||
      !group ||
      !executingGroupId ||
      group.id !== executingGroupId ||
      owner?.platform !== 'ios' ||
      !this.ownerDeviceMatches()
    ) {
      return
    }
    this.cancelGeneration += 1
    this.clearCancelRetryTimer()
    this.record = {
      groupId: executingGroupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ...(owner.label ? { ownerLabel: owner.label } : {}),
      disabledAlarmKeys: [...(owner.disabledAlarmKeys ?? [])],
      ...(owner.muteAllForRun === true ? { muteAllForRun: true } : {}),
    }
    saveRunAlarmRecord(this.record)
    logDiagnostic('alarm', 'ownership-recovered', {
      groupId: executingGroupId,
      startedAt: owner.startedAt,
      ownerDeviceId: shortLogId(owner.deviceId),
      disabledAlarmKeyCount: this.record.disabledAlarmKeys.length,
      muteAllForRun: this.record.muteAllForRun === true,
    })
  }

  private reconcileOwnership(): void {
    this.recoverOwnershipRecord()
    if (this.record && !this.computeIsOwner()) {
      if (this.nativeIOS && !this.identityReady) return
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
    if (!this.computeIsOwner() || !group || !signedIn || syncLoading) return
    if (!groupHasAlarmRules(group)) {
      if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
      this.enqueueOperation(() => this.reconcileNow())
      return
    }
    this.scheduleReconcile()
  }

  private scheduleReconcile(): void {
    if (!this.computeIsOwner() || this.destroyed) return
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
      logDiagnostic('alarm', 'cancel-retry-exhausted')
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
          await cancelAllRunAlarms()
          this.cancelRetryAttempts = 0
          logDiagnostic('alarm', 'cancel-retry-success')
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
  }

  private markAuthorizationRequested(): void {
    if (!this.record) return
    this.record = { ...this.record, authorizationRequested: true }
    saveRunAlarmRecord(this.record)
  }

  private publishDelivery(next: AlarmDelivery, caps: AlarmCapabilities | null): void {
    this.delivery = next
    this.capabilities = caps
    const owner = this.effectiveExecutionOwner()
    if (
      next !== 'unknown' &&
      owner?.platform === 'ios' &&
      owner.alarmDelivery !== next &&
      this.ownerDeviceMatches()
    ) {
      this.input.onDeliveryChange?.(owner.deviceId, next)
    }
    this.emit()
  }

  private async prepareCapabilities(): Promise<AlarmDelivery> {
    const currentRecord = this.record
    if (!currentRecord || !this.effectiveExecutionOwner()) return 'unavailable'

    let caps: AlarmCapabilities | null = null
    try {
      caps = await TimeBlockBridge.getAlarmCapabilities()
    } catch {
      caps = null
    }

    let nextDelivery: AlarmDelivery = caps
      ? deliveryFromCapabilities(caps)
      : 'notifications'

    if (nextDelivery === 'alarmkit' && caps) {
      if (!authorizationGranted(caps.authorization)) {
        if (!currentRecord.authorizationRequested && !authorizationDenied(caps.authorization)) {
          this.markAuthorizationRequested()
          try {
            caps = await TimeBlockBridge.requestAlarmAuthorization()
          } catch {
            caps = null
          }
        }
      }
      if (!caps || !authorizationGranted(caps.authorization)) {
        nextDelivery = 'unavailable'
      }
    } else if (nextDelivery === 'notifications') {
      let permission = await checkFallbackAlarmPermission().catch(() => 'denied' as const)
      if (permission === 'prompt' && !currentRecord.authorizationRequested) {
        this.markAuthorizationRequested()
        const granted = await requestFallbackAlarmPermission().catch(() => false)
        permission = granted ? 'granted' : 'denied'
      }
      if (permission !== 'granted') nextDelivery = 'unavailable'
    }

    this.capabilities = caps
    logDiagnostic('alarm', 'capabilities', {
      delivery: nextDelivery,
      supported: caps?.supported,
      authorization: caps?.authorization,
      osVersion: caps?.osVersion,
    })
    return nextDelivery
  }

  private operationIsCurrent(generation: number): boolean {
    return (
      !this.destroyed &&
      generation === this.operationGeneration &&
      this.computeIsOwner() &&
      Boolean(this.record)
    )
  }

  private async reconcileNow(): Promise<void> {
    const generation = this.operationGeneration
    const { group, signedIn, syncLoading, defaultSoundId } = this.input
    if (!this.computeIsOwner() || !group || !signedIn || syncLoading) return
    try {
      if (!groupHasAlarmRules(group)) {
        await syncEmptyRunAlarmSurfaces()
        if (this.operationIsCurrent(generation)) {
          this.syncRetryAttempts = 0
          this.schedulingWarning = null
          this.emit()
        }
        return
      }

      const resolveNowMs = Date.now()
      const desired = resolveBlockAlarms(group, {
        nowMs: resolveNowMs,
        includePast: false,
        disabledAlarmKeys: [...this.effectiveDisabledKeys()],
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
      })
      const allForSummary = resolveBlockAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        disabledAlarmKeys: [...this.effectiveDisabledKeys()],
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
      })
      const configuredCount = resolveBlockAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        defaultSoundId,
        autoEndAfterMs: this.input.autoEndAfterMs,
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
        await syncEmptyRunAlarmSurfaces()
        if (this.operationIsCurrent(generation)) {
          this.syncRetryAttempts = 0
          this.schedulingWarning = null
          this.emit()
        }
        return
      }

      logDiagnostic('alarm', 'reconcile-start', {
        desiredCount: desired.length,
        configuredCount,
        omittedPastCount: allForSummary.length - desired.length,
        disabledForRunCount: this.effectiveDisabledKeys().size,
        firstFireAt: desired[0] ? new Date(desired[0].fireAt).toISOString() : null,
        lastFireAt: desired.at(-1)
          ? new Date(desired.at(-1)!.fireAt).toISOString()
          : null,
        desired: alarmListLogDetails(desired),
      })
      const nextDelivery = await this.prepareCapabilities()
      if (!this.operationIsCurrent(generation)) return

      if (nextDelivery === 'alarmkit') {
        const result = await syncNativeRunAlarms(desired)
        if (!this.operationIsCurrent(generation)) return
        const warning =
          typeof result?.warning === 'string' ? result.warning : null
        this.schedulingWarning = warning
        logDiagnostic('alarm', 'alarmkit-sync-result', {
          result: result && typeof result === 'object' ? result : null,
        })
        if (warning) {
          this.publishDelivery(
            typeof result?.scheduled === 'number' && result.scheduled > 0
              ? 'partial'
              : 'unavailable',
            this.capabilities,
          )
        } else {
          this.publishDelivery('alarmkit', this.capabilities)
        }
      } else if (nextDelivery === 'notifications') {
        const result = await syncFallbackAlarmNotifications(desired)
        logDiagnostic('alarm', 'fallback-sync-complete', {
          desiredCount: desired.length,
          warning: result.warning,
        })
        if (!this.operationIsCurrent(generation)) return
        this.schedulingWarning = result.warning
        this.publishDelivery(
          result.warning
            ? result.scheduled > 0
              ? 'partial'
              : 'unavailable'
            : 'notifications',
          this.capabilities,
        )
      } else {
        await cancelAllRunAlarms()
        logDiagnostic('alarm', 'alarms-unavailable-cancelled')
        if (!this.operationIsCurrent(generation)) return
        this.schedulingWarning = 'Alarms are unavailable on this device.'
        this.publishDelivery('unavailable', this.capabilities)
      }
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
