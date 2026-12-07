import type { RunAlarmView } from './iosAlarms'

export type ForegroundAlarmOccurrence = {
  alarm: RunAlarmView
  occurrenceKey: string
}

export function foregroundAlarmOccurrenceKey(alarm: RunAlarmView): string {
  return `${alarm.key}:${alarm.fireAt}`
}
