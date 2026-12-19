import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CalendarAutoSyncCoordinator,
  calendarAutoSyncDebounceMs,
  calendarAutoSyncKey,
  calendarAutoSyncNeedsSync,
  calendarAutoSyncTargetCalendarIds,
  hasCalendarAutoSync,
  hasUntitledCalendarSyncBlock,
  normalizeCalendarAutoSyncs,
  removeCalendarAutoSync,
  upsertCalendarAutoSync,
  type CalendarAutoSync,
} from './calendarAutoSync'
import type { PushSnapshot, PushedEvent } from './pushedEvents'

const NOW = Date.parse('2026-10-15T12:00:00.000Z')

afterEach(() => {
  vi.useRealTimers()
})

function instance(
  groupId = 'group-1',
  dayKey = '2026-10-15',
  enabledAt = '2026-10-15T11:00:00.000Z',
): CalendarAutoSync {
  return { groupId, dayKey, enabledAt }
}

function pushedEvent(calendarId: string, groupId = 'group-1', dayKey = '2026-10-15'): PushedEvent {
  return {
    calendarId,
    eventId: `event-${calendarId}`,
    taskId: 'task-1',
    groupId,
    dayKey,
    pushedAt: '2026-10-15T11:00:00.000Z',
  }
}

function snapshot(calendarId: string, fingerprint = 'fp'): PushSnapshot {
  return {
    calendarId,
    groupId: 'group-1',
    dayKey: '2026-10-15',
    fingerprint,
    savedAt: '2026-10-15T11:00:00.000Z',
  }
}

describe('normalizeCalendarAutoSyncs', () => {
  it('drops malformed rows, deduplicates by plan-day, and keeps the newest row', () => {
    const normalized = normalizeCalendarAutoSyncs(
      [
        null,
        { groupId: '', dayKey: '2026-10-15', enabledAt: '2026-10-15T10:00:00.000Z' },
        { groupId: 'group-1', dayKey: '2026-10-15', enabledAt: 'not-a-date' },
        { groupId: 'group-1', dayKey: '10/15/2026', enabledAt: '2026-10-15T10:00:00.000Z' },
        instance('group-1', '2026-10-15', '2026-10-15T10:00:00.000Z'),
        instance('group-1', '2026-10-15', '2026-10-15T11:00:00.000Z'),
        instance('group-1', '2026-10-16', '2026-10-15T10:30:00.000Z'),
      ],
      NOW,
    )

    expect(normalized).toEqual([
      instance('group-1', '2026-10-15', '2026-10-15T11:00:00.000Z'),
      instance('group-1', '2026-10-16', '2026-10-15T10:30:00.000Z'),
    ])
  })

  it('prunes rows older than push-history retention', () => {
    const recent = instance('group-1', '2026-10-15', '2026-09-15T12:00:00.000Z')
    const expired = instance('group-1', '2026-09-01', '2026-09-01T11:59:59.000Z')

    expect(normalizeCalendarAutoSyncs([recent, expired], NOW)).toEqual([recent])
  })
})

describe('calendarAutoSync collection helpers', () => {
  it('upserts one row per plan-day instance', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const initial = [instance('group-1', '2026-10-15', '2026-10-15T10:00:00.000Z')]
    const next = upsertCalendarAutoSync(
      initial,
      'group-1',
      '2026-10-15',
      '2026-10-15T11:00:00.000Z',
    )

    expect(next).toHaveLength(1)
    expect(next[0]!.enabledAt).toBe('2026-10-15T11:00:00.000Z')
    expect(hasCalendarAutoSync(next, 'group-1', '2026-10-15')).toBe(true)
  })

  it('removes only the requested plan-day instance', () => {
    const next = removeCalendarAutoSync(
      [instance('group-1', '2026-10-15'), instance('group-1', '2026-10-16')],
      'group-1',
      '2026-10-15',
    )

    expect(next).toEqual([instance('group-1', '2026-10-16')])
    expect(hasCalendarAutoSync(next, 'group-1', '2026-10-15')).toBe(false)
  })

  it('uses a key that cannot collide with ordinary id concatenation', () => {
    expect(calendarAutoSyncKey('a\nb', 'c')).not.toBe(calendarAutoSyncKey('a', 'b\nc'))
  })
})

describe('calendarAutoSyncTargetCalendarIds', () => {
  it('uses the union of snapshot and event calendars without duplicates', () => {
    expect(
      calendarAutoSyncTargetCalendarIds(
        [pushedEvent('calendar-a'), pushedEvent('calendar-b')],
        [snapshot('calendar-b'), snapshot('calendar-c')],
        'group-1',
        '2026-10-15',
      ).sort(),
    ).toEqual(['calendar-a', 'calendar-b', 'calendar-c'])
  })

  it('keeps snapshot-only calendars so an all-empty plan remains synchronized', () => {
    expect(
      calendarAutoSyncTargetCalendarIds(
        [],
        [snapshot('calendar-a')],
        'group-1',
        '2026-10-15',
      ),
    ).toEqual(['calendar-a'])
  })
})

describe('calendarAutoSyncNeedsSync', () => {
  it('is true when any target calendar lacks the current fingerprint', () => {
    expect(
      calendarAutoSyncNeedsSync(
        [snapshot('calendar-a', 'current'), snapshot('calendar-b', 'stale')],
        ['calendar-a', 'calendar-b'],
        'group-1',
        '2026-10-15',
        'current',
      ),
    ).toBe(true)
  })

  it('is false when every target calendar has the current fingerprint', () => {
    expect(
      calendarAutoSyncNeedsSync(
        [snapshot('calendar-a', 'current'), snapshot('calendar-b', 'current')],
        ['calendar-a', 'calendar-b'],
        'group-1',
        '2026-10-15',
        'current',
      ),
    ).toBe(false)
  })
})



describe('calendar auto-sync edit pacing', () => {
  it('maps content edit kinds to their write delays', () => {
    expect(calendarAutoSyncDebounceMs('text')).toBe(2_000)
    expect(calendarAutoSyncDebounceMs('number')).toBe(1_000)
    expect(calendarAutoSyncDebounceMs('instant')).toBe(0)
    expect(calendarAutoSyncDebounceMs('none')).toBeNull()
  })

  it('detects only untitled blocks that would produce calendar events', () => {
    expect(
      hasUntitledCalendarSyncBlock([
        { title: '  ' },
      ]),
    ).toBe(true)
    expect(
      hasUntitledCalendarSyncBlock([
        { title: '  ', empty: true },
        { title: '', disabled: true },
        { title: 'Named' },
      ]),
    ).toBe(false)
  })
})

describe('CalendarAutoSyncCoordinator', () => {
  function coordinator(perform: (groupId: string, dayKey: string) => Promise<void>) {
    return new CalendarAutoSyncCoordinator({ perform })
  }

  async function flushMicrotasks(rounds = 6) {
    for (let index = 0; index < rounds; index += 1) await Promise.resolve()
  }

  it('uses a trailing-edge debounce for bursts of edits', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(500)
    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(999)
    expect(perform).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)
    expect(perform).toHaveBeenCalledWith('group-1', '2026-10-15')
  })

  it('supports immediate and edit-specific automatic write delays', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15', 0)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)

    writes.queue('group-1', '2026-10-15', 2_000)
    await vi.advanceTimersByTimeAsync(1_999)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(2)
  })

  it('holds a matured automatic write while starting is blocked', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    let blocked = true
    const writes = new CalendarAutoSyncCoordinator({
      perform,
      canStart: () => !blocked,
      blockedRetryMs: 50,
    })

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(perform).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(200)
    await flushMicrotasks()
    expect(perform).not.toHaveBeenCalled()
    expect(writes.writesInFlight).toBe(0)
    expect(writes.hasPendingWork('group-1', '2026-10-15')).toBe(true)

    blocked = false
    await vi.advanceTimersByTimeAsync(50)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)
  })

  it('cancels a held automatic write before it starts', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    let blocked = true
    const writes = new CalendarAutoSyncCoordinator({
      perform,
      canStart: () => !blocked,
      blockedRetryMs: 50,
    })

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    writes.cancel('group-1', '2026-10-15')
    blocked = false
    await vi.advanceTimersByTimeAsync(200)
    await flushMicrotasks()

    expect(perform).not.toHaveBeenCalled()
    expect(writes.writesInFlight).toBe(0)
  })

  it('serializes manual writes and automatic writes for the same plan-day', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)
    let finishManual!: () => void
    const manualJob = new Promise<void>((resolve) => {
      finishManual = resolve
    })

    const manual = writes.enqueueWrite('group-1', '2026-10-15', () => manualJob)
    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(perform).not.toHaveBeenCalled()

    finishManual()
    await manual
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)
  })

  it('runs exactly one trailing sync for edits made during an in-flight write', async () => {
    vi.useFakeTimers()
    const completions: Array<() => void> = []
    const perform = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          completions.push(resolve)
        }),
    )
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(500)
    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(1)

    completions.shift()!()
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(2)

    completions.shift()!()
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(2)
  })

  it('distinguishes queued trailing work from the currently running write', async () => {
    vi.useFakeTimers()
    const completions: Array<() => void> = []
    const perform = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          completions.push(resolve)
        }),
    )
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(writes.hasPendingWork('group-1', '2026-10-15')).toBe(false)
    expect(writes.hasWork('group-1', '2026-10-15')).toBe(true)

    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(writes.hasPendingWork('group-1', '2026-10-15')).toBe(true)
    expect(writes.hasWork('group-1', '2026-10-15')).toBe(true)

    completions.shift()!()
    await flushMicrotasks()
    expect(perform).toHaveBeenCalledTimes(2)
    expect(writes.hasPendingWork('group-1', '2026-10-15')).toBe(false)
    expect(writes.hasWork('group-1', '2026-10-15')).toBe(true)

    completions.shift()!()
    await flushMicrotasks()
    expect(writes.hasPendingWork('group-1', '2026-10-15')).toBe(false)
    expect(writes.hasWork('group-1', '2026-10-15')).toBe(false)
  })

  it('does not trail a manual write that already started with the latest edit', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15')
    writes.consume('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(2_000)
    await flushMicrotasks()

    expect(perform).not.toHaveBeenCalled()
  })

  it('cancels an automatic write already queued behind a manual write', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)
    let finishManual!: () => void
    const manualJob = new Promise<void>((resolve) => {
      finishManual = resolve
    })

    const manual = writes.enqueueWrite('group-1', '2026-10-15', () => manualJob)
    writes.queue('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    writes.cancel('group-1', '2026-10-15')

    finishManual()
    await manual
    await flushMicrotasks()
    expect(perform).not.toHaveBeenCalled()
  })

  it('reports queue, write start, and write completion diagnostics', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const events: Array<[string, Record<string, unknown> | undefined]> = []
    const writes = new CalendarAutoSyncCoordinator({
      perform,
      onDiagnostic: (event, details) => events.push([event, details]),
    })

    writes.queue('group-123456789', '2026-10-15', 0)
    await vi.advanceTimersByTimeAsync(0)
    await flushMicrotasks()

    expect(events.map(([event]) => event)).toEqual([
      'queue',
      'debounce-fire',
      'write-start',
      'write-end',
    ])
    expect(events[0]?.[1]).toMatchObject({
      groupId: 'group-12',
      dayKey: '2026-10-15',
      source: 'automatic',
      debounceMs: 0,
    })
    expect(events[2]?.[1]).toMatchObject({ source: 'automatic' })
    expect(events[3]?.[1]).toMatchObject({
      source: 'automatic',
      outcome: 'success',
    })
  })

  it('cancels a pending automatic write when a manual operation takes over', async () => {
    vi.useFakeTimers()
    const perform = vi.fn(async () => {})
    const writes = coordinator(perform)

    writes.queue('group-1', '2026-10-15')
    writes.cancel('group-1', '2026-10-15')
    await vi.advanceTimersByTimeAsync(2_000)
    await flushMicrotasks()

    expect(perform).not.toHaveBeenCalled()
  })
})
