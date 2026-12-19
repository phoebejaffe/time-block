import { describe, expect, it } from 'vitest'
import {
  calendarEventDescription,
  canUpdateCalendar,
  hasPushedGroupOnDay,
  hasPushedTaskOnDay,
  isPushUnchanged,
  isTaskPushUnchanged,
  mergePushedEvents,
  normalizePushedEvents,
  pickLoveEmoji,
  prunePushedEvents,
  stackPushFingerprint,
  timeblockEventDescription,
  upsertPushSnapshot,
  type PushedEvent,
} from './pushedEvents'

describe('pushedEvents', () => {
  const pushedEvent = (
    eventId: string,
    overrides: Partial<PushedEvent> = {},
  ): PushedEvent => ({
    calendarId: 'cal',
    eventId,
    taskId: `task-${eventId}`,
    groupId: 'group',
    dayKey: '2026-12-17',
    pushedAt: new Date().toISOString(),
    ...overrides,
  })

  it('prunes events older than about a month', () => {
    const now = Date.parse('2026-07-18T12:00:00.000Z')
    const events: PushedEvent[] = [
      {
        calendarId: 'cal',
        eventId: 'old',
        taskId: 't1',
        groupId: 'g1',
        dayKey: '2026-06-01',
        pushedAt: '2026-06-01T12:00:00.000Z',
      },
      {
        calendarId: 'cal',
        eventId: 'new',
        taskId: 't2',
        groupId: 'g1',
        dayKey: '2026-07-10',
        pushedAt: '2026-07-10T12:00:00.000Z',
      },
    ]
    const kept = prunePushedEvents(events, now)
    expect(kept.map((e) => e.eventId)).toEqual(['new'])
  })

  it('merges operation changes while preserving concurrent rows in the same scope', () => {
    const base = [pushedEvent('base')]
    const concurrent = pushedEvent('remote')
    const local = pushedEvent('local')

    const merged = mergePushedEvents(base, [...base, local], [
      ...base,
      concurrent,
    ])

    expect(merged.map((event) => event.eventId).sort()).toEqual([
      'base',
      'local',
      'remote',
    ])
  })

  it('removes rows the operation deleted and applies its updated row', () => {
    const deleted = pushedEvent('deleted')
    const old = pushedEvent('updated', { taskId: 'old-task' })
    const updated = {
      ...old,
      taskId: 'new-task',
      pushedAt: new Date().toISOString(),
    }
    const remote = pushedEvent('remote')

    const merged = mergePushedEvents([deleted, old], [updated], [
      deleted,
      old,
      remote,
    ])

    expect(merged).toEqual([remote, updated])
  })

  it('does not replay an unchanged base row over a newer current row', () => {
    const base = pushedEvent('same', { pushedAt: '2026-12-17T10:00:00.000Z' })
    const newer = { ...base, pushedAt: '2026-12-17T11:00:00.000Z' }
    const added = pushedEvent('added')

    const merged = mergePushedEvents([base], [base, added], [newer])

    expect(merged).toEqual([newer, added])
  })

  it('detects updatable pushes and per-block sync state', () => {
    const events: PushedEvent[] = [
      {
        calendarId: 'cal',
        eventId: 'e1',
        taskId: 'task-a',
        groupId: 'group-1',
        dayKey: '2026-07-18',
        pushedAt: new Date().toISOString(),
      },
    ]
    expect(normalizePushedEvents(events)).toHaveLength(1)
    expect(canUpdateCalendar(events, 'cal', 'group-1', '2026-07-18')).toBe(true)
    expect(canUpdateCalendar(events, 'cal', 'group-2', '2026-07-18')).toBe(false)
    expect(canUpdateCalendar(events, 'cal', 'group-1', '2026-07-19')).toBe(false)
    expect(canUpdateCalendar(events, 'other', 'group-1', '2026-07-18')).toBe(false)
    expect(hasPushedGroupOnDay(events, 'group-1', '2026-07-18')).toBe(true)
    expect(hasPushedGroupOnDay(events, 'group-2', '2026-07-18')).toBe(false)
    expect(hasPushedGroupOnDay(events, 'group-1', '2026-07-19')).toBe(false)
    expect(hasPushedTaskOnDay(events, 'task-a', '2026-07-18')).toBe(true)
    expect(hasPushedTaskOnDay(events, 'task-b', '2026-07-18')).toBe(false)
  })

  it('detects when a pushed block still matches its snapshot', () => {
    const start = new Date('2026-07-18T15:00:00.000Z')
    const end = new Date('2026-07-18T16:00:00.000Z')
    const events: PushedEvent[] = [
      {
        calendarId: 'cal',
        eventId: 'e1',
        taskId: 't1',
        groupId: 'group-1',
        dayKey: '2026-07-18',
        pushedAt: new Date().toISOString(),
      },
    ]
    const snapshots = upsertPushSnapshot(
      [],
      'cal',
      'group-1',
      '2026-07-18',
      stackPushFingerprint(
        [{ id: 't1', title: 'Focus', start, end }],
      ),
    )
    const task = { id: 't1', title: 'Focus', start, end }
    expect(
      isTaskPushUnchanged(events, snapshots, 'group-1', '2026-07-18', task),
    ).toBe(true)
    expect(
      isTaskPushUnchanged(events, snapshots, 'group-1', '2026-07-18', {
        ...task,
        title: 'Email',
      }),
    ).toBe(false)
  })

  it('produces equal fingerprints for equivalent stacks', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const task = { id: 't1', title: 'Focus', start, end }

    expect(stackPushFingerprint([task])).toBe(
      stackPushFingerprint([{ ...task }]),
    )
  })

  it('changes the fingerprint when title or duration changes', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const task = { id: 't1', title: 'Focus', start, end }
    const fingerprint = stackPushFingerprint([task])

    expect(
      stackPushFingerprint([{ ...task, title: 'Focus renamed' }]),
    ).not.toBe(fingerprint)
    expect(
      stackPushFingerprint([
        { ...task, end: new Date('2026-07-18T10:30:00.000Z') },
      ]),
    ).not.toBe(fingerprint)
  })

  it('excludes empty blocks from stack fingerprint', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const mid = new Date('2026-07-18T09:30:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const active = { id: 'b', title: 'B', start: mid, end }
    const resolved = [
      { id: 'a', title: 'A', start, end: mid, empty: true as const },
      active,
    ]

    expect(stackPushFingerprint(resolved)).toBe(stackPushFingerprint([active]))
  })

  it('excludes disabled blocks from stack fingerprint', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const mid = new Date('2026-07-18T09:30:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const active = { id: 'b', title: 'B', start: mid, end }
    const resolved = [
      { id: 'a', title: 'A', start, end: mid, disabled: true as const },
      active,
    ]

    expect(stackPushFingerprint(resolved)).toBe(stackPushFingerprint([active]))
  })

  it('disables update when the stack fingerprint matches the last push', () => {
    const start = new Date('2026-07-18T15:00:00.000Z')
    const end = new Date('2026-07-18T16:00:00.000Z')
    const fingerprint = stackPushFingerprint(
      [{ id: 't1', title: 'Focus', start, end }],
    )
    const snapshots = upsertPushSnapshot(
      [],
      'cal',
      'group-1',
      '2026-07-18',
      fingerprint,
    )
    expect(isPushUnchanged(snapshots, 'cal', 'group-1', '2026-07-18', fingerprint)).toBe(
      true,
    )
    expect(
      isPushUnchanged(snapshots, 'cal', 'group-1', '2026-07-18', fingerprint + '!'),
    ).toBe(false)
    expect(isPushUnchanged(snapshots, 'other', 'group-1', '2026-07-18', fingerprint)).toBe(
      false,
    )
  })

  it('compares pushed event items semantically across legacy anchor metadata', () => {
    const start = new Date('2026-07-18T15:00:00.000Z')
    const end = new Date('2026-07-18T16:00:00.000Z')
    const fingerprint = stackPushFingerprint([
      { id: 't1', title: 'Focus', start, end },
    ])
    // Deliberate wire-compat pin: snapshots written by the old encoder carry
    // anchor metadata next to the pushed item tuples. Keep that shape explicit
    // here rather than deriving it from the current encoder.
    const legacyItems = [
      [
        't1',
        'Focus',
        '2026-07-18T15:00:00.000Z',
        '2026-07-18T16:00:00.000Z',
      ],
    ]
    const legacyStartFingerprint = JSON.stringify({
      kind: 'start',
      at: start.toISOString(),
      items: legacyItems,
    })
    const snapshots = upsertPushSnapshot(
      [],
      'cal',
      'group-1',
      '2026-07-18',
      legacyStartFingerprint,
    )

    expect(
      isPushUnchanged(snapshots, 'cal', 'group-1', '2026-07-18', fingerprint),
    ).toBe(true)

    const legacyEquivalentEndFingerprint = JSON.stringify({
      kind: 'end',
      at: end.toISOString(),
      items: legacyItems,
    })
    expect(
      isPushUnchanged(
        upsertPushSnapshot(
          [],
          'cal',
          'group-1',
          '2026-07-18',
          legacyEquivalentEndFingerprint,
        ),
        'cal',
        'group-1',
        '2026-07-18',
        fingerprint,
      ),
    ).toBe(true)
  })

  it('keeps independent snapshots per calendar on the same group/day', () => {
    const snapshots = upsertPushSnapshot(
      upsertPushSnapshot([], 'cal-a', 'group-1', '2026-07-18', 'fp-a'),
      'cal-b',
      'group-1',
      '2026-07-18',
      'fp-b',
    )
    expect(snapshots).toHaveLength(2)
    expect(isPushUnchanged(snapshots, 'cal-a', 'group-1', '2026-07-18', 'fp-a')).toBe(
      true,
    )
    expect(isPushUnchanged(snapshots, 'cal-b', 'group-1', '2026-07-18', 'fp-b')).toBe(
      true,
    )
  })

  it('stamps calendar events with a default love emoji for most users', () => {
    expect(timeblockEventDescription(null)).toBe(
      'Added via Time Block, with love ❤️',
    )
    expect(timeblockEventDescription('some-other-uid')).toBe(
      'Added via Time Block, with love ❤️',
    )
    expect(pickLoveEmoji(undefined)).toBe('❤️')
  })

  it('puts a block note above the Time Block stamp in the Google description', () => {
    expect(calendarEventDescription(null)).toBe(
      'Added via Time Block, with love ❤️',
    )
    expect(calendarEventDescription(null, '  bring keys  ')).toBe(
      'bring keys\n\nAdded via Time Block, with love ❤️',
    )
    expect(calendarEventDescription(null, '   ')).toBe(
      'Added via Time Block, with love ❤️',
    )
  })

  it('includes notes in the stack fingerprint only when present', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const withoutNote = stackPushFingerprint(
      [{ id: 't1', title: 'Focus', start, end }],
    )
    const withBlank = stackPushFingerprint(
      [{ id: 't1', title: 'Focus', start, end, note: '  ' }],
    )
    const withNote = stackPushFingerprint(
      [{ id: 't1', title: 'Focus', start, end, note: 'bring keys' }],
    )

    expect(withoutNote).toBe(withBlank)
    expect(withNote).not.toBe(withoutNote)
  })

  it('includes location in the stack fingerprint only when present', () => {
    const start = new Date('2026-07-18T09:00:00.000Z')
    const end = new Date('2026-07-18T10:00:00.000Z')
    const baseTask = { id: 't1', title: 'Focus', start, end }
    const withoutLocation = stackPushFingerprint([baseTask])
    const withNoteOnly = stackPushFingerprint([
      { ...baseTask, note: 'bring keys' },
    ])
    const withLocation = stackPushFingerprint([
      { ...baseTask, location: 'Rocketship' },
    ])
    const withBoth = stackPushFingerprint([
      { ...baseTask, note: 'bring keys', location: 'Rocketship' },
    ])
    const withBlank = stackPushFingerprint([
      { ...baseTask, location: '  ' },
    ])

    expect(withBlank).toBe(withoutLocation)
    expect(withLocation).not.toBe(withoutLocation)
    // Note and location remain independent inputs even when both are present.
    expect(withBoth).not.toBe(withLocation)
    expect(withBoth).not.toBe(withNoteOnly)
  })

  it('varies the special love emoji for allowlisted Firebase UIDs', () => {
    const uid = 'U3gTVL0CZJXNKCbtepijZfKbIE82'
    const prefix = 'Added via Time Block, with love '
    const seen = new Set<string>()
    for (let i = 0; i < 300; i++) {
      const desc = timeblockEventDescription(uid)
      expect(desc.startsWith(prefix)).toBe(true)
      const emoji = desc.slice(prefix.length)
      expect(emoji.length).toBeGreaterThan(0)
      seen.add(emoji)
    }
    expect(seen.size).toBeGreaterThan(1)
  })
})
