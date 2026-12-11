import { describe, expect, it } from 'vitest'
import {
  CLOCK_FORMAT_OPTIONS,
  deviceClockFormat,
  formatClockTime,
  resolveClockFormat,
} from './clockFormat'
import { normalizeUserSettings } from './userSettings'

const at = (hour: number, minute = 0) => new Date(2026, 11, 10, hour, minute)

describe('formatClockTime', () => {
  it('renders 12-hour times', () => {
    expect(formatClockTime(at(9, 5), '12h')).toBe('9:05 AM')
    expect(formatClockTime(at(21), '12h')).toBe('9:00 PM')
    expect(formatClockTime(at(0, 30), '12h')).toBe('12:30 AM')
  })

  it('renders 24-hour times zero-padded', () => {
    expect(formatClockTime(at(9, 5), '24h')).toBe('09:05')
    expect(formatClockTime(at(21), '24h')).toBe('21:00')
    expect(formatClockTime(at(0, 30), '24h')).toBe('00:30')
  })

  it('renders compact times with a/p suffix', () => {
    expect(formatClockTime(at(9), 'compact')).toBe('9:00a')
    expect(formatClockTime(at(9, 5), 'compact')).toBe('9:05a')
    expect(formatClockTime(at(21, 30), 'compact')).toBe('9:30p')
    expect(formatClockTime(at(12), 'compact')).toBe('12:00p')
    expect(formatClockTime(at(0), 'compact')).toBe('12:00a')
  })

  it('tightens 12-hour labels for cramped spaces', () => {
    expect(formatClockTime(at(9, 5), '12h', { tight: true })).toBe('9:05am')
    expect(formatClockTime(at(21), '24h', { tight: true })).toBe('21:00')
  })
})

describe('resolveClockFormat', () => {
  it('returns the stored choice and falls back to the device', () => {
    for (const option of CLOCK_FORMAT_OPTIONS) {
      expect(resolveClockFormat(option)).toBe(option)
    }
    expect(resolveClockFormat(undefined)).toBe(deviceClockFormat())
  })
})

describe('normalizeUserSettings clockFormat', () => {
  it('keeps valid choices and drops invalid ones', () => {
    for (const option of CLOCK_FORMAT_OPTIONS) {
      expect(normalizeUserSettings({ clockFormat: option }).clockFormat).toBe(
        option,
      )
    }
    expect(normalizeUserSettings({ clockFormat: 'weird' }).clockFormat).toBe(
      undefined,
    )
    expect(normalizeUserSettings({}).clockFormat).toBe(undefined)
  })
})
