import { effectiveAlarmSoundId } from './alarmSounds'
import {
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from './clockFormat'
import {
  executionAutoEndAt,
  executionAutoEndSuppressesFireAt,
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
  type BlockAlarm,
  type BlockAlarmPin,
  type BlockGroup,
  type ResolvedTask,
} from './tasks'

export type ResolvedBlockAlarm = {
  key: string
  groupId: string
  taskId: string
  alarmId: string
  pin: BlockAlarmPin
  offsetMinutes: number
  fireAt: number
  blockStart: number
  blockEnd: number
  taskTitle: string
  empty: boolean
  soundId?: string
  /** Optional rule label; replaces the block title as the alert title. */
  name?: string
  /** Visible but never armed because lazy auto-end is due first. */
  suppressedReason?: 'after-auto-end'
  effectiveSoundId: string
  timingLabel: string
  alertTitle: string
  alertBody: string
}

export type ResolveBlockAlarmsOptions = {
  nowMs?: number
  includePast?: boolean
  disabledAlarmKeys?: ReadonlySet<string> | readonly string[]
  defaultSoundId?: string
  /** Lazy auto-end delay, shared with run lifecycle validation. */
  autoEndAfterMs?: number
  /** UI passes this to render post-deadline rules with a reason instead of hiding them. */
  includeAutoEndSuppressed?: boolean
}

const MINUTE_MS = 60_000

export function alarmKey(
  groupId: string,
  taskId: string,
  alarmId: string,
): string {
  return `${groupId}:${taskId}:${alarmId}`
}

function minuteCount(minutes: number): string {
  return `${minutes} min${minutes === 1 ? '' : 's'}`
}

/** Compact natural timing label for editing/listing an alarm rule. */
export function describeAlarm(
  pin: BlockAlarmPin,
  offsetMinutes: number,
): string {
  const pinLabel = pin === 'middle' ? 'the middle' : pin
  if (offsetMinutes === 0) return `at ${pinLabel}`
  const minutes = Math.abs(Math.round(offsetMinutes))
  return `${minutes} min ${offsetMinutes < 0 ? 'before' : 'after'} ${pinLabel}`
}

function alertBody(pin: BlockAlarmPin, offsetMinutes: number): string {
  const minutes = minuteCount(Math.abs(Math.round(offsetMinutes)))
  if (pin === 'start') {
    if (offsetMinutes < 0) return `Starts in ${minutes}`
    if (offsetMinutes > 0) return `Started ${minutes} ago`
    return 'Starts now'
  }
  if (pin === 'end') {
    if (offsetMinutes < 0) return `Ends in ${minutes}`
    if (offsetMinutes > 0) return `Ended ${minutes} ago`
    return 'Ends now'
  }
  if (offsetMinutes < 0) return `Middle in ${minutes}`
  if (offsetMinutes > 0) return `Middle passed ${minutes} ago`
  return 'Middle now'
}

type AlarmInstant = {
  task: ResolvedTask
  alarm: BlockAlarm
  key: string
  fireAt: number
  blockStart: number
  blockEnd: number
}

/**
 * Every enabled alarm rule resolved to its fire instant, in stack order.
 * Disabled, delay, and done blocks never produce instants; empty blocks may.
 * The single source of truth for which rules arm and when — arming
 * (`resolveBlockAlarms`) and collision detection (`alarmFireBuckets`) must
 * stay in lockstep.
 */
function* iterateAlarmInstants(
  group: Pick<BlockGroup, 'id' | 'tasks' | 'anchor'>,
): Generator<AlarmInstant> {
  for (const task of resolveStack(group.tasks, group.anchor)) {
    if (isTaskDisabled(task) || isTaskDelay(task) || task.done === true) continue
    const blockStart = task.start.getTime()
    const blockEnd = task.end.getTime()
    for (const alarm of task.alarms ?? []) {
      if (alarm.disabled === true) continue
      const pinAt =
        alarm.pin === 'start'
          ? blockStart
          : alarm.pin === 'end'
            ? blockEnd
            : blockStart + (blockEnd - blockStart) / 2
      yield {
        task,
        alarm,
        key: alarmKey(group.id, task.id, alarm.id),
        fireAt: pinAt + alarm.offsetMinutes * MINUTE_MS,
        blockStart,
        blockEnd,
      }
    }
  }
}

/**
 * Resolve every configured alarm against the group's current stack geometry.
 * Disabled and done blocks never produce alarms; empty blocks may.
 */
export function resolveBlockAlarms(
  group: Pick<BlockGroup, 'id' | 'tasks' | 'anchor'>,
  opts: ResolveBlockAlarmsOptions = {},
): ResolvedBlockAlarm[] {
  const includePast = opts.includePast ?? true
  if (!includePast && typeof opts.nowMs !== 'number') {
    throw new Error('nowMs is required when includePast is false')
  }
  const disabledKeys = new Set(opts.disabledAlarmKeys ?? [])
  const autoEndAt =
    typeof opts.autoEndAfterMs === 'number' && Number.isFinite(opts.autoEndAfterMs)
      ? executionAutoEndAt(group, opts.autoEndAfterMs)
      : null
  const alarms: ResolvedBlockAlarm[] = []

  for (const { task, alarm, key, fireAt, blockStart, blockEnd } of
    iterateAlarmInstants(group)) {
    if (!includePast && fireAt <= opts.nowMs!) continue
    const autoEndSuppressed = executionAutoEndSuppressesFireAt(fireAt, autoEndAt)
    if (autoEndSuppressed && opts.includeAutoEndSuppressed !== true) continue
    alarms.push({
      key,
      groupId: group.id,
      taskId: task.id,
      alarmId: alarm.id,
      pin: alarm.pin,
      offsetMinutes: alarm.offsetMinutes,
      fireAt,
      blockStart,
      blockEnd,
      taskTitle: task.title,
      empty: task.empty === true,
      ...(autoEndSuppressed
        ? { suppressedReason: 'after-auto-end' as const }
        : {}),
      ...(alarm.soundId ? { soundId: alarm.soundId } : {}),
      ...(alarm.name ? { name: alarm.name } : {}),
      effectiveSoundId: effectiveAlarmSoundId(
        alarm.soundId,
        opts.defaultSoundId,
      ),
      timingLabel: describeAlarm(alarm.pin, alarm.offsetMinutes),
      alertTitle: alarm.name || task.title.trim() || 'Block alarm',
      alertBody:
        alarm.name && task.title.trim()
          ? `${alertBody(alarm.pin, alarm.offsetMinutes)} — ${task.title}`
          : alertBody(alarm.pin, alarm.offsetMinutes),
    })
  }

  const sorted = alarms.sort(
    (a, b) => a.fireAt - b.fireAt || a.key.localeCompare(b.key),
  )
  // Simultaneous rules describe the same interruption, so arm only one.
  // Apply run-disabling to the canonical visible key after deduplication;
  // otherwise disabling that row could reveal a hidden duplicate alarm.
  return sorted
    .filter(
      (alarm, index) => index === 0 || alarm.fireAt !== sorted[index - 1]!.fireAt,
    )
    .filter((alarm) => !disabledKeys.has(alarm.key))
}

export type AlarmCollisionOther = {
  /** Title of the block the other rule sits on. */
  taskTitle: string
  /** The other rule sits on the block being edited. */
  sameTask: boolean
  /** Other rule's optional name; identifies it in copy when set. */
  name?: string
  /** Plan name when the other rule belongs to a different concurrent plan. */
  planName?: string
  /** True on the single other entry resolveBlockAlarms would arm. */
  fires: boolean
}

export type AlarmCollision = {
  /** resolveBlockAlarms would arm this rule for the shared instant. */
  fires: boolean
  /** Other rules sharing the instant, in deterministic key order. */
  others: AlarmCollisionOther[]
}

export type AlarmIssueKind = 'collision' | 'after-plan-end'

export type AlarmIssue =
  | { kind: 'collision'; collision: AlarmCollision }
  | { kind: 'after-plan-end' }

type AlarmDraft = { durationMinutes: number; alarms: BlockAlarm[] }

type AlarmFireBucketEntry = {
  key: string
  groupId: string
  planName?: string
  taskId: string
  taskTitle: string
  alarmId: string
  name?: string
}

type AlarmCollisionGroup = Pick<BlockGroup, 'id' | 'tasks' | 'anchor'> & {
  name?: string
}

/** Resolved fire instant → every enabled rule landing on it. */
function alarmFireBuckets(
  groups: readonly AlarmCollisionGroup[],
): Map<number, AlarmFireBucketEntry[]> {
  const byFireAt = new Map<number, AlarmFireBucketEntry[]>()
  for (const group of groups) {
    for (const { task, alarm, key, fireAt } of iterateAlarmInstants(group)) {
      const entry: AlarmFireBucketEntry = {
        key,
        groupId: group.id,
        ...(group.name?.trim() ? { planName: group.name.trim() } : {}),
        taskId: task.id,
        taskTitle: task.title,
        alarmId: alarm.id,
        ...(alarm.name?.trim() ? { name: alarm.name.trim() } : {}),
      }
      const bucket = byFireAt.get(fireAt)
      if (bucket) bucket.push(entry)
      else byFireAt.set(fireAt, [entry])
    }
  }
  return byFireAt
}

function collisionGroups(
  group: AlarmCollisionGroup,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): AlarmCollisionGroup[] {
  return [
    group,
    ...concurrentGroups.filter((candidate) => candidate.id !== group.id),
  ]
}


/**
 * Keys in `group` that lose a same-instant collision to another concurrently
 * running plan. Run-disabling is deliberately not considered: as within one
 * plan, disabling the canonical winner does not reveal a hidden duplicate.
 */
export function crossPlanSuppressedAlarmKeys(
  group: AlarmCollisionGroup,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Set<string> {
  const suppressed = new Set<string>()
  for (const entries of alarmFireBuckets(
    collisionGroups(group, concurrentGroups),
  ).values()) {
    if (entries.length < 2) continue
    const ranked = [...entries].sort((a, b) => a.key.localeCompare(b.key))
    for (const loser of ranked.slice(1)) {
      if (loser.groupId === group.id) suppressed.add(loser.key)
    }
  }
  return suppressed
}

/**
 * Ids of tasks with at least one alarm sharing its instant with another
 * alarm — used to flag colliding blocks in collapsed rows.
 */
export function collidingTaskIds(
  group: AlarmCollisionGroup,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Set<string> {
  const ids = new Set<string>()
  for (const entries of alarmFireBuckets(
    collisionGroups(group, concurrentGroups),
  ).values()) {
    if (entries.length < 2) continue
    for (const entry of entries) {
      if (entry.groupId === group.id) ids.add(entry.taskId)
    }
  }
  return ids
}

function substituteDraft(
  group: AlarmCollisionGroup,
  taskId: string,
  draft: AlarmDraft,
): AlarmCollisionGroup {
  return {
    ...group,
    tasks: group.tasks.map((task) =>
      task.id === taskId
        ? {
            ...task,
            durationMinutes: draft.durationMinutes,
            alarms: draft.alarms,
          }
        : task,
    ),
  }
}

function collisionMapForTask(
  group: AlarmCollisionGroup,
  taskId: string,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Map<string, AlarmCollision> {
  const collisions = new Map<string, AlarmCollision>()
  for (const entries of alarmFireBuckets(
    collisionGroups(group, concurrentGroups),
  ).values()) {
    if (entries.length < 2) continue
    // The smallest alarm key is armed, matching resolveBlockAlarms' dedup.
    const ranked = [...entries].sort((a, b) => a.key.localeCompare(b.key))
    for (const entry of ranked) {
      if (entry.taskId !== taskId) continue
      collisions.set(entry.alarmId, {
        fires: entry === ranked[0],
        others: ranked
          .filter((other) => other !== entry)
          .map((other) => ({
            taskTitle: other.taskTitle,
            sameTask: other.taskId === taskId && other.groupId === group.id,
            ...(other.groupId !== group.id
              ? { planName: other.planName ?? 'Unnamed plan' }
              : {}),
            ...(other.name ? { name: other.name } : {}),
            fires: other === ranked[0],
          })),
      })
    }
  }
  return collisions
}

/** End of the final block still participating in stack layout. */
function planEndMs(
  group: Pick<BlockGroup, 'id' | 'tasks' | 'anchor'>,
): number | null {
  let endMs: number | null = null
  for (const task of resolveStack(group.tasks, group.anchor)) {
    if (!isTaskDisabled(task)) endMs = task.end.getTime()
  }
  return endMs
}

/**
 * `taskId`'s alarms that resolve to the same instant as another alarm — on
 * this block or a sibling — so `resolveBlockAlarms` would not arm every one
 * of them. For each, reports whether it is the one that would fire and what
 * it shares the instant with. `draft` substitutes the editor's unsaved
 * duration and alarms for `taskId` before resolving, so the answer tracks
 * the form's current state rather than the stored task.
 */
export function collidingAlarms(
  group: AlarmCollisionGroup,
  taskId: string,
  draft: AlarmDraft,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Map<string, AlarmCollision> {
  return collisionMapForTask(
    substituteDraft(group, taskId, draft),
    taskId,
    concurrentGroups,
  )
}

/**
 * Every editing-time issue with `taskId`'s alarms. In addition to instant
 * collisions, an enabled rule is flagged when it fires after the end of the
 * final block participating in the draft stack. Both calculations use the
 * form's unsaved duration and alarm rules.
 */
export function alarmIssues(
  group: AlarmCollisionGroup,
  taskId: string,
  draft: AlarmDraft,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Map<string, AlarmIssue[]> {
  const draftGroup = substituteDraft(group, taskId, draft)
  const issues = new Map<string, AlarmIssue[]>()
  for (const [alarmId, collision] of collisionMapForTask(
    draftGroup,
    taskId,
    concurrentGroups,
  )) {
    issues.set(alarmId, [{ kind: 'collision', collision }])
  }

  const endMs = planEndMs(draftGroup)
  if (endMs == null) return issues
  for (const instant of iterateAlarmInstants(draftGroup)) {
    if (instant.task.id !== taskId || instant.fireAt <= endMs) continue
    const existing = issues.get(instant.alarm.id) ?? []
    existing.push({ kind: 'after-plan-end' })
    issues.set(instant.alarm.id, existing)
  }
  return issues
}

/**
 * Alarm issue kinds present on each task, used to flag collapsed rows.
 * Collision warnings mark both sides; plan-end warnings mark only the block
 * carrying the late rule.
 */
export function taskAlarmIssueKinds(
  group: AlarmCollisionGroup,
  concurrentGroups: readonly AlarmCollisionGroup[] = [],
): Map<string, AlarmIssueKind[]> {
  const issueKinds = new Map<string, AlarmIssueKind[]>()
  const add = (taskId: string, kind: AlarmIssueKind) => {
    const existing = issueKinds.get(taskId) ?? []
    if (!existing.includes(kind)) existing.push(kind)
    issueKinds.set(taskId, existing)
  }

  for (const entries of alarmFireBuckets(
    collisionGroups(group, concurrentGroups),
  ).values()) {
    if (entries.length < 2) continue
    // Cross-plan buckets contain tasks outside this group; only mark rows in
    // the plan being rendered. The other plan's panel performs the symmetric
    // filtering for its own rows.
    for (const entry of entries) {
      if (entry.groupId === group.id) add(entry.taskId, 'collision')
    }
  }

  const endMs = planEndMs(group)
  if (endMs != null) {
    for (const instant of iterateAlarmInstants(group)) {
      if (instant.fireAt > endMs) add(instant.task.id, 'after-plan-end')
    }
  }
  return issueKinds
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

/**
 * Warning line for a colliding alarm card: whether this rule rings, and
 * what shares its instant. A suppressed rule names only the winner; the
 * winning rule names everything it suppresses.
 */
export function describeAlarmCollision(collision: AlarmCollision): string {
  const describeOther = (other: AlarmCollisionOther): string => {
    if (other.sameTask) return 'another alarm on this block'
    const title = other.taskTitle.trim() || 'Untitled'
    const plan = other.planName ? ` in "${other.planName}"` : ''
    return other.name
      ? `the "${other.name}" alarm on "${title}"${plan}`
      : `an alarm on "${title}"${plan}`
  }
  if (collision.fires) {
    const verb = collision.others.length === 1 ? 'which is' : 'which are'
    return `This alarm is suppressing ${joinAnd(
      collision.others.map(describeOther),
    )}, ${verb} set for the same time.`
  }
  const winner =
    collision.others.find((other) => other.fires) ?? collision.others[0]!
  return `This alarm will NOT ring because ${describeOther(
    winner,
  )} is set for the same time`
}

export type ForegroundAlarmOccurrence = {
  alarm: Pick<
    ResolvedBlockAlarm,
    | 'key'
    | 'groupId'
    | 'fireAt'
    | 'taskTitle'
    | 'name'
    | 'alertTitle'
    | 'alertBody'
    | 'effectiveSoundId'
    | 'timingLabel'
  >
  occurrenceKey: string
  /** Immutable execution run when this occurrence came from the multi-run pool. */
  runId?: string
}

export function foregroundAlarmOccurrenceKey(
  alarm: Pick<ResolvedBlockAlarm, 'key' | 'fireAt'>,
): string {
  return `${alarm.key}:${alarm.fireAt}`
}

const alarmDayFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
})

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function localDayKey(date: Date): number {
  return (
    date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
  )
}

/** Alarm fire time for lists/previews — clock time, plus a date when not today. */
export function formatAlarmTime(fireAt: number, format?: ClockFormat): string {
  const date = new Date(fireAt)
  const time = formatClockTime(date, resolveClockFormat(format))
  if (sameLocalDay(date, new Date())) return time
  return `${alarmDayFormat.format(date)}, ${time}`
}

/**
 * Alarm fire times joined for one-line previews, collapsing shared days:
 * "9:00 PM; Dec 12, 10:00 AM, 10:10 AM" instead of repeating the date on
 * every entry. Times join with ", ", days with "; ", and today's group
 * carries no day label (matching formatAlarmTime). Callers pass sorted
 * instants. `format` follows the synced clock-format choice; `tight`
 * shrinks labels for cramped contexts like the block editor.
 */
export function formatAlarmTimeList(
  fireAts: readonly number[],
  format?: ClockFormat,
  options?: { tight?: boolean },
): string {
  const resolved = resolveClockFormat(format)
  const now = new Date()
  const groups: { dayKey: number; day: string; times: string[] }[] = []
  for (const fireAt of fireAts) {
    const date = new Date(fireAt)
    const dayKey = localDayKey(date)
    const last = groups[groups.length - 1]
    if (last && last.dayKey === dayKey) {
      last.times.push(formatClockTime(date, resolved, options))
      continue
    }
    groups.push({
      dayKey,
      day: sameLocalDay(date, now) ? '' : alarmDayFormat.format(date),
      times: [formatClockTime(date, resolved, options)],
    })
  }
  return groups
    .map((group) =>
      group.day
        ? `${group.day}, ${group.times.join(', ')}`
        : group.times.join(', '),
    )
    .join('; ')
}
