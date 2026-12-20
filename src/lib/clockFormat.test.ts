import { describe, expect, it } from 'vitest'
import {
  CLOCK_FORMAT_OPTIONS,
  deviceClockFormat,
  formatClockTime,
  parseClockTimeText,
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

describe('parseClockTimeText', () => {
  it('parses explicit 24-hour times only once minutes are complete', () => {
    expect(parseClockTimeText('12:15', '24h', at(22))).toEqual({
      hours: 12,
      minutes: 15,
    })
    expect(parseClockTimeText('12:1', '24h', at(22))).toBeNull()
    expect(parseClockTimeText('23:59', '24h', at(8))).toEqual({
      hours: 23,
      minutes: 59,
    })
  })

  it('resolves omitted meridiems in 12-hour formats', () => {
    expect(parseClockTimeText('12:15', '12h', at(22))).toEqual({
      hours: 12,
      minutes: 15,
    })
    expect(parseClockTimeText('12:15', '12h', at(8))).toEqual({
      hours: 12,
      minutes: 15,
    })
    expect(parseClockTimeText('9:05', '12h', at(22))).toEqual({
      hours: 21,
      minutes: 5,
    })
    expect(parseClockTimeText('9:05 am', '12h', at(22))).toEqual({
      hours: 9,
      minutes: 5,
    })
    expect(parseClockTimeText('12:15a', 'compact', at(22))).toEqual({
      hours: 0,
      minutes: 15,
    })
    expect(parseClockTimeText('12:15p', 'compact', at(8))).toEqual({
      hours: 12,
      minutes: 15,
    })
  })

  it('accepts four compact digits while typing', () => {
    expect(parseClockTimeText('1215', '24h', at(8))).toEqual({
      hours: 12,
      minutes: 15,
    })
    expect(parseClockTimeText('915', '24h', at(8))).toBeNull()
  })

  it('accepts shorthand only when finishing an edit', () => {
    expect(
      parseClockTimeText('915', '24h', at(8), { lenient: true }),
    ).toEqual({ hours: 9, minutes: 15 })
    expect(
      parseClockTimeText('12', '24h', at(8), { lenient: true }),
    ).toEqual({ hours: 12, minutes: 0 })
    expect(
      parseClockTimeText('12:5', '24h', at(8), { lenient: true }),
    ).toEqual({ hours: 12, minutes: 5 })
  })

  it('rejects impossible times', () => {
    expect(parseClockTimeText('24:00', '24h', at(8))).toBeNull()
    expect(parseClockTimeText('12:60', '24h', at(8))).toBeNull()
    expect(parseClockTimeText('13:00pm', '12h', at(8))).toBeNull()
    expect(parseClockTimeText('tomorrow', '24h', at(8))).toBeNull()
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
