import { effectiveAlarmSoundId } from './alarmSounds'
import {
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
  type BlockAlarm,
  type BlockAlarmPin,
  type BlockGroup,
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
  const resolved = resolveStack(group.tasks, group.anchor)
  const alarms: ResolvedBlockAlarm[] = []

  for (const task of resolved) {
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
      const fireAt = pinAt + alarm.offsetMinutes * MINUTE_MS
      const key = alarmKey(group.id, task.id, alarm.id)
      if (!includePast && fireAt <= opts.nowMs!) continue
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

/**
 * Ids of `taskId`'s alarms that resolve to the same instant as another
 * alarm — on this block or a sibling — so `resolveBlockAlarms` would not
 * arm every one of them. `draft` substitutes the editor's unsaved duration
 * and alarms for `taskId` before resolving, so the answer tracks the form's
 * current state rather than the stored task.
 */
export function collidingAlarmIds(
  group: Pick<BlockGroup, 'id' | 'tasks' | 'anchor'>,
  taskId: string,
  draft: { durationMinutes: number; alarms: BlockAlarm[] },
): Set<string> {
  const tasks = group.tasks.map((task) =>
    task.id === taskId
      ? { ...task, durationMinutes: draft.durationMinutes, alarms: draft.alarms }
      : task,
  )
  const resolved = resolveStack(tasks, group.anchor)
  const byFireAt = new Map<number, { taskId: string; alarmId: string }[]>()
  for (const task of resolved) {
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
      const fireAt = pinAt + alarm.offsetMinutes * MINUTE_MS
      const bucket = byFireAt.get(fireAt)
      if (bucket) bucket.push({ taskId: task.id, alarmId: alarm.id })
      else byFireAt.set(fireAt, [{ taskId: task.id, alarmId: alarm.id }])
    }
  }
  const colliding = new Set<string>()
  for (const entries of byFireAt.values()) {
    if (entries.length < 2) continue
    for (const entry of entries) {
      if (entry.taskId === taskId) colliding.add(entry.alarmId)
    }
  }
  return colliding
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
}

export function foregroundAlarmOccurrenceKey(
  alarm: Pick<ResolvedBlockAlarm, 'key' | 'fireAt'>,
): string {
  return `${alarm.key}:${alarm.fireAt}`
}

/** Alarm fire time for lists/previews — clock time, plus a date when not today. */
export function formatAlarmTime(fireAt: number): string {
  const date = new Date(fireAt)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const time = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
  if (sameDay) return time
  const day = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(date)
  return `${day}, ${time}`
}
