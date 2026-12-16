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
  onDeliveryChange?: (
    deviceId: string,
    delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
  ) => void
  /**
   * Synced owner field vanished while this device's run record still matches
   * the synced group — the owner republishes it instead of disarming.
   */
  onOwnershipRestore?: (groupId: string, owner: ExecutionOwner) => void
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

export type RunAlarmSchedulerSnapshot = {
  isOwner: boolean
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
  /**
   * Owner rebuilt after the synced field was dropped. Kept separate from
   * `input` because `setInput` replaces it wholesale; a later identical
   * owner-less input must not clobber the restored owner (identical
   * signatures skip `reconcileOwnership` entirely).
   */
  private restoredOwner: ExecutionOwner | null = null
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

  armRun(groupId: string, owner: ExecutionOwner): void {
    if (!this.nativeIOS || owner.platform !== 'ios' || !groupId) return
    this.record = {
      groupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ...(owner.label ? { ownerLabel: owner.label } : {}),
      disabledAlarmKeys: [],
    }
    saveRunAlarmRecord(this.record)
    this.restoredOwner = null
    // A fresh run gets a fresh sync-retry budget — a previous run's spent
    // retries must not carry over.
    this.clearSyncRetryTimer()
    this.syncRetryAttempts = 0
    logDiagnostic('alarm', 'run-armed', {
      groupId,
      startedAt: owner.startedAt,
      ownerDeviceId: owner.deviceId,
      ownerLabel: owner.label,
    })
    // Keep the new owner visible until React's effect publishes the same state.
    this.input = {
      ...this.input,
      group: undefined,
      executingGroupId: groupId,
      executionOwner: owner,
    }
    this.nowMs = Date.now()
    this.operationGeneration += 1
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
    const next = this.snapshot.upcomingAlarms[0]?.fireAt
    if (!next || this.destroyed) return
    this.fireTimer = setTimeout(
      () => this.tickClock(),
      Math.max(FIRE_REFRESH_DELAY_MS, next - Date.now() + FIRE_REFRESH_DELAY_MS),
    )
  }

  /** The synced owner, or the locally rebuilt one while a dropped field is repaired. */
  private effectiveExecutionOwner(): ExecutionOwner | null {
    return this.input.executionOwner ?? this.restoredOwner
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

  private computeSnapshot(): RunAlarmSchedulerSnapshot {
    const isOwner = this.computeIsOwner()
    const group = this.input.group
    const hasRules = group ? groupHasAlarmRules(group) : false
    const allAlarms =
      group && hasRules
        ? resolveBlockAlarms(group, {
            nowMs: this.nowMs,
            defaultSoundId: this.input.defaultSoundId,
          })
        : []
    const upcomingAlarms =
      group && hasRules
        ? resolveBlockAlarms(group, {
            nowMs: this.nowMs,
            includePast: false,
            defaultSoundId: this.input.defaultSoundId,
          })
        : []
    const disabledAlarmKeys = isOwner
      ? [...this.effectiveDisabledKeys()]
      : this.syncedDisabledKeys(allAlarms)
    const disabled = new Set(disabledAlarmKeys)
    const enabledUpcomingAlarms = upcomingAlarms.filter(
      (alarm) => !disabled.has(alarm.key),
    )
    const enabledAllAlarms = allAlarms.filter(
      (alarm) => !disabled.has(alarm.key),
    )
    return {
      isOwner,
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
    this.operationGeneration += 1
    clearRunAlarmRecord()
    this.record = null
    this.restoredOwner = null
    this.capabilities = null
    this.delivery = 'unknown'
    this.schedulingWarning = null
    this.enqueueOperation(async () => {
      await cancelAllRunAlarms()
    })
    this.emit()
  }

  /**
   * The run record still belongs to this device and matches the synced group,
   * but the synced owner field is missing entirely — an interrupted or
   * legacy-client write dropped it rather than replacing it. Ownership is
   * unknown, not contradicted, so the run stays armed and the owner field is
   * republished.
   */
  private ownershipIsOnlyUnknown(): boolean {
    const record = this.record
    return Boolean(
      record &&
        this.input.executingGroupId === record.groupId &&
        this.input.executionOwner == null &&
        (record.ownerDeviceId === this.identity.deviceId ||
          record.ownerDeviceId === this.localIdentity.deviceId),
    )
  }

  private restoreOwnership(): void {
    const record = this.record
    if (!record) return
    const owner: ExecutionOwner = {
      deviceId: record.ownerDeviceId,
      platform: 'ios',
      label: record.ownerLabel ?? this.identity.label,
      startedAt: record.startedAt,
      ...(this.delivery !== 'unknown' ? { alarmDelivery: this.delivery } : {}),
      ...(record.disabledAlarmKeys.length
        ? { disabledAlarmKeys: [...record.disabledAlarmKeys] }
        : {}),
      ...(record.muteAllForRun ? { muteAllForRun: true } : {}),
    }
    logDiagnostic('alarm', 'ownership-restored', {
      groupId: record.groupId,
      ownerDeviceId: record.ownerDeviceId,
    })
    this.restoredOwner = owner
    this.input = { ...this.input, executionOwner: owner }
    this.input.onOwnershipRestore?.(record.groupId, owner)
  }

  private reconcileOwnership(): void {
    if (this.record && !this.computeIsOwner()) {
      if (this.nativeIOS && !this.identityReady) return
      if (!this.input.ownershipReady) return
      if (this.ownershipIsOnlyUnknown()) {
        this.restoreOwnership()
      } else {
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

    // A rebuilt owner hasn't echoed back through sync yet — keep republishing
    // on each ownership pass until the field lands (bounded, idempotent).
    const record = this.record
    if (
      record &&
      this.restoredOwner &&
      this.input.executionOwner == null &&
      this.input.executingGroupId === record.groupId
    ) {
      this.input.onOwnershipRestore?.(record.groupId, this.restoredOwner)
    }

    const { group, signedIn, syncLoading } = this.input
    if (!this.computeIsOwner() || !group || !signedIn || syncLoading) return
    if (!groupHasAlarmRules(group)) {
      if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
      this.enqueueOperation(async () => {
        await syncEmptyRunAlarmSurfaces()
      })
      return
    }
    this.scheduleReconcile()
  }

  private scheduleReconcile(): void {
    if (!this.computeIsOwner() || this.destroyed) return
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null
      this.enqueueOperation(() => this.reconcileNow())
    }, RECONCILE_DEBOUNCE_MS)
  }

  private clearSyncRetryTimer(): void {
    if (this.syncRetryTimer) clearTimeout(this.syncRetryTimer)
    this.syncRetryTimer = null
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
      })
      const allForSummary = resolveBlockAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        disabledAlarmKeys: [...this.effectiveDisabledKeys()],
        defaultSoundId,
      })
      const configuredCount = resolveBlockAlarms(group, {
        nowMs: resolveNowMs,
        includePast: true,
        defaultSoundId,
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
