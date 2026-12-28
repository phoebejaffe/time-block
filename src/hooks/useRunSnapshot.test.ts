import { describe, expect, it } from 'vitest'
import { fmtLeft } from './useRunSnapshot'

describe('fmtLeft', () => {
  it('does not zero-pad minutes below one hour', () => {
    expect(fmtLeft(4 * 60_000 + 32_000)).toBe('4:32')
    expect(fmtLeft(30_000)).toBe('0:30')
  })

  it('keeps two-digit minutes and seconds when hours are present', () => {
    expect(fmtLeft(60 * 60_000 + 4 * 60_000 + 5_000)).toBe('1:04:05')
  })

  it('rounds subsecond remainders up and clamps negative values', () => {
    expect(fmtLeft(4 * 60_000 + 32_001)).toBe('4:33')
    expect(fmtLeft(-1)).toBe('0:00')
  })
})
