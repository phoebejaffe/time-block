import { describe, expect, it } from 'vitest'
import { resolveCalendarDayOccurrences } from './calendarOccurrences'
import {
  createBlockGroup,
  createTask,
  projectGroupsForCurrentOccurrence,
} from './tasks'

function at(day: number, hours: number, minutes = 0): string {
  return new Date(2026, 6, day, hours, minutes, 0, 0).toISOString()
}

function overnightGroup(anchorAt = at(20, 22), pinned = false) {
  return createBlockGroup({
    id: 'overnight',
    tasks: [createTask({ title: 'Late', durationMinutes: 150 })],
    anchor: {
      kind: 'start' as const,
      at: anchorAt,
      ...(pinned ? { pinned: true as const } : {}),
    },
  })
}

describe('resolveCalendarDayOccurrences', () => {
  it('renders an unpinned plan only on its inferred occurrence day', () => {
    const floating = createBlockGroup({
      id: 'floating',
      tasks: [createTask({ title: 'Morning', durationMinutes: 150 })],
      anchor: { kind: 'end', at: at(20, 8) },
    })
    const now = new Date(2026, 6, 20, 23, 0, 0)
    const [occurrence] = projectGroupsForCurrentOccurrence([floating], now)

    expect(new Date(occurrence!.anchor.at).getDate()).toBe(21)
    expect(
      resolveCalendarDayOccurrences(
        [occurrence!],
        new Date(2026, 6, 20, 12),
      ).occurrences,
    ).toHaveLength(0)
    expect(
      resolveCalendarDayOccurrences(
        [occurrence!],
        new Date(2026, 6, 21, 12),
      ).occurrences,
    ).toHaveLength(1)
    expect(
      resolveCalendarDayOccurrences(
        [occurrence!],
        new Date(2026, 6, 22, 12),
      ).occurrences,
    ).toHaveLength(0)
  })

  it('shows one overnight occurrence as previous-day spillover', () => {
    const group = overnightGroup()
    const tuesday = new Date(2026, 6, 21, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([group], tuesday)

    expect(layout.occurrences).toHaveLength(1)
    expect(layout.occurrences.map((occurrence) => occurrence.anchor.at)).toEqual([
      at(20, 22),
    ])
    expect(layout.range).toEqual({
      startMinutes: -120,
      endMinutes: 30,
    })
  })

  it('shows the same overnight occurrence once on its starting day', () => {
    const group = overnightGroup()
    const monday = new Date(2026, 6, 20, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([group], monday)

    expect(layout.occurrences).toHaveLength(1)
    expect(layout.occurrences.map((occurrence) => occurrence.anchor.at)).toEqual([
      at(20, 22),
    ])
    expect(layout.range).toEqual({
      startMinutes: 22 * 60,
      endMinutes: 24 * 60 + 30,
    })
  })

  it('uses the end-anchor occurrence geometry for backward spillover', () => {
    const group = createBlockGroup({
      id: 'ends',
      tasks: [createTask({ title: 'Late', durationMinutes: 150 })],
      anchor: { kind: 'end', at: at(21, 1) },
    })
    const tuesday = new Date(2026, 6, 21, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([group], tuesday)

    expect(layout.occurrences).toHaveLength(1)
    expect(layout.occurrences.map((occurrence) => occurrence.anchor.at)).toEqual([
      at(21, 1),
    ])
    expect(layout.range).toEqual({
      startMinutes: -90,
      endMinutes: 60,
    })
  })

  it('keeps a pinned overnight occurrence concrete instead of repeating it', () => {
    const group = overnightGroup(at(20, 22), true)
    const tuesday = new Date(2026, 6, 21, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([group], tuesday)

    expect(layout.occurrences).toHaveLength(1)
    expect(layout.occurrences[0]!.anchor.at).toBe(at(20, 22))
    expect(layout.range).toEqual({
      startMinutes: -120,
      endMinutes: 30,
    })
  })

  it('renders a non-seed occurrence once another plan has opened overflow covering it', () => {
    const opener = overnightGroup()
    const early = createBlockGroup({
      id: 'early',
      tasks: [createTask({ title: 'After midnight', durationMinutes: 30 })],
      anchor: { kind: 'start', at: at(21, 0, 15), pinned: true },
    })
    const monday = new Date(2026, 6, 20, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([opener, early], monday)

    expect(
      layout.occurrences.some((occurrence) => occurrence.group.id === 'early'),
    ).toBe(true)
  })

  it('lets an occurrence revealed inside overflow extend the timeline further', () => {
    const opener = overnightGroup()
    const late = createBlockGroup({
      id: 'late',
      tasks: [createTask({ title: 'After midnight', durationMinutes: 120 })],
      anchor: { kind: 'start', at: at(21, 0, 15), pinned: true },
    })
    const monday = new Date(2026, 6, 20, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([opener, late], monday)

    expect(layout.occurrences.some((occurrence) => occurrence.group.id === 'late')).toBe(true)
    expect(layout.range?.endMinutes).toBe(26 * 60 + 15)
  })

  it('includes occurrences inside the hour-rounded overflow margin', () => {
    const opener = createBlockGroup({
      id: 'opener',
      tasks: [createTask({ title: 'Opener', durationMinutes: 40 })],
      anchor: { kind: 'start', at: at(20, 23, 30), pinned: true },
    })
    const inMargin = createBlockGroup({
      id: 'margin',
      tasks: [createTask({ title: 'Margin', durationMinutes: 15 })],
      anchor: { kind: 'start', at: at(21, 0, 30), pinned: true },
    })
    const monday = new Date(2026, 6, 20, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([opener, inMargin], monday)

    expect(layout.occurrences.some((occurrence) => occurrence.group.id === 'margin')).toBe(true)
    expect(layout.range?.endMinutes).toBe(24 * 60 + 45)
  })

  it('does not render an adjacent-day occurrence that no opened overflow reaches', () => {
    const daytime = createBlockGroup({
      id: 'daytime',
      tasks: [createTask({ title: 'Day', durationMinutes: 60 })],
      anchor: { kind: 'start', at: at(20, 12) },
    })
    const early = createBlockGroup({
      id: 'early',
      tasks: [createTask({ title: 'After midnight', durationMinutes: 30 })],
      anchor: { kind: 'start', at: at(21, 0, 15), pinned: true },
    })
    const monday = new Date(2026, 6, 20, 12, 0, 0, 0)

    const layout = resolveCalendarDayOccurrences([daytime, early], monday)

    expect(
      layout.occurrences.some((occurrence) => occurrence.group.id === 'early'),
    ).toBe(false)
    expect(layout.range).toEqual({ startMinutes: 12 * 60, endMinutes: 13 * 60 })
  })

  it('clamps long occurrences to the configured overflow horizon', () => {
    const long = createBlockGroup({
      id: 'long',
      tasks: [createTask({ title: 'Long', durationMinutes: 3 * 24 * 60 })],
      anchor: { kind: 'start', at: at(19, 22), pinned: true },
    })
    const tuesday = new Date(2026, 6, 21, 12, 0, 0, 0)

    expect(resolveCalendarDayOccurrences([long], tuesday, 1).range).toEqual({
      startMinutes: -24 * 60,
      endMinutes: 46 * 60,
    })
    expect(resolveCalendarDayOccurrences([long], tuesday, 2).range).toEqual({
      startMinutes: -26 * 60,
      endMinutes: 46 * 60,
    })
  })

  it('omits disabled groups and groups without active blocks', () => {
    const disabled = overnightGroup()
    disabled.enabled = false
    const empty = createBlockGroup({
      id: 'empty',
      tasks: [createTask({ title: 'Off', durationMinutes: 60, disabled: true })],
      anchor: { kind: 'start', at: at(20, 22) },
    })

    expect(
      resolveCalendarDayOccurrences(
        [disabled, empty],
        new Date(2026, 6, 21, 12),
      ),
    ).toEqual({ occurrences: [], range: null })
  })
})
