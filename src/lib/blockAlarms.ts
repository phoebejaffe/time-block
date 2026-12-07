import { effectiveAlarmSoundId } from './alarmSounds'
import {
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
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
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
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

export function isAlarmPast(
  alarm: Pick<ResolvedBlockAlarm, 'fireAt'>,
  nowMs: number,
): boolean {
  return alarm.fireAt <= nowMs
}

/**
 * Alarms already in the past for the group's resolved stack — the set a
 * fresh run cannot fire. Resolve on the *prepared* group when checking a
 * run start so the geometry matches what actually begins.
 */
export function pastBlockAlarms(
  group: Pick<BlockGroup, 'id' | 'tasks' | 'anchor'>,
  nowMs: number,
): ResolvedBlockAlarm[] {
  return resolveBlockAlarms(group).filter((alarm) =>
    isAlarmPast(alarm, nowMs),
  )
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
      if (!alarm.id || !Number.isFinite(alarm.offsetMinutes)) continue
      if (
        alarm.pin !== 'start' &&
        alarm.pin !== 'middle' &&
        alarm.pin !== 'end'
      ) {
        continue
      }
      const pinAt =
        alarm.pin === 'start'
          ? blockStart
          : alarm.pin === 'end'
            ? blockEnd
            : blockStart + (blockEnd - blockStart) / 2
      const fireAt = pinAt + alarm.offsetMinutes * MINUTE_MS
      const key = alarmKey(group.id, task.id, alarm.id)
      if (!includePast && isAlarmPast({ fireAt }, opts.nowMs!)) continue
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
        effectiveSoundId: effectiveAlarmSoundId(
          alarm.soundId,
          opts.defaultSoundId,
        ),
        timingLabel: describeAlarm(alarm.pin, alarm.offsetMinutes),
        alertTitle: task.title.trim() || 'Block alarm',
        alertBody: alertBody(alarm.pin, alarm.offsetMinutes),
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
