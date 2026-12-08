import { describe, expect, it } from 'vitest'
import {
  collidingAlarmIds,
  describeAlarm,
  resolveBlockAlarms,
} from './blockAlarms'
import type { BlockGroup, Task } from './tasks'

const anchor = { kind: 'start' as const, at: '2026-07-18T09:00:00.000Z' }

function groupWithTasks(tasks: Task[]): Pick<BlockGroup, 'id' | 'tasks' | 'anchor'> {
  return { id: 'group-1', tasks, anchor }
}

describe('describeAlarm', () => {
  it('builds natural timing labels', () => {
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
      'before-start': 'Starts in 5 mins',
      'after-start': 'Started 10 mins ago',
      middle: 'Middle now',
      'after-middle': 'Middle passed 10 mins ago',
      'before-end': 'Ends in 5 mins',
      'after-end': 'Ended 1 min ago',
    })
  })

  it('promotes an alarm name to the alert title and keeps the block title in the body', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'Deep work',
        durationMinutes: 60,
        alarms: [
          {
            id: 'named',
            pin: 'end',
            offsetMinutes: -5,
            name: 'Time to wrap up',
          },
          { id: 'unnamed', pin: 'start', offsetMinutes: 0 },
        ],
      },
    ])
    const alarms = resolveBlockAlarms(group)
    const named = alarms.find((alarm) => alarm.alarmId === 'named')!
    const unnamed = alarms.find((alarm) => alarm.alarmId === 'unnamed')!
    expect(named.name).toBe('Time to wrap up')
    expect(named.alertTitle).toBe('Time to wrap up')
    expect(named.alertBody).toBe('Ends in 5 mins — Deep work')
    expect(unnamed.alertTitle).toBe('Deep work')
    expect(unnamed.alertBody).toBe('Starts now')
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

describe('collidingAlarmIds', () => {
  it('flags every draft alarm sharing an instant with a sibling on the same block', () => {
    const group = groupWithTasks([
      { id: 'task-a', title: 'A', durationMinutes: 60, alarms: [] },
    ])
    const ids = collidingAlarmIds(group, 'task-a', {
      durationMinutes: 60,
      alarms: [
        { id: 'start-plus-half', pin: 'start', offsetMinutes: 30 },
        { id: 'middle', pin: 'middle', offsetMinutes: 0 },
        { id: 'solo', pin: 'end', offsetMinutes: 0 },
      ],
    })
    expect([...ids].sort()).toEqual(['middle', 'start-plus-half'])
  })

  it('flags a draft alarm colliding with another block’s alarm', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
      },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    const ids = collidingAlarmIds(group, 'task-b', {
      durationMinutes: 30,
      alarms: [{ id: 'b-start', pin: 'start', offsetMinutes: 0 }],
    })
    expect([...ids]).toEqual(['b-start'])
  })

  it('resolves sibling alarms against the draft duration', () => {
    const group = groupWithTasks([
      { id: 'task-a', title: 'A', durationMinutes: 30, alarms: [] },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'b-soon', pin: 'start', offsetMinutes: -15 }],
      },
    ])
    // 30-min draft: a's midpoint (+15) equals B's start−15 (+15).
    const colliding = collidingAlarmIds(group, 'task-a', {
      durationMinutes: 30,
      alarms: [{ id: 'a-mid', pin: 'middle', offsetMinutes: 0 }],
    })
    expect([...colliding]).toEqual(['a-mid'])
    // 60-min draft: a's midpoint is +30 and B's start−15 moved to +45.
    const clear = collidingAlarmIds(group, 'task-a', {
      durationMinutes: 60,
      alarms: [{ id: 'a-mid', pin: 'middle', offsetMinutes: 0 }],
    })
    expect(clear.size).toBe(0)
  })

  it('ignores disabled rules and inert blocks', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-off', pin: 'end', offsetMinutes: 0, disabled: true }],
      },
      {
        id: 'task-delay',
        title: 'Delay',
        durationMinutes: 10,
        empty: true,
        delay: true,
        alarms: [{ id: 'd-mid', pin: 'middle', offsetMinutes: 0 }],
      },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    // +30 matches a-off's instant (disabled rule); +35 matches the delay
    // block's midpoint (inert). Neither counts as a collision.
    expect(
      collidingAlarmIds(group, 'task-b', {
        durationMinutes: 30,
        alarms: [
          { id: 'b-off-time', pin: 'start', offsetMinutes: -10 },
          { id: 'b-delay-time', pin: 'start', offsetMinutes: -5 },
        ],
      }).size,
    ).toBe(0)
  })
})


