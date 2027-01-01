import { describe, expect, it } from 'vitest'
import {
  completedNonOverlappingEndTargets,
  executionAutoEndDeadlineAt,
} from './executionAutoEndRules'
import type { ExecutionActiveRun } from './executionSync'
import type { BlockGroup, StackAnchor, Task } from './tasks'

function anchor(at: string): StackAnchor {
  return { kind: 'start', at, pinned: true }
}

function task(id: string, minutes: number): Task {
  return { id, title: id, durationMinutes: minutes }
}

function group(id: string, at: string, minutes = 30): BlockGroup {
  return {
    id,
    tasks: [task(`${id}-task`, minutes)],
    anchor: anchor(at),
  } as BlockGroup
}

function run(runId: string, groupId: string, startedAt: string): ExecutionActiveRun {
  return {
    runId,
    groupId,
    owner: {
      deviceId: 'device-1',
      platform: 'web',
      label: 'Browser',
      startedAt,
    },
  }
}

describe('completedNonOverlappingEndTargets', () => {
  const nowMs = Date.parse('2026-10-01T12:00:00.000Z')

  it('retires completed runs that do not overlap the starting occurrence', () => {
    const completed = group('g-complete', '2026-10-01T08:00:00.000Z')
    const starting = group('g-start', '2026-10-01T12:00:00.000Z')
    const targets = completedNonOverlappingEndTargets({
      activeRuns: [run('run-a', 'g-complete', '2026-10-01T08:00:00.000Z')],
      groups: [completed, starting],
      startingGroup: starting,
      nowMs,
    })
    expect(targets).toEqual([
      {
        runId: 'run-a',
        groupId: 'g-complete',
        ownerDeviceId: 'device-1',
        startedAt: '2026-10-01T08:00:00.000Z',
      },
    ])
  })

  it('keeps overlapping and not-yet-complete runs alive at the start', () => {
    const overlapping = group('g-overlap', '2026-10-01T11:45:00.000Z')
    const incomplete = group('g-incomplete', '2026-10-01T11:50:00.000Z', 30)
    const starting = group('g-start', '2026-10-01T11:50:00.000Z', 30)
    const targets = completedNonOverlappingEndTargets({
      activeRuns: [
        run('run-overlap', 'g-overlap', '2026-10-01T11:45:00.000Z'),
        run('run-incomplete', 'g-incomplete', '2026-10-01T11:50:00.000Z'),
      ],
      groups: [overlapping, incomplete, starting],
      startingGroup: starting,
      nowMs: Date.parse('2026-10-01T11:55:00.000Z'),
    })
    // The first is not complete yet at 11:55 either; use a completed overlap
    // case below. This assertion pins that incomplete runs never end on start.
    expect(targets).toEqual([])
  })

  it('keeps a completed run alive at start when its blocks overlap the new run', () => {
    const overlapping = group('g-overlap', '2026-10-01T11:00:00.000Z')
    const starting = group('g-start', '2026-10-01T11:15:00.000Z')
    const targets = completedNonOverlappingEndTargets({
      activeRuns: [run('run-overlap', 'g-overlap', '2026-10-01T11:00:00.000Z')],
      groups: [overlapping, starting],
      startingGroup: starting,
      nowMs: Date.parse('2026-10-01T11:35:00.000Z'),
    })
    expect(targets).toEqual([])
  })
})

describe('executionAutoEndDeadlineAt', () => {
  it('uses the earliest of the lazy horizon and the fifteen-minute overlap deadline', () => {
    const overlapping = group('g-overlap', '2026-10-01T10:15:00.000Z')
    const target = group('g-target', '2026-10-01T10:00:00.000Z')
    expect(
      executionAutoEndDeadlineAt({
        group: target,
        otherGroups: [overlapping],
        autoEndAfterMs: 2 * 60 * 60 * 1000,
      }),
    ).toBe(Date.parse('2026-10-01T10:45:00.000Z'))
  })

  it('falls back to the lazy horizon when no active run overlaps', () => {
    const adjacent = group('g-adjacent', '2026-10-01T10:30:00.000Z')
    const target = group('g-target', '2026-10-01T10:00:00.000Z')
    expect(
      executionAutoEndDeadlineAt({
        group: target,
        otherGroups: [adjacent],
        autoEndAfterMs: 2 * 60 * 60 * 1000,
      }),
    ).toBe(Date.parse('2026-10-01T12:30:00.000Z'))
  })
})
