import { useEffect, useState } from 'react'
import { deviceClockFormat, formatClockTime } from '../../lib/clockFormat'

/**
 * Shared helpers for the interactive miniatures in "How Time Block works".
 * The demos are self-contained mocks: they reuse the app's global class
 * names for visual fidelity but own their tiny state and never touch real
 * plan data.
 */

let demoIdCounter = 0
export function nextDemoId(): string {
  demoIdCounter += 1
  return `demo-${demoIdCounter}`
}

const DEMO_CLOCK_FORMAT = deviceClockFormat()

export function demoTime(date: Date): string {
  return formatClockTime(date, DEMO_CLOCK_FORMAT)
}

/** Ticking clock for live-feeling demos. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/** Build an ISO string for a fixed demo date at a wall-clock time. */
export function demoIso(hours: number, minutes = 0, base?: Date): string {
  const d = base ? new Date(base) : new Date()
  d.setHours(hours, minutes, 0, 0)
  return d.toISOString()
}

/** Shift an ISO wall-clock time by minutes, returning a new ISO string. */
export function shiftIsoMinutes(iso: string, minutes: number): string {
  const d = new Date(iso)
  d.setMinutes(d.getMinutes() + minutes)
  return d.toISOString()
}
