import { createScopedRunAlarmOwnershipStore } from './alarmRunStorage'
import { cancelAllRunAlarms, syncEmptyRunAlarmSurfaces } from './iosAlarms'
import { getLocalDeviceIdentity } from './deviceIdentity'
import { createCoordinatedIOSRunAlarmDeliveryFactory } from './multiRunAlarmDelivery'
import {
  createIOSRunAlarmPlatform,
  createWebRunAlarmPlatform,
  type RunAlarmSchedulerPlatform,
} from './runAlarmPlatform'
import {
  RunAlarmScheduler,
  type RunAlarmSchedulerSnapshot,
} from './runAlarmScheduler'
import { createWebAlarmLeadership } from './runAlarmLeadership'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'
import type { ExecutionRunRef } from './executionSync'

export type MultiRunAlarmRunInput = {
  target: ExecutionRunRef
  owner: ExecutionOwner
  group: BlockGroup | undefined
}

export type MultiRunAlarmSchedulerInput = {
  runs: MultiRunAlarmRunInput[]
  signedIn: boolean
  syncLoading: boolean
  ownershipReady: boolean
  defaultSoundId: string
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

export type MultiRunAlarmSchedulerSnapshot = {
  byRunId: Record<string, RunAlarmSchedulerSnapshot>
}

const EMPTY_SNAPSHOT: MultiRunAlarmSchedulerSnapshot = { byRunId: {} }

type SchedulerEntry = {
  scheduler: RunAlarmScheduler
  unsubscribe: () => void
  target: ExecutionRunRef
  active: boolean
  retiring: boolean
}

/**
 * Owns one single-run alarm state machine per active execution run. Keeping
 * the proven per-run ownership/adoption machine intact avoids diluting its
 * ownership invariants; this pool supplies the multi-run seams those machines
 * cannot own alone (run-scoped local records, shared browser leadership, and
 * merged native declarative alarm surfaces).
 */
export class MultiRunAlarmScheduler {
  private readonly nativeIOS: boolean
  private readonly iosDeliveryFactory:
    | ReturnType<typeof createCoordinatedIOSRunAlarmDeliveryFactory>
    | null
  private readonly sharedWebLeadership: ReturnType<
    typeof createWebAlarmLeadership
  > | null
  private readonly entries = new Map<string, SchedulerEntry>()
  private readonly listeners = new Set<() => void>()
  private input: MultiRunAlarmSchedulerInput | null = null
  private snapshot: MultiRunAlarmSchedulerSnapshot = EMPTY_SNAPSHOT
  private destroyed = false
  private reconciledEmptyIOSSurfaces = false

  get isDestroyed(): boolean {
    return this.destroyed
  }

  constructor(nativeIOS: boolean) {
    this.nativeIOS = nativeIOS
    this.iosDeliveryFactory = nativeIOS
      ? createCoordinatedIOSRunAlarmDeliveryFactory()
      : null
    // Browser leadership arbitrates tabs, not runs. Every per-run scheduler
    // in this tab must observe the same leadership state; independent leaders
    // would elect only one run's machine and silence the others.
    this.sharedWebLeadership = nativeIOS
      ? null
      : createWebAlarmLeadership(getLocalDeviceIdentity().deviceId)
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): MultiRunAlarmSchedulerSnapshot => this.snapshot

  private emit(): void {
    if (this.destroyed) return
    const byRunId: Record<string, RunAlarmSchedulerSnapshot> = {}
    for (const [runId, entry] of this.entries) {
      if (!entry.active) continue
      byRunId[runId] = entry.scheduler.getSnapshot()
    }
    const previous = this.snapshot.byRunId
    const previousKeys = Object.keys(previous)
    const nextKeys = Object.keys(byRunId)
    const unchanged =
      previousKeys.length === nextKeys.length &&
      nextKeys.every((runId) => previous[runId] === byRunId[runId])
    if (unchanged) return
    this.snapshot = { byRunId }
    for (const listener of this.listeners) listener()
  }

  private platformFor(target: ExecutionRunRef): RunAlarmSchedulerPlatform {
    const ownershipStore = createScopedRunAlarmOwnershipStore({
      scope: target.runId,
      legacyMatch: (record) =>
        record.groupId === target.groupId &&
        record.startedAt === target.startedAt &&
        record.ownerDeviceId === target.ownerDeviceId,
    })
    if (this.nativeIOS) {
      return createIOSRunAlarmPlatform({
        ownershipStore,
        delivery: this.iosDeliveryFactory!(target.runId),
      })
    }
    const shared = this.sharedWebLeadership!
    return createWebRunAlarmPlatform({
      ownershipStore,
      leadership: {
        isLeader: () => shared.isLeader(),
        subscribe: (listener) => shared.subscribe(listener),
        // The pool owns the shared leadership lifecycle. A run scheduler
        // being destroyed must not silence sibling run schedulers.
        stop: () => {},
      },
    })
  }

  private ensureEntry(target: ExecutionRunRef): SchedulerEntry {
    const existing = this.entries.get(target.runId)
    if (existing) {
      existing.target = target
      return existing
    }
    const scheduler = new RunAlarmScheduler(
      this.nativeIOS,
      this.platformFor(target),
    )
    const entry: SchedulerEntry = {
      scheduler,
      unsubscribe: () => {},
      target,
      active: false,
      retiring: false,
    }
    entry.unsubscribe = scheduler.subscribe(() => {
      this.emit()
      if (entry.retiring) this.finishRetiredEntryIfIdle(entry.target.runId, entry)
    })
    this.entries.set(target.runId, entry)
    return entry
  }

  private callbacksFor(target: ExecutionRunRef) {
    return {
      onDeliveryChange: (
        deviceId: string,
        delivery: NonNullable<ExecutionOwner['alarmDelivery']>,
      ) => this.input?.onDeliveryChange?.(target, deviceId, delivery),
      onRunControlsChange: (
        deviceId: string,
        disabledAlarmKeys: string[],
        muteAllForRun: boolean,
      ) =>
        this.input?.onRunControlsChange?.(
          target,
          deviceId,
          disabledAlarmKeys,
          muteAllForRun,
        ),
    }
  }

  private finishRetiredEntryIfIdle(runId: string, entry: SchedulerEntry): void {
    if (this.entries.get(runId) !== entry || entry.active) return
    if (entry.scheduler.hasPendingCancellation()) return
    entry.unsubscribe()
    entry.scheduler.destroy()
    this.entries.delete(runId)
  }

  setInput(input: MultiRunAlarmSchedulerInput): void {
    if (this.destroyed) return
    this.input = input
    const activeIds = new Set<string>()
    // Create every run scope before any state machine receives input. On iOS,
    // adapter creation is what tells the shared native desired-set coordinator
    // which scopes must reconcile before an empty global sync is safe.
    for (const run of input.runs) {
      activeIds.add(run.target.runId)
      this.ensureEntry(run.target)
    }
    if (input.runs.length > 0) {
      this.reconciledEmptyIOSSurfaces = false
    } else if (
      this.nativeIOS &&
      input.ownershipReady &&
      !input.syncLoading &&
      !this.reconciledEmptyIOSSurfaces
    ) {
      // Process relaunches have no per-run machines through which stale OS
      // alarms can be cleared. Once synced execution state says no runs are
      // active, reconcile both whole-device native surfaces to empty once.
      this.reconciledEmptyIOSSurfaces = true
      void syncEmptyRunAlarmSurfaces().catch(() => {
        this.reconciledEmptyIOSSurfaces = false
      })
    }
    for (const run of input.runs) {
      const entry = this.ensureEntry(run.target)
      entry.active = true
      entry.retiring = false
      entry.scheduler.setInput({
        group: run.group,
        executingGroupId: run.target.groupId,
        executionOwner: run.owner,
        executionRunId: run.target.runId,
        signedIn: input.signedIn,
        syncLoading: input.syncLoading,
        ownershipReady: input.ownershipReady,
        defaultSoundId: input.defaultSoundId,
        autoEndAfterMs: input.autoEndAfterMs,
        concurrentGroups: input.runs
          .map((candidate) => candidate.group)
          .filter((candidate): candidate is BlockGroup => candidate != null),
        ...this.callbacksFor(run.target),
      })
    }

    for (const [runId, entry] of this.entries) {
      if (activeIds.has(runId) || !entry.active) continue
      entry.active = false
      entry.scheduler.setInput({
        group: undefined,
        executingGroupId: null,
        executionOwner: null,
        executionRunId: runId,
        signedIn: input.signedIn,
        syncLoading: input.syncLoading,
        ownershipReady: input.ownershipReady,
        defaultSoundId: input.defaultSoundId,
        autoEndAfterMs: input.autoEndAfterMs,
        concurrentGroups: input.runs
          .map((candidate) => candidate.group)
          .filter((candidate): candidate is BlockGroup => candidate != null),
        ...this.callbacksFor(entry.target),
      })
      if (!entry.retiring) {
        entry.retiring = true
        // Let the inactive input synchronously clear ownership and enqueue
        // cancellation before tearing down clocks/listeners. Runs are never
        // reactivated after retirement because end facts are terminal.
        void entry.scheduler.whenIdle().then(() => {
          this.finishRetiredEntryIfIdle(runId, entry)
        })
      }
    }
    this.emit()
  }

  armRun(
    target: ExecutionRunRef,
    owner: ExecutionOwner,
    initialGroup?: BlockGroup,
  ): void {
    const entry = this.ensureEntry(target)
    entry.active = true
    entry.scheduler.armRun(
      target.groupId,
      owner,
      initialGroup,
      target.runId,
    )
    this.emit()
  }

  cancelNow(runId: string): void {
    this.entries.get(runId)?.scheduler.cancelNow()
  }

  /**
   * Device-wide sign-out/account-deletion cleanup. Per-run cancellation is
   * deliberately scoped so one ended run cannot silence siblings; this path is
   * different because the user is leaving the account and every stale native
   * registration — including one whose run record is no longer visible — must
   * be removed.
   */
  cancelAllNow(): void {
    if (this.nativeIOS) {
      void cancelAllRunAlarms().catch(() => {
        // Per-run cancellations below still carry their own retry machinery.
      })
    }
    for (const entry of this.entries.values()) {
      entry.scheduler.cancelNow()
    }
  }

  setDisabledForRun(runId: string, key: string, disabled: boolean): void {
    this.entries.get(runId)?.scheduler.setDisabledForRun(key, disabled)
  }

  setMutedForRun(runId: string, muted: boolean): void {
    this.entries.get(runId)?.scheduler.setMutedForRun(muted)
  }

  requestDeliveryPermission(): Promise<boolean> {
    // Delivery permission is device-wide. Any active scheduler can request
    // it; with no active run, a temporary machine would add no capability.
    const scheduler = [...this.entries.values()][0]?.scheduler
    return scheduler?.requestDeliveryPermission() ?? Promise.resolve(false)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const entry of this.entries.values()) {
      entry.unsubscribe()
      entry.scheduler.destroy()
    }
    this.entries.clear()
    this.sharedWebLeadership?.stop()
    this.listeners.clear()
  }
}
