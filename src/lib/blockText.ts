import type { Task } from './tasks'

/**
 * Free-form text → block list parsing. Each non-empty line produces at most
 * one block; a line is never rejected — text that doesn't carry a duration
 * becomes a title-only block at the default duration.
 *
 * Grammar (per line, in precedence order):
 *   1. `! ` prefix            → disabled block
 *   2. list decorations       → `- `, `• `, `* `, `1. `, `[ ]`, `> ` stripped
 *   3. pure divider (`---`)   → empty "Break" spacer at default duration
 *   4. `~` prefix             → empty spacer; rest of line parses normally
 *   5. leading duration       → `30`, `30m`, `1h`, `1.5h`, `1h30`, `1:30`,
 *                               then optional separator (- – — : · ,), then title
 *   6. trailing duration      → `Title - 30m`, `Title (30m)`, `Title 30 min`
 *                               (a unit is REQUIRED so "Chapter 30" stays a title)
 *   7. title only             → default duration, flagged 'fallback'
 */
export type ParsedBlockLine = {
  raw: string
  kind: 'block' | 'spacer' | 'fallback' | 'skip'
  task?: Omit<Task, 'id'>
  /** Line carried no title — the task will be saved as 'Untitled'. */
  untitled?: boolean
}

export type ParseBlockTextOptions = {
  defaultDurationMinutes?: number
}

const DEFAULT_MINUTES = 30
const MAX_MINUTES = 24 * 60

/** Leading duration token: H:MM | decimal/unit hours | minutes | bare number. */
const LEADING_DURATION_RE = new RegExp(
  '^' +
    '(?:' +
    // 1:30 / 9:30 → 1h30m (minutes part must stay a real minute value)
    '(\\d{1,3})\\s*[:：]\\s*(\\d{1,2})' +
    '|' +
    // 1h / 1.5h / 2 hrs / 1 hour, plus optional trailing minutes: 1h30 / 1h 30m
    '(\\d+(?:[.,]\\d+)?)\\s*h(?:rs?|ours?)?\\s*(\\d{1,3})(?:\\s*(?:m|min|mins|minutes?))?' +
    '|' +
    '(\\d+(?:[.,]\\d+)?)\\s*h(?:rs?|ours?)?' +
    '|' +
    // 30m / 30 min / 30 minutes
    '(\\d+)\\s*(?:minutes?|mins?|m)' +
    '|' +
    // bare number → minutes (whitespace/colon/·/EOL only — "30-Pack" and
    // "9-5 job" stay titles)
    '(\\d+)' +
    ')',
  'i',
)

/** Boundary characters allowed after a leading duration token. */
const LEAD_BOUNDARY_RE = /^[\s\-–—:·,]/
/**
 * Bare numbers are stricter — no hyphen boundary, so ranges stay titles;
 * a comma only counts when it isn't followed by more digits ("1,000 calls"
 * stays a title).
 */
const BARE_BOUNDARY_RE = /^[\s:·]|^,(?!\d)/

/** Trailing duration with a required unit, optionally wrapped/separated. */
const TRAILING_DURATION_RE = new RegExp(
  '^(.*?\\S)' +
    '[\\s\\-–—·,;([]*' +
    '(\\d+(?:[.,]\\d+)?)\\s*(?:' +
    'h(?:rs?|ours?)?\\s*(\\d{1,3})(?:\\s*(?:m|min|mins|minutes?))?' +
    '|h(?:rs?|ours?)?' +
    '|(m|min|mins|minutes?)' +
    ')' +
    '[\\s)\\].,;:!?]*$',
  'i',
)

const DECORATION_RES = [
  /^[-–—•*+]\s+/,
  /^\d{1,3}[.)]\s+/,
  /^\[\s*[xX ]?\s*\]\s*/,
  /^>\s*/,
]

const DIVIDER_RE = /^[-–—_=\s]{2,}$/
const SEPARATOR_RE = /^[\s]*[-–—:·,]+[\s]*/

function clampMinutes(minutes: number): number {
  return Math.max(1, Math.min(MAX_MINUTES, Math.round(minutes)))
}

function matchLeadingDuration(
  text: string,
): { minutes: number; rest: string } | null {
  const match = LEADING_DURATION_RE.exec(text)
  if (!match) return null
  const token = match[0]
  const after = text.slice(token.length)
  const bare = match[7] !== undefined
  const boundary = bare ? BARE_BOUNDARY_RE : LEAD_BOUNDARY_RE
  if (after.length > 0 && !boundary.test(after)) return null

  let minutes: number
  if (match[1] !== undefined) {
    const mm = Number(match[2])
    if (mm > 59) return null
    minutes = Number(match[1]) * 60 + mm
  } else if (match[3] !== undefined) {
    const hours = Number(match[3].replace(',', '.'))
    minutes = hours * 60 + (match[4] !== undefined ? Number(match[4]) : 0)
  } else if (match[5] !== undefined) {
    minutes = Number(match[5].replace(',', '.')) * 60
  } else {
    minutes = Number(match[6] ?? match[7])
  }

  return { minutes: clampMinutes(minutes), rest: after.replace(SEPARATOR_RE, '') }
}

function matchTrailingDuration(
  text: string,
): { title: string; minutes: number } | null {
  const match = TRAILING_DURATION_RE.exec(text)
  if (!match) return null
  const title = match[1].replace(/[\s\-–—·,;([]+$/, '').trim()
  if (!title) return null
  const amount = Number(match[2].replace(',', '.'))
  const minutes =
    match[4] !== undefined
      ? amount
      : amount * 60 + (match[3] !== undefined ? Number(match[3]) : 0)
  return { title, minutes: clampMinutes(minutes) }
}

function stripDecorations(text: string): string {
  let result = text
  for (let i = 0; i < 4; i++) {
    let changed = false
    for (const re of DECORATION_RES) {
      const next = result.replace(re, '')
      if (next !== result) {
        result = next.trimStart()
        changed = true
      }
    }
    if (!changed) break
  }
  return result
}

function makeTask(
  title: string,
  durationMinutes: number,
  flags: { empty?: boolean; disabled?: boolean },
): Omit<Task, 'id'> {
  return {
    title: title.trim() || 'Untitled',
    durationMinutes: clampMinutes(durationMinutes),
    ...(flags.empty ? { empty: true } : {}),
    ...(flags.disabled ? { disabled: true } : {}),
  }
}

export function parseBlockLine(
  line: string,
  options?: ParseBlockTextOptions,
): ParsedBlockLine {
  const raw = line
  const defaultMin = options?.defaultDurationMinutes ?? DEFAULT_MINUTES
  let text = line.trim()
  if (!text) return { raw, kind: 'skip' }

  const disabled = /^!(?=[\s\d~])/.test(text)
  if (disabled) text = text.replace(/^!/, '').trimStart()

  text = stripDecorations(text)
  if (!text) return { raw, kind: 'skip' }

  if (DIVIDER_RE.test(text)) {
    return {
      raw,
      kind: 'spacer',
      task: makeTask('Break', defaultMin, { empty: true, disabled }),
    }
  }

  const tilde = /^~+\s*(.*)$/.exec(text)
  const spacer = tilde !== null
  if (spacer) text = (tilde?.[1] ?? '').trimStart()

  const flags = { empty: spacer || undefined, disabled: disabled || undefined }

  const leading = matchLeadingDuration(text)
  if (leading) {
    const untitled = !leading.rest.trim()
    return {
      raw,
      kind: spacer ? 'spacer' : 'block',
      task: makeTask(
        untitled && spacer ? 'Break' : leading.rest,
        leading.minutes,
        flags,
      ),
      ...(untitled && !spacer ? { untitled: true } : {}),
    }
  }

  const trailing = matchTrailingDuration(text)
  if (trailing) {
    return {
      raw,
      kind: spacer ? 'spacer' : 'block',
      task: makeTask(trailing.title, trailing.minutes, flags),
    }
  }

  if (spacer) {
    return {
      raw,
      kind: 'spacer',
      task: makeTask(text || 'Break', defaultMin, flags),
    }
  }

  return {
    raw,
    kind: 'fallback',
    task: makeTask(text, defaultMin, { disabled }),
  }
}

export type ParsedBlockText = {
  lines: ParsedBlockLine[]
  tasks: Omit<Task, 'id'>[]
}

export function parseBlockText(
  text: string,
  options?: ParseBlockTextOptions,
): ParsedBlockText {
  const lines = text.split(/\r?\n/).map((line) => parseBlockLine(line, options))
  return {
    lines,
    tasks: lines.flatMap((line) => (line.task ? [line.task] : [])),
  }
}

/** Compact duration token used when serializing blocks back to text. */
export function durationToken(minutes: number): string {
  const m = Math.max(1, Math.round(minutes))
  const h = Math.floor(m / 60)
  const r = m % 60
  if (h === 0) return `${r}m`
  if (r === 0) return `${h}h`
  return `${h}h${r}m`
}

/** Serialize a task list back to the line grammar (edit-as-text round-trip). */
export function tasksToText(tasks: ReadonlyArray<Pick<Task, 'title' | 'durationMinutes' | 'empty' | 'disabled'>>): string {
  return tasks
    .map((task) => {
      const prefix = `${task.disabled ? '!' : ''}${task.empty ? '~' : ''}`
      return `${prefix}${durationToken(task.durationMinutes)} ${task.title}`
    })
    .join('\n')
}

/**
 * Tab-separated rows (spreadsheet paste): one task per row, detecting which
 * cell holds the duration vs. the title. Single-cell rows fall back to the
 * normal line grammar.
 */
export function parseTsv(
  text: string,
  options?: ParseBlockTextOptions,
): Omit<Task, 'id'>[] {
  const tasks: Omit<Task, 'id'>[] = []
  for (const row of text.split(/\r?\n/)) {
    const cells = row
      .split('\t')
      .map((cell) => cell.trim())
      .filter((cell) => cell !== '')
    if (cells.length === 0) continue
    if (cells.length === 1) {
      const parsed = parseBlockLine(cells[0], options)
      if (parsed.task) tasks.push(parsed.task)
      continue
    }
    const durationIndex = cells.findIndex(
      (cell) => matchLeadingDuration(cell)?.rest === '',
    )
    const duration =
      durationIndex >= 0
        ? matchLeadingDuration(cells[durationIndex])!.minutes
        : (options?.defaultDurationMinutes ?? DEFAULT_MINUTES)
    const title = cells
      .filter((_, index) => index !== durationIndex)
      .join(' ')
      .trim()
    tasks.push(makeTask(title, duration, {}))
  }
  return tasks
}
