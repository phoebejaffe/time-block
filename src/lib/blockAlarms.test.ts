import { describe, expect, it } from 'vitest'
import {
  alarmKey,
  describeAlarm,
  isAlarmPast,
  pastBlockAlarms,
  resolveBlockAlarms,
} from './blockAlarms'
import type { BlockGroup, Task } from './tasks'

const anchor = { kind: 'start' as const, at: '2026-07-18T09:00:00.000Z' }

function groupWithTasks(tasks: Task[]): Pick<BlockGroup, 'id' | 'tasks' | 'anchor'> {
  return { id: 'group-1', tasks, anchor }
}

describe('alarmKey and describeAlarm', () => {
  it('builds stable keys and natural timing labels', () => {
    expect(alarmKey('g', 't', 'a')).toBe('g:t:a')
    expect(describeAlarm('start', 0)).toBe('at start')
    expect(describeAlarm('middle', 0)).toBe('at the middle')
    expect(describeAlarm('end', 0)).toBe('at end')
    expect(describeAlarm('end', -5)).toBe('5 min before end')
    expect(describeAlarm('middle', 10)).toBe('10 min after the middle')
    expect(describeAlarm('start', -1)).toBe('1 min before start')
  })
})

describe('resolveBlockAlarms', () => {
  it('resolves start, exact midpoint, and end pins chronologically', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'Deep work',
        durationMinutes: 60,
        alarms: [
          { id: 'end-soon', pin: 'end', offsetMinutes: -5 },
          { id: 'at-start', pin: 'start', offsetMinutes: 0 },
          { id: 'after-middle', pin: 'middle', offsetMinutes: 10 },
        ],
      },
      {
        id: 'task-b',
        title: 'Odd length',
        durationMinutes: 15,
        alarms: [{ id: 'mid', pin: 'middle', offsetMinutes: 0 }],
      },
    ])

    const alarms = resolveBlockAlarms(group)
    expect(alarms.map((alarm) => alarm.alarmId)).toEqual([
      'at-start',
      'after-middle',
      'end-soon',
      'mid',
    ])
    expect(alarms.map((alarm) => new Date(alarm.fireAt).toISOString())).toEqual([
      '2026-07-18T09:00:00.000Z',
      '2026-07-18T09:40:00.000Z',
      '2026-07-18T09:55:00.000Z',
      '2026-07-18T10:07:30.000Z',
    ])
    expect(alarms[0]).toMatchObject({
      key: 'group-1:task-a:at-start',
      groupId: 'group-1',
      taskId: 'task-a',
      pin: 'start',
      offsetMinutes: 0,
      blockStart: Date.parse('2026-07-18T09:00:00.000Z'),
      blockEnd: Date.parse('2026-07-18T10:00:00.000Z'),
      taskTitle: 'Deep work',
      empty: false,
      timingLabel: 'at start',
      alertTitle: 'Deep work',
      alertBody: 'Starts now',
    })
  })

  it('sorts alarms by fire time rather than task or alarm order', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          { id: 'late', pin: 'end', offsetMinutes: 20 },
          { id: 'early', pin: 'start', offsetMinutes: -5 },
        ],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'middle', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    expect(
      resolveBlockAlarms(group).map((alarm) => alarm.alarmId),
    ).toEqual(['early', 'middle', 'late'])
  })

  it('deduplicates alarms whose resolved fire times are exactly simultaneous', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'start-plus-half', pin: 'start', offsetMinutes: 30 },
          { id: 'middle', pin: 'middle', offsetMinutes: 0 },
          { id: 'end-minus-half', pin: 'end', offsetMinutes: -30 },
        ],
      },
    ])
    const alarms = resolveBlockAlarms(group)
    expect(alarms).toHaveLength(1)
    expect(alarms[0]!.fireAt).toBe(Date.parse('2026-07-18T09:30:00.000Z'))
  })

  it('disabling the canonical simultaneous alarm suppresses the whole occurrence', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'start-plus-half', pin: 'start', offsetMinutes: 30 },
          { id: 'middle', pin: 'middle', offsetMinutes: 0 },
          { id: 'end-minus-half', pin: 'end', offsetMinutes: -30 },
        ],
      },
    ])
    const visible = resolveBlockAlarms(group)
    expect(visible).toHaveLength(1)
    expect(
      resolveBlockAlarms(group, {
        disabledAlarmKeys: [visible[0]!.key],
      }),
    ).toEqual([])
  })

  it('includes empty blocks but suppresses delay, disabled, and done blocks', () => {
    const group = groupWithTasks([
      {
        id: 'empty',
        title: 'Lunch',
        durationMinutes: 30,
        empty: true,
        alarms: [{ id: 'empty-alarm', pin: 'start', offsetMinutes: 0 }],
      },
      {
        id: 'delay',
        title: 'Delay',
        durationMinutes: 10,
        empty: true,
        delay: true,
        alarms: [{ id: 'delay-alarm', pin: 'start', offsetMinutes: 0 }],
      },
      {
        id: 'disabled',
        title: 'Disabled',
        durationMinutes: 10,
        disabled: true,
        alarms: [{ id: 'disabled-alarm', pin: 'start', offsetMinutes: 0 }],
      },
      {
        id: 'done',
        title: 'Done',
        durationMinutes: 10,
        done: true,
        alarms: [{ id: 'done-alarm', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    const alarms = resolveBlockAlarms(group)
    expect(alarms.map((alarm) => alarm.alarmId)).toEqual(['empty-alarm'])
    expect(alarms[0]!.empty).toBe(true)
  })

  it('suppresses individually disabled alarm rules while keeping siblings', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          { id: 'off', pin: 'start', offsetMinutes: 0, disabled: true },
          { id: 'on', pin: 'end', offsetMinutes: 0 },
        ],
      },
    ])
    expect(resolveBlockAlarms(group).map((alarm) => alarm.alarmId)).toEqual(['on'])
  })

  it('includes past alarms by default and filters them only when requested', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'past', pin: 'start', offsetMinutes: 0 },
          { id: 'at-now', pin: 'middle', offsetMinutes: 0 },
          { id: 'future', pin: 'end', offsetMinutes: 0 },
        ],
      },
    ])
    const nowMs = Date.parse('2026-07-18T09:30:00.000Z')
    expect(resolveBlockAlarms(group)).toHaveLength(3)
    expect(
      resolveBlockAlarms(group, { includePast: false, nowMs }).map(
        (alarm) => alarm.alarmId,
      ),
    ).toEqual(['future'])
    expect(() => resolveBlockAlarms(group, { includePast: false })).toThrow(
      'nowMs is required',
    )
  })

  it('suppresses run-disabled alarm keys from arrays or sets', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          { id: 'a1', pin: 'start', offsetMinutes: 0 },
          { id: 'a2', pin: 'end', offsetMinutes: 0 },
        ],
      },
    ])
    expect(
      resolveBlockAlarms(group, {
        disabledAlarmKeys: ['group-1:task-a:a1'],
      }).map((alarm) => alarm.alarmId),
    ).toEqual(['a2'])
    expect(
      resolveBlockAlarms(group, {
        disabledAlarmKeys: new Set(['group-1:task-a:a2']),
      }).map((alarm) => alarm.alarmId),
    ).toEqual(['a1'])
  })

  it('resolves effective sounds from overrides, defaults, and fallback', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          { id: 'override', pin: 'start', offsetMinutes: 0, soundId: 'glass' },
          { id: 'defaulted', pin: 'start', offsetMinutes: 1 },
          { id: 'unknown', pin: 'start', offsetMinutes: 2, soundId: 'future' },
        ],
      },
    ])
    const alarms = resolveBlockAlarms(group, { defaultSoundId: 'temple' })
    expect(alarms.map((alarm) => alarm.effectiveSoundId)).toEqual([
      'glass',
      'temple',
      'chime',
    ])
    expect(alarms[0]!.soundId).toBe('glass')
    expect(alarms[1]).not.toHaveProperty('soundId')
    expect(alarms[2]!.soundId).toBe('future')
  })

  it('uses concise alert copy and a fallback title for empty block titles', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: '  ',
        durationMinutes: 60,
        alarms: [
          { id: 'before-start', pin: 'start', offsetMinutes: -5 },
          { id: 'after-start', pin: 'start', offsetMinutes: 10 },
          { id: 'middle', pin: 'middle', offsetMinutes: 0 },
          { id: 'after-middle', pin: 'middle', offsetMinutes: 10 },
          { id: 'before-end', pin: 'end', offsetMinutes: -5 },
          { id: 'after-end', pin: 'end', offsetMinutes: 1 },
        ],
      },
    ])
    const alarms = resolveBlockAlarms(group)
    expect(alarms.every((alarm) => alarm.alertTitle === 'Block alarm')).toBe(true)
    const bodies = Object.fromEntries(
      alarms.map((alarm) => [alarm.alarmId, alarm.alertBody]),
    )
    expect(bodies).toEqual({
      'before-start': 'Starts in 5 minutes',
      'after-start': 'Started 10 minutes ago',
      middle: 'Middle now',
      'after-middle': 'Middle passed 10 minutes ago',
      'before-end': 'Ends in 5 minutes',
      'after-end': 'Ended 1 minute ago',
    })
  })

  it('works with end-anchored stacks', () => {
    const group = {
      id: 'group-1',
      anchor: { kind: 'end' as const, at: '2026-07-18T10:00:00.000Z' },
      tasks: [
        {
          id: 'task-a',
          title: 'A',
          durationMinutes: 60,
          alarms: [{ id: 'end', pin: 'end' as const, offsetMinutes: 0 }],
        },
      ],
    }
    const [alarm] = resolveBlockAlarms(group)
    expect(alarm!.blockStart).toBe(Date.parse('2026-07-18T09:00:00.000Z'))
    expect(alarm!.fireAt).toBe(Date.parse('2026-07-18T10:00:00.000Z'))
  })
})

describe('isAlarmPast', () => {
  it('treats an alarm firing exactly now as past for scheduling purposes', () => {
    expect(isAlarmPast({ fireAt: 99 }, 100)).toBe(true)
    expect(isAlarmPast({ fireAt: 100 }, 100)).toBe(true)
    expect(isAlarmPast({ fireAt: 101 }, 100)).toBe(false)
  })
})

describe('pastBlockAlarms', () => {
  it('returns only alarms whose fire time has already passed', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'at-start', pin: 'start', offsetMinutes: 0 },
          { id: 'at-end', pin: 'end', offsetMinutes: 0 },
        ],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'at-start', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    const past = pastBlockAlarms(group, Date.parse('2026-07-18T09:30:00.000Z'))
    expect(past.map((alarm) => `${alarm.taskId}:${alarm.alarmId}`)).toEqual([
      'task-a:at-start',
    ])
    expect(pastBlockAlarms(group, Date.parse('2026-07-18T08:00:00.000Z'))).toEqual(
      [],
    )
    // task-a's end and task-b's start resolve to the same instant and dedupe.
    expect(
      pastBlockAlarms(group, Date.parse('2026-07-18T12:00:00.000Z')),
    ).toHaveLength(2)
  })
})
