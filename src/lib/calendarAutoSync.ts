import { diagnosticErrorText } from './errors'
import type { PlanContentEditPace, Task } from './tasks'
import {
  isPushUnchanged,
  type PushSnapshot,
  type PushedEvent,
} from './pushedEvents'

/** Keep auto-sync instances alongside the roughly one-month push history. */
const RETAIN_MS = 31 * 24 * 60 * 60 * 1000

/**
 * Opt-in automatic Google Calendar synchronization for one concrete
 * plan-day instance. Presence in the synced user document means enabled.
 */
export type CalendarAutoSync = {
  groupId: string
  dayKey: string
  enabledAt: string
}

/** Device-local status for the active writer; not cross-device synced state. */
export type CalendarAutoSyncStatus = 'pending' | 'syncing' | 'error'
export type CalendarAutoSyncState = {
  status: CalendarAutoSyncStatus
  message?: string
}
export type CalendarAutoSyncStateMap = Record<string, CalendarAutoSyncState>

export function calendarAutoSyncKey(groupId: string, dayKey: string): string {
  return JSON.stringify([groupId, dayKey])
}

function parseCalendarAutoSync(item: unknown): CalendarAutoSync | null {
  if (
    !item ||
    typeof item !== 'object' ||
    typeof (item as CalendarAutoSync).groupId !== 'string' ||
    !(item as CalendarAutoSync).groupId ||
    typeof (item as CalendarAutoSync).dayKey !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test((item as CalendarAutoSync).dayKey) ||
    typeof (item as CalendarAutoSync).enabledAt !== 'string' ||
    Number.isNaN(Date.parse((item as CalendarAutoSync).enabledAt))
  ) {
    return null
  }
  return {
    groupId: (item as CalendarAutoSync).groupId,
    dayKey: (item as CalendarAutoSync).dayKey,
    enabledAt: (item as CalendarAutoSync).enabledAt,
  }
}

export function pruneCalendarAutoSyncs(
  instances: CalendarAutoSync[],
  now = Date.now(),
): CalendarAutoSync[] {
  const cutoff = now - RETAIN_MS
  return instances.filter((instance) => {
    const time = new Date(instance.enabledAt).getTime()
    return Number.isFinite(time) && time >= cutoff
  })
}

function sortCalendarAutoSyncs(
  instances: CalendarAutoSync[],
): CalendarAutoSync[] {
  return [...instances].sort((a, b) =>
    calendarAutoSyncKey(a.groupId, a.dayKey).localeCompare(
      calendarAutoSyncKey(b.groupId, b.dayKey),
    ),
  )
}

export function normalizeCalendarAutoSyncs(
  raw: unknown,
  now = Date.now(),
): CalendarAutoSync[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, CalendarAutoSync>()
  for (const parsed of raw.map(parseCalendarAutoSync)) {
    if (!parsed) continue
    const key = calendarAutoSyncKey(parsed.groupId, parsed.dayKey)
    const existing = byKey.get(key)
    if (
      !existing ||
      Date.parse(parsed.enabledAt) > Date.parse(existing.enabledAt)
    ) {
      byKey.set(key, parsed)
    }
  }
  return pruneCalendarAutoSyncs(sortCalendarAutoSyncs([...byKey.values()]), now)
}

export function hasCalendarAutoSync(
  instances: CalendarAutoSync[],
  groupId: string,
  dayKey: string,
): boolean {
  return instances.some(
    (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
  )
}

export function upsertCalendarAutoSync(
  instances: CalendarAutoSync[],
  groupId: string,
  dayKey: string,
  enabledAt = new Date().toISOString(),
): CalendarAutoSync[] {
  if (!groupId || !dayKey) return instances
  return pruneCalendarAutoSyncs(
    sortCalendarAutoSyncs([
      ...instances.filter(
        (instance) =>
          !(instance.groupId === groupId && instance.dayKey === dayKey),
      ),
      { groupId, dayKey, enabledAt },
    ]),
  )
}

export function removeCalendarAutoSync(
  instances: CalendarAutoSync[],
  groupId: string,
  dayKey: string,
): CalendarAutoSync[] {
  return instances.filter(
    (instance) => !(instance.groupId === groupId && instance.dayKey === dayKey),
  )
}

/**
 * Calendars an enabled instance should continue synchronizing. Snapshots are
 * essential here: a calendar can correctly have zero remaining events after
 * every block becomes empty/disabled, while still being part of the sync set.
 */
export function calendarAutoSyncTargetCalendarIds(
  events: PushedEvent[],
  snapshots: PushSnapshot[],
  groupId: string,
  dayKey: string,
): string[] {
  if (!groupId || !dayKey) return []
  const ids = [
    ...snapshots
      .filter((s) => s.groupId === groupId && s.dayKey === dayKey)
      .map((s) => s.calendarId),
    ...events
      .filter((e) => e.groupId === groupId && e.dayKey === dayKey)
      .map((e) => e.calendarId),
  ]
  return [...new Set(ids)]
}

/** True when at least one target calendar lacks the current stack fingerprint. */
export function calendarAutoSyncNeedsSync(
  snapshots: PushSnapshot[],
  calendarIds: string[],
  groupId: string,
  dayKey: string,
  fingerprint: string,
): boolean {
  if (!fingerprint) return false
  return calendarIds.some(
    (calendarId) =>
      !isPushUnchanged(snapshots, calendarId, groupId, dayKey, fingerprint),
  )
}

export function hasUntitledCalendarSyncBlock(
  tasks: Array<Pick<Task, 'title' | 'empty' | 'disabled'>>,
): boolean {
  return tasks.some(
    (task) =>
      task.title.trim() === '' &&
      task.empty !== true &&
      task.disabled !== true,
  )
}

export function calendarAutoSyncDebounceMs(
  pace: PlanContentEditPace,
): number | null {
  if (pace === 'text') return 5_000
  if (pace === 'number') return 2_000
  if (pace === 'instant') return 0
  return null
}

type CalendarAutoSyncPerformer = (
  groupId: string,
  dayKey: string,
) => Promise<void>

export type CalendarAutoSyncDiagnostic = (
  event: string,
  details?: Record<string, unknown>,
) => void

export type CalendarAutoSyncCoordinatorOptions = {
  debounceMs?: number
  canStart?: () => boolean
  blockedRetryMs?: number
  perform: CalendarAutoSyncPerformer
  onUnhandledError?: (error: unknown, groupId: string, dayKey: string) => void
  onDiagnostic?: CalendarAutoSyncDiagnostic
}

type CalendarWriteSource = 'manual' | 'automatic'
type CalendarWriteKind = 'commit' | 'delete'

function diagnosticKeyDetails(key: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(key) as unknown
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { groupId: parsed[0].slice(0, 8), dayKey: parsed[1] }
    }
  } catch {
    return {}
  }
  return {}
}

/**
 * Debounce and serialize calendar writes for plan-day instances. The same
 * per-instance promise chain carries manual commits and automatic writes, so
 * their Google/read-modify-write passes cannot interleave. Automatic passes
 * snapshot the newest requested edit version only when they start; edits made
 * while one is running therefore schedule exactly one trailing pass.
 */
export class CalendarAutoSyncCoordinator {
  private readonly debounceMs: number
  private readonly canStart?: () => boolean
  private readonly blockedRetryMs: number
  private readonly perform: CalendarAutoSyncPerformer
  private readonly onUnhandledError?: CalendarAutoSyncCoordinatorOptions['onUnhandledError']
  private readonly onDiagnostic?: CalendarAutoSyncDiagnostic
  private readonly chains = new Map<string, Promise<void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly flushers = new Map<string, () => void>()
  private readonly queuedKeys = new Set<string>()
  private readonly runningKeys = new Set<string>()
  private readonly versions = new Map<string, number>()
  private readonly consumedVersions = new Map<string, number>()
  private readonly cancelVersions = new Map<string, number>()
  private readonly manualPendingCounts = new Map<string, number>()
  private readonly manualRunningCounts = new Map<string, number>()
  private writesInFlightCount = 0

  constructor(options: CalendarAutoSyncCoordinatorOptions) {
    this.debounceMs = options.debounceMs ?? 1_000
    this.canStart = options.canStart
    this.blockedRetryMs = options.blockedRetryMs ?? 100
    this.perform = options.perform
    this.onUnhandledError = options.onUnhandledError
    this.onDiagnostic = options.onDiagnostic
  }

  private diagnostic(
    event: string,
    key: string,
    details: Record<string, unknown> = {},
  ) {
    this.onDiagnostic?.(event, {
      ...diagnosticKeyDetails(key),
      ...details,
    })
  }

  get writesInFlight(): number {
    return this.writesInFlightCount
  }

  enqueueWrite<T>(
    groupId: string,
    dayKey: string,
    job: () => Promise<T>,
    writeKind?: CalendarWriteKind,
  ): Promise<T> {
    const key = calendarAutoSyncKey(groupId, dayKey)
    this.cancelKey(key)
    return this.enqueueKeyWrite(key, job, undefined, 'manual', writeKind)
  }

  queue(groupId: string, dayKey: string, debounceMs = this.debounceMs): void {
    const key = calendarAutoSyncKey(groupId, dayKey)
    const version = (this.versions.get(key) ?? 0) + 1
    this.versions.set(key, version)
    const cancelVersion = this.cancelVersions.get(key) ?? 0
    const existingTimer = this.timers.get(key)
    if (existingTimer) clearTimeout(existingTimer)

    this.diagnostic('queue', key, {
      version,
      debounceMs,
      source: 'automatic',
    })
    const fire = () => {
      this.timers.delete(key)
      if (this.flushers.get(key) === fire) this.flushers.delete(key)
      if ((this.cancelVersions.get(key) ?? 0) !== cancelVersion) return
      if (this.versions.get(key) !== version) return
      // A queued/running job snapshots the latest version when it starts. If
      // it already covered this edit, don't enqueue a redundant trailing pass.
      if ((this.consumedVersions.get(key) ?? 0) >= version) return
      if (this.queuedKeys.has(key)) return
      this.diagnostic('debounce-fire', key, { version, source: 'automatic' })
      this.queuedKeys.add(key)
      void this.enqueueKeyWrite(
        key,
        async () => {
          this.queuedKeys.delete(key)
          if ((this.cancelVersions.get(key) ?? 0) !== cancelVersion) return
          const consumedVersion = this.versions.get(key) ?? version
          this.consumedVersions.set(
            key,
            Math.max(this.consumedVersions.get(key) ?? 0, consumedVersion),
          )
          await this.perform(groupId, dayKey)
        },
        { cancelVersion },
        'automatic',
      ).catch((error) => {
        this.onUnhandledError?.(error, groupId, dayKey)
      })
    }
    this.flushers.set(key, fire)
    const timer = setTimeout(fire, Math.max(0, debounceMs))
    this.timers.set(key, timer)
  }

  /** Mature every debounced automatic write now, preserving normal serialization. */
  flushPendingWrites(): void {
    for (const key of [...this.timers.keys()]) {
      const timer = this.timers.get(key)
      if (timer) clearTimeout(timer)
      this.flushers.get(key)?.()
    }
  }

  /** Mark the newest requested edit as covered by a manual write starting now. */
  consume(groupId: string, dayKey: string): void {
    const key = calendarAutoSyncKey(groupId, dayKey)
    this.consumedVersions.set(
      key,
      Math.max(
        this.consumedVersions.get(key) ?? 0,
        this.versions.get(key) ?? 0,
      ),
    )
  }

  cancel(groupId: string, dayKey: string): void {
    this.cancelKey(calendarAutoSyncKey(groupId, dayKey))
  }

  cancelKey(key: string): void {
    const hadWork =
      this.timers.has(key) || this.queuedKeys.has(key) || this.runningKeys.has(key)
    this.cancelVersions.set(key, (this.cancelVersions.get(key) ?? 0) + 1)
    const timer = this.timers.get(key)
    if (timer) clearTimeout(timer)
    this.timers.delete(key)
    this.flushers.delete(key)
    this.queuedKeys.delete(key)
    if (hadWork) this.diagnostic('cancel', key)
  }

  /** Cancel matured or debounced automatic passes whose plan-day setting no longer exists. */
  cancelQueuedKeysExcept(activeKeys: ReadonlySet<string>): void {
    const keys = new Set([...this.timers.keys(), ...this.queuedKeys])
    for (const key of keys) {
      if (!activeKeys.has(key)) this.cancelKey(key)
    }
  }

  hasWork(groupId: string, dayKey: string): boolean {
    const key = calendarAutoSyncKey(groupId, dayKey)
    return (
      this.timers.has(key) ||
      this.queuedKeys.has(key) ||
      this.runningKeys.has(key)
    )
  }

  hasPendingWork(groupId: string, dayKey: string): boolean {
    const key = calendarAutoSyncKey(groupId, dayKey)
    return this.timers.has(key) || this.queuedKeys.has(key)
  }

  hasManualWork(groupId: string, dayKey: string): boolean {
    const key = calendarAutoSyncKey(groupId, dayKey)
    return (
      (this.manualPendingCounts.get(key) ?? 0) > 0 ||
      (this.manualRunningCounts.get(key) ?? 0) > 0
    )
  }

  dispose(): void {
    const keys = new Set([
      ...this.versions.keys(),
      ...this.timers.keys(),
      ...this.queuedKeys,
    ])
    for (const key of keys) this.cancelKey(key)
  }

  private enqueueKeyWrite<T>(
    key: string,
    job: () => Promise<T>,
    holdUntilStartable?: { cancelVersion: number },
    source: CalendarWriteSource = 'manual',
    writeKind?: CalendarWriteKind,
  ): Promise<T> {
    const writeKindDetails = writeKind ? { writeKind } : {}
    const changeCount = (
      counts: Map<string, number>,
      delta: 1 | -1,
    ) => {
      const next = (counts.get(key) ?? 0) + delta
      if (next > 0) counts.set(key, next)
      else counts.delete(key)
    }
    if (source === 'manual') changeCount(this.manualPendingCounts, 1)
    const previous = this.chains.get(key) ?? Promise.resolve()
    const result = previous.then(async () => {
      if (source === 'manual') {
        changeCount(this.manualPendingCounts, -1)
        changeCount(this.manualRunningCounts, 1)
      }
      let loggedBlockedStart = false
      if (holdUntilStartable && this.canStart) {
        while (!this.canStart()) {
          if (
            (this.cancelVersions.get(key) ?? 0) !==
            holdUntilStartable.cancelVersion
          ) {
            return undefined as T
          }
          if (!loggedBlockedStart) {
            loggedBlockedStart = true
            this.diagnostic('write-start-blocked', key, {
              source,
              ...writeKindDetails,
            })
          }
          await new Promise((resolve) =>
            setTimeout(resolve, this.blockedRetryMs),
          )
        }
      }
      const startedAt = Date.now()
      this.writesInFlightCount += 1
      this.runningKeys.add(key)
      this.diagnostic('write-start', key, {
        source,
        ...writeKindDetails,
      })
      let outcome = 'success'
      try {
        return await job()
      } catch (error) {
        outcome = 'error'
        this.diagnostic('write-error', key, {
          source,
          ...writeKindDetails,
          error: diagnosticErrorText(error),
        })
        throw error
      } finally {
        if (source === 'manual') changeCount(this.manualRunningCounts, -1)
        this.writesInFlightCount -= 1
        this.runningKeys.delete(key)
        this.diagnostic('write-end', key, {
          source,
          ...writeKindDetails,
          outcome,
          durationMs: Date.now() - startedAt,
        })
      }
    })
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    this.chains.set(key, settled)
    void settled.then(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key)
    })
    return result
  }
}
