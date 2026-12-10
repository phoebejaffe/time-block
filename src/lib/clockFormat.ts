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
 * cramped labels ("9:05pm"). `compact` is always tight and omits ":00"
 * ("9a", "9:05p"). iOS Live Activity/widget surfaces render natively and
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
    return minutes === 0
      ? `${hour12}${suffix}`
      : `${hour12}:${String(minutes).padStart(2, '0')}${suffix}`
  }
  const text = (format === '24h' ? clock24 : clock12).format(date)
  return options?.tight ? text.replace(/\s/g, '').toLowerCase() : text
}
