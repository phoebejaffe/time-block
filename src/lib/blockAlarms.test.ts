import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  alarmIssues,
  collidingAlarms,
  collidingTaskIds,
  describeAlarm,
  describeAlarmCollision,
  formatAlarmTimeList,
  resolveBlockAlarms,
  taskAlarmIssueKinds,
  type AlarmCollision,
  type AlarmCollisionOther,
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

  it('omits alarms strictly beyond the auto-end deadline but keeps boundary alarms', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'inside', pin: 'end', offsetMinutes: 30 },
          { id: 'boundary', pin: 'end', offsetMinutes: 60 },
          { id: 'beyond', pin: 'end', offsetMinutes: 61 },
        ],
      },
    ])

    const alarms = resolveBlockAlarms(group, {
      autoEndAfterMs: 60 * 60_000,
    })
    expect(alarms.map((alarm) => alarm.alarmId)).toEqual([
      'inside',
      'boundary',
    ])
    expect(alarms.every((alarm) => alarm.suppressedReason === undefined)).toBe(
      true,
    )
  })

  it('can expose post-deadline alarms as suppressed with a stable reason', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'inside', pin: 'end', offsetMinutes: 30 },
          { id: 'beyond', pin: 'end', offsetMinutes: 61 },
        ],
      },
    ])

    const alarms = resolveBlockAlarms(group, {
      autoEndAfterMs: 60 * 60_000,
      includeAutoEndSuppressed: true,
    })
    expect(alarms).toHaveLength(2)
    expect(alarms.find((alarm) => alarm.alarmId === 'inside')).not.toMatchObject({
      suppressedReason: 'after-auto-end',
    })
    expect(alarms.find((alarm) => alarm.alarmId === 'beyond')).toMatchObject({
      suppressedReason: 'after-auto-end',
      fireAt: Date.parse('2026-07-18T11:01:00.000Z'),
    })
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
          { id: 'override', pin: 'start', offsetMinutes: 0, soundId: 'chime' },
          { id: 'defaulted', pin: 'start', offsetMinutes: 1 },
          { id: 'unknown', pin: 'start', offsetMinutes: 2, soundId: 'future' },
        ],
      },
    ])
    const alarms = resolveBlockAlarms(group, { defaultSoundId: 'temple' })
    expect(alarms.map((alarm) => alarm.effectiveSoundId)).toEqual([
      'chime',
      'temple',
      'vibrate-only',
    ])
    expect(alarms[0]!.soundId).toBe('chime')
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

describe('alarmIssues', () => {
  it('flags draft alarms firing after the plan ends', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [],
      },
    ])
    const issues = alarmIssues(group, 'task-a', {
      durationMinutes: 30,
      alarms: [
        { id: 'at-end', pin: 'end', offsetMinutes: 0 },
        { id: 'after-plan', pin: 'end', offsetMinutes: 31 },
      ],
    })
    expect(issues.get('at-end')).toBeUndefined()
    expect(issues.get('after-plan')).toEqual([{ kind: 'after-plan-end' }])
  })

  it('uses the draft duration when finding the plan end', () => {
    const group = groupWithTasks([
      { id: 'task-a', title: 'A', durationMinutes: 30, alarms: [] },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    const issues = alarmIssues(group, 'task-a', {
      durationMinutes: 60,
      alarms: [{ id: 'after-end', pin: 'start', offsetMinutes: 65 }],
    })
    // The longer draft pushes the plan end from 10:00 to 10:30, so +65
    // minutes after task-a starts lands inside the plan rather than beyond it.
    expect(issues.size).toBe(0)
  })

  it('can report a collision and a plan-end warning on the same alarm', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'existing', pin: 'end', offsetMinutes: 31 }],
      },
    ])
    const issues = alarmIssues(group, 'task-a', {
      durationMinutes: 30,
      alarms: [
        { id: 'a-late', pin: 'end', offsetMinutes: 31 },
        { id: 'z-existing', pin: 'end', offsetMinutes: 31 },
      ],
    })
    expect(issues.get('a-late')?.map((issue) => issue.kind).sort()).toEqual([
      'after-plan-end',
      'collision',
    ])
    expect(issues.get('z-existing')?.map((issue) => issue.kind).sort()).toEqual([
      'after-plan-end',
      'collision',
    ])
  })

  it('ignores disabled rules and trailing disabled blocks do not extend the plan', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [],
      },
      {
        id: 'disabled-tail',
        title: 'Disabled',
        durationMinutes: 60,
        disabled: true,
        alarms: [],
      },
    ])
    const issues = alarmIssues(group, 'task-a', {
      durationMinutes: 30,
      alarms: [
        { id: 'off', pin: 'end', offsetMinutes: 10, disabled: true },
        { id: 'on', pin: 'end', offsetMinutes: 10 },
      ],
    })
    expect(issues.get('off')).toBeUndefined()
    expect(issues.get('on')).toEqual([{ kind: 'after-plan-end' }])
  })
})

describe('taskAlarmIssueKinds', () => {
  it('flags collision and after-plan-end issues separately by task', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [
          { id: 'b-start', pin: 'start', offsetMinutes: 0 },
          { id: 'b-late', pin: 'end', offsetMinutes: 1 },
        ],
      },
    ])
    expect(taskAlarmIssueKinds(group)).toEqual(
      new Map([
        ['task-a', ['collision']],
        ['task-b', expect.arrayContaining(['collision', 'after-plan-end'])],
      ]),
    )
  })

  it('does not flag alarms ending exactly with the plan', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'at-plan-end', pin: 'end', offsetMinutes: 0 }],
      },
    ])
    expect(taskAlarmIssueKinds(group).size).toBe(0)
  })
})

describe('collidingAlarms', () => {
  it('flags every draft alarm sharing an instant with a sibling on the same block', () => {
    const group = groupWithTasks([
      { id: 'task-a', title: 'A', durationMinutes: 60, alarms: [] },
    ])
    const collisions = collidingAlarms(group, 'task-a', {
      durationMinutes: 60,
      alarms: [
        { id: 'start-plus-half', pin: 'start', offsetMinutes: 30 },
        { id: 'middle', pin: 'middle', offsetMinutes: 0 },
        { id: 'solo', pin: 'end', offsetMinutes: 0 },
      ],
    })
    expect([...collisions.keys()].sort()).toEqual([
      'middle',
      'start-plus-half',
    ])
    // Smallest alarm key wins, matching resolveBlockAlarms' dedup.
    expect(collisions.get('middle')).toMatchObject({
      fires: true,
      others: [{ sameTask: true, fires: false }],
    })
    expect(collisions.get('start-plus-half')).toMatchObject({
      fires: false,
      others: [{ sameTask: true, fires: true }],
    })
  })

  it('reports which side fires when colliding with another block’s alarm', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
      },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    const collisions = collidingAlarms(group, 'task-b', {
      durationMinutes: 30,
      alarms: [{ id: 'b-start', pin: 'start', offsetMinutes: 0 }],
    })
    // 'group-1:task-a:a-end' sorts first, so the sibling's rule wins.
    expect(collisions.get('b-start')).toMatchObject({
      fires: false,
      others: [{ taskTitle: 'A', sameTask: false, fires: true }],
    })
  })

  it('marks the edited block’s alarm as the winner when its key sorts first', () => {
    const group = groupWithTasks([
      { id: 'task-a', title: 'A', durationMinutes: 30, alarms: [] },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'b-start', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    const collisions = collidingAlarms(group, 'task-a', {
      durationMinutes: 30,
      alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
    })
    expect(collisions.get('a-end')).toMatchObject({
      fires: true,
      others: [{ taskTitle: 'B', sameTask: false, fires: false }],
    })
  })

  it('carries the other rule’s name through to the collision info', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          {
            id: 'a-end',
            pin: 'end',
            offsetMinutes: 0,
            name: 'Wrap up',
          },
        ],
      },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    const collisions = collidingAlarms(group, 'task-b', {
      durationMinutes: 30,
      alarms: [{ id: 'b-start', pin: 'start', offsetMinutes: 0 }],
    })
    expect(collisions.get('b-start')!.others[0]).toMatchObject({
      name: 'Wrap up',
      taskTitle: 'A',
    })
  })

  it('lists every other rule when three alarms share an instant', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [{ id: 'a-mid', pin: 'middle', offsetMinutes: 0 }],
      },
      { id: 'task-b', title: 'B', durationMinutes: 30, alarms: [] },
    ])
    // a's midpoint and both of b's start−30 rules land at +30.
    const collisions = collidingAlarms(group, 'task-b', {
      durationMinutes: 30,
      alarms: [
        { id: 'b-one', pin: 'start', offsetMinutes: -30 },
        { id: 'b-two', pin: 'start', offsetMinutes: -30 },
      ],
    })
    expect(collisions.size).toBe(2)
    // 'group-1:task-a:a-mid' sorts first, so the sibling block's rule wins.
    expect(collisions.get('b-one')).toMatchObject({
      fires: false,
      others: [
        { taskTitle: 'A', sameTask: false, fires: true },
        { taskTitle: 'B', sameTask: true, fires: false },
      ],
    })
    expect(collisions.get('b-two')).toMatchObject({
      fires: false,
      others: [
        { taskTitle: 'A', sameTask: false, fires: true },
        { taskTitle: 'B', sameTask: true, fires: false },
      ],
    })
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
    const colliding = collidingAlarms(group, 'task-a', {
      durationMinutes: 30,
      alarms: [{ id: 'a-mid', pin: 'middle', offsetMinutes: 0 }],
    })
    expect([...colliding.keys()]).toEqual(['a-mid'])
    // 60-min draft: a's midpoint is +30 and B's start−15 moved to +45.
    const clear = collidingAlarms(group, 'task-a', {
      durationMinutes: 60,
      alarms: [{ id: 'a-mid', pin: 'middle', offsetMinutes: 0 }],
    })
    expect(clear.size).toBe(0)
  })



  it('names the other plan for a cross-plan concurrent-run collision', () => {
    const first = {
      ...groupWithTasks([
        {
          id: 'task-a',
          title: 'Write spec',
          durationMinutes: 30,
          alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
        },
      ]),
      name: 'Deep work',
    }
    const second = {
      ...groupWithTasks([
        {
          id: 'task-b',
          title: 'Pick up boxes',
          durationMinutes: 30,
          alarms: [],
        },
      ]),
      id: 'group-2',
      name: 'Moving errands',
    }
    const concurrent = [first, second]

    const collisions = collidingAlarms(
      second,
      'task-b',
      {
        durationMinutes: 30,
        alarms: [{ id: 'b-end', pin: 'end', offsetMinutes: 0 }],
      },
      concurrent,
    )

    expect(collisions.get('b-end')).toMatchObject({
      fires: false,
      others: [
        {
          taskTitle: 'Write spec',
          sameTask: false,
          planName: 'Deep work',
          fires: true,
        },
      ],
    })
    expect(describeAlarmCollision(collisions.get('b-end')!)).toBe(
      'This alarm will NOT ring because an alarm on "Write spec" in "Deep work" is set for the same time',
    )
  })

  it('flags cross-plan collisions only on tasks in the rendered plan', () => {
    const first = {
      ...groupWithTasks([
        {
          id: 'task-a',
          title: 'A',
          durationMinutes: 30,
          alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
        },
      ]),
      name: 'First plan',
    }
    const second = {
      ...groupWithTasks([
        {
          id: 'task-b',
          title: 'B',
          durationMinutes: 30,
          alarms: [{ id: 'b-end', pin: 'end', offsetMinutes: 0 }],
        },
      ]),
      id: 'group-2',
      name: 'Second plan',
    }
    const concurrent = [first, second]

    expect(taskAlarmIssueKinds(first, concurrent).get('task-a')).toEqual([
      'collision',
    ])
    expect(taskAlarmIssueKinds(first, concurrent).has('task-b')).toBe(false)
    expect(taskAlarmIssueKinds(second, concurrent).get('task-b')).toEqual([
      'collision',
    ])
    expect(taskAlarmIssueKinds(second, concurrent).has('task-a')).toBe(false)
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
      collidingAlarms(group, 'task-b', {
        durationMinutes: 30,
        alarms: [
          { id: 'b-off-time', pin: 'start', offsetMinutes: -10 },
          { id: 'b-delay-time', pin: 'start', offsetMinutes: -5 },
        ],
      }).size,
    ).toBe(0)
  })
})

describe('collidingTaskIds', () => {
  it('flags both sides of a cross-block collision', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-end', pin: 'end', offsetMinutes: 0 }],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'b-start', pin: 'start', offsetMinutes: 0 }],
      },
      {
        id: 'task-c',
        title: 'C',
        durationMinutes: 30,
        alarms: [{ id: 'c-start', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    expect([...collidingTaskIds(group)].sort()).toEqual(['task-a', 'task-b'])
  })

  it('flags same-block collisions and ignores inert rules', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 60,
        alarms: [
          { id: 'a-mid', pin: 'middle', offsetMinutes: 0 },
          { id: 'a-end-minus', pin: 'end', offsetMinutes: -30 },
          { id: 'a-off', pin: 'start', offsetMinutes: 0, disabled: true },
        ],
      },
      {
        id: 'task-b',
        title: 'B',
        durationMinutes: 30,
        alarms: [{ id: 'b-off', pin: 'end', offsetMinutes: 0, disabled: true }],
      },
      {
        id: 'task-delay',
        title: 'Delay',
        durationMinutes: 10,
        empty: true,
        delay: true,
        alarms: [{ id: 'd-start', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    // Only task-a's mid/end−30 pair shares an instant; b's disabled rule and
    // the delay spacer never collide.
    expect([...collidingTaskIds(group)]).toEqual(['task-a'])
  })

  it('is empty when nothing collides', () => {
    const group = groupWithTasks([
      {
        id: 'task-a',
        title: 'A',
        durationMinutes: 30,
        alarms: [{ id: 'a-start', pin: 'start', offsetMinutes: 0 }],
      },
    ])
    expect(collidingTaskIds(group).size).toBe(0)
  })
})

describe('describeAlarmCollision', () => {
  function collision(
    fires: boolean,
    others: Partial<AlarmCollisionOther>[],
  ): AlarmCollision {
    return {
      fires,
      others: others.map((other) => ({
        taskTitle: 'Deep work',
        sameTask: false,
        fires: false,
        ...other,
      })),
    }
  }

  it('tells the winning alarm which block it suppresses', () => {
    expect(describeAlarmCollision(collision(true, [{}]))).toBe(
      'This alarm is suppressing an alarm on "Deep work", which is set for the same time.',
    )
  })

  it('tells the suppressed alarm which block wins', () => {
    expect(describeAlarmCollision(collision(false, [{ fires: true }]))).toBe(
      'This alarm will NOT ring because an alarm on "Deep work" is set for the same time',
    )
  })

  it('uses a generic descriptor for same-block siblings', () => {
    expect(
      describeAlarmCollision(
        collision(true, [{ sameTask: true, taskTitle: 'A' }]),
      ),
    ).toBe(
      'This alarm is suppressing another alarm on this block, which is set for the same time.',
    )
    expect(
      describeAlarmCollision(
        collision(false, [{ sameTask: true, fires: true, taskTitle: 'A' }]),
      ),
    ).toBe(
      'This alarm will NOT ring because another alarm on this block is set for the same time',
    )
  })

  it('identifies a named alarm on another block', () => {
    expect(
      describeAlarmCollision(
        collision(false, [{ name: 'Wrap up', fires: true }]),
      ),
    ).toBe(
      'This alarm will NOT ring because the "Wrap up" alarm on "Deep work" is set for the same time',
    )
  })

  it('lists every suppressed alarm on the winning card', () => {
    expect(
      describeAlarmCollision(
        collision(true, [{ taskTitle: 'A' }, { taskTitle: 'B' }]),
      ),
    ).toBe(
      'This alarm is suppressing an alarm on "A" and an alarm on "B", which are set for the same time.',
    )
  })

  it('names only the winner when several alarms share the instant', () => {
    expect(
      describeAlarmCollision(
        collision(false, [
          { taskTitle: 'B', fires: false },
          { taskTitle: 'A', fires: true },
        ]),
      ),
    ).toBe(
      'This alarm will NOT ring because an alarm on "A" is set for the same time',
    )
  })



  it('names the plan for a collision outside the current plan', () => {
    expect(
      describeAlarmCollision(
        collision(false, [
          { taskTitle: 'Write spec', planName: 'Deep work', fires: true },
        ]),
      ),
    ).toBe(
      'This alarm will NOT ring because an alarm on "Write spec" in "Deep work" is set for the same time',
    )
    expect(
      describeAlarmCollision(
        collision(true, [
          { taskTitle: 'Write spec', planName: 'Deep work' },
        ]),
      ),
    ).toBe(
      'This alarm is suppressing an alarm on "Write spec" in "Deep work", which is set for the same time.',
    )
  })

  it('falls back to Untitled for blank block titles', () => {
    expect(
      describeAlarmCollision(collision(false, [{ taskTitle: '  ', fires: true }])),
    ).toBe(
      'This alarm will NOT ring because an alarm on "Untitled" is set for the same time',
    )
  })
})



describe('formatAlarmTimeList', () => {
  const timeFmt = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h12',
  })
  const dayFmt = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  })
  const t = (day: number, hour: number, minute = 0) =>
    new Date(2026, 11, day, hour, minute).getTime()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 10, 12, 0))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('joins same-day times without a day label', () => {
    expect(formatAlarmTimeList([t(10, 21), t(10, 21, 30)], '12h')).toBe(
      `${timeFmt.format(new Date(2026, 11, 10, 21))}, ${timeFmt.format(new Date(2026, 11, 10, 21, 30))}`,
    )
  })

  it('collapses each non-today day under one label', () => {
    expect(
      formatAlarmTimeList(
        [t(11, 21), t(12, 10), t(12, 10, 10), t(12, 10, 15)],
        '12h',
      ),
    ).toBe(
      `${dayFmt.format(new Date(2026, 11, 11))}, ${timeFmt.format(new Date(2026, 11, 11, 21))}; ` +
        `${dayFmt.format(new Date(2026, 11, 12))}, ${timeFmt.format(new Date(2026, 11, 12, 10))}, ` +
        `${timeFmt.format(new Date(2026, 11, 12, 10, 10))}, ${timeFmt.format(new Date(2026, 11, 12, 10, 15))}`,
    )
  })

  it('mixes an unlabelled today group with labelled days', () => {
    expect(formatAlarmTimeList([t(10, 23, 50), t(11, 0, 5)], '12h')).toBe(
      `${timeFmt.format(new Date(2026, 11, 10, 23, 50))}; ` +
        `${dayFmt.format(new Date(2026, 11, 11))}, ${timeFmt.format(new Date(2026, 11, 11, 0, 5))}`,
    )
  })

  it('renders 24-hour and compact styles', () => {
    expect(formatAlarmTimeList([t(11, 10), t(11, 10, 10)], '24h')).toBe(
      `${dayFmt.format(new Date(2026, 11, 11))}, 10:00, 10:10`,
    )
    expect(formatAlarmTimeList([t(11, 10), t(11, 10, 10)], 'compact')).toBe(
      `${dayFmt.format(new Date(2026, 11, 11))}, 10:00a, 10:10a`,
    )
  })
})
