import { describe, expect, it } from 'vitest'
import { buildWidgetSnapshot } from './widgetSnapshot'
import {
  computeBlockNotifications,
  notificationId,
  reconcileBlockNotifications,
} from './blockNotifications'
import { createBlockGroup, type StackAnchor, type Task } from './tasks'

const NOW = new Date(2026, 6, 20, 9, 15, 0)
const TODAY_9AM = startOfDayAt(9)

function startOfDayAt(hours: number): Date {
  const d = new Date(NOW)
  d.setHours(hours, 0, 0, 0)
  return d
}

function anchorAt(d: Date, kind: StackAnchor['kind'] = 'start'): StackAnchor {
  return { kind, at: d.toISOString() }
}

const baseTasks: Task[] = [
  { id: 'a', title: 'Email', durationMinutes: 30 },
  { id: 'b', title: 'Deep work', durationMinutes: 60 },
]

describe('buildWidgetSnapshot', () => {
  it('resolves enabled groups onto the inferred occurrence with absolute times', () => {
    // Anchor is stored on some other day — the snapshot shows the inferred occurrence.
    const otherDay = new Date(TODAY_9AM)
    otherDay.setDate(otherDay.getDate() - 3)
    const group = createBlockGroup({ tasks: baseTasks, anchor: anchorAt(otherDay) })
    const snapshot = buildWidgetSnapshot([group], null, NOW)
    expect(snapshot.version).toBe(1)
    expect(snapshot.groups).toHaveLength(1)
    const g = snapshot.groups[0]!
    expect(g.executing).toBe(false)
    expect(g.blocks.map((b) => b.id)).toEqual(['a', 'b'])
    expect(new Date(g.blocks[0]!.startAt)).toEqual(TODAY_9AM)
    expect(new Date(g.blocks[1]!.startAt).getTime()).toBe(
      TODAY_9AM.getTime() + 30 * 60_000,
    )
    expect(new Date(g.blocks[1]!.endAt).getTime()).toBe(
      TODAY_9AM.getTime() + 90 * 60_000,
    )
    expect(g.blocks.every((b) => b.kind === 'normal' && !b.done)).toBe(true)
    const series = snapshot.occurrences![group.id]!
    expect(series.currentExpiresAt).toBe(
      new Date(2026, 6, 20, 11, 30, 0, 1).toISOString(),
    )
    expect(series.futureOccurrences).toHaveLength(7)
    expect(new Date(series.futureOccurrences[0]!.blocks[0]!.startAt)).toEqual(
      new Date(2026, 6, 21, 9, 0, 0),
    )
  })

  it('omits disabled groups, disabled tasks, and empty groups', () => {
    const off = createBlockGroup({ tasks: baseTasks, anchor: anchorAt(TODAY_9AM) })
    const withDisabled = createBlockGroup({
      tasks: [...baseTasks, { id: 'd', title: 'Skip me', durationMinutes: 10, disabled: true }],
      anchor: anchorAt(TODAY_9AM),
    })
    const empty = createBlockGroup({ tasks: [], anchor: anchorAt(TODAY_9AM) })
    const snapshot = buildWidgetSnapshot(
      [{ ...off, enabled: false }, withDisabled, empty],
      null,
      NOW,
    )
    expect(snapshot.groups).toHaveLength(1)
    expect(snapshot.groups[0]!.blocks.map((b) => b.id)).toEqual(['a', 'b'])
  })

  it('carries per-block colors, omitting them when unset', () => {
    const group = createBlockGroup({
      tasks: [
        { id: 'a', title: 'A', durationMinutes: 10, color: '#c23d3d' },
        { id: 'b', title: 'B', durationMinutes: 10 },
      ],
      anchor: anchorAt(TODAY_9AM),
    })
    const blocks = buildWidgetSnapshot([group], null, NOW).groups[0]!.blocks
    expect(blocks[0]!.color).toBe('#c23d3d')
    expect(blocks[1]).not.toHaveProperty('color')
  })

  it('marks empty and delay blocks by kind', () => {
    const group = createBlockGroup({
      tasks: [
        { id: 'a', title: 'A', durationMinutes: 10 },
        { id: 's', title: 'Lunch', durationMinutes: 30, empty: true },
        { id: 'd', title: 'Running late', durationMinutes: 10, delay: true },
      ],
      anchor: anchorAt(TODAY_9AM),
    })
    const kinds = buildWidgetSnapshot([group], null, NOW).groups[0]!.blocks.map(
      (b) => b.kind,
    )
    expect(kinds).toEqual(['normal', 'empty', 'delay'])
  })

  it('keeps a current pin on its pinned day before resuming the floating template', () => {
    const tomorrow = new Date(TODAY_9AM)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const group = createBlockGroup({
      tasks: baseTasks,
      anchor: { ...anchorAt(tomorrow), pinned: true },
    })
    const snapshot = buildWidgetSnapshot([group], null, NOW)
    const g = snapshot.groups[0]!
    expect(new Date(g.blocks[0]!.startAt)).toEqual(tomorrow)
    const dayAfter = new Date(tomorrow)
    dayAfter.setDate(dayAfter.getDate() + 1)
    expect(
      new Date(
        snapshot.occurrences![group.id]!.futureOccurrences[0]!.blocks[0]!
          .startAt,
      ),
    ).toEqual(dayAfter)
    expect(snapshot.occurrences![group.id]!.currentExpiresAt).toBe(
      new Date(tomorrow.getTime() + 150 * 60_000 + 1).toISOString(),
    )
  })

  it('keeps the stored anchor for the executing group', () => {
    // A run pinned to yesterday that spans midnight must not re-anchor.
    const yesterday = new Date(TODAY_9AM)
    yesterday.setDate(yesterday.getDate() - 1)
    const group = createBlockGroup({ tasks: baseTasks, anchor: anchorAt(yesterday) })
    const snapshot = buildWidgetSnapshot([group], group.id, NOW)
    const g = snapshot.groups[0]!
    expect(g.executing).toBe(true)
    expect(new Date(g.blocks[0]!.startAt)).toEqual(yesterday)
    expect(snapshot).not.toHaveProperty('occurrences')
  })

  it('keeps rollover data off the executing group in mixed snapshots', () => {
    const executing = createBlockGroup({
      tasks: baseTasks,
      anchor: anchorAt(TODAY_9AM),
    })
    const floating = createBlockGroup({
      tasks: baseTasks,
      anchor: anchorAt(TODAY_9AM),
    })
    const snapshot = buildWidgetSnapshot(
      [executing, floating],
      executing.id,
      NOW,
    )
    expect(snapshot.occurrences).not.toHaveProperty(executing.id)
    expect(snapshot.occurrences).toHaveProperty(floating.id)
    expect(Object.keys(snapshot.groups[0]!).sort()).toEqual([
      'blocks',
      'color',
      'executing',
      'id',
      'name',
    ])
  })

  it('attaches run alarms at the root when a group is executing', () => {
    const group = createBlockGroup({ tasks: baseTasks, anchor: anchorAt(TODAY_9AM) })
    const alarms = [
      {
        key: 'a:0',
        taskId: 'a',
        fireAt: new Date(TODAY_9AM.getTime() + 10 * 60_000).toISOString(),
        blockTitle: 'Email',
      },
    ]
    const snapshot = buildWidgetSnapshot([group], group.id, NOW, alarms)
    expect(snapshot.upcomingAlarms).toEqual([
      { fireAt: alarms[0]!.fireAt },
    ])
    expect(snapshot.groups[0]).not.toHaveProperty('upcomingAlarms')
    // No executing group or no alarms → the optional field stays absent.
    expect(
      buildWidgetSnapshot([group], null, NOW, alarms),
    ).not.toHaveProperty('upcomingAlarms')
    expect(
      buildWidgetSnapshot([group], group.id, NOW),
    ).not.toHaveProperty('upcomingAlarms')
  })

  it('rolls floating groups into the next inferred occurrence', () => {
    const now = new Date(2026, 6, 20, 23, 0, 0)
    const endToday = new Date(2026, 6, 20, 8, 0, 0)
    const group = createBlockGroup({
      tasks: [{ id: 'a', title: 'A', durationMinutes: 150 }],
      anchor: anchorAt(endToday, 'end'),
    })
    const snapshot = buildWidgetSnapshot([group], null, now)
    const g = snapshot.groups[0]!
    expect(new Date(g.blocks[0]!.endAt).getDate()).toBe(21)
    expect(new Date(g.blocks[0]!.endAt).getHours()).toBe(8)
    expect(
      new Date(
        snapshot.occurrences![group.id]!.futureOccurrences[0]!.blocks[0]!
          .endAt,
      ).getDate(),
    ).toBe(22)
  })

  it('rolls long stacks over midway through a short overnight gap', () => {
    const start = new Date(2026, 6, 20, 8, 0, 0)
    const group = createBlockGroup({
      tasks: [{ id: 'a', title: 'A', durationMinutes: 23 * 60 }],
      anchor: anchorAt(start),
    })
    const snapshot = buildWidgetSnapshot([group], null, NOW)
    expect(snapshot.occurrences![group.id]!.currentExpiresAt).toBe(
      new Date(2026, 6, 21, 7, 30, 0).toISOString(),
    )
  })

  it('rolls overlapping long stacks over when inference changes', () => {
    const start = new Date(2026, 6, 20, 8, 0, 0)
    const group = createBlockGroup({
      tasks: [{ id: 'a', title: 'A', durationMinutes: 25 * 60 }],
      anchor: anchorAt(start),
    })
    const snapshot = buildWidgetSnapshot([group], null, NOW)
    expect(snapshot.occurrences![group.id]!.currentExpiresAt).toBe(
      new Date(2026, 6, 21, 8, 0, 0).toISOString(),
    )
  })

  it('resolves Ends anchors backward', () => {
    const fivePm = startOfDayAt(17)
    const group = createBlockGroup({
      tasks: baseTasks,
      anchor: anchorAt(fivePm, 'end'),
    })
    const blocks = buildWidgetSnapshot([group], null, NOW).groups[0]!.blocks
    expect(new Date(blocks.at(-1)!.endAt)).toEqual(fivePm)
    expect(new Date(blocks[0]!.startAt).getTime()).toBe(
      fivePm.getTime() - 90 * 60_000,
    )
  })

  it('carries executionRunId at the root only while a run is active', () => {
    // The native zombie reaper needs the current run id to tell a live
    // lineage's activities apart from leftovers of dead ones.
    const group = createBlockGroup({ tasks: baseTasks, anchor: anchorAt(TODAY_9AM) })
    const running = buildWidgetSnapshot([group], group.id, NOW, [], 'run-123')
    expect(running.executionRunId).toBe('run-123')
    const idle = buildWidgetSnapshot([group], null, NOW, [], null)
    expect(idle.executionRunId).toBeUndefined()
    // A run id without an executing group is contradictory — never written.
    const contradictory = buildWidgetSnapshot([group], null, NOW, [], 'run-123')
    expect(contradictory.executionRunId).toBeUndefined()
  })
})

describe('computeBlockNotifications', () => {
  const anchor = anchorAt(new Date(NOW.getTime() + 60 * 60_000))
  const group = createBlockGroup({ tasks: baseTasks, anchor })
  // Executing groups keep absolute stored times; non-executing ones use
  // occurrence inference.
  const snapshot = buildWidgetSnapshot([group], group.id, NOW)

  it('schedules a start alert per block plus a finish alert per group', () => {
    const notices = computeBlockNotifications(snapshot, NOW.getTime())
    expect(notices.map((n) => n.kind)).toEqual(['start', 'start', 'finish'])
    expect(notices[0]!.at).toBe(+new Date(snapshot.groups[0]!.blocks[0]!.startAt))
    expect(notices[2]!.at).toBe(+new Date(snapshot.groups[0]!.blocks.at(-1)!.endAt))
  })

  it('skips delay and done blocks, and past starts', () => {
    const tasks: Task[] = [
      { id: 'past', title: 'Past', durationMinutes: 10 },
      { id: 'd', title: 'Late', durationMinutes: 10, delay: true },
      { id: 'done', title: 'Done', durationMinutes: 10, done: true },
      { id: 'up', title: 'Upcoming', durationMinutes: 10 },
    ]
    // first block started 25 min ago so earlier starts are in the past but
    // the 'up' block still starts in the future
    const pastAnchor = anchorAt(new Date(NOW.getTime() - 25 * 60_000))
    const g = createBlockGroup({ tasks, anchor: pastAnchor })
    const notices = computeBlockNotifications(
      buildWidgetSnapshot([g], g.id, NOW),
      NOW.getTime(),
    )
    expect(notices.filter((n) => n.kind === 'start').map((n) => n.taskId)).toEqual([
      'up',
    ])
  })

  it('produces stable notification ids', () => {
    expect(notificationId('g:t:start')).toBe(notificationId('g:t:start'))
    expect(notificationId('g:t:start')).not.toBe(notificationId('g:t2:start'))
  })
})

describe('reconcileBlockNotifications', () => {
  const desiredGroup = createBlockGroup({
    tasks: baseTasks,
    anchor: anchorAt(new Date(NOW.getTime() + 60 * 60_000)),
  })
  const desired = computeBlockNotifications(
    buildWidgetSnapshot([desiredGroup], desiredGroup.id, NOW),
    NOW.getTime(),
  )

  it('schedules everything when nothing is pending', () => {
    const { cancel, schedule } = reconcileBlockNotifications([], desired)
    expect(cancel).toEqual([])
    expect(schedule).toEqual(desired)
  })

  it('cancels stale entries, reschedules new only', () => {
    const pending = [
      { id: desired[0]!.id, extra: { key: desired[0]!.key } },
      { id: 999, extra: { key: 'stale:key' } },
      { id: 555 }, // not ours — no key
    ]
    const { cancel, schedule } = reconcileBlockNotifications(pending, desired)
    expect(cancel).toEqual([999, 555])
    expect(schedule.map((n) => n.id)).toEqual(desired.slice(1).map((n) => n.id))
  })

  it('marks multiple executing groups and exposes every run lineage', () => {
    const first = createBlockGroup({
      id: 'group-first',
      tasks: [{ id: 'task-first', title: 'First', durationMinutes: 30 }],
    })
    const second = createBlockGroup({
      id: 'group-second',
      tasks: [{ id: 'task-second', title: 'Second', durationMinutes: 30 }],
    })
    const snapshot = buildWidgetSnapshot(
      [first, second],
      [first.id, second.id],
      NOW,
      [],
      null,
      [
        { runId: 'run-first', groupId: first.id },
        { runId: 'run-second', groupId: second.id },
      ],
    )

    expect(snapshot.groups.map((group) => [group.id, group.executing])).toEqual([
      [first.id, true],
      [second.id, true],
    ])
    expect(snapshot.executionRuns).toEqual([
      { runId: 'run-first', groupId: first.id },
      { runId: 'run-second', groupId: second.id },
    ])
    expect(snapshot.executionRunId).toBe('run-first')
    expect(snapshot.occurrences?.[first.id]).toBeUndefined()
    expect(snapshot.occurrences?.[second.id]).toBeUndefined()
  })
})
