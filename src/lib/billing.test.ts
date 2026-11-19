import { describe, expect, it } from 'vitest'
import {
  emptyUsage,
  incrementUsage,
  monthKeyOf,
  normalizeBilling,
  normalizeUsage,
  shouldPromptUpgrade,
  FREE_RUN_LIMIT,
} from './billing'

const NOW = new Date('2026-03-15T12:00:00')

describe('usage meter', () => {
  it('increments within the same month', () => {
    let u = emptyUsage(NOW)
    u = incrementUsage(u, NOW)
    u = incrementUsage(u, NOW)
    expect(u).toEqual({ monthKey: '2026-03', runs: 2 })
  })

  it('resets on month rollover', () => {
    const u = incrementUsage({ monthKey: '2026-02', runs: 15 }, NOW)
    expect(u).toEqual({ monthKey: '2026-03', runs: 1 })
  })

  it('normalizes stored usage — resets stale months, floors junk', () => {
    expect(normalizeUsage({ monthKey: '2026-03', runs: 7 }, NOW)).toEqual({
      monthKey: '2026-03',
      runs: 7,
    })
    expect(normalizeUsage({ monthKey: '2025-01', runs: 99 }, NOW).runs).toBe(0)
    expect(normalizeUsage(undefined, NOW).runs).toBe(0)
    expect(normalizeUsage({ monthKey: '2026-03', runs: -3 }, NOW).runs).toBe(0)
  })
})

describe('shouldPromptUpgrade', () => {
  it('prompts past the free limit, never under pro', () => {
    const over = { monthKey: monthKeyOf(NOW), runs: FREE_RUN_LIMIT + 1 }
    expect(shouldPromptUpgrade(over, {})).toBe(true)
    expect(shouldPromptUpgrade(over, { pro: true })).toBe(false)
    expect(
      shouldPromptUpgrade({ monthKey: monthKeyOf(NOW), runs: FREE_RUN_LIMIT }, {}),
    ).toBe(false)
  })

  it('normalizes billing claims', () => {
    expect(normalizeBilling({ pro: true })).toEqual({ pro: true })
    expect(normalizeBilling({ pro: 'yes' })).toEqual({ pro: false })
    expect(normalizeBilling(null)).toEqual({})
  })
})
