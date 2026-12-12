import { describe, expect, it } from 'vitest'
import {
  CHANGELOG_DAY_SPLIT_THRESHOLD,
  CHANGELOG_ENTRIES,
  changelogFingerprint,
  closeChangelog,
  groupChangelogEntries,
  isChangelogOpen,
  isChangelogUnread,
  openChangelog,
  subscribeChangelog,
  type ChangelogEntry,
} from './changelog'

const NOW = new Date(2026, 11, 10) // Dec 10, 2026 (Thursday)

function entry(
  date: string,
  kind: ChangelogEntry['kind'] = 'feature',
): ChangelogEntry {
  return { date, kind, text: `${kind} on ${date}` }
}

describe('groupChangelogEntries', () => {
  it('groups a quiet week into one "Week of" section, newest weeks first', () => {
    const sections = groupChangelogEntries(
      [entry('2026-12-09'), entry('2026-12-08'), entry('2026-11-25')],
      NOW,
    )
    expect(sections.map((s) => s.heading)).toEqual([
      'Week of Dec 7',
      'Week of Nov 23',
    ])
    expect(sections[0]!.features).toHaveLength(2)
  })

  it('splits a busy week into per-day sections', () => {
    const entries = [
      ...Array.from({ length: CHANGELOG_DAY_SPLIT_THRESHOLD - 2 }, () =>
        entry('2026-12-09'),
      ),
      entry('2026-12-10'),
      entry('2026-12-08'),
    ]
    const sections = groupChangelogEntries(entries, NOW)
    expect(sections.map((s) => s.heading)).toEqual([
      'Thu, Dec 10',
      'Wed, Dec 9',
      'Tue, Dec 8',
    ])
    expect(sections[1]!.features).toHaveLength(
      CHANGELOG_DAY_SPLIT_THRESHOLD - 2,
    )
  })

  it('separates fixes from features inside a section', () => {
    const sections = groupChangelogEntries(
      [entry('2026-12-09'), entry('2026-12-09', 'fix'), entry('2026-12-09', 'fix')],
      NOW,
    )
    expect(sections[0]!.features).toHaveLength(1)
    expect(sections[0]!.fixes).toHaveLength(2)
  })

  it('keeps entries newest-first within a section regardless of input order', () => {
    const sections = groupChangelogEntries(
      [entry('2026-12-08'), entry('2026-12-10'), entry('2026-12-09')],
      NOW,
    )
    expect(sections[0]!.features.map((f) => f.date)).toEqual([
      '2026-12-10',
      '2026-12-09',
      '2026-12-08',
    ])
  })

  it('puts Monday-through-Sunday dates in the same week', () => {
    // Dec 7 2026 is a Monday; Dec 13 is the Sunday of the same week.
    const sections = groupChangelogEntries(
      [entry('2026-12-07'), entry('2026-12-13')],
      NOW,
    )
    expect(sections).toHaveLength(1)
    expect(sections[0]!.heading).toBe('Week of Dec 7')
  })

  it('includes the year on headings outside the current year', () => {
    const sections = groupChangelogEntries([entry('2025-12-15')], NOW)
    expect(sections[0]!.heading).toBe('Week of Dec 15, 2025')
  })

  it('skips entries with malformed dates', () => {
    const sections = groupChangelogEntries(
      [entry('not-a-date'), entry('2026-12-09')],
      NOW,
    )
    expect(sections[0]!.features).toHaveLength(1)
  })
})

describe('unread marker', () => {
  it('is unread for any stored fingerprint that is not the current one', () => {
    expect(isChangelogUnread(undefined)).toBe(true)
    expect(isChangelogUnread('')).toBe(true)
    expect(isChangelogUnread('stale-fingerprint')).toBe(true)
    expect(isChangelogUnread(changelogFingerprint())).toBe(false)
  })

  it('fingerprints entry identity, not text, so copy edits do not re-dot', () => {
    const fp = changelogFingerprint()
    for (const entry of CHANGELOG_ENTRIES) {
      expect(fp).not.toContain(entry.text)
    }
    expect(fp).toContain(CHANGELOG_ENTRIES[0]!.date)
  })
})

describe('changelog open state', () => {
  it('notifies subscribers on open and close', () => {
    const seen: boolean[] = []
    const unsubscribe = subscribeChangelog(() => {
      seen.push(isChangelogOpen())
    })
    openChangelog()
    expect(isChangelogOpen()).toBe(true)
    closeChangelog()
    expect(isChangelogOpen()).toBe(false)
    unsubscribe()
    expect(seen).toEqual([true, false])
  })
})
