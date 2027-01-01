import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  anchorOnDay,
  applyTaskEditPreview,
  blockLibraryKey,
  fromLocalInputValue,
  fromLocalTimeValue,
  cloneBlockAlarms,
  createCheckpoint,
  createBlockGroup,
  createSavedBlock,
  createTask,
  defaultBlockLibrary,
  formatCalendarDay,
  formatCalendarRange,
  combineDurationMinutes,
  formatCompactOccurrenceDayLabel,
  formatDurationMinutes,
  splitDurationMinutes,
  stepDurationMinutes,
  stepLocalTime,
  groupEventColors,
  groupMatchesCheckpoint,
  groupSidebarAccentColor,
  hasCommittedOnDay,
  insertTasksAt,
  loadCommittedDays,
  localDayOffset,
  localDateKey,
  markCommittedDay,
  migratePlan,
  moveGroupInList,
  insertSavedBlock,
  moveSavedBlock,
  normalizeBlockAlarms,
  normalizeBlockLibrary,
  pickViewDate,
  resolveSavedBlocksFromKeys,
  resolveStack,
  shortWeekday,
  startOfLocalDay,
  tasksFromCheckpoint,
  tasksFromSavedBlocks,
  tasksMatchCheckpoint,
  isTaskInBlockLibrary,
  applyGotDelayed,
  endRunAlarmNotice,
  planGotDelayed,
  toggleAnchorPreservingStack,
  isAnchorPinCurrent,
  isBackDatedPinDay,
  isGroupExecutableNow,
  isGroupStartableInFuture,
  occurrenceAnchorForNow,
  pinAnchorOnDay,
  unpinAnchor,
  executionAutoEndSuppressesFireAt,
  executionActiveSpan,
  executionGroupsOverlap,
  executionSpansOverlap,
  shouldAutoEndExecution,
  getStackDelayOverrun,
  getStackEndStatus,
  prepareGroupForExecution,
  projectGroupsForCurrentOccurrence,
  resolveCalendarActionTarget,
  stackBoundaryDayOffsets,
  stackDayKey,
  stackOccupiedLocalDays,
  toLocalInputValue,
  toLocalTimeValue,
  type BlockGroup,
  type BlockLibrary,
  type StackAnchor,
  type Task,
} from './tasks'

const tasks: Task[] = [
  { id: 'a', title: 'A', durationMinutes: 30 },
  { id: 'b', title: 'B', durationMinutes: 15 },
  { id: 'c', title: 'C', durationMinutes: 45 },
]

describe('insertTasksAt', () => {
  it('inserts multiple fresh tasks at a clamped boundary', () => {
    const inserted = insertTasksAt(tasks, [
      { title: 'X', durationMinutes: 20 },
      { title: 'Y', durationMinutes: 10 },
    ], 1)
    expect(inserted.map((task) => task.title)).toEqual(['A', 'X', 'Y', 'B', 'C'])
    expect(inserted[1]!.id).not.toBe('x')
  })

  it('clamps insertion before and after the list', () => {
    expect(insertTasksAt(tasks, [{ title: 'X', durationMinutes: 1 }], -1).map((t) => t.title)).toEqual(['X', 'A', 'B', 'C'])
    expect(insertTasksAt(tasks, [{ title: 'X', durationMinutes: 1 }], 99).map((t) => t.title)).toEqual(['A', 'B', 'C', 'X'])
  })
})

describe('resolveStack', () => {
  it('stacks forward from a start anchor', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    const resolved = resolveStack(tasks, anchor)
    expect(resolved).toHaveLength(3)
    expect(resolved[0]!.start.toISOString()).toBe('2026-07-18T09:00:00.000Z')
    expect(resolved[0]!.end.toISOString()).toBe('2026-07-18T09:30:00.000Z')
    expect(resolved[1]!.start.toISOString()).toBe('2026-07-18T09:30:00.000Z')
    expect(resolved[1]!.end.toISOString()).toBe('2026-07-18T09:45:00.000Z')
    expect(resolved[2]!.start.toISOString()).toBe('2026-07-18T09:45:00.000Z')
    expect(resolved[2]!.end.toISOString()).toBe('2026-07-18T10:30:00.000Z')
  })

  it('stacks backward from an end anchor', () => {
    const anchor: StackAnchor = {
      kind: 'end',
      at: '2026-07-18T10:30:00.000Z',
    }
    const resolved = resolveStack(tasks, anchor)
    expect(resolved[2]!.end.toISOString()).toBe('2026-07-18T10:30:00.000Z')
    expect(resolved[2]!.start.toISOString()).toBe('2026-07-18T09:45:00.000Z')
    expect(resolved[0]!.start.toISOString()).toBe('2026-07-18T09:00:00.000Z')
    expect(resolved[0]!.end.toISOString()).toBe('2026-07-18T09:30:00.000Z')
  })

  it('reassigns times when task order changes under the same anchor', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    const original = resolveStack(tasks, anchor)
    const reordered = resolveStack([tasks[1]!, tasks[0]!, tasks[2]!], anchor)

    expect(reordered.map((task) => task.id)).toEqual(['b', 'a', 'c'])
    expect(reordered[0]!.start.toISOString()).toBe('2026-07-18T09:00:00.000Z')
    expect(reordered[1]!.start.toISOString()).toBe('2026-07-18T09:15:00.000Z')
    expect(original[1]!.start.toISOString()).toBe('2026-07-18T09:30:00.000Z')
  })

  it('returns empty for no tasks or invalid anchor', () => {
    expect(resolveStack([], { kind: 'start', at: '2026-07-18T09:00:00.000Z' })).toEqual(
      [],
    )
    expect(
      resolveStack(tasks, { kind: 'end', at: 'not-a-date' }),
    ).toEqual([])
  })

  it('empty blocks consume time so the next block starts at their end', () => {
    const withEmpty: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 30 },
      { id: 'gap', title: 'Gap', durationMinutes: 15, empty: true },
      { id: 'b', title: 'B', durationMinutes: 45 },
    ]
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    const resolved = resolveStack(withEmpty, anchor)
    expect(resolved[1]!.empty).toBe(true)
    expect(resolved[1]!.start.toISOString()).toBe('2026-07-18T09:30:00.000Z')
    expect(resolved[1]!.end.toISOString()).toBe('2026-07-18T09:45:00.000Z')
    expect(resolved[2]!.start.toISOString()).toBe('2026-07-18T09:45:00.000Z')
  })

  it('disabled blocks consume no time so neighbors abut', () => {
    const withDisabled: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 30 },
      { id: 'skip', title: 'Skip', durationMinutes: 45, disabled: true },
      { id: 'b', title: 'B', durationMinutes: 15 },
    ]
    const startAnchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    const forward = resolveStack(withDisabled, startAnchor)
    expect(forward[1]!.disabled).toBe(true)
    expect(forward[1]!.start.toISOString()).toBe(forward[1]!.end.toISOString())
    expect(forward[1]!.start.toISOString()).toBe('2026-07-18T09:30:00.000Z')
    expect(forward[2]!.start.toISOString()).toBe('2026-07-18T09:30:00.000Z')
    expect(forward[2]!.end.toISOString()).toBe('2026-07-18T09:45:00.000Z')

    const endAnchor: StackAnchor = {
      kind: 'end',
      at: '2026-07-18T09:45:00.000Z',
    }
    const backward = resolveStack(withDisabled, endAnchor)
    expect(backward[0]!.start.toISOString()).toBe('2026-07-18T09:00:00.000Z')
    expect(backward[2]!.end.toISOString()).toBe('2026-07-18T09:45:00.000Z')
    expect(backward[1]!.start.toISOString()).toBe(
      backward[1]!.end.toISOString(),
    )
  })
})

describe('anchorOnDay', () => {
  it('keeps clock time and moves it onto another local day', () => {
    const anchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 18, 9, 30, 0, 0).toISOString(),
    }
    const next = anchorOnDay(anchor, new Date(2026, 6, 20))
    const d = new Date(next.at)
    expect(next.kind).toBe('end')
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(6)
    expect(d.getDate()).toBe(20)
    expect(d.getHours()).toBe(9)
    expect(d.getMinutes()).toBe(30)
  })
})

describe('stackDayKey', () => {
  const overnight: Task[] = [
    { id: 'a', title: 'A', durationMinutes: 60 },
    { id: 'b', title: 'B', durationMinutes: 60 },
  ]

  it('is the same under start- and end-anchors for a midnight-crossing stack', () => {
    // 11pm–1am: start anchor sits on the 23rd, end anchor on the 24th,
    // but the stack's day is the 23rd either way.
    const startAnchor: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 23, 23, 0, 0).toISOString(),
    }
    const endAnchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 24, 1, 0, 0).toISOString(),
    }
    expect(stackDayKey(overnight, endAnchor)).toBe('2026-07-23')
    expect(stackDayKey(overnight, startAnchor)).toBe('2026-07-23')
  })

  it('matches the anchor day for stacks that stay within one day', () => {
    const tasks: Task[] = [{ id: 'a', title: 'A', durationMinutes: 60 }]
    const startAnchor: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 23, 9, 0, 0).toISOString(),
    }
    const endAnchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 23, 10, 0, 0).toISOString(),
    }
    expect(stackDayKey(tasks, startAnchor)).toBe('2026-07-23')
    expect(stackDayKey(tasks, endAnchor)).toBe('2026-07-23')
  })

  it('falls back to the anchor day when nothing resolves', () => {
    const disabled: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 60, disabled: true },
    ]
    const anchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 24, 1, 0, 0).toISOString(),
    }
    expect(stackDayKey(disabled, anchor)).toBe('2026-07-24')
    expect(stackDayKey([], anchor)).toBe('2026-07-24')
  })
})

describe('pickViewDate', () => {
  it('uses today when it falls in the visible range', () => {
    const start = new Date(2026, 6, 13)
    const end = new Date(2026, 6, 20)
    const now = new Date(2026, 6, 15, 14, 0)
    expect(pickViewDate(start, end, now).getTime()).toBe(
      startOfLocalDay(now).getTime(),
    )
  })

  it('uses the range start when today is outside the range', () => {
    const start = new Date(2026, 6, 20)
    const end = new Date(2026, 6, 21)
    const now = new Date(2026, 6, 15, 14, 0)
    expect(pickViewDate(start, end, now).getTime()).toBe(
      startOfLocalDay(start).getTime(),
    )
  })

  it('prefers the requested day over today when both are in range', () => {
    const start = new Date(2026, 6, 13)
    const end = new Date(2026, 6, 20)
    const now = new Date(2026, 6, 15, 14, 0)
    const preferred = new Date(2026, 6, 17, 8, 30)
    expect(pickViewDate(start, end, now, preferred).getTime()).toBe(
      startOfLocalDay(preferred).getTime(),
    )
  })

  it('falls back to today when the requested day leaves the range', () => {
    const start = new Date(2026, 6, 13)
    const end = new Date(2026, 6, 20)
    const now = new Date(2026, 6, 15, 14, 0)
    const preferred = new Date(2026, 7, 1)
    expect(pickViewDate(start, end, now, preferred).getTime()).toBe(
      startOfLocalDay(now).getTime(),
    )
  })
})

describe('migratePlan', () => {
  it('keeps the current { groups } shape', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          color: '#336699',
          tasks: [
            { id: '1', title: 'Write', durationMinutes: 25 },
            { id: 'x', title: 'bad' },
          ],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
        },
      ],
    })
    expect(plan).not.toBeNull()
    expect(plan!.groups).toHaveLength(1)
    expect(plan!.groups[0]!.id).toBe('g1')
    expect(plan!.groups[0]!.color).toBe('#336699')
    expect(plan!.groups[0]!.tasks).toEqual([
      { id: '1', title: 'Write', durationMinutes: 25 },
    ])
    expect(plan!.groups[0]!.anchor).toEqual({
      kind: 'start',
      at: '2026-07-18T08:00:00.000Z',
    })
  })

  it('preserves an explicitly pinned anchor when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
          anchor: {
            kind: 'start',
            at: '2026-07-18T08:00:00.000Z',
            pinned: true,
            pinnedAt: '2026-07-18T07:00:00.000Z',
          },
        },
      ],
    })
    expect(plan!.groups[0]!.anchor).toEqual({
      kind: 'start',
      at: '2026-07-18T08:00:00.000Z',
      pinned: true,
      pinnedAt: '2026-07-18T07:00:00.000Z',
    })
  })

  it('does not re-pin an intentionally unpinned active run while loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
          intendedEndAt: '2026-07-18T08:25:00.000Z',
        },
      ],
    })
    expect(plan!.groups[0]!.anchor.pinned).toBeUndefined()
  })

  it('preserves block notes and locations when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [
            {
              id: '1',
              title: 'Write',
              durationMinutes: 25,
              note: '  bring laptop  ',
              location: '  Rocketship  ',
            },
            {
              id: '2',
              title: 'Walk',
              durationMinutes: 10,
              note: '   ',
              location: ' ',
            },
          ],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
        },
      ],
    })
    expect(plan!.groups[0]!.tasks[0]!.note).toBe('bring laptop')
    expect(plan!.groups[0]!.tasks[0]!.location).toBe('Rocketship')
    expect(plan!.groups[0]!.tasks[1]!).not.toHaveProperty('note')
    expect(plan!.groups[0]!.tasks[1]!).not.toHaveProperty('location')
  })

  it('preserves calendar guests when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
          calendarGuests: {
            'cal-1': [{ email: 'ada@example.com', name: 'Ada' }],
          },
        },
      ],
    })
    expect(plan!.groups[0]!.calendarGuests).toEqual({
      'cal-1': [{ email: 'ada@example.com', name: 'Ada' }],
    })
  })

  it('drops invalid calendar guests when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
          calendarGuests: {
            'cal-1': [{ email: 'nope' }, { email: 'ada@example.com' }],
            '': [{ email: 'x@y.com' }],
          },
        },
      ],
    })
    expect(plan!.groups[0]!.calendarGuests).toEqual({
      'cal-1': [{ email: 'ada@example.com' }],
    })
  })

  it('preserves empty blocks when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Gap', durationMinutes: 10, empty: true }],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
        },
      ],
    })
    expect(plan!.groups[0]!.tasks[0]).toEqual({
      id: '1',
      title: 'Gap',
      durationMinutes: 10,
      empty: true,
    })
  })

  it('preserves disabled blocks when loading a plan', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [
            { id: '1', title: 'Skip', durationMinutes: 10, disabled: true },
          ],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
        },
      ],
    })
    expect(plan!.groups[0]!.tasks[0]).toEqual({
      id: '1',
      title: 'Skip',
      durationMinutes: 10,
      disabled: true,
    })
  })

  it('migrates previous { tasks, anchor } into one group', () => {
    const plan = migratePlan({
      tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
      anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
    })
    expect(plan!.groups).toHaveLength(1)
    expect(plan!.groups[0]!.tasks).toEqual([
      { id: '1', title: 'Write', durationMinutes: 25 },
    ])
    expect(plan!.groups[0]!.anchor).toEqual({
      kind: 'start',
      at: '2026-07-18T08:00:00.000Z',
    })
  })

  it('migrates legacy Task[] with a per-task anchor', () => {
    const plan = migratePlan([
      {
        id: '1',
        title: 'Old',
        durationMinutes: 10.4,
        anchor: { kind: 'end', at: '2026-07-18T09:00:00.000Z' },
      },
    ])
    expect(plan!.groups[0]!.tasks).toEqual([
      { id: '1', title: 'Old', durationMinutes: 10 },
    ])
    expect(plan!.groups[0]!.anchor.kind).toBe('end')
    expect(plan!.groups[0]!.anchor.at).toBe('2026-07-18T09:00:00.000Z')
  })

  it('returns null for unrecognized payloads', () => {
    expect(migratePlan(null)).toBeNull()
    expect(migratePlan('nope')).toBeNull()
    expect(migratePlan({ foo: 1 })).toBeNull()
  })

  it('clamps invalid durations to at least 1', () => {
    const plan = migratePlan({
      tasks: [{ id: '1', title: 'Tiny', durationMinutes: 0 }],
      anchor: { kind: 'end', at: '2026-07-18T09:00:00.000Z' },
    })
    expect(plan!.groups[0]!.tasks[0]!.durationMinutes).toBe(1)
  })

  it('migrates legacy hidden groups to enabled: false', () => {
    const plan = migratePlan({
      groups: [
        {
          id: 'g1',
          tasks: [{ id: '1', title: 'Write', durationMinutes: 25 }],
          anchor: { kind: 'start', at: '2026-07-18T08:00:00.000Z' },
          hidden: true,
        },
      ],
    })
    expect(plan!.groups[0]!.enabled).toBe(false)
    expect(plan!.groups[0]).not.toHaveProperty('hidden')
  })
})

describe('groupEventColors', () => {
  it('returns default colors when no custom color is set', () => {
    expect(groupEventColors()).toEqual({
      backgroundColor: '#0f6e56',
      borderColor: '#0b5341',
    })
  })

  it('derives a darker border from hex group colors', () => {
    expect(groupEventColors('#336699').backgroundColor).toBe('#336699')
    expect(groupEventColors('#336699').borderColor).toBe('#25496e')
  })
})

describe('groupSidebarAccentColor', () => {
  it('keeps fills that already contrast enough against white', () => {
    expect(groupSidebarAccentColor('#0f6e56')).toBe('#0f6e56')
    expect(groupSidebarAccentColor('#336699')).toBe('#336699')
  })

  it('nudges low-contrast-on-white fills toward the darker border', () => {
    const yellow = '#f5e663'
    const accent = groupSidebarAccentColor(yellow)
    expect(accent).not.toBe(yellow)
    expect(accent).not.toBe(groupEventColors(yellow).borderColor)
  })
})

describe('splitDurationMinutes', () => {
  it('splits total minutes into hours and minutes', () => {
    expect(splitDurationMinutes(135)).toEqual({ hours: 2, minutes: 15 })
    expect(splitDurationMinutes(45)).toEqual({ hours: 0, minutes: 45 })
    expect(splitDurationMinutes(60)).toEqual({ hours: 1, minutes: 0 })
  })
})

describe('combineDurationMinutes', () => {
  it('combines hours and minutes with a minimum of 1', () => {
    expect(combineDurationMinutes(2, 15)).toBe(135)
    expect(combineDurationMinutes(0, 0)).toBe(1)
  })
})

describe('stepDurationMinutes', () => {
  it('steps up to the next 5-minute mark', () => {
    expect(stepDurationMinutes(30, 'up')).toBe(35)
    expect(stepDurationMinutes(32, 'up')).toBe(35)
  })

  it('steps down to the previous 5-minute mark', () => {
    expect(stepDurationMinutes(35, 'down')).toBe(30)
    expect(stepDurationMinutes(32, 'down')).toBe(30)
  })
})

describe('stepLocalTime', () => {
  it('rolls the hour when minutes step down through :00', () => {
    const at = new Date(2026, 7, 10, 10, 0).toISOString()
    const next = new Date(stepLocalTime(at, 'minute', -1))
    expect(next.getHours()).toBe(9)
    expect(next.getMinutes()).toBe(55)
  })

  it('rolls the hour when minutes step up through :55', () => {
    const at = new Date(2026, 7, 10, 10, 55).toISOString()
    const next = new Date(stepLocalTime(at, 'minute', 1))
    expect(next.getHours()).toBe(11)
    expect(next.getMinutes()).toBe(0)
  })

  it('snaps off-grid minutes toward the step direction', () => {
    const at = new Date(2026, 7, 10, 10, 3).toISOString()
    const down = new Date(stepLocalTime(at, 'minute', -1))
    expect(down.getHours()).toBe(10)
    expect(down.getMinutes()).toBe(0)
    const up = new Date(stepLocalTime(at, 'minute', 1))
    expect(up.getHours()).toBe(10)
    expect(up.getMinutes()).toBe(5)
  })

  it('steps hours without changing minutes', () => {
    const at = new Date(2026, 7, 10, 10, 30).toISOString()
    const next = new Date(stepLocalTime(at, 'hour', -1))
    expect(next.getHours()).toBe(9)
    expect(next.getMinutes()).toBe(30)
  })
})

describe('formatDurationMinutes', () => {
  it('formats sub-hour durations as minutes only', () => {
    expect(formatDurationMinutes(0)).toBe('0m')
    expect(formatDurationMinutes(45)).toBe('45m')
  })

  it('formats exact-hour durations without a minutes part', () => {
    expect(formatDurationMinutes(60)).toBe('1h')
    expect(formatDurationMinutes(180)).toBe('3h')
  })

  it('formats mixed hour and minute durations', () => {
    expect(formatDurationMinutes(135)).toBe('2h 15m')
  })

  it('rounds and clamps to non-negative values', () => {
    expect(formatDurationMinutes(59.6)).toBe('1h')
    expect(formatDurationMinutes(-10)).toBe('0m')
  })
})

describe('calendar date labels', () => {
  it('calculates whole local-day offsets across calendar boundaries', () => {
    expect(
      localDayOffset(
        new Date(2026, 2, 8, 23, 30),
        new Date(2026, 2, 9, 1, 30),
      ),
    ).toBe(1)
    expect(
      localDayOffset(
        new Date(2026, 2, 9, 1, 30),
        new Date(2026, 2, 8, 23, 30),
      ),
    ).toBe(-1)
    expect(
      localDayOffset(new Date(2026, 6, 24, 8), new Date(2026, 6, 24, 22)),
    ).toBe(0)
  })

  it('uses custom short weekday names without year', () => {
    const date = new Date(2026, 6, 24)
    expect(shortWeekday(date)).toBe('Fri')
    expect(formatCalendarDay(date)).toBe('Fri, July 24')
    expect(
      formatCalendarRange(
        new Date(2026, 6, 20),
        new Date(2026, 6, 23),
        'timeGridThreeDay',
      ),
    ).toBe('Mon, July 20 – Wed, July 22')
  })

  it('uses three-letter weekdays for compact occurrence labels', () => {
    const now = new Date(2026, 6, 24)
    expect(formatCompactOccurrenceDayLabel(new Date(2026, 6, 21), now)).toBe(
      'Tue',
    )
    expect(formatCompactOccurrenceDayLabel(new Date(2026, 6, 23), now)).toBe(
      'Thu',
    )
    expect(formatCompactOccurrenceDayLabel(new Date(2026, 6, 3), now)).toBe(
      'Jul 3',
    )
  })
})

describe('block alarm normalization', () => {
  it('clamps offsets, generates missing ids, dedupes ids, and drops malformed alarms', () => {
    const alarms = normalizeBlockAlarms([
      {
        id: 'a',
        pin: 'start',
        offsetMinutes: 24 * 60 + 9.4,
        soundId: 'future-sound',
        disabled: true,
      },
      { pin: 'end', offsetMinutes: -24 * 60 - 10 },
      { id: 'dup', pin: 'middle', offsetMinutes: 0 },
      { id: 'dup', pin: 'start', offsetMinutes: 5 },
      { id: 'bad-pin', pin: 'middleish', offsetMinutes: 0 },
      { id: 'bad-offset', pin: 'start', offsetMinutes: Number.NaN },
      null,
    ])!

    expect(alarms).toHaveLength(4)
    expect(alarms[0]).toEqual({
      id: 'a',
      pin: 'start',
      offsetMinutes: 24 * 60,
      soundId: 'future-sound',
      disabled: true,
    })
    expect(alarms[1]!.id).toBeTruthy()
    expect(alarms[1]!.offsetMinutes).toBe(-24 * 60)
    expect(new Set(alarms.map((alarm) => alarm.id)).size).toBe(4)
    expect(normalizeBlockAlarms([])).toBeUndefined()
    expect(normalizeBlockAlarms('nope')).toBeUndefined()
  })

  it('keeps trimmed alarm names and drops empty ones', () => {
    const alarms = normalizeBlockAlarms([
      { id: 'named', pin: 'start', offsetMinutes: 0, name: '  Wrap up  ' },
      { id: 'blank', pin: 'start', offsetMinutes: 5, name: '   ' },
      { id: 'typed', pin: 'end', offsetMinutes: 0, name: 42 },
    ])!
    expect(alarms).toHaveLength(3)
    expect(alarms[0]!.name).toBe('Wrap up')
    expect(alarms[1]).not.toHaveProperty('name')
    expect(alarms[2]).not.toHaveProperty('name')
    expect(
      cloneBlockAlarms([{ id: 'a', pin: 'start', offsetMinutes: 0, name: 'X' }]),
    ).toEqual([{ id: 'a', pin: 'start', offsetMinutes: 0, name: 'X' }])
  })

  it('normalizes alarms through migratePlan and omits empty arrays', () => {
    const migrated = migratePlan({
      groups: [
        {
          id: 'g',
          anchor: { kind: 'start', at: '2026-07-18T09:00:00.000Z' },
          tasks: [
            {
              id: 't',
              title: 'A',
              durationMinutes: 30,
              alarms: [
                { id: 'keep', pin: 'end', offsetMinutes: -5.4, soundId: 'custom-future' },
                { pin: 'start', offsetMinutes: 0 },
              ],
            },
            { id: 'empty', title: 'B', durationMinutes: 10, alarms: [] },
          ],
        },
      ],
    })!
    const [withAlarms, withoutAlarms] = migrated.groups[0]!.tasks
    expect(withAlarms!.alarms).toHaveLength(2)
    expect(withAlarms!.alarms![0]).toMatchObject({
      id: 'keep',
      offsetMinutes: -5,
      soundId: 'custom-future',
    })
    expect(withAlarms!.alarms![1]!.id).toBeTruthy()
    expect(withoutAlarms!).not.toHaveProperty('alarms')
  })

  it('deep-copies alarms in createTask, resolveStack, and delay spacers', () => {
    const inputAlarms = [
      {
        id: 'alarm-1',
        pin: 'middle' as const,
        offsetMinutes: 10,
        soundId: 'rising-chime',
        disabled: true,
      },
    ]
    const task = createTask({
      title: 'Delay',
      durationMinutes: 15,
      delay: true,
      alarms: inputAlarms,
    })
    expect(task.alarms).toEqual(inputAlarms)
    expect(task.alarms).not.toBe(inputAlarms)
    expect(task.alarms![0]).not.toBe(inputAlarms[0])

    const resolved = resolveStack([task], {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    })
    expect(resolved[0]!.alarms).toEqual(task.alarms)
    expect(resolved[0]!.alarms).not.toBe(task.alarms)
  })
})

describe('block library', () => {
  it('starts with default categories in a typical daily order', () => {
    const library = defaultBlockLibrary()
    expect(
      library.categories.map((category) => [
        category.name,
        category.blocks.map((block) => [block.title, block.durationMinutes]),
      ]),
    ).toEqual([
      [
        'Morning',
        [
          ['Wake', 15],
          ['Slow wake', 30],
          ['Morning hygiene', 10],
          ['Work out', 30],
          ['Shower', 15],
          ['Long shower', 25],
          ['Post-shower', 10],
          ['Get dressed', 10],
          ['Make breakfast', 15],
          ['Eat breakfast', 15],
          ['Time block for the day', 10],
          ['Drive to work', 25],
          ['Carpool', 35],
        ],
      ],
      [
        'Work',
        [
          ['Email & messages', 20],
          ['Meeting (30m)', 30],
          ['Meeting (60m)', 60],
          ['Quick task', 15],
          ['Deep work', 60],
          ['Focus work', 45],
          ['Lunch', 30],
          ['Break', 15],
          ['Wrap up', 15],
          ['Walk to car', 5],
        ],
      ],
      [
        'Evening',
        [
          ['Drive home', 30],
          ['Carpool', 40],
          ['Evening walk', 20],
          ['Make dinner', 30],
          ['Eat dinner', 20],
          ['Clean up dinner', 15],
          ['Chores', 20],
          ['Family time', 45],
          ['Personal project', 30],
          ['Dregs and teeth', 15],
          ['Evening tidy', 15],
          ['Wind down', 30],
          ['Read', 30],
          ['Time block for tomorrow', 10],
          ['Sleep (7h)', 420],
          ['Sleep (8h)', 480],
        ],
      ],
    ])
  })

  it('resolves blocks from click-order keys', () => {
    const library: BlockLibrary = {
      updatedAt: new Date().toISOString(),
      categories: [
        {
          id: 'cat-a',
          name: 'Routine',
          blocks: [
            { id: 'b1', title: 'Wake', durationMinutes: 5 },
            { id: 'b2', title: 'Shower', durationMinutes: 15 },
          ],
        },
      ],
    }
    const keys = [
      blockLibraryKey('cat-a', 'b1'),
      blockLibraryKey('cat-a', 'b2'),
    ]
    const blocks = resolveSavedBlocksFromKeys(library, keys)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.title).toBe('Wake')
    expect(blocks[1]!.title).toBe('Shower')
  })

  it('preserves empty flag when creating tasks from saved blocks', () => {
    const tasks = tasksFromSavedBlocks([
      {
        id: 'b1',
        title: 'Gap',
        durationMinutes: 10,
        empty: true,
      },
    ])
    expect(tasks[0]!.empty).toBe(true)
  })

  it('preserves notes and locations on saved blocks through normalize and task create', () => {
    const library = normalizeBlockLibrary({
      categories: [
        {
          id: 'cat-a',
          name: 'Routine',
          blocks: [
            {
              id: 'b1',
              title: 'Wake',
              durationMinutes: 5,
              note: '  open blinds  ',
              location: '  home  ',
            },
            { id: 'b2', title: 'Walk', durationMinutes: 10, note: '  ' },
          ],
        },
      ],
    })
    expect(library.categories[0]!.blocks[0]!.note).toBe('open blinds')
    expect(library.categories[0]!.blocks[0]!.location).toBe('home')
    expect(library.categories[0]!.blocks[1]!).not.toHaveProperty('note')
    const tasks = tasksFromSavedBlocks(library.categories[0]!.blocks)
    expect(tasks[0]!.note).toBe('open blinds')
    expect(tasks[0]!.location).toBe('home')
    expect(tasks[1]!).not.toHaveProperty('note')
    expect(tasks[1]!).not.toHaveProperty('location')
  })

  it('preserves alarms through saved blocks and compares them semantically', () => {
    const saved = createSavedBlock({
      title: 'Wake',
      durationMinutes: 10,
      alarms: [
        { id: 'saved-alarm', pin: 'end', offsetMinutes: -5, soundId: 'temple' },
      ],
    })
    expect(saved.alarms).toEqual([
      { id: 'saved-alarm', pin: 'end', offsetMinutes: -5, soundId: 'temple' },
    ])

    const library = normalizeBlockLibrary({
      categories: [{ id: 'cat', name: 'Routine', blocks: [saved] }],
      updatedAt: '2026-07-18T00:00:00.000Z',
    })
    const block = library.categories[0]!.blocks[0]!
    expect(block.alarms).toEqual(saved.alarms)
    expect(block.alarms).not.toBe(saved.alarms)

    const [task] = tasksFromSavedBlocks([block])
    expect(task!.alarms).toEqual(block.alarms)
    expect(task!.alarms).not.toBe(block.alarms)
    expect(isTaskInBlockLibrary(library, task!)).toBe(true)
    expect(
      isTaskInBlockLibrary(library, {
        ...task!,
        alarms: [{ ...task!.alarms![0]!, id: 'different-alarm-id' }],
      }),
    ).toBe(true)
    expect(
      isTaskInBlockLibrary(library, {
        ...task!,
        alarms: [{ ...task!.alarms![0]!, offsetMinutes: -10 }],
      }),
    ).toBe(false)
    expect(
      isTaskInBlockLibrary(library, {
        ...task!,
        alarms: [{ ...task!.alarms![0]!, soundId: 'chime' }],
      }),
    ).toBe(false)
    expect(
      isTaskInBlockLibrary(library, {
        ...task!,
        alarms: [{ ...task!.alarms![0]!, disabled: true }],
      }),
    ).toBe(false)
  })

  it('keeps block colors and includes them in library matching', () => {
    const saved = createSavedBlock({
      title: 'Commute',
      durationMinutes: 20,
      color: '#3d69c2',
    })
    const library: BlockLibrary = {
      categories: [{ id: 'cat', name: 'Routine', blocks: [saved] }],
      updatedAt: '2026-07-18T00:00:00.000Z',
    }
    const [task] = tasksFromSavedBlocks([saved])
    expect(task!.color).toBe('#3d69c2')
    expect(isTaskInBlockLibrary(library, task!)).toBe(true)
    expect(
      isTaskInBlockLibrary(library, { ...task!, color: '#c23d3d' }),
    ).toBe(false)
    const { color: _c, ...uncolored } = task!
    expect(isTaskInBlockLibrary(library, uncolored)).toBe(false)
  })

  it('normalizes invalid library payloads to empty categories', () => {
    expect(normalizeBlockLibrary(null).categories).toEqual([])
    expect(normalizeBlockLibrary({ categories: 'nope' }).categories).toEqual([])
  })

  it('inserts a saved block at an exact library position without mutating the input', () => {
    const categories = [
      {
        id: 'morning',
        name: 'Morning',
        blocks: [
          { id: 'a', title: 'A', durationMinutes: 5 },
          { id: 'c', title: 'C', durationMinutes: 15 },
        ],
      },
    ]
    const inserted = insertSavedBlock(
      categories,
      'morning',
      { id: 'b', title: 'B', durationMinutes: 10 },
      1,
    )
    expect(inserted[0]!.blocks.map((block) => block.id)).toEqual(['a', 'b', 'c'])
    expect(categories[0]!.blocks.map((block) => block.id)).toEqual(['a', 'c'])
    expect(insertSavedBlock(categories, 'missing', { id: 'x', title: 'X', durationMinutes: 1 }, 0)).toBe(categories)
  })

  it('reorders blocks within a category without changing their ids', () => {
    const categories = [
      {
        id: 'morning',
        name: 'Morning',
        blocks: [
          { id: 'a', title: 'A', durationMinutes: 5 },
          { id: 'b', title: 'B', durationMinutes: 10 },
          { id: 'c', title: 'C', durationMinutes: 15 },
        ],
      },
    ]
    const moved = moveSavedBlock(categories, 'a', 'morning', 'c', 'bottom')
    expect(moved[0]!.blocks.map((block) => block.id)).toEqual(['b', 'c', 'a'])
    expect(categories[0]!.blocks.map((block) => block.id)).toEqual(['a', 'b', 'c'])
  })

  it('moves blocks between categories and supports empty targets', () => {
    const categories = [
      {
        id: 'morning',
        name: 'Morning',
        blocks: [{ id: 'a', title: 'A', durationMinutes: 5 }],
      },
      { id: 'evening', name: 'Evening', blocks: [] },
    ]
    const moved = moveSavedBlock(categories, 'a', 'evening')
    expect(moved[0]!.blocks).toEqual([])
    expect(moved[1]!.blocks.map((block) => block.id)).toEqual(['a'])
  })
})

describe('checkpoints', () => {
  const anchor: StackAnchor = {
    kind: 'end',
    at: '2026-07-18T17:00:00.000Z',
  }

  it('matches when tasks are identical in title/duration/order/empty', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    expect(tasksMatchCheckpoint(tasks, checkpoint)).toBe(true)
  })

  it('does not store calendar guests on a checkpoint', () => {
    const guests = { 'cal-1': [{ email: 'ada@example.com', name: 'Ada' }] }
    const group = createBlockGroup({ tasks, anchor, calendarGuests: guests })
    const checkpoint = createCheckpoint(group.tasks, group.anchor)
    expect(group.calendarGuests).toEqual(guests)
    expect(checkpoint).not.toHaveProperty('calendarGuests')
    expect(checkpoint.tasks).toBeDefined()
    expect(checkpoint.anchor).toEqual(anchor)
  })

  it('clones calendar guests so duplicate/archive cannot share the same object', () => {
    const guests = { 'cal-1': [{ email: 'ada@example.com', name: 'Ada' }] }
    const group = createBlockGroup({ calendarGuests: guests })
    expect(group.calendarGuests).toEqual(guests)
    expect(group.calendarGuests).not.toBe(guests)
    expect(group.calendarGuests!['cal-1']).not.toBe(guests['cal-1'])
  })

  it('carries a cloned checkpoint so duplicate/archive cannot share the same object', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    const group = createBlockGroup({ checkpoint })
    expect(group.checkpoint).toEqual(checkpoint)
    expect(group.checkpoint).not.toBe(checkpoint)
    expect(group.checkpoint!.tasks).not.toBe(checkpoint.tasks)
    expect(group.checkpoint!.anchor).not.toBe(checkpoint.anchor)
  })

  it('detects drift from an edited title, duration, reorder, or added/removed task', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    expect(
      tasksMatchCheckpoint(
        [{ ...tasks[0]!, title: 'Changed' }, tasks[1]!, tasks[2]!],
        checkpoint,
      ),
    ).toBe(false)
    expect(
      tasksMatchCheckpoint(
        [{ ...tasks[0]!, durationMinutes: 99 }, tasks[1]!, tasks[2]!],
        checkpoint,
      ),
    ).toBe(false)
    expect(
      tasksMatchCheckpoint([tasks[1]!, tasks[0]!, tasks[2]!], checkpoint),
    ).toBe(false)
    expect(tasksMatchCheckpoint([tasks[0]!, tasks[1]!], checkpoint)).toBe(
      false,
    )
  })

  it('ignores ids when comparing, so re-saving after a revert still matches', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt.map((t) => t.id)).not.toEqual(tasks.map((t) => t.id))
    expect(tasksMatchCheckpoint(rebuilt, checkpoint)).toBe(true)
  })

  it('preserves empty blocks through save and restore', () => {
    const withEmpty: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 30 },
      { id: 'gap', title: 'Gap', durationMinutes: 15, empty: true },
    ]
    const checkpoint = createCheckpoint(withEmpty, anchor)
    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt[1]!.empty).toBe(true)
    expect(tasksMatchCheckpoint(withEmpty, checkpoint)).toBe(true)
  })

  it('preserves disabled blocks through save and restore', () => {
    const withDisabled: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 30 },
      { id: 'skip', title: 'Skip', durationMinutes: 20, disabled: true },
    ]
    const checkpoint = createCheckpoint(withDisabled, anchor)
    expect(checkpoint.tasks[1]!.disabled).toBe(true)
    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt[1]!.disabled).toBe(true)
    expect(tasksMatchCheckpoint(withDisabled, checkpoint)).toBe(true)
    expect(
      tasksMatchCheckpoint(
        [
          withDisabled[0]!,
          { id: 'skip', title: 'Skip', durationMinutes: 20 },
        ],
        checkpoint,
      ),
    ).toBe(false)
  })

  it('preserves notes through save and restore and treats note edits as drift', () => {
    const withNote: Task[] = [
      {
        id: 'a',
        title: 'A',
        durationMinutes: 30,
        note: 'bring keys',
        location: 'Rocketship',
      },
      { id: 'b', title: 'B', durationMinutes: 15 },
    ]
    const checkpoint = createCheckpoint(withNote, anchor)
    expect(checkpoint.tasks[0]!.note).toBe('bring keys')
    expect(checkpoint.tasks[0]!.location).toBe('Rocketship')
    expect(checkpoint.tasks[1]!).not.toHaveProperty('note')
    expect(checkpoint.tasks[1]!).not.toHaveProperty('location')
    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt[0]!.note).toBe('bring keys')
    expect(rebuilt[0]!.location).toBe('Rocketship')
    expect(tasksMatchCheckpoint(withNote, checkpoint)).toBe(true)
    expect(
      tasksMatchCheckpoint(
        [{ ...withNote[0]!, note: 'changed' }, withNote[1]!],
        checkpoint,
      ),
    ).toBe(false)
    expect(
      tasksMatchCheckpoint(
        [{ ...withNote[0]!, location: 'Philz' }, withNote[1]!],
        checkpoint,
      ),
    ).toBe(false)
    expect(
      tasksMatchCheckpoint(
        [{ id: 'a', title: 'A', durationMinutes: 30 }, withNote[1]!],
        checkpoint,
      ),
    ).toBe(false)
  })

  it('preserves alarms through save and restore and treats semantic alarm edits as drift', () => {
    const withAlarms: Task[] = [
      {
        id: 'a',
        title: 'A',
        durationMinutes: 30,
        alarms: [
          { id: 'start-alarm', pin: 'start', offsetMinutes: 0 },
          { id: 'end-alarm', pin: 'end', offsetMinutes: -5, soundId: 'chime' },
        ],
      },
      { id: 'b', title: 'B', durationMinutes: 15 },
    ]
    const checkpoint = createCheckpoint(withAlarms, anchor)
    expect(checkpoint.tasks[0]!.alarms).toEqual(withAlarms[0]!.alarms)
    expect(checkpoint.tasks[0]!.alarms).not.toBe(withAlarms[0]!.alarms)
    expect(checkpoint.tasks[1]).not.toHaveProperty('alarms')

    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt[0]!.alarms).toEqual(checkpoint.tasks[0]!.alarms)
    expect(rebuilt[0]!.alarms).not.toBe(checkpoint.tasks[0]!.alarms)
    expect(tasksMatchCheckpoint(rebuilt, checkpoint)).toBe(true)

    expect(
      tasksMatchCheckpoint(
        [
          {
            ...withAlarms[0]!,
            alarms: withAlarms[0]!.alarms!.map((alarm, index) => ({
              ...alarm,
              id: `renamed-${index}`,
            })),
          },
          withAlarms[1]!,
        ],
        checkpoint,
      ),
    ).toBe(true)

    const semanticEdits = [
      [{ ...withAlarms[0]!, alarms: [{ ...withAlarms[0]!.alarms![0]!, pin: 'middle' as const }, withAlarms[0]!.alarms![1]!] }, withAlarms[1]!],
      [{ ...withAlarms[0]!, alarms: [{ ...withAlarms[0]!.alarms![0]!, offsetMinutes: 1 }, withAlarms[0]!.alarms![1]!] }, withAlarms[1]!],
      [{ ...withAlarms[0]!, alarms: [withAlarms[0]!.alarms![0]!, { ...withAlarms[0]!.alarms![1]!, soundId: 'rising-chime' }] }, withAlarms[1]!],
      [{ ...withAlarms[0]!, alarms: [withAlarms[0]!.alarms![0]!, { ...withAlarms[0]!.alarms![1]!, disabled: true }] }, withAlarms[1]!],
      [{ ...withAlarms[0]!, alarms: [withAlarms[0]!.alarms![1]!, withAlarms[0]!.alarms![0]!] }, withAlarms[1]!],
      [{ ...withAlarms[0]!, alarms: [withAlarms[0]!.alarms![0]!] }, withAlarms[1]!],
    ]
    for (const edited of semanticEdits) {
      expect(tasksMatchCheckpoint(edited, checkpoint)).toBe(false)
    }
  })

  it('keeps block colors in checkpoints and treats changes as drift', () => {
    const colored: Task[] = [
      { id: 'a', title: 'A', durationMinutes: 30, color: '#c23d3d' },
      { id: 'b', title: 'B', durationMinutes: 15 },
    ]
    const checkpoint = createCheckpoint(colored, anchor)
    expect(checkpoint.tasks[0]!.color).toBe('#c23d3d')
    expect(checkpoint.tasks[1]).not.toHaveProperty('color')

    const rebuilt = tasksFromCheckpoint(checkpoint)
    expect(rebuilt[0]!.color).toBe('#c23d3d')
    expect(tasksMatchCheckpoint(rebuilt, checkpoint)).toBe(true)

    expect(
      tasksMatchCheckpoint(
        [{ ...colored[0]!, color: '#3dc25e' }, colored[1]!],
        checkpoint,
      ),
    ).toBe(false)
    const { color: _c, ...uncolored } = colored[0]!
    expect(
      tasksMatchCheckpoint([uncolored, colored[1]!], checkpoint),
    ).toBe(false)
    expect(
      tasksMatchCheckpoint(
        [colored[0]!, { ...colored[1]!, color: '#3d69c2' }],
        checkpoint,
      ),
    ).toBe(false)
  })

  it('stores the anchor and treats kind/time changes as drift', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    expect(checkpoint.anchor).toEqual(anchor)
    expect(
      groupMatchesCheckpoint({ tasks, anchor }, checkpoint),
    ).toBe(true)
    expect(
      groupMatchesCheckpoint(
        { tasks, anchor: { ...anchor, kind: 'start' } },
        checkpoint,
      ),
    ).toBe(false)
    expect(
      groupMatchesCheckpoint(
        { tasks, anchor: { ...anchor, at: '2026-07-18T18:00:00.000Z' } },
        checkpoint,
      ),
    ).toBe(false)
  })

  it('ignores missing legacy checkpoint anchors when matching the group', () => {
    const checkpoint = createCheckpoint(tasks, anchor)
    delete checkpoint.anchor
    expect(
      groupMatchesCheckpoint(
        { tasks, anchor: { kind: 'start', at: '2026-07-18T09:00:00.000Z' } },
        checkpoint,
      ),
    ).toBe(true)
  })
})

describe('planGotDelayed / applyGotDelayed', () => {
  it('inserts a rounded empty delay before the current start-anchored block', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    // 90m stack: 09:00–10:30. At 09:17 → in first block, delay = 15.
    const now = new Date('2026-07-18T09:17:00.000Z')
    const planned = planGotDelayed(tasks, anchor, now)
    expect(planned).toEqual({
      ok: true,
      index: 0,
      delayMinutes: 15,
    })
    const next = applyGotDelayed(
      { id: 'g', tasks, anchor },
      now,
    )!
    expect(next.tasks).toHaveLength(4)
    expect(next.tasks[0]).toMatchObject({
      title: 'Delay',
      durationMinutes: 15,
      empty: true,
      delay: true,
    })
    expect(next.tasks[1]!.id).toBe('a')
    const resolved = resolveStack(next.tasks, anchorOnDay(next.anchor, now))
    expect(resolved[1]!.start.toISOString()).toBe('2026-07-18T09:15:00.000Z')
  })

  it('keeps the end anchor unchanged when inserting a delay', () => {
    const anchor: StackAnchor = {
      kind: 'end',
      at: '2026-07-18T10:30:00.000Z',
    }
    // Same 09:00–10:30 stack. At 09:17 in first block.
    const now = new Date('2026-07-18T09:17:00.000Z')
    const planned = planGotDelayed(tasks, anchor, now)
    expect(planned).toEqual({
      ok: true,
      index: 0,
      delayMinutes: 15,
    })

    const next = applyGotDelayed({ id: 'g', tasks, anchor }, now)!
    expect(next.anchor).toEqual(anchor)
    const resolved = resolveStack(next.tasks, anchorOnDay(next.anchor, now))
    expect(resolved[0]!.title).toBe('Delay')
    expect(resolved[0]!.delay).toBe(true)
    // End-anchored: delay inserts before A and walks backward from fixed end.
    expect(resolved[resolved.length - 1]!.end.toISOString()).toBe(
      '2026-07-18T10:30:00.000Z',
    )
  })

  it('appends a delay at the end when now is outside the stack', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    expect(
      planGotDelayed(tasks, anchor, new Date('2026-07-18T08:59:00.000Z')),
    ).toEqual({ ok: true, index: 3, delayMinutes: 5 })
    expect(
      planGotDelayed(tasks, anchor, new Date('2026-07-18T11:00:00.000Z')),
    ).toEqual({ ok: true, index: 3, delayMinutes: 30 })
  })

  it('uses at least 5 minutes when barely into the first block', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    expect(
      planGotDelayed(tasks, anchor, new Date('2026-07-18T09:01:00.000Z')),
    ).toEqual({ ok: true, index: 0, delayMinutes: 5 })
  })

  it('inserts two blocks back when within 5 minutes of the current block start', () => {
    const anchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    // B starts at 09:30; at 09:32 we're <5m in → delay before A (index 0).
    const now = new Date('2026-07-18T09:32:00.000Z')
    const planned = planGotDelayed(tasks, anchor, now)
    expect(planned).toEqual({
      ok: true,
      index: 0,
      delayMinutes: 30,
    })
    const next = applyGotDelayed({ id: 'g', tasks, anchor }, now)!
    expect(next.tasks.map((t) => t.title)).toEqual([
      'Delay',
      'A',
      'B',
      'C',
    ])
    expect(next.tasks[0]).toMatchObject({
      durationMinutes: 30,
      empty: true,
      delay: true,
    })
  })
})

describe('toggleAnchorPreservingStack', () => {
  it('shifts at by the stack duration so resolved times stay put', () => {
    const startAnchor: StackAnchor = {
      kind: 'start',
      at: '2026-07-18T09:00:00.000Z',
    }
    const total = 90
    const asEnd = toggleAnchorPreservingStack(startAnchor, total)
    expect(asEnd).toEqual({
      kind: 'end',
      at: '2026-07-18T10:30:00.000Z',
    })
    expect(toggleAnchorPreservingStack(asEnd, total)).toEqual(startAnchor)

    const fromStart = resolveStack(tasks, startAnchor)
    const fromEnd = resolveStack(tasks, asEnd)
    expect(fromEnd[0]!.start.toISOString()).toBe(fromStart[0]!.start.toISOString())
    expect(fromEnd[2]!.end.toISOString()).toBe(fromStart[2]!.end.toISOString())
  })

  it('only flips kind when duration is zero', () => {
    const anchor: StackAnchor = {
      kind: 'end',
      at: '2026-07-18T09:00:00.000Z',
    }
    expect(toggleAnchorPreservingStack(anchor, 0)).toEqual({
      kind: 'start',
      at: anchor.at,
    })
  })
})

describe('execution helpers', () => {
  const startAnchor: StackAnchor = {
    kind: 'start',
    at: '2026-07-18T09:00:00.000Z',
  }

  it('isGroupExecutableNow is true within an hour of the stack', () => {
    const group = { tasks, anchor: startAnchor }
    // Stack is 09:00–10:30 UTC in these fixtures.
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T08:00:00.000Z')),
    ).toBe(true)
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T07:59:00.000Z')),
    ).toBe(false)
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T09:15:00.000Z')),
    ).toBe(true)
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T10:30:00.000Z')),
    ).toBe(true)
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T11:30:00.000Z')),
    ).toBe(true)
    expect(
      isGroupExecutableNow(group, new Date('2026-07-18T11:30:01.000Z')),
    ).toBe(false)
    expect(
      isGroupExecutableNow(
        { ...group, enabled: false },
        new Date('2026-07-18T09:15:00.000Z'),
      ),
    ).toBe(false)
  })

  it('isGroupStartableInFuture is true for a floating future occurrence', () => {
    const now = new Date(2026, 6, 18, 21, 30, 0)
    const group = {
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 7, 0, 0).toISOString(),
      },
    }
    expect(isGroupExecutableNow(group, now)).toBe(false)
    expect(isGroupStartableInFuture(group, now)).toBe(true)
    const occurrence = occurrenceAnchorForNow(group.tasks, group.anchor, now)
    expect(new Date(occurrence.at).getDate()).toBe(19)
  })

  it('isGroupStartableInFuture is false once the occurrence has started', () => {
    const now = new Date(2026, 6, 18, 7, 30, 0)
    const group = {
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 7, 0, 0).toISOString(),
      },
    }
    expect(isGroupExecutableNow(group, now)).toBe(true)
    expect(isGroupStartableInFuture(group, now)).toBe(false)
  })

  it('isGroupStartableInFuture is false for a past-pinned anchor', () => {
    const now = new Date(2026, 6, 19, 21, 30, 0)
    const group = {
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 7, 0, 0).toISOString(),
        pinned: true,
        pinnedAt: new Date(2026, 6, 18, 7, 30, 0).toISOString(),
      },
    }
    expect(occurrenceAnchorForNow(group.tasks, group.anchor, now).pinned).toBeUndefined()
    expect(isGroupStartableInFuture(group, now)).toBe(false)
  })

  it('isGroupStartableInFuture is true for a future-pinned anchor', () => {
    const now = new Date(2026, 6, 19, 21, 30, 0)
    const group = {
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 22, 7, 0, 0).toISOString(),
        pinned: true,
        pinnedAt: now.toISOString(),
      },
    }
    expect(isGroupStartableInFuture(group, now)).toBe(true)
  })

  it('keeps a concrete start occurrence executable after midnight', () => {
    const group = {
      tasks: [{ id: 'late', title: 'Late', durationMinutes: 120 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 23, 0, 0).toISOString(),
      },
    }
    expect(
      isGroupExecutableNow(group, new Date(2026, 6, 19, 0, 30, 0)),
    ).toBe(true)
    expect(
      isGroupExecutableNow(group, new Date(2026, 6, 19, 2, 1, 0)),
    ).toBe(false)
  })

  it('inserts a delay into the active block after midnight', () => {
    const group = {
      id: 'g',
      tasks: [
        { id: 'a', title: 'A', durationMinutes: 60 },
        { id: 'b', title: 'B', durationMinutes: 60 },
      ],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 23, 0, 0).toISOString(),
      },
    }
    const now = new Date(2026, 6, 19, 0, 30, 0)
    expect(planGotDelayed(group.tasks, group.anchor, now)).toEqual({
      ok: true,
      index: 1,
      delayMinutes: 30,
    })
    const next = applyGotDelayed(group, now)
    expect(next.anchor).toEqual(group.anchor)
    expect(next.tasks[1]).toMatchObject({
      title: 'Delay',
      durationMinutes: 30,
      empty: true,
      delay: true,
    })

    expect(
      planGotDelayed(group.tasks, group.anchor, new Date(2026, 6, 19, 2, 30, 0), true),
    ).toEqual({ ok: true, index: 2, delayMinutes: 90 })
  })

  it('prepares an early end-anchored occurrence with a previous-day start', () => {
    const next = prepareGroupForExecution(
      {
        id: 'g',
        tasks: [{ id: 'late', title: 'Late', durationMinutes: 120 }],
        anchor: {
          kind: 'end',
          at: new Date(2026, 6, 18, 1, 0, 0).toISOString(),
        },
      },
      new Date(2026, 6, 18, 0, 30, 0),
    )
    expect(next.anchor).toEqual({
      kind: 'start',
      at: new Date(2026, 6, 17, 23, 0, 0).toISOString(),
      pinned: true,
    })
    expect(next.intendedEndAt).toBe(
      new Date(2026, 6, 18, 1, 0, 0).toISOString(),
    )
  })

  it('compares execution end status against a next-day concrete end', () => {
    const status = getStackEndStatus(
      {
        tasks: [{ id: 'late', title: 'Late', durationMinutes: 120 }],
        anchor: {
          kind: 'start',
          at: new Date(2026, 6, 18, 23, 0, 0).toISOString(),
        },
        intendedEndAt: new Date(2026, 6, 19, 1, 0, 0).toISOString(),
      },
      new Date(2026, 6, 19, 0, 30, 0),
    )
    expect(status).toMatchObject({ kind: 'on-time' })
  })

  it('auto-ends after a next-day final block', () => {
    const group = {
      tasks: [{ id: 'late', title: 'Late', durationMinutes: 120 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 23, 0, 0).toISOString(),
      },
    }
    expect(
      shouldAutoEndExecution(group, new Date(2026, 6, 19, 2, 59, 59)),
    ).toBe(false)
    expect(
      shouldAutoEndExecution(group, new Date(2026, 6, 19, 3, 0, 0)),
    ).toBe(true)
  })

  it('shouldAutoEndExecution is true 2 hours after the last active block', () => {
    const group = { tasks, anchor: startAnchor }
    // Stack is 09:00–10:30 UTC; auto-end at 12:30.
    expect(
      shouldAutoEndExecution(group, new Date('2026-07-18T10:30:00.000Z')),
    ).toBe(false)
    expect(
      shouldAutoEndExecution(group, new Date('2026-07-18T12:29:59.000Z')),
    ).toBe(false)
    expect(
      shouldAutoEndExecution(group, new Date('2026-07-18T12:30:00.000Z')),
    ).toBe(true)
  })

  it('shouldAutoEndExecution ignores disabled trailing tasks', () => {
    const group = {
      tasks: [
        ...tasks,
        { id: 'd', title: 'D', durationMinutes: 60, disabled: true },
      ],
      anchor: startAnchor,
    }
    expect(
      shouldAutoEndExecution(group, new Date('2026-07-18T12:30:00.000Z')),
    ).toBe(true)
    expect(
      shouldAutoEndExecution(group, new Date('2026-07-18T13:29:59.000Z')),
    ).toBe(true)
  })

  it('execution span helpers treat touching endpoints as non-overlapping', () => {
    const first = {
      tasks: [{ id: 'a', title: 'A', durationMinutes: 30 }],
      anchor: {
        kind: 'start' as const,
        at: '2026-07-18T09:00:00.000Z',
        pinned: true,
      },
    }
    const touching = {
      tasks: [{ id: 'b', title: 'B', durationMinutes: 30 }],
      anchor: {
        kind: 'start' as const,
        at: '2026-07-18T09:30:00.000Z',
        pinned: true,
      },
    }
    const overlapping = {
      tasks: [{ id: 'c', title: 'C', durationMinutes: 30 }],
      anchor: {
        kind: 'start' as const,
        at: '2026-07-18T09:29:00.000Z',
        pinned: true,
      },
    }

    expect(executionActiveSpan(first)).toEqual({
      startMs: Date.parse('2026-07-18T09:00:00.000Z'),
      endMs: Date.parse('2026-07-18T09:30:00.000Z'),
    })
    expect(executionGroupsOverlap(first, touching)).toBe(false)
    expect(executionGroupsOverlap(first, overlapping)).toBe(true)
    expect(
      executionSpansOverlap(
        { startMs: 0, endMs: 10 },
        { startMs: 10, endMs: 20 },
      ),
    ).toBe(false)
  })

  it('executionAutoEndSuppressesFireAt keeps the exact deadline armable', () => {
    const deadline = Date.parse('2026-07-18T12:30:00.000Z')
    expect(executionAutoEndSuppressesFireAt(deadline - 1, deadline)).toBe(false)
    expect(executionAutoEndSuppressesFireAt(deadline, deadline)).toBe(false)
    expect(executionAutoEndSuppressesFireAt(deadline + 1, deadline)).toBe(true)
    expect(executionAutoEndSuppressesFireAt(deadline + 1, null)).toBe(false)
  })

  it('shouldAutoEndExecution is false when every task is disabled', () => {
    expect(
      shouldAutoEndExecution(
        {
          tasks: [{ id: 'a', title: 'A', durationMinutes: 30, disabled: true }],
          anchor: startAnchor,
        },
        new Date('2026-07-18T20:00:00.000Z'),
      ),
    ).toBe(false)
  })

  it('prepareGroupForExecution flips to Starts and captures intended end', () => {
    const endAnchor: StackAnchor = {
      kind: 'end',
      at: '2026-07-18T10:30:00.000Z',
    }
    const now = new Date('2026-07-18T09:00:00.000Z')
    const next = prepareGroupForExecution(
      { id: 'g', tasks, anchor: endAnchor },
      now,
    )
    expect(next.anchor).toEqual({ ...startAnchor, pinned: true })
    expect(next.intendedEndAt).toBe('2026-07-18T10:30:00.000Z')
  })

  it('prepareGroupForExecution places a stale-day anchor onto today', () => {
    // Eligibility uses today; auto-end uses stored times — without remapping,
    // Start would immediately auto-end.
    const now = new Date(2026, 6, 18, 9, 15, 0)
    const stale: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 10, 9, 0, 0).toISOString(),
    }
    const next = prepareGroupForExecution({ id: 'g', tasks, anchor: stale }, now)
    expect(next.anchor).toEqual({
      kind: 'start',
      at: new Date(2026, 6, 18, 9, 0, 0).toISOString(),
      pinned: true,
    })
    expect(next.intendedEndAt).toBe(
      new Date(2026, 6, 18, 10, 30, 0).toISOString(),
    )
    expect(shouldAutoEndExecution(next, now)).toBe(false)
  })

  it('prepareGroupForExecution keeps a still-running overnight occurrence', () => {
    // Starts-anchored stack Sep 18 22:00 → Sep 19 00:30; starting the run at
    // 00:15 must pin that stored occurrence, not copy 22:00 onto today.
    const group = {
      id: 'g',
      tasks: [
        { id: 'a', title: 'A', durationMinutes: 90 },
        { id: 'b', title: 'B', durationMinutes: 60 },
      ],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
      },
    }
    const now = new Date(2026, 6, 19, 0, 15, 0)
    expect(isGroupExecutableNow(group, now)).toBe(true)
    const next = prepareGroupForExecution(group, now)
    expect(next.anchor).toEqual({ ...group.anchor, pinned: true })
    expect(next.intendedEndAt).toBe(
      new Date(2026, 6, 19, 0, 30, 0).toISOString(),
    )
    expect(shouldAutoEndExecution(next, now)).toBe(false)
  })

  it('prepareGroupForExecution remaps an overnight anchor once the window passes', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 150 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
      },
    }
    const now = new Date(2026, 6, 19, 21, 0, 0)
    const next = prepareGroupForExecution(group, now)
    expect(next.anchor).toEqual({
      kind: 'start',
      at: new Date(2026, 6, 19, 22, 0, 0).toISOString(),
      pinned: true,
    })
  })

  it('infers an end-anchored overnight occurrence after midnight', () => {
    const overnightTasks = [
      { id: 'a', title: 'A', durationMinutes: 600 },
    ]
    const endAnchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 19, 8, 0, 0).toISOString(),
    }
    const now = new Date(2026, 6, 19, 1, 0, 0)
    const occurrence = occurrenceAnchorForNow(
      overnightTasks,
      endAnchor,
      now,
    )
    expect(occurrence.kind).toBe('end')
    expect(new Date(occurrence.at).getDate()).toBe(19)

    const prepared = prepareGroupForExecution(
      { id: 'g', tasks: overnightTasks, anchor: endAnchor },
      now,
    )
    expect(prepared.anchor).toEqual({
      kind: 'start',
      at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
      pinned: true,
    })
    expect(prepared.intendedEndAt).toBe(
      new Date(2026, 6, 19, 8, 0, 0).toISOString(),
    )
  })

  it('infers tomorrow for an end-anchored template after today\'s occurrence', () => {
    const shortTasks = [{ id: 'a', title: 'A', durationMinutes: 150 }]
    const endAnchor: StackAnchor = {
      kind: 'end',
      at: new Date(2026, 6, 20, 8, 0, 0).toISOString(),
    }
    const occurrence = occurrenceAnchorForNow(
      shortTasks,
      endAnchor,
      new Date(2026, 6, 20, 23, 0, 0),
    )
    expect(occurrence.kind).toBe('end')
    expect(new Date(occurrence.at).getDate()).toBe(21)
    expect(new Date(occurrence.at).getHours()).toBe(8)
  })

  it('infers the next start occurrence after today\'s restart window passes', () => {
    const shortTasks = [{ id: 'a', title: 'A', durationMinutes: 30 }]
    const startAnchor: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 20, 22, 0, 0).toISOString(),
    }
    const occurrence = occurrenceAnchorForNow(
      shortTasks,
      startAnchor,
      new Date(2026, 6, 20, 23, 40, 0),
    )
    expect(occurrence.kind).toBe('start')
    expect(new Date(occurrence.at).getDate()).toBe(21)
    expect(new Date(occurrence.at).getHours()).toBe(22)
  })

  it('keeps a pinned ended occurrence restartable through the same one-hour grace', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 600 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
        pinned: true,
      },
    }
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 8, 59, 0))).toBe(true)
    expect(isGroupExecutableNow(group, new Date(2026, 6, 19, 8, 59, 0))).toBe(true)
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 9, 0, 0))).toBe(true)
    expect(isGroupExecutableNow(group, new Date(2026, 6, 19, 9, 0, 0))).toBe(true)
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 9, 0, 1))).toBe(false)
    expect(isGroupExecutableNow(group, new Date(2026, 6, 19, 9, 0, 1))).toBe(false)
  })

  it('ignores an expired pin when inferring the next evening occurrence', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 600 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
        pinned: true,
      },
    }
    const now = new Date(2026, 6, 19, 21, 30, 0)
    expect(isGroupExecutableNow(group, now)).toBe(true)
    const occurrence = occurrenceAnchorForNow(group.tasks, group.anchor, now)
    expect(occurrence.pinned).toBeUndefined()
    expect(new Date(occurrence.at).getDate()).toBe(19)
  })

  it('keeps an empty pinned group current until it has an end to expire against', () => {
    const group = {
      id: 'g',
      tasks: [],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
        pinned: true,
      },
    }
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 24, 12, 0, 0))).toBe(true)
  })

  it('keeps a manually pinned future occurrence from floating back to today', () => {
    const template: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
    }
    const pinned = pinAnchorOnDay(template, new Date(2026, 6, 22, 12, 0, 0))
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 600 }],
      anchor: pinned,
    }
    expect(new Date(pinned.at).getDate()).toBe(22)
    expect(new Date(pinned.at).getHours()).toBe(22)
    expect(isGroupExecutableNow(group, new Date(2026, 6, 19, 21, 30, 0))).toBe(false)
    expect(isGroupExecutableNow(group, new Date(2026, 6, 22, 21, 30, 0))).toBe(true)
  })

  it('unpins back to a clock-time template and toggle preserves a pin', () => {
    const pinned: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
      pinned: true,
    }
    expect(unpinAnchor(pinned)).toEqual({
      kind: 'start',
      at: pinned.at,
    })
    expect(toggleAnchorPreservingStack(pinned, 600)).toEqual({
      kind: 'end',
      at: new Date(2026, 6, 19, 8, 0, 0).toISOString(),
      pinned: true,
    })
  })

  it('keeps a pinned live run current beyond the inactive restart grace', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 600 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
        pinned: true,
      },
      intendedEndAt: new Date(2026, 6, 19, 8, 0, 0).toISOString(),
    }
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 12, 0, 0))).toBe(true)
    expect(
      occurrenceAnchorForNow(
        group.tasks,
        group.anchor,
        new Date(2026, 6, 19, 12, 0, 0),
        group.intendedEndAt,
      ),
    ).toEqual(group.anchor)
    expect(
      prepareGroupForExecution(group, new Date(2026, 6, 19, 12, 0, 0)),
    ).toBe(group)
    const ended = { ...group }
    delete (ended as { intendedEndAt?: string }).intendedEndAt
    expect(isAnchorPinCurrent(ended, new Date(2026, 6, 19, 12, 0, 0))).toBe(false)
  })

  it('keeps a back-dated pin current until unpinned', () => {
    const template: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 18, 9, 0, 0).toISOString(),
    }
    const now = new Date(2026, 6, 24, 12, 0, 0)
    const pinned = pinAnchorOnDay(template, new Date(2026, 6, 22), now)
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: pinned,
    }
    expect(isAnchorPinCurrent(group, now)).toBe(true)
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 28, 12, 0, 0))).toBe(
      true,
    )
    const occurrence = occurrenceAnchorForNow(group.tasks, pinned, now)
    expect(new Date(occurrence.at).getDate()).toBe(22)
    expect(occurrence.pinned).toBe(true)
  })

  it('still expires a pin placed before its occurrence ended', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 19, 9, 0, 0).toISOString(),
        pinned: true,
        pinnedAt: new Date(2026, 6, 19, 8, 0, 0).toISOString(),
      },
    }
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 10, 30, 0))).toBe(
      true,
    )
    expect(isAnchorPinCurrent(group, new Date(2026, 6, 19, 11, 0, 1))).toBe(
      false,
    )
  })

  it('stamps pinnedAt on manual pins and strips it on unpin', () => {
    const template: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
    }
    const pinnedAt = new Date(2026, 6, 24, 12, 0, 0)
    const pinned = pinAnchorOnDay(template, new Date(2026, 6, 22), pinnedAt)
    expect(pinned.pinnedAt).toBe(pinnedAt.toISOString())
    expect(unpinAnchor(pinned)).toEqual({ kind: 'start', at: pinned.at })
  })

  it('flags pinning an already-expired occurrence day as back-dated', () => {
    const dayTasks = [{ id: 'a', title: 'A', durationMinutes: 60 }]
    const anchor: StackAnchor = {
      kind: 'start',
      at: new Date(2026, 6, 19, 9, 0, 0).toISOString(),
    }
    const now = new Date(2026, 6, 24, 12, 0, 0)
    expect(
      isBackDatedPinDay(dayTasks, anchor, new Date(2026, 6, 22), now),
    ).toBe(true)
    // Even today's already-ended occurrence counts as back-dated.
    expect(
      isBackDatedPinDay(dayTasks, anchor, new Date(2026, 6, 24), now),
    ).toBe(true)
    expect(
      isBackDatedPinDay(dayTasks, anchor, new Date(2026, 6, 25), now),
    ).toBe(false)
    // An empty group has no end to expire against, so nothing is back-dated.
    expect(isBackDatedPinDay([], anchor, new Date(2026, 6, 22), now)).toBe(
      false,
    )
  })

  it('projects and unpins an expired pin', () => {
    const now = new Date(2026, 6, 19, 12, 0, 0)
    const expired = createBlockGroup({
      id: 'expired',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 30 }],
      anchor: {
        kind: 'start',
        at: new Date(2026, 6, 18, 9, 0, 0).toISOString(),
        pinned: true,
      },
    })
    const [projected] = projectGroupsForCurrentOccurrence([expired], now)
    expect(projected!.anchor.pinned).toBeUndefined()
  })

  it('projects unpinned groups onto the inferred occurrence rather than a stored date', () => {
    const now = new Date(2026, 6, 20, 23, 0, 0)
    const floating = createBlockGroup({
      id: 'floating',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 150 }],
      anchor: {
        kind: 'end',
        at: new Date(2026, 6, 20, 8, 0, 0).toISOString(),
      },
    })
    const [projected] = projectGroupsForCurrentOccurrence([floating], now)
    expect(projected).not.toBe(floating)
    expect(new Date(projected!.anchor.at).getDate()).toBe(21)
    expect(new Date(projected!.anchor.at).getHours()).toBe(8)
    expect(projected!.anchor.pinned).toBeUndefined()
  })

  it('resolves calendar actions to the inferred anchor and stack day', () => {
    const group = createBlockGroup({
      id: 'floating',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 600 }],
      anchor: {
        kind: 'end',
        at: new Date(2026, 6, 20, 8, 0, 0).toISOString(),
      },
    })
    const target = resolveCalendarActionTarget(
      group,
      new Date(2026, 6, 20, 23, 0, 0),
    )
    expect(new Date(target.anchor.at).getDate()).toBe(21)
    expect(new Date(target.anchor.at).getHours()).toBe(8)
    expect(target.dayKey).toBe(localDateKey(new Date(2026, 6, 20)))
  })

  it('resolves calendar actions to a current pinned day', () => {
    const group = createBlockGroup({
      id: 'pinned',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 60 }],
      anchor: {
        kind: 'start',
        at: new Date(2026, 6, 22, 9, 0, 0).toISOString(),
        pinned: true,
      },
    })
    const target = resolveCalendarActionTarget(
      group,
      new Date(2026, 6, 20, 23, 0, 0),
    )
    expect(target.anchor).toBe(group.anchor)
    expect(target.dayKey).toBe(localDateKey(new Date(2026, 6, 22)))
  })

  it('keeps current pins and executing groups concrete in current-occurrence projection', () => {
    const now = new Date(2026, 6, 20, 23, 0, 0)
    const pinned = createBlockGroup({
      id: 'pinned',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 150 }],
      anchor: {
        kind: 'start',
        at: new Date(2026, 6, 22, 9, 0, 0).toISOString(),
        pinned: true,
      },
    })
    const executing = createBlockGroup({
      id: 'executing',
      tasks: [{ id: 'b', title: 'B', durationMinutes: 150 }],
      anchor: {
        kind: 'start',
        at: new Date(2026, 6, 19, 22, 0, 0).toISOString(),
      },
    })
    const [projectedPinned, projectedExecuting] =
      projectGroupsForCurrentOccurrence([pinned, executing], now, 'executing')
    expect(projectedPinned).toBe(pinned)
    expect(projectedExecuting).toBe(executing)
  })

  it('prepareGroupForExecution is a no-op on a live run past midnight', () => {
    const group = {
      id: 'g',
      tasks: [{ id: 'a', title: 'A', durationMinutes: 150 }],
      anchor: {
        kind: 'start' as const,
        at: new Date(2026, 6, 18, 22, 0, 0).toISOString(),
        pinned: true,
      },
      intendedEndAt: new Date(2026, 6, 19, 0, 30, 0).toISOString(),
    }
    const next = prepareGroupForExecution(
      group,
      new Date(2026, 6, 19, 0, 45, 0),
    )
    expect(next).toBe(group)
  })

  it('prepareGroupForExecution keeps an existing intendedEndAt', () => {
    const next = prepareGroupForExecution(
      {
        id: 'g',
        tasks,
        anchor: startAnchor,
        intendedEndAt: '2026-07-18T11:00:00.000Z',
      },
      new Date('2026-07-18T09:00:00.000Z'),
    )
    expect(next.intendedEndAt).toBe('2026-07-18T11:00:00.000Z')
  })

  it('getStackEndStatus reports late, early, and on-time', () => {
    const delayed = applyGotDelayed(
      { id: 'g', tasks, anchor: startAnchor },
      new Date('2026-07-18T09:17:00.000Z'),
    )!
    const withIntent = {
      ...delayed,
      intendedEndAt: '2026-07-18T10:30:00.000Z',
    }
    const late = getStackEndStatus(
      withIntent,
      new Date('2026-07-18T12:00:00.000Z'),
    )
    expect(late).toMatchObject({ kind: 'late', delayedMinutes: 15 })

    expect(
      getStackEndStatus(
        { tasks, anchor: startAnchor, intendedEndAt: '2026-07-18T10:30:00.000Z' },
        new Date('2026-07-18T12:00:00.000Z'),
      ),
    ).toMatchObject({ kind: 'on-time' })

    expect(
      getStackEndStatus(
        {
          tasks,
          anchor: startAnchor,
          intendedEndAt: '2026-07-18T11:00:00.000Z',
        },
        new Date('2026-07-18T12:00:00.000Z'),
      ),
    ).toMatchObject({ kind: 'early', earlyMinutes: 30 })

    expect(
      getStackDelayOverrun(
        { tasks, anchor: startAnchor, intendedEndAt: '2026-07-18T10:30:00.000Z' },
        new Date('2026-07-18T12:00:00.000Z'),
      ),
    ).toBeNull()
  })

  it('marks stack boundary day offsets relative to the reference day', () => {
    const lateStart = new Date(2026, 6, 18, 23, 0, 0)
    const overnight = {
      tasks: [{ id: 'a', title: 'Late', durationMinutes: 120 }],
      anchor: { kind: 'start' as const, at: lateStart.toISOString() },
    }
    // While the run is still on its start day, the end is tomorrow (+1).
    expect(
      stackBoundaryDayOffsets(overnight, new Date(2026, 6, 18, 23, 30, 0)),
    ).toEqual({ start: 0, end: 1 })
    // After midnight the end is this morning — the start moves to yesterday.
    expect(
      stackBoundaryDayOffsets(overnight, new Date(2026, 6, 19, 0, 30, 0)),
    ).toEqual({ start: -1, end: 0 })

    const earlyEnd = new Date(2026, 6, 19, 1, 0, 0)
    expect(
      stackBoundaryDayOffsets(
        {
          tasks: [{ id: 'a', title: 'Early', durationMinutes: 120 }],
          anchor: { kind: 'end' as const, at: earlyEnd.toISOString() },
        },
        new Date(2026, 6, 19, 12, 0, 0),
      ),
    ).toEqual({ start: -1, end: 0 })

    // A same-day stack carries no offsets.
    const midday = new Date(2026, 6, 19, 12, 0, 0)
    expect(
      stackBoundaryDayOffsets(
        {
          tasks: [{ id: 'a', title: 'Midday', durationMinutes: 60 }],
          anchor: { kind: 'start' as const, at: midday.toISOString() },
        },
        new Date(2026, 6, 19, 13, 0, 0),
      ),
    ).toEqual({ start: 0, end: 0 })

    // Offsets grow past ±1 for occurrences several days from the reference.
    const future = new Date(2026, 6, 21, 23, 0, 0)
    expect(
      stackBoundaryDayOffsets(
        {
          tasks: [{ id: 'a', title: 'Future', durationMinutes: 120 }],
          anchor: { kind: 'start' as const, at: future.toISOString() },
        },
        new Date(2026, 6, 18, 12, 0, 0),
      ),
    ).toEqual({ start: 3, end: 4 })

    // No active tasks means no offsets at all.
    expect(
      stackBoundaryDayOffsets(
        {
          tasks: [
            { id: 'a', title: 'Off', durationMinutes: 60, disabled: true },
          ],
          anchor: { kind: 'start' as const, at: midday.toISOString() },
        },
        new Date(2026, 6, 19, 13, 0, 0),
      ),
    ).toBeNull()
  })

  it('stackOccupiedLocalDays covers every local day the stack touches', () => {
    const start = new Date(2026, 6, 18, 22, 0, 0)
    const days = stackOccupiedLocalDays({
      tasks: [{ id: 'a', title: 'Late', durationMinutes: 180 }],
      anchor: { kind: 'start', at: start.toISOString() },
    })
    expect(days).not.toBeNull()
    expect(days!.first.getTime()).toBe(
      startOfLocalDay(new Date(2026, 6, 18)).getTime(),
    )
    expect(days!.last.getTime()).toBe(
      startOfLocalDay(new Date(2026, 6, 19)).getTime(),
    )
  })

  it('endRunAlarmNotice warns the owner only while enabled alarms remain', () => {
    expect(
      endRunAlarmNotice({
        isOwner: true,
        ownerPlatform: 'ios',
        enabledUpcomingCount: 2,
        upcomingCount: 3,
      }),
    ).toBe('End this run? Alarms for this run will turn off.')
    expect(
      endRunAlarmNotice({
        isOwner: true,
        ownerPlatform: 'ios',
        enabledUpcomingCount: 0,
        upcomingCount: 3,
      }),
    ).toBeNull()
  })

  it('endRunAlarmNotice warns a non-owner about the iOS owner device', () => {
    expect(
      endRunAlarmNotice({
        isOwner: false,
        ownerPlatform: 'ios',
        ownerLabel: "Phoebe's iPhone",
        enabledUpcomingCount: 0,
        upcomingCount: 2,
      }),
    ).toBe(
      "End this run? Alarms may still be scheduled on Phoebe's iPhone.",
    )
    expect(
      endRunAlarmNotice({
        isOwner: false,
        ownerPlatform: 'ios',
        enabledUpcomingCount: 0,
        upcomingCount: 0,
      }),
    ).toBeNull()
  })

  it('endRunAlarmNotice falls back to a generic owner and describes open-browser web alarms', () => {
    expect(
      endRunAlarmNotice({
        isOwner: false,
        ownerPlatform: 'ios',
        enabledUpcomingCount: 0,
        upcomingCount: 1,
      }),
    ).toBe(
      'End this run? Alarms may still be scheduled on the device that started this run.',
    )
    expect(
      endRunAlarmNotice({
        isOwner: false,
        ownerPlatform: undefined,
        enabledUpcomingCount: 0,
        upcomingCount: 1,
      }),
    ).toBe(
      'End this run? Alarms may still be scheduled on the device that started this run.',
    )
    expect(
      endRunAlarmNotice({
        isOwner: false,
        ownerPlatform: 'web',
        enabledUpcomingCount: 0,
        upcomingCount: 2,
      }),
    ).toBe(
      'End this run? Alarms may still ring in the browser that started this run while it remains open.',
    )
  })
})

describe('commit-day keying', () => {
  const COMMITTED_DAYS_KEY = 'time-blocking.committed-days'
  let store: Map<string, string>

  beforeEach(() => {
    store = new Map()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
        removeItem: (key: string) => {
          store.delete(key)
        },
        clear: () => {
          store.clear()
        },
      },
    })
  })

  afterEach(() => {
    store.clear()
  })

  it('keys by local calendar date', () => {
    const d = new Date(2026, 6, 18, 23, 30, 0)
    expect(localDateKey(d)).toBe('2026-07-18')
    expect(localDateKey('not-a-date')).toBe('')
  })

  it('tracks committed days in localStorage', () => {
    expect(hasCommittedOnDay('2026-07-18')).toBe(false)
    markCommittedDay('2026-07-18')
    markCommittedDay('2026-07-18')
    markCommittedDay('')
    expect(hasCommittedOnDay('2026-07-18')).toBe(true)
    expect(loadCommittedDays()).toEqual(['2026-07-18'])
    expect(store.get(COMMITTED_DAYS_KEY)).toBe(
      JSON.stringify(['2026-07-18']),
    )
  })
})

describe('moveGroupInList', () => {
  const groups = [
    createBlockGroup({ id: 'a', name: 'A' }),
    createBlockGroup({ id: 'b', name: 'B' }),
    createBlockGroup({ id: 'c', name: 'C' }),
  ]

  it('moves the last group up', () => {
    expect(moveGroupInList(groups, 'c', 'up').map((g) => g.id)).toEqual([
      'a',
      'c',
      'b',
    ])
  })

  it('moves a middle group down into the last slot', () => {
    expect(moveGroupInList(groups, 'b', 'down').map((g) => g.id)).toEqual([
      'a',
      'c',
      'b',
    ])
  })

  it('is a no-op at the ends', () => {
    expect(moveGroupInList(groups, 'a', 'up')).toBe(groups)
    expect(moveGroupInList(groups, 'c', 'down')).toBe(groups)
  })
})

describe('applyTaskEditPreview', () => {
  function previewGroup(taskOverrides: Partial<Task> = {}): BlockGroup {
    return createBlockGroup({
      id: 'g1',
      tasks: [
        createTask({ id: 't1', title: 'Original', durationMinutes: 30, ...taskOverrides }),
      ],
    })
  }

  it('returns the same array when there is no preview', () => {
    const groups = [previewGroup()]
    expect(applyTaskEditPreview(groups, null)).toBe(groups)
  })

  it('leaves non-matching groups and tasks untouched by identity', () => {
    const other = createBlockGroup({
      id: 'g2',
      tasks: [createTask({ id: 't9', title: 'Other', durationMinutes: 10 })],
    })
    const target = createBlockGroup({
      id: 'g1',
      tasks: [
        createTask({ id: 't1', title: 'Edited', durationMinutes: 30 }),
        createTask({ id: 't2', title: 'Neighbor', durationMinutes: 15 }),
      ],
    })
    const groups = [other, target]
    const result = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'New title',
      durationMinutes: 45,
    })
    expect(result[0]).toBe(other)
    expect(result[1]!.tasks[1]).toBe(target.tasks[1])
    // A preview keyed at an unknown group changes nothing at all.
    const missing = applyTaskEditPreview(groups, {
      groupId: 'nope',
      taskId: 't1',
      title: 'New title',
      durationMinutes: 45,
    })
    expect(missing[0]).toBe(other)
    expect(missing[1]).toBe(target)
  })

  it('overlays title and duration while preserving identity and other flags', () => {
    const groups = [
      previewGroup({ disabled: true, note: 'remember this' }),
    ]
    const result = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Edited title',
      durationMinutes: 45,
    })
    expect(result[0]!.tasks[0]).toMatchObject({
      id: 't1',
      title: 'Edited title',
      durationMinutes: 45,
      disabled: true,
      note: 'remember this',
    })
  })

  it('keeps the delay flag only when the preview marks the block empty', () => {
    // The keepDelay rule: a delay spacer survives editing as a delay only
    // while the editor still treats it as an empty block.
    const groups = [previewGroup({ empty: true, delay: true })]
    const keptEmpty = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Delay',
      durationMinutes: 15,
      empty: true,
    })
    expect(keptEmpty[0]!.tasks[0]).toMatchObject({ empty: true, delay: true })

    const madeReal = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Now a real block',
      durationMinutes: 15,
    })
    const task = madeReal[0]!.tasks[0]!
    expect(task).not.toHaveProperty('empty')
    expect(task).not.toHaveProperty('delay')
  })

  it('marks a plain block empty when the preview says empty', () => {
    const groups = [previewGroup()]
    const result = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Spacer',
      durationMinutes: 10,
      empty: true,
    })
    const task = result[0]!.tasks[0]!
    expect(task).toMatchObject({ empty: true })
    // A plain block previewed as empty does not become a delay.
    expect(task).not.toHaveProperty('delay')
  })

  it('drops the empty flag from a non-delay empty block when the preview omits it', () => {
    const groups = [previewGroup({ empty: true })]
    const result = applyTaskEditPreview(groups, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Real now',
      durationMinutes: 10,
    })
    expect(result[0]!.tasks[0]).not.toHaveProperty('empty')
  })

  it('rebuilds color purely from the preview', () => {
    // The preview is the whole truth for color: an originally colored block
    // loses its color when the preview carries none, and an uncolored block
    // gains the previewed one.
    const colored = [previewGroup({ color: '#c23d3d' })]
    const stripped = applyTaskEditPreview(colored, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Edited',
      durationMinutes: 30,
    })
    expect(stripped[0]!.tasks[0]).not.toHaveProperty('color')

    const plain = [previewGroup()]
    const painted = applyTaskEditPreview(plain, {
      groupId: 'g1',
      taskId: 't1',
      title: 'Edited',
      durationMinutes: 30,
      color: '#3d69c2',
    })
    expect(painted[0]!.tasks[0]).toMatchObject({ color: '#3d69c2' })
  })
})

describe('local input/time values', () => {
  // These helpers convert between ISO instants and <input type="datetime-local">
  // wall-clock strings, so every expectation is built from local-time Date
  // constructors — the literals below hold in any machine timezone.
  const localAfternoon = new Date(2026, 6, 18, 14, 30, 0, 0)
  const afternoonIso = localAfternoon.toISOString()

  it('formats an ISO instant as a datetime-local string in local time', () => {
    expect(toLocalInputValue(afternoonIso)).toBe('2026-07-18T14:30')
  })

  it('round-trips a non-midnight local time through the input value', () => {
    const iso = fromLocalInputValue('2026-07-18T14:30')
    expect(toLocalInputValue(iso)).toBe('2026-07-18T14:30')
    expect(new Date(iso).getTime()).toBe(localAfternoon.getTime())
  })

  it('returns an empty string for an unparseable instant', () => {
    expect(toLocalInputValue('not-a-date')).toBe('')
    expect(toLocalTimeValue('not-a-date')).toBe('')
  })

  it('formats an ISO instant as HH:mm in local time', () => {
    expect(toLocalTimeValue(afternoonIso)).toBe('14:30')
  })

  it('applies HH:mm onto the base date, keeping the day and zeroing seconds', () => {
    const baseIso = new Date(2026, 6, 18, 14, 30, 45, 0).toISOString()
    const result = fromLocalTimeValue('09:15', baseIso)
    expect(toLocalInputValue(result)).toBe('2026-07-18T09:15')
    expect(new Date(result).getSeconds()).toBe(0)
    // Round-trip through the time input.
    expect(toLocalTimeValue(result)).toBe('09:15')
  })

  it('returns the base ISO unchanged for malformed or out-of-range times', () => {
    const baseIso = new Date(2026, 6, 18, 14, 30, 0, 0).toISOString()
    expect(fromLocalTimeValue('25:00', baseIso)).toBe(baseIso)
    expect(fromLocalTimeValue('12:60', baseIso)).toBe(baseIso)
    expect(fromLocalTimeValue('not-a-time', baseIso)).toBe(baseIso)
    expect(fromLocalTimeValue('', baseIso)).toBe(baseIso)
  })

  it('returns the base ISO unchanged when the base itself is unparseable', () => {
    expect(fromLocalTimeValue('09:15', 'not-a-date')).toBe('not-a-date')
  })
})
