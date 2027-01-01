import {
  deleteGroupFromCalendar,
  syncGroupToCalendars,
  type CalendarWriteResultSummary,
  type DeleteFromCalendarResult,
  type SyncGroupCalendarsResult,
  type SyncProgressCallback,
} from './calendarApi'
import {
  CalendarAutoSyncCoordinator,
  calendarAutoSyncDebounceMs,
  calendarAutoSyncKey,
  calendarAutoSyncNeedsSync,
  calendarAutoSyncTargetCalendarIds,
  hasCalendarAutoSync,
  hasUntitledCalendarSyncBlock,
  type CalendarAutoSync,
  type CalendarAutoSyncDiagnostic,
  type CalendarAutoSyncState,
} from './calendarAutoSync'
import { diagnosticErrorText, formatError, isNetworkError } from './errors'
import {
  calendarSyncOutboxForUid,
  removeCalendarSyncOutboxEntry,
  upsertCalendarSyncOutboxEntry,
  type CalendarSyncOutboxSnapshot,
} from './calendarSyncOutbox'
import {
  hasPushedGroupOnDay,
  stackPushFingerprint,
  type PushSnapshot,
  type PushedEvent,
} from './pushedEvents'
import {
  resolveCalendarActionTarget,
  type ExecutingGroupSelection,
  resolveStack,
  type BlockGroup,
  type CalendarGuest,
  type Plan,
  type PlanContentEditPace,
  type StackAnchor,
  type Task,
} from './tasks'

/** Latest state a plan-day write must consider. */
export type PlanCalendarWriteContext = {
  plan: Plan
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  calendarAutoSyncs: CalendarAutoSync[]
  executingGroupId: ExecutingGroupSelection
  firebaseUid: string | null
  signedIn: boolean
  offline: boolean
  userDataLoading: boolean
}

export type PlanCalendarSyncMutation = {
  basePushedEvents: PushedEvent[]
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  removedCalendarIds: { calendarId: string; groupId: string; dayKey: string }[]
  calendarGuests?: {
    groupId: string
    guestsByCalendar: Record<string, CalendarGuest[]>
  }
  automaticSync?: {
    groupId: string
    dayKey: string
    enabled: boolean
  }
}

export type PlanCalendarDeleteMutation = {
  basePushedEvents: PushedEvent[]
  pushedEvents: PushedEvent[]
  groupId: string
  dayKey: string
}

/**
 * Storage adapter for write outcomes. Apply methods are transactional from
 * the writer's perspective: when they return, a later read() must already
 * observe the mutation. That ordering rule is part of the seam, so callers
 * never need to know how the adapter achieves it.
 */
export type PlanCalendarWriteStore = {
  read(): PlanCalendarWriteContext
  applySyncMutation(mutation: PlanCalendarSyncMutation): void
  applyDeleteMutation(mutation: PlanCalendarDeleteMutation): void
  setAutomaticSyncEnabled(groupId: string, dayKey: string, enabled: boolean): void
}

type AutomaticWriteOverride = {
  fingerprint: string
  tasks: Task[]
  anchor: StackAnchor
  guestsByCalendar: Record<string, CalendarGuest[]>
}

function sameCalendarIds(a: string[], b: string[]): boolean {
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return (
    sortedA.length === sortedB.length &&
    sortedA.every((calendarId, index) => calendarId === sortedB[index])
  )
}

function outboxSnapshotForAssessment(assessment: {
  group: BlockGroup
  anchor: StackAnchor
}): CalendarSyncOutboxSnapshot {
  return {
    tasks: assessment.group.tasks,
    anchor: assessment.anchor,
    ...(assessment.group.calendarGuests
      ? { calendarGuests: assessment.group.calendarGuests }
      : {}),
  }
}

export type PlanDayCalendarWriteRejection = {
  kind: 'rejected'
  reason:
    | 'offline'
    | 'missing-group'
    | 'no-calendars'
    | 'no-blocks'
    | 'not-pushed'
    | 'cancelled'
  dayKey?: string
}

export type PlanDayCalendarCommitOutcome =
  | PlanDayCalendarWriteRejection
  | {
      kind: 'completed'
      groupId: string
      dayKey: string
      result: SyncGroupCalendarsResult
      refreshError: string | null
      failureMessage: string | null
    }

export type PlanDayCalendarDeleteOutcome =
  | PlanDayCalendarWriteRejection
  | {
      kind: 'completed'
      groupId: string
      dayKey: string
      result: DeleteFromCalendarResult
      refreshError: string | null
    }

export type PlanDayCalendarCommitInput = {
  groupId: string
  calendarIds: string[]
  guestsByCalendar?: Record<string, CalendarGuest[]>
  autoSyncEnabled?: boolean
  onProgress?: SyncProgressCallback
  /** Runs synchronously after validation accepts the intent. */
  onAccepted?: () => void
}

export type PlanDayCalendarDeleteInput = {
  groupId: string
  /** Runs after occurrence validation resolves the concrete pushed day. */
  confirm?: (details: { dayKey: string; pushedEvents: PushedEvent[] }) => boolean
  onProgress?: SyncProgressCallback
  onAccepted?: () => void
}

export type PlanDayCalendarWriterOptions = {
  store: PlanCalendarWriteStore
  refreshEvents: () => Promise<void>
  hasWriteScope: () => boolean
  canStart?: () => boolean
  blockedRetryMs?: number
  now?: () => Date
  onAutomaticStateChange?: (
    groupId: string,
    dayKey: string,
    state: CalendarAutoSyncState | null,
  ) => void
  onAutomaticError?: (groupId: string, dayKey: string, message: string) => void
  onAutomaticRefreshError?: (groupId: string, dayKey: string, message: string) => void
  /** Runs for manual writes while still close to the user's gesture. */
  prepareManualWrite?: () => Promise<void>
  onUnhandledError?: (error: unknown, groupId: string, dayKey: string) => void
  onDiagnostic?: CalendarAutoSyncDiagnostic
}

const NETWORK_RETRY_DELAYS_MS = [5_000, 15_000, 60_000]

type NetworkRetryState = {
  groupId: string
  dayKey: string
  attempts: number
  phase: 'backing-off' | 'running' | 'exhausted'
}

type AutomaticAssessment =
  | { kind: 'missing-group' }
  | { kind: 'untitled-draft' }
  | { kind: 'day-mismatch'; targetDayKey: string }
  | { kind: 'no-target-calendars' }
  | {
      kind: 'ready'
      group: BlockGroup
      anchor: StackAnchor
      calendarIds: string[]
      fingerprint: string
      needsSync: boolean
    }

function automaticKeyParts(key: string): [string, string] | null {
  try {
    const parsed = JSON.parse(key) as unknown
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return [parsed[0], parsed[1]]
    }
  } catch {
    return null
  }
  return null
}

function diagnosticCalendarKey(calendarId: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < calendarId.length; index += 1) {
    hash ^= calendarId.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function diagnosticCalendarResults(
  results: CalendarWriteResultSummary[] | undefined,
): Record<string, unknown>[] | undefined {
  return results?.map((result) => ({
    calendarKey: diagnosticCalendarKey(result.calendarId),
    operation: result.operation,
    updated: result.updated,
    created: result.created,
    removed: result.removed,
    failures: result.failures,
  }))
}

function diagnosticFailureFields(
  failures: SyncGroupCalendarsResult['failures'],
): Record<string, unknown> {
  return {
    failures: failures.length,
    firstAction: failures[0]?.action,
    transientNetwork: failures.some((failure) => failure.transientNetwork === true),
    firstError:
      failures[0]?.message == null
        ? undefined
        : diagnosticErrorText(failures[0].message),
  }
}

function manualFailureMessage(
  result: SyncGroupCalendarsResult,
  refreshError: string | null,
): string {
  const detail = result.failures
    .map((failure) => `“${failure.title}” (${failure.action}): ${failure.message}`)
    .join(' · ')
  const okParts: string[] = []
  if (result.updated) okParts.push(`updated ${result.updated}`)
  if (result.created) okParts.push(`added ${result.created}`)
  if (result.removed) okParts.push(`removed ${result.removed}`)
  const prefix =
    okParts.length > 0
      ? `Partly synced (${okParts.join(', ')}). Failed: `
      : "Couldn't sync some events: "
  const refreshNote = refreshError
    ? ` The in-app calendar could not refresh (${refreshError}); reload to see the latest events.`
    : ''
  return `${prefix}${detail}${refreshNote}`
}

/**
 * Deep module for one concrete plan-day's Google Calendar write protocol.
 * Manual commits/deletes and automatic synchronization enter as intents;
 * occurrence targeting, write serialization, tracking mutation, refresh, and
 * automatic-write feedback stay inside the module.
 */
export class PlanDayCalendarWriter {
  private readonly store: PlanCalendarWriteStore
  private readonly refreshEvents: () => Promise<void>
  private readonly hasWriteScope: () => boolean
  private readonly now: () => Date
  private readonly onAutomaticStateChange?: PlanDayCalendarWriterOptions['onAutomaticStateChange']
  private readonly onAutomaticError?: PlanDayCalendarWriterOptions['onAutomaticError']
  private readonly onAutomaticRefreshError?: PlanDayCalendarWriterOptions['onAutomaticRefreshError']
  private readonly prepareManualWrite?: PlanDayCalendarWriterOptions['prepareManualWrite']
  private readonly onDiagnostic?: CalendarAutoSyncDiagnostic
  private readonly coordinator: CalendarAutoSyncCoordinator
  private readonly automaticStates = new Map<string, CalendarAutoSyncState>()
  private readonly automaticOverrides = new Map<string, AutomaticWriteOverride>()
  private readonly networkRetries = new Map<string, NetworkRetryState>()

  constructor(options: PlanDayCalendarWriterOptions) {
    this.store = options.store
    this.refreshEvents = options.refreshEvents
    this.hasWriteScope = options.hasWriteScope
    this.now = options.now ?? (() => new Date())
    this.onAutomaticStateChange = options.onAutomaticStateChange
    this.onAutomaticError = options.onAutomaticError
    this.onAutomaticRefreshError = options.onAutomaticRefreshError
    this.prepareManualWrite = options.prepareManualWrite
    this.onDiagnostic = options.onDiagnostic
    this.coordinator = new CalendarAutoSyncCoordinator({
      canStart: options.canStart,
      blockedRetryMs: options.blockedRetryMs,
      perform: (groupId, dayKey) => this.performAutomatic(groupId, dayKey),
      onUnhandledError: options.onUnhandledError,
      onDiagnostic: options.onDiagnostic,
    })
  }

  get writesInFlight(): number {
    return this.coordinator.writesInFlight
  }

  private diagnostic(event: string, details?: Record<string, unknown>): void {
    this.onDiagnostic?.(event, details)
  }


  private removeAutomaticOutbox(
    context: PlanCalendarWriteContext,
    groupId: string,
    dayKey: string,
  ): void {
    if (!context.firebaseUid) return
    removeCalendarSyncOutboxEntry(context.firebaseUid, groupId, dayKey)
    this.automaticOverrides.delete(calendarAutoSyncKey(groupId, dayKey))
  }

  private recordAutomaticOutbox(
    context: PlanCalendarWriteContext,
    groupId: string,
    dayKey: string,
    fingerprint: string,
    calendarIds: string[],
    snapshot: CalendarSyncOutboxSnapshot,
  ): void {
    if (!context.firebaseUid) return
    upsertCalendarSyncOutboxEntry({
      uid: context.firebaseUid,
      groupId,
      dayKey,
      fingerprint,
      calendarIds,
      snapshot,
      updatedAt: new Date().toISOString(),
    })
  }


  private removeAutomaticOutboxIfSatisfied(
    context: PlanCalendarWriteContext,
    groupId: string,
    dayKey: string,
    result: SyncGroupCalendarsResult,
  ): void {
    if (!context.firebaseUid) return
    const entry = calendarSyncOutboxForUid(context.firebaseUid).find(
      (candidate) => candidate.groupId === groupId && candidate.dayKey === dayKey,
    )
    if (!entry) return
    if (result.pushSnapshots.length === 0) {
      this.removeAutomaticOutbox(context, groupId, dayKey)
      return
    }
    if (result.pushSnapshots.some((snapshot) => snapshot.fingerprint === entry.fingerprint)) {
      this.removeAutomaticOutbox(context, groupId, dayKey)
    }
  }

  private setAutomaticState(
    groupId: string,
    dayKey: string,
    state: CalendarAutoSyncState,
  ): void {
    this.automaticStates.set(calendarAutoSyncKey(groupId, dayKey), state)
    this.onAutomaticStateChange?.(groupId, dayKey, state)
  }

  private markAutomaticPending(groupId: string, dayKey: string): void {
    const key = calendarAutoSyncKey(groupId, dayKey)
    if (this.automaticStates.get(key)?.status === 'syncing') return
    this.setAutomaticState(groupId, dayKey, { status: 'pending' })
  }

  private clearAutomaticState(groupId: string, dayKey: string): void {
    const key = calendarAutoSyncKey(groupId, dayKey)
    if (!this.automaticStates.delete(key)) return
    this.onAutomaticStateChange?.(groupId, dayKey, null)
  }

  private clearAutomaticStateByKey(key: string): void {
    if (!this.automaticStates.delete(key)) return
    const parts = automaticKeyParts(key)
    if (parts) this.onAutomaticStateChange?.(parts[0], parts[1], null)
  }

  private scheduleNetworkRetry(key: string, groupId: string, dayKey: string): boolean {
    const current = this.networkRetries.get(key)
    const attempts = current?.attempts ?? 0
    if (attempts >= NETWORK_RETRY_DELAYS_MS.length) {
      this.networkRetries.set(key, {
        groupId,
        dayKey,
        attempts,
        phase: 'exhausted',
      })
      this.diagnostic('write-pass-retry-exhausted', {
        groupId: groupId.slice(0, 8),
        dayKey,
        attempts,
      })
      return false
    }
    const delayMs = NETWORK_RETRY_DELAYS_MS[attempts]!
    this.networkRetries.set(key, {
      groupId,
      dayKey,
      attempts: attempts + 1,
      phase: 'backing-off',
    })
    this.diagnostic('write-pass-retry-scheduled', {
      groupId: groupId.slice(0, 8),
      dayKey,
      attempt: attempts + 1,
      delayMs,
    })
    this.coordinator.queue(groupId, dayKey, delayMs)
    this.setAutomaticState(groupId, dayKey, { status: 'pending' })
    return true
  }

  private markNetworkRetryRunning(key: string): void {
    const current = this.networkRetries.get(key)
    if (current?.phase === 'backing-off') {
      this.networkRetries.set(key, { ...current, phase: 'running' })
    }
  }

  private retryNetworkFailure(groupId: string, dayKey: string): boolean {
    const key = calendarAutoSyncKey(groupId, dayKey)
    if (
      this.coordinator.hasPendingWork(groupId, dayKey) ||
      this.coordinator.hasManualWork(groupId, dayKey)
    ) {
      this.networkRetries.delete(key)
      this.diagnostic('write-pass-retry-superseded', {
        groupId: groupId.slice(0, 8),
        dayKey,
      })
      this.clearAutomaticState(groupId, dayKey)
      return true
    }
    return this.scheduleNetworkRetry(key, groupId, dayKey)
  }

  private finishAutomaticError(
    groupId: string,
    dayKey: string,
    error: unknown,
    preserveNetworkRetry = false,
  ): void {
    const key = calendarAutoSyncKey(groupId, dayKey)
    const message = formatError(error)
    if (!preserveNetworkRetry) this.networkRetries.delete(key)
    this.diagnostic('write-pass-error', {
      groupId: groupId.slice(0, 8),
      dayKey,
      error: diagnosticErrorText(message),
    })
    this.setAutomaticState(groupId, dayKey, { status: 'error', message })
    this.onAutomaticError?.(groupId, dayKey, message)
  }

  /** Remove device-local feedback and queued work for settings that no longer exist. */
  reconcileAutomaticSettings(): void {
    const context = this.store.read()
    if (!context.signedIn || context.userDataLoading) return
    const enabledKeys = new Set(
      context.calendarAutoSyncs.map((instance) =>
        calendarAutoSyncKey(instance.groupId, instance.dayKey),
      ),
    )
    if (context.firebaseUid) {
      for (const entry of calendarSyncOutboxForUid(context.firebaseUid)) {
        if (!enabledKeys.has(calendarAutoSyncKey(entry.groupId, entry.dayKey))) {
          removeCalendarSyncOutboxEntry(
            context.firebaseUid,
            entry.groupId,
            entry.dayKey,
          )
        }
      }
    }
    this.coordinator.cancelQueuedKeysExcept(enabledKeys)
    for (const key of new Set([
      ...this.automaticStates.keys(),
      ...this.networkRetries.keys(),
    ])) {
      if (enabledKeys.has(key)) continue
      this.coordinator.cancelKey(key)
      this.networkRetries.delete(key)
      this.clearAutomaticStateByKey(key)
    }
  }

  /** Cancel and disable automatic syncing for the occurrence currently targeted by a group. */
  disableAutomaticSyncForCurrentOccurrence(groupId: string): string | null {
    const context = this.store.read()
    const group = context.plan.groups.find((candidate) => candidate.id === groupId)
    if (!group) return null
    const { dayKey } = resolveCalendarActionTarget(
      group,
      this.now(),
      context.executingGroupId,
    )
    this.coordinator.cancel(groupId, dayKey)
    this.networkRetries.delete(calendarAutoSyncKey(groupId, dayKey))
    this.removeAutomaticOutbox(context, groupId, dayKey)
    this.store.setAutomaticSyncEnabled(groupId, dayKey, false)
    this.clearAutomaticState(groupId, dayKey)
    return dayKey
  }

  /** Evaluate enabled plan-days after local plan content changes. */
  evaluateAutomatic(pace: PlanContentEditPace = 'instant', revision?: number): void {
    const context = this.store.read()
    if (pace === 'none') return
    this.diagnostic('evaluate-start', {
      pace,
      revision,
      instances: context.calendarAutoSyncs.length,
    })
    if (!context.signedIn || context.userDataLoading) {
      this.diagnostic('evaluate-skip', {
        pace,
        reason: !context.signedIn ? 'signed-out' : 'user-data-loading',
      })
      return
    }
    if (context.offline) {
      this.diagnostic('evaluate-offline-record-only', { pace })
    }

    let queuedAny = false
    for (const instance of context.calendarAutoSyncs) {
      const assessment = this.assessAutomatic(context, instance.groupId, instance.dayKey)
      if (assessment.kind === 'missing-group') {
        this.removeAutomaticOutbox(context, instance.groupId, instance.dayKey)
        this.diagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'group-missing',
        })
        continue
      }
      if (assessment.kind === 'untitled-draft') {
        this.diagnostic('evaluate-cancel', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'untitled-draft',
        })
        this.coordinator.cancel(instance.groupId, instance.dayKey)
        this.networkRetries.delete(calendarAutoSyncKey(instance.groupId, instance.dayKey))
        this.clearAutomaticState(instance.groupId, instance.dayKey)
        continue
      }
      if (assessment.kind === 'day-mismatch') {
        this.removeAutomaticOutbox(context, instance.groupId, instance.dayKey)
        this.diagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          targetDayKey: assessment.targetDayKey,
          reason: 'day-mismatch',
        })
        continue
      }
      if (assessment.kind === 'no-target-calendars') {
        this.removeAutomaticOutbox(context, instance.groupId, instance.dayKey)
        this.diagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: 'no-target-calendars',
        })
        continue
      }
      if (assessment.needsSync) {
        this.recordAutomaticOutbox(
          context,
          instance.groupId,
          instance.dayKey,
          assessment.fingerprint,
          assessment.calendarIds,
          outboxSnapshotForAssessment(assessment),
        )
        this.markAutomaticPending(instance.groupId, instance.dayKey)
        if (!context.offline) {
          queuedAny = true
          this.diagnostic('evaluate-queue', {
            groupId: instance.groupId.slice(0, 8),
            dayKey: instance.dayKey,
            pace,
          })
          this.networkRetries.delete(calendarAutoSyncKey(instance.groupId, instance.dayKey))
          this.queueAutomatic(instance.groupId, instance.dayKey, pace)
        }
      } else {
        const key = calendarAutoSyncKey(instance.groupId, instance.dayKey)
        const hasWork = this.coordinator.hasWork(instance.groupId, instance.dayKey)
        if (hasWork && !this.automaticOverrides.has(key)) {
          // A write can be in flight for a state this edit just reverted.
          // Snapshots do not advance until that write finishes, so "no drift"
          // is not yet proof that Google will end up in this state. Persist
          // and queue the reverted state as a trailing pass instead.
          this.recordAutomaticOutbox(
            context,
            instance.groupId,
            instance.dayKey,
            assessment.fingerprint,
            assessment.calendarIds,
            outboxSnapshotForAssessment(assessment),
          )
          this.markAutomaticPending(instance.groupId, instance.dayKey)
          if (!context.offline) {
            queuedAny = true
            this.diagnostic('evaluate-queue', {
              groupId: instance.groupId.slice(0, 8),
              dayKey: instance.dayKey,
              pace,
              reason: 'write-in-flight',
            })
            this.networkRetries.delete(key)
            this.queueAutomatic(instance.groupId, instance.dayKey, pace)
          }
        } else if (!hasWork) {
          this.removeAutomaticOutbox(context, instance.groupId, instance.dayKey)
        }
        this.diagnostic('instance-skip', {
          groupId: instance.groupId.slice(0, 8),
          dayKey: instance.dayKey,
          reason: hasWork ? 'no-drift-write-in-flight' : 'no-drift',
        })
        if (!hasWork) {
          this.clearAutomaticState(instance.groupId, instance.dayKey)
        }
      }
    }
    if (!queuedAny) this.diagnostic('evaluate-no-writes', { pace })
  }

  /** Commit a manual Add/Update intent for one plan-day occurrence. */
  async commit(input: PlanDayCalendarCommitInput): Promise<PlanDayCalendarCommitOutcome> {
    const initialContext = this.store.read()
    const initialGroup = initialContext.plan.groups.find((group) => group.id === input.groupId)
    if (!initialGroup) return { kind: 'rejected', reason: 'missing-group' }
    if (initialContext.offline) return { kind: 'rejected', reason: 'offline' }
    const { anchor, dayKey } = resolveCalendarActionTarget(
      initialGroup,
      this.now(),
      initialContext.executingGroupId,
    )
    const initialIsUpdate = hasPushedGroupOnDay(
      initialContext.pushedEvents,
      input.groupId,
      dayKey,
    )
    if (input.calendarIds.length === 0 && !initialIsUpdate) {
      return { kind: 'rejected', reason: 'no-calendars', dayKey }
    }
    if (initialGroup.tasks.length === 0 && !initialIsUpdate) {
      return { kind: 'rejected', reason: 'no-blocks', dayKey }
    }

    const autoSyncWasEnabled = hasCalendarAutoSync(
      initialContext.calendarAutoSyncs,
      input.groupId,
      dayKey,
    )
    this.networkRetries.delete(calendarAutoSyncKey(input.groupId, dayKey))
    this.coordinator.cancel(input.groupId, dayKey)
    input.onAccepted?.()

    try {
      await this.prepareManualWrite?.()
      return await this.coordinator.enqueueWrite(
        input.groupId,
        dayKey,
        async () => {
          this.coordinator.consume(input.groupId, dayKey)
          const outcome = await this.executeSyncWrite({
            groupId: input.groupId,
            dayKey,
            fallbackAnchor: anchor,
            calendarIds: input.calendarIds,
            guestsByCalendar: input.guestsByCalendar ?? {},
            autoSyncEnabled: input.autoSyncEnabled ?? false,
            persistGuests: true,
            onProgress: input.onProgress,
          })
          if (!outcome) {
            this.diagnostic('manual-commit-exit', {
              groupId: input.groupId.slice(0, 8),
              dayKey,
              reason: 'missing-group',
            })
            return { kind: 'rejected' as const, reason: 'missing-group' as const, dayKey }
          }

          const failureMessage =
            outcome.result.failures.length > 0
              ? manualFailureMessage(outcome.result, outcome.refreshError)
              : null
          this.diagnostic('manual-commit-result', {
            groupId: input.groupId.slice(0, 8),
            dayKey,
            operation: initialIsUpdate ? 'update' : 'add',
            outcome: failureMessage ? 'partial' : 'success',
            targetCalendarCount: input.calendarIds.length,
            successfulCalendarCount: outcome.result.successfulCalendarIds.length,
            updated: outcome.result.updated,
            created: outcome.result.created,
            removed: outcome.result.removed,
            refreshOk: !outcome.refreshError,
            calendars: diagnosticCalendarResults(outcome.result.calendarResults),
            ...diagnosticFailureFields(outcome.result.failures),
          })
          if (failureMessage) {
            if (hasCalendarAutoSync(outcome.context.calendarAutoSyncs, input.groupId, dayKey)) {
              this.setAutomaticState(input.groupId, dayKey, {
                status: 'error',
                message: failureMessage,
              })
            }
          } else {
            this.clearAutomaticState(input.groupId, dayKey)
            if (
              (input.autoSyncEnabled ?? false) &&
              !autoSyncWasEnabled &&
              outcome.result.successfulCalendarIds.length > 0
            ) {
              this.queueAutomatic(input.groupId, dayKey, 'instant')
            }
          }

          return {
            kind: 'completed' as const,
            groupId: input.groupId,
            dayKey,
            result: outcome.result,
            refreshError: outcome.refreshError,
            failureMessage,
          }
        },
        'commit',
      )
    } catch (error) {
      const context = this.store.read()
      if (hasCalendarAutoSync(context.calendarAutoSyncs, input.groupId, dayKey)) {
        this.setAutomaticState(input.groupId, dayKey, {
          status: 'error',
          message: formatError(error),
        })
      }
      throw error
    }
  }

  /** Delete every previously pushed event for the occurrence currently targeted by a group. */
  async delete(input: PlanDayCalendarDeleteInput): Promise<PlanDayCalendarDeleteOutcome> {
    const initialContext = this.store.read()
    const group = initialContext.plan.groups.find((candidate) => candidate.id === input.groupId)
    if (!group) return { kind: 'rejected', reason: 'missing-group' }
    if (initialContext.offline) return { kind: 'rejected', reason: 'offline' }
    const { dayKey } = resolveCalendarActionTarget(
      group,
      this.now(),
      initialContext.executingGroupId,
    )
    if (!hasPushedGroupOnDay(initialContext.pushedEvents, input.groupId, dayKey)) {
      return { kind: 'rejected', reason: 'not-pushed', dayKey }
    }
    if (
      input.confirm &&
      !input.confirm({ dayKey, pushedEvents: initialContext.pushedEvents })
    ) {
      return { kind: 'rejected', reason: 'cancelled', dayKey }
    }

    this.networkRetries.delete(calendarAutoSyncKey(input.groupId, dayKey))
    this.coordinator.cancel(input.groupId, dayKey)
    input.onAccepted?.()
    await this.prepareManualWrite?.()
    return this.coordinator.enqueueWrite(
      input.groupId,
      dayKey,
      async () => {
        this.coordinator.consume(input.groupId, dayKey)
        const context = this.store.read()
        const result = await deleteGroupFromCalendar(
          input.groupId,
          dayKey,
          context.pushedEvents,
          input.onProgress,
        )
        this.store.applyDeleteMutation({
          basePushedEvents: context.pushedEvents,
          pushedEvents: result.pushedEvents,
          groupId: input.groupId,
          dayKey,
        })
        this.removeAutomaticOutbox(context, input.groupId, dayKey)
        this.clearAutomaticState(input.groupId, dayKey)
        const refreshError = await this.refreshAfterWrite()
        this.diagnostic('manual-delete-result', {
          groupId: input.groupId.slice(0, 8),
          dayKey,
          outcome: result.failures.length > 0 ? 'partial' : 'success',
          removed: result.removed,
          refreshOk: !refreshError,
          calendars: diagnosticCalendarResults(result.calendarResults),
          ...diagnosticFailureFields(result.failures),
        })
        return {
          kind: 'completed' as const,
          groupId: input.groupId,
          dayKey,
          result,
          refreshError,
        }
      },
      'delete',
    )
  }

  /** Requeue interrupted network retries after connectivity or attention returns. */
  recoverNetworkRetries(reason: string): void {
    const context = this.store.read()
    if (!context.signedIn || context.offline || context.userDataLoading) return
    for (const [key, retry] of this.networkRetries) {
      const pending = this.coordinator.hasPendingWork(retry.groupId, retry.dayKey)
      const running =
        this.coordinator.hasWork(retry.groupId, retry.dayKey) && !pending
      if (running) continue
      const attempts = retry.phase === 'exhausted' ? 0 : retry.attempts
      this.networkRetries.set(key, {
        ...retry,
        attempts,
        phase: 'backing-off',
      })
      this.diagnostic('network-retry-recovery', {
        groupId: retry.groupId.slice(0, 8),
        dayKey: retry.dayKey,
        reason,
        attempts,
      })
      this.coordinator.queue(retry.groupId, retry.dayKey, 0)
    }
  }

  /** Start matured or still-debounced automatic writes before the page is hidden. */
  flushPendingAutomaticWrites(): void {
    this.coordinator.flushPendingWrites()
  }

  /** Drain this device's persisted automatic-write intents after startup or reconnection. */
  recoverPendingAutomaticSyncs(reason: string): number {
    const context = this.store.read()
    if (
      !context.signedIn ||
      context.offline ||
      context.userDataLoading ||
      !context.firebaseUid
    ) {
      return 0
    }
    const entries = calendarSyncOutboxForUid(context.firebaseUid)
    let queued = 0
    for (const entry of entries) {
      const enabled = hasCalendarAutoSync(
        context.calendarAutoSyncs,
        entry.groupId,
        entry.dayKey,
      )
      const assessment = enabled
        ? this.assessAutomatic(context, entry.groupId, entry.dayKey)
        : { kind: 'missing-group' as const }
      if (assessment.kind !== 'ready') {
        // An untitled draft is a temporary editing state: keep the last valid
        // owed state dormant rather than discarding its recovery information.
        if (assessment.kind !== 'untitled-draft') {
          this.removeAutomaticOutbox(context, entry.groupId, entry.dayKey)
        }
        continue
      }

      let override: AutomaticWriteOverride | null = null
      if (assessment.fingerprint !== entry.fingerprint) {
        const currentIsLastSyncedState =
          sameCalendarIds(assessment.calendarIds, entry.calendarIds) &&
          this.currentMatchesLastSyncedState(
            context,
            entry.groupId,
            entry.dayKey,
            assessment.calendarIds,
            assessment.fingerprint,
          )
        const snapshotFingerprint = stackPushFingerprint(
          resolveStack(entry.snapshot.tasks, entry.snapshot.anchor),
        )
        // A closed browser can lose both the debounce and the Firestore write.
        // Reconstruct only when the loaded plan is exactly the last synced
        // state; any third state means another writer may have advanced the
        // plan, and replaying this device-local snapshot could clobber it.
        if (
          !currentIsLastSyncedState ||
          snapshotFingerprint !== entry.fingerprint
        ) {
          this.removeAutomaticOutbox(context, entry.groupId, entry.dayKey)
          continue
        }
        override = {
          fingerprint: entry.fingerprint,
          tasks: entry.snapshot.tasks,
          anchor: entry.snapshot.anchor,
          guestsByCalendar: entry.snapshot.calendarGuests ?? {},
        }
      }

      if (override) {
        this.automaticOverrides.set(
          calendarAutoSyncKey(entry.groupId, entry.dayKey),
          override,
        )
      } else {
        this.recordAutomaticOutbox(
          context,
          entry.groupId,
          entry.dayKey,
          assessment.fingerprint,
          assessment.calendarIds,
          outboxSnapshotForAssessment(assessment),
        )
      }
      this.diagnostic('outbox-recovery-queue', {
        groupId: entry.groupId.slice(0, 8),
        dayKey: entry.dayKey,
        reason,
        reconstructed: override != null,
      })
      this.networkRetries.delete(calendarAutoSyncKey(entry.groupId, entry.dayKey))
      this.markAutomaticPending(entry.groupId, entry.dayKey)
      if (!this.coordinator.hasPendingWork(entry.groupId, entry.dayKey)) {
        this.queueAutomatic(entry.groupId, entry.dayKey, 'instant')
        queued += 1
      }
    }
    return queued
  }

  dispose(): void {
    this.coordinator.dispose()
  }

  private queueAutomatic(
    groupId: string,
    dayKey: string,
    pace: PlanContentEditPace = 'instant',
  ): void {
    const debounceMs = calendarAutoSyncDebounceMs(pace)
    if (debounceMs == null) return
    this.coordinator.queue(groupId, dayKey, debounceMs)
  }

  private currentMatchesLastSyncedState(
    context: PlanCalendarWriteContext,
    groupId: string,
    dayKey: string,
    calendarIds: string[],
    fingerprint: string,
  ): boolean {
    if (calendarIds.length === 0) return false
    return calendarIds.every((calendarId) => {
      const snapshot = context.pushSnapshots.find(
        (candidate) =>
          candidate.calendarId === calendarId &&
          candidate.groupId === groupId &&
          candidate.dayKey === dayKey,
      )
      return snapshot?.fingerprint === fingerprint
    })
  }

  private assessAutomatic(
    context: PlanCalendarWriteContext,
    groupId: string,
    dayKey: string,
  ): AutomaticAssessment {
    const group = context.plan.groups.find((candidate) => candidate.id === groupId)
    if (!group) return { kind: 'missing-group' }
    if (hasUntitledCalendarSyncBlock(group.tasks)) return { kind: 'untitled-draft' }
    const { anchor, dayKey: targetDayKey } = resolveCalendarActionTarget(
      group,
      this.now(),
      context.executingGroupId,
    )
    // Auto-sync belongs to the concrete pushed day. A floating template
    // rolling into another day does not carry the setting with it.
    if (targetDayKey !== dayKey) return { kind: 'day-mismatch', targetDayKey }
    const calendarIds = calendarAutoSyncTargetCalendarIds(
      context.pushedEvents,
      context.pushSnapshots,
      groupId,
      dayKey,
    )
    if (calendarIds.length === 0) return { kind: 'no-target-calendars' }
    const fingerprint = stackPushFingerprint(resolveStack(group.tasks, anchor))
    return {
      kind: 'ready',
      group,
      anchor,
      calendarIds,
      fingerprint,
      needsSync: calendarAutoSyncNeedsSync(
        context.pushSnapshots,
        calendarIds,
        groupId,
        dayKey,
        fingerprint,
      ),
    }
  }

  private async performAutomatic(groupId: string, dayKey: string): Promise<void> {
    const key = calendarAutoSyncKey(groupId, dayKey)
    const shortGroupId = groupId.slice(0, 8)
    const exitPass = (reason: string) => {
      this.diagnostic('write-pass-exit', { groupId: shortGroupId, dayKey, reason })
      this.networkRetries.delete(key)
      this.clearAutomaticState(groupId, dayKey)
    }
    this.diagnostic('write-pass-start', { groupId: shortGroupId, dayKey })
    this.markNetworkRetryRunning(key)
    this.setAutomaticState(groupId, dayKey, { status: 'syncing' })
    try {
      const context = this.store.read()
      if (!context.signedIn || context.offline) {
        const retry = this.networkRetries.get(key)
        if (context.offline && retry?.phase === 'running') {
          this.networkRetries.set(key, { ...retry, phase: 'backing-off' })
          this.diagnostic('write-pass-retry-waiting-offline', {
            groupId: shortGroupId,
            dayKey,
          })
          this.clearAutomaticState(groupId, dayKey)
          return
        }
        throw new Error('Reconnect to sync this plan to Google Calendar.')
      }
      if (!hasCalendarAutoSync(context.calendarAutoSyncs, groupId, dayKey)) {
        exitPass('setting-removed')
        return
      }
      const assessment = this.assessAutomatic(context, groupId, dayKey)
      if (assessment.kind !== 'ready') {
        exitPass(
          assessment.kind === 'day-mismatch'
            ? `day-mismatch:${assessment.targetDayKey}`
            : assessment.kind,
        )
        return
      }
      let writeTasks = assessment.group.tasks
      let writeAnchor = assessment.anchor
      let guestsByCalendar = assessment.group.calendarGuests ?? {}
      let fingerprint = assessment.fingerprint
      const outboxEntry = context.firebaseUid
        ? calendarSyncOutboxForUid(context.firebaseUid).find(
            (candidate) => candidate.groupId === groupId && candidate.dayKey === dayKey,
          )
        : undefined
      let usingOverride = false
      const override = this.automaticOverrides.get(key)
      if (override) {
        if (outboxEntry?.fingerprint === override.fingerprint) {
          const currentCanCarryOverride =
            assessment.fingerprint === override.fingerprint ||
            this.currentMatchesLastSyncedState(
              context,
              groupId,
              dayKey,
              assessment.calendarIds,
              assessment.fingerprint,
            )
          if (!currentCanCarryOverride) {
            this.automaticOverrides.delete(key)
            this.removeAutomaticOutbox(context, groupId, dayKey)
            exitPass('outbox-diverged')
            return
          }
          writeTasks = override.tasks
          writeAnchor = override.anchor
          guestsByCalendar = override.guestsByCalendar
          fingerprint = override.fingerprint
          usingOverride = true
        } else {
          this.automaticOverrides.delete(key)
        }
      }
      if (!usingOverride && outboxEntry && outboxEntry.fingerprint !== fingerprint) {
        this.removeAutomaticOutbox(context, groupId, dayKey)
        exitPass('outbox-diverged')
        return
      }
      const needsSync = calendarAutoSyncNeedsSync(
        context.pushSnapshots,
        assessment.calendarIds,
        groupId,
        dayKey,
        fingerprint,
      )
      if (!needsSync && !outboxEntry) {
        exitPass('no-drift')
        return
      }
      if (!this.hasWriteScope()) {
        throw new Error(
          'Google Calendar write permission is needed. Open Auto-sync and press Update once to continue.',
        )
      }

      const outcome = await this.executeSyncWrite({
        groupId,
        dayKey,
        calendarIds: assessment.calendarIds,
        guestsByCalendar,
        tasks: writeTasks,
        anchor: writeAnchor,
        autoSyncEnabled: null,
        persistGuests: false,
      })
      if (!outcome) {
        exitPass('group-missing')
        return
      }
      const { result, refreshError } = outcome
      if (result.failures.length > 0) {
        const transientNetwork = result.failures.some(
          (failure) => failure.transientNetwork === true,
        )
        this.diagnostic('write-pass-failure', {
          groupId: shortGroupId,
          dayKey,
          updated: result.updated,
          created: result.created,
          removed: result.removed,
          failures: result.failures.length,
          calendars: diagnosticCalendarResults(result.calendarResults),
          firstAction: result.failures[0]?.action,
          transientNetwork,
          firstError:
            result.failures[0]?.message == null
              ? undefined
              : diagnosticErrorText(result.failures[0].message),
        })
        if (transientNetwork && this.retryNetworkFailure(groupId, dayKey)) {
          return
        }
        const first = result.failures[0]!
        this.finishAutomaticError(
          groupId,
          dayKey,
          new Error(
            `Couldn't update “${first.title}” (${first.action}): ${first.message}`,
          ),
          transientNetwork,
        )
        return
      }
      this.diagnostic('write-pass-complete', {
        groupId: shortGroupId,
        dayKey,
        updated: result.updated,
        created: result.created,
        removed: result.removed,
        refreshOk: !refreshError,
        calendars: diagnosticCalendarResults(result.calendarResults),
      })
      this.networkRetries.delete(key)
      this.automaticOverrides.delete(key)
      if (this.coordinator.hasPendingWork(groupId, dayKey)) {
        this.setAutomaticState(groupId, dayKey, { status: 'pending' })
      } else {
        this.clearAutomaticState(groupId, dayKey)
      }
      if (refreshError) this.onAutomaticRefreshError?.(groupId, dayKey, refreshError)
    } catch (error) {
      if (isNetworkError(error)) {
        if (this.retryNetworkFailure(groupId, dayKey)) return
        this.finishAutomaticError(groupId, dayKey, error, true)
        return
      }
      this.finishAutomaticError(groupId, dayKey, error)
    }
  }

  private async executeSyncWrite(input: {
    groupId: string
    dayKey: string
    fallbackAnchor?: StackAnchor
    calendarIds: string[]
    guestsByCalendar: Record<string, CalendarGuest[]>
    tasks?: Task[]
    anchor?: StackAnchor
    autoSyncEnabled: boolean | null
    persistGuests: boolean
    onProgress?: SyncProgressCallback
  }): Promise<{
    context: PlanCalendarWriteContext
    result: SyncGroupCalendarsResult
    refreshError: string | null
  } | null> {
    const context = this.store.read()
    const group = context.plan.groups.find((candidate) => candidate.id === input.groupId)
    if (!group) return null
    const currentTarget = resolveCalendarActionTarget(
      group,
      this.now(),
      context.executingGroupId,
    )
    const writeAnchor =
      input.anchor ??
      (currentTarget.dayKey === input.dayKey ? currentTarget.anchor : input.fallbackAnchor)
    if (!writeAnchor) return null
    const writeTasks = input.tasks ?? group.tasks

    const result = await syncGroupToCalendars(
      input.calendarIds,
      input.groupId,
      writeTasks,
      writeAnchor,
      context.pushedEvents,
      context.firebaseUid,
      input.onProgress,
      input.guestsByCalendar,
    )

    let persistedGuests: Record<string, CalendarGuest[]> | undefined
    if (input.persistGuests && result.successfulCalendarIds.length > 0) {
      persistedGuests = {}
      for (const calendarId of result.successfulCalendarIds) {
        persistedGuests[calendarId] = input.guestsByCalendar[calendarId] ?? []
      }
    }

    this.store.applySyncMutation({
      basePushedEvents: context.pushedEvents,
      pushedEvents: result.pushedEvents,
      pushSnapshots: result.pushSnapshots,
      removedCalendarIds: result.removedCalendarIds.map((calendarId) => ({
        calendarId,
        groupId: input.groupId,
        dayKey: input.dayKey,
      })),
      ...(persistedGuests
        ? {
            calendarGuests: {
              groupId: input.groupId,
              guestsByCalendar: persistedGuests,
            },
          }
        : {}),
      ...(result.failures.length === 0 && input.autoSyncEnabled != null
        ? {
            automaticSync: {
              groupId: input.groupId,
              dayKey: input.dayKey,
              enabled:
                input.autoSyncEnabled && result.successfulCalendarIds.length > 0,
            },
          }
        : {}),
    })
    if (result.failures.length === 0) {
      this.removeAutomaticOutboxIfSatisfied(
        context,
        input.groupId,
        input.dayKey,
        result,
      )
    }
    const refreshError = await this.refreshAfterWrite()
    return { context, result, refreshError }
  }

  private async refreshAfterWrite(): Promise<string | null> {
    try {
      await this.refreshEvents()
      return null
    } catch (error) {
      return formatError(error)
    }
  }
}
