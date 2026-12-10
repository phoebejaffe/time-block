import { describe, expect, it } from 'vitest'
import {
  durationToken,
  parseBlockLine,
  parseBlockText,
  parseTsv,
  tasksToText,
} from './blockText'

function task(line: string) {
  return parseBlockLine(line, { defaultDurationMinutes: 30 })
}

describe('leading durations', () => {
  it.each([
    ['30 Pack lunch', 30, 'Pack lunch'],
    ['30m Pack lunch', 30, 'Pack lunch'],
    ['30 min Pack lunch', 30, 'Pack lunch'],
    ['30 minutes Pack lunch', 30, 'Pack lunch'],
    ['1h Pack lunch', 60, 'Pack lunch'],
    ['1hr Pack lunch', 60, 'Pack lunch'],
    ['2 hours Pack lunch', 120, 'Pack lunch'],
    ['1.5h Pack lunch', 90, 'Pack lunch'],
    ['1h30 Pack lunch', 90, 'Pack lunch'],
    ['1h30m Pack lunch', 90, 'Pack lunch'],
    ['1h 30m Pack lunch', 90, 'Pack lunch'],
    ['1:30 Pack lunch', 90, 'Pack lunch'],
    ['9:30 gym', 570, 'gym'],
  ])('parses %s → %im %s', (input, minutes, title) => {
    const parsed = task(input)
    expect(parsed.kind).toBe('block')
    expect(parsed.task).toMatchObject({ durationMinutes: minutes, title })
  })

  it.each([
    '30 - Pack lunch',
    '30 – Pack lunch',
    '30 — Pack lunch',
    '30: Pack lunch',
    '30· Pack lunch',
    '30, Pack lunch',
  ])('accepts separator in %s', (input) => {
    const parsed = task(input)
    expect(parsed.task).toMatchObject({
      durationMinutes: 30,
      title: 'Pack lunch',
    })
  })

  it('flags a bare duration as untitled', () => {
    const parsed = task('30')
    expect(parsed.task?.durationMinutes).toBe(30)
    expect(parsed.task?.title).toBe('Untitled')
    expect(parsed.untitled).toBe(true)
  })
})

describe('trailing durations (unit required)', () => {
  it.each([
    ['Pack lunch — 30m', 'Pack lunch', 30],
    ['Pack lunch - 30m', 'Pack lunch', 30],
    ['Pack lunch (30m)', 'Pack lunch', 30],
    ['Pack lunch [30m]', 'Pack lunch', 30],
    ['Pack lunch, 30 min', 'Pack lunch', 30],
    ['Pack lunch 30m', 'Pack lunch', 30],
    ['Email 1.5h', 'Email', 90],
    ['Read 1h30', 'Read', 90],
    ['Pushups 30m', 'Pushups', 30],
    ['Gym — 2 hours', 'Gym', 120],
  ])('parses %s → %s %im', (input, title, minutes) => {
    const parsed = task(input)
    expect(parsed.kind).toBe('block')
    expect(parsed.task).toMatchObject({ title, durationMinutes: minutes })
  })

  it.each([
    'Chapter 30',
    'Pack lunch — 30',
    'Meet at 9:30',
    'Call 555-0134',
    'Pick up kids 3pm',
    'Flight 101',
    '9-5 job',
    '30-Pack',
    '30mph wind',
    '1:75 something',
  ])('keeps %s as a title-only line', (input) => {
    const parsed = task(input)
    expect(parsed.kind).toBe('fallback')
    expect(parsed.task?.durationMinutes).toBe(30)
    expect(parsed.task?.title).toBe(input)
  })
})

describe('list decorations and modifiers', () => {
  it.each([
    '- Pack lunch',
    '• Pack lunch',
    '* Pack lunch',
    '1. Pack lunch',
    '2) Pack lunch',
    '- [ ] Pack lunch',
    '- [x] Pack lunch',
    '> Pack lunch',
  ])('strips decoration in %s', (input) => {
    expect(task(input).task?.title).toBe('Pack lunch')
  })

  it('keeps "-5 degrees" intact (no space after the dash)', () => {
    expect(task('-5 degrees').task?.title).toBe('-5 degrees')
  })

  it('strips a numbered list without eating decimal hours', () => {
    expect(task('1.5h Deep work').task?.durationMinutes).toBe(90)
  })
})

describe('spacers and disabled', () => {
  it.each([
    ['~', 'Break', 30],
    ['~15', 'Break', 15],
    ['~15 Buffer', 'Buffer', 15],
    ['~ Buffer', 'Buffer', 30],
    ['---', 'Break', 30],
    ['——', 'Break', 30],
  ])('spacer %s → %s %im', (input, title, minutes) => {
    const parsed = task(input)
    expect(parsed.kind).toBe('spacer')
    expect(parsed.task).toMatchObject({
      title,
      durationMinutes: minutes,
      empty: true,
    })
  })

  it('marks ! lines disabled', () => {
    expect(task('!30 Optional').task).toMatchObject({
      title: 'Optional',
      durationMinutes: 30,
      disabled: true,
    })
    expect(task('! 30 Optional').task?.disabled).toBe(true)
    expect(task('!~15 Buffer').task).toMatchObject({
      title: 'Buffer',
      empty: true,
      disabled: true,
    })
  })

  it('leaves "!important" as a title', () => {
    expect(task('!important call').task?.title).toBe('!important call')
  })
})

describe('parseBlockText', () => {
  it('skips blank lines and keeps order', () => {
    const parsed = parseBlockText(
      '30 Shower\n\n   \n15 Coffee\r\nPack bag — 5m',
    )
    expect(parsed.tasks).toHaveLength(3)
    expect(parsed.tasks.map((t) => t.title)).toEqual([
      'Shower',
      'Coffee',
      'Pack bag',
    ])
    expect(parsed.lines).toHaveLength(5)
    expect(parsed.lines[1].kind).toBe('skip')
  })

  it('honors a custom default duration', () => {
    const parsed = parseBlockText('Just a title', {
      defaultDurationMinutes: 10,
    })
    expect(parsed.tasks[0].durationMinutes).toBe(10)
  })
})

describe('serialization round-trip', () => {
  it('formats duration tokens', () => {
    expect(durationToken(30)).toBe('30m')
    expect(durationToken(60)).toBe('1h')
    expect(durationToken(90)).toBe('1h30m')
    expect(durationToken(45)).toBe('45m')
  })

  it('round-trips normal, empty, and disabled blocks', () => {
    const tasks = [
      { title: 'Pack lunch', durationMinutes: 30 },
      { title: 'Buffer', durationMinutes: 15, empty: true },
      { title: 'Optional', durationMinutes: 45, disabled: true },
    ]
    const text = tasksToText(tasks)
    expect(text).toBe('30m Pack lunch\n~15m Buffer\n!45m Optional')
    const reparsed = parseBlockText(text).tasks
    expect(reparsed[0]).toMatchObject({
      title: 'Pack lunch',
      durationMinutes: 30,
    })
    expect(reparsed[1]).toMatchObject({
      title: 'Buffer',
      durationMinutes: 15,
      empty: true,
    })
    expect(reparsed[2]).toMatchObject({
      title: 'Optional',
      durationMinutes: 45,
      disabled: true,
    })
  })
})

describe('parseTsv', () => {
  it('detects duration and title columns in either order', () => {
    expect(parseTsv('Pack lunch\t30')[0]).toMatchObject({
      title: 'Pack lunch',
      durationMinutes: 30,
    })
    expect(parseTsv('30\tPack lunch')[0]).toMatchObject({
      title: 'Pack lunch',
      durationMinutes: 30,
    })
  })

  it('merges extra cells into the title', () => {
    expect(parseTsv('Pack lunch\t30\tASAP')[0].title).toBe('Pack lunch ASAP')
  })

  it('falls back to line grammar for single cells', () => {
    expect(parseTsv('30 Pack lunch')[0]).toMatchObject({
      title: 'Pack lunch',
      durationMinutes: 30,
    })
  })
})
