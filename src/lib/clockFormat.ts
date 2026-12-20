/**
 * The app-wide clock render style (Settings › Interface). `undefined` in
 * settings means "follow the device" — resolve with resolveClockFormat at
 * each render site rather than storing a resolved value.
 */
export const CLOCK_FORMAT_OPTIONS = ['12h', '24h', 'compact'] as const
export type ClockFormat = (typeof CLOCK_FORMAT_OPTIONS)[number]

const clock12 = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
  hourCycle: 'h12',
})
const clock24 = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** The style matching the OS locale — used while no choice is stored. */
export function deviceClockFormat(): ClockFormat {
  const resolved = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
  }).resolvedOptions()
  if (resolved.hour12 === true) return '12h'
  if (resolved.hour12 === false) return '24h'
  return /^h(23|24)/.test(resolved.hourCycle ?? '') ? '24h' : '12h'
}

/** Stored choice, falling back to the device locale when unset. */
export function resolveClockFormat(stored?: ClockFormat): ClockFormat {
  return stored ?? deviceClockFormat()
}

/**
 * Render a clock time. `tight` drops the meridiem space and case for
 * cramped labels ("9:05pm"). `compact` is always tight and uses a/p
 * ("9:00a", "9:05p"). iOS Live Activity/widget surfaces render natively and
 * do not honor this setting.
 */
export function formatClockTime(
  date: Date,
  format: ClockFormat,
  options?: { tight?: boolean },
): string {
  if (format === 'compact') {
    const hour24 = date.getHours()
    const minutes = date.getMinutes()
    const suffix = hour24 < 12 ? 'a' : 'p'
    const hour12 = hour24 % 12 || 12
    return `${hour12}:${String(minutes).padStart(2, '0')}${suffix}`
  }
  const text = (format === '24h' ? clock24 : clock12).format(date)
  return options?.tight ? text.replace(/\s/g, '').toLowerCase() : text
}

export type ParsedClockTime = {
  hours: number
  minutes: number
}

/**
 * Parse a complete typed clock time. While typing, minutes after a colon
 * must be two digits so `12:1` doesn't commit before `12:15` is finished;
 * `lenient` is for Enter/blur and also accepts compact digits or an hour on
 * its own. In 12-hour formats an omitted meridiem preserves the base time's
 * AM/PM for hours 1–11; a bare 12 means noon unless a suffix says otherwise.
 */
export function parseClockTimeText(
  value: string,
  format: ClockFormat,
  baseDate: Date,
  options?: { lenient?: boolean },
): ParsedClockTime | null {
  const lenient = options?.lenient === true
  let text = value.trim().toLowerCase().replace(/\s+/g, '')
  if (!text) return null

  let meridiem: 'am' | 'pm' | null = null
  const suffix = /(am|pm|a|p)$/.exec(text)?.[1]
  if (suffix) {
    meridiem = suffix.startsWith('a') ? 'am' : 'pm'
    text = text.slice(0, -suffix.length)
  }
  if (!/^\d+(?::\d+)?$/.test(text)) return null

  let hours: number
  let minutes: number
  const colonMatch = /^(\d{1,2}):(\d+)$/.exec(text)
  if (colonMatch) {
    const minuteText = colonMatch[2]
    if (minuteText.length !== 2 && !(lenient && minuteText.length === 1)) {
      return null
    }
    hours = Number(colonMatch[1])
    minutes = Number(minuteText)
  } else if (!text.includes(':')) {
    if (lenient && /^\d{1,2}$/.test(text)) {
      hours = Number(text)
      minutes = 0
    } else if (
      (lenient && /^\d{3,4}$/.test(text)) ||
      /^\d{4}$/.test(text)
    ) {
      hours = Number(text.slice(0, -2))
      minutes = Number(text.slice(-2))
    } else {
      return null
    }
  } else {
    return null
  }

  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null
  if (minutes < 0 || minutes > 59) return null

  if (meridiem) {
    if (hours < 1 || hours > 12) return null
    hours = hours % 12
    if (meridiem === 'pm') hours += 12
  } else {
    if (hours < 0 || hours > 23) return null
    if (format !== '24h' && hours >= 1 && hours <= 12) {
      if (hours === 12) {
        hours = 12
      } else {
        const baseIsPm = baseDate.getHours() >= 12
        hours += baseIsPm ? 12 : 0
      }
    }
  }

  return { hours, minutes }
}
