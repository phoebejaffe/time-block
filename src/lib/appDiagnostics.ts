import { isIOS } from './platform'
import { TimeBlockBridge } from './nativeBridge'
import {
  capDiagnosticLine,
  trimDiagnosticsLog,
} from './diagnosticsLimits'

const LOCAL_KEY = 'timeblock.appDiagnostics.v1'
const REPEAT_SUPPRESS_MS = 5 * 60 * 1000
const MAX_REPEAT_ENTRIES = 1_024
const recentLines = new Map<string, number>()

function canonicalJsonValue(value: unknown, seen = new Set<object>()): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalJsonValue(item, seen))
  }
  if (!value || typeof value !== 'object') return value
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return value
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  if (seen.has(value)) throw new Error('circular diagnostic value')
  seen.add(value)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    result[key] = canonicalJsonValue(
      (value as Record<string, unknown>)[key],
      seen,
    )
  }
  seen.delete(value)
  return result
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(canonicalJsonValue(value)) ?? ''
  } catch {
    return '"unserializable"'
  }
}

export function diagnosticLine(
  area: string,
  event: string,
  details?: Record<string, unknown>,
): string {
  const suffix = details ? ` ${safeJson(details)}` : ''
  return `${area}:${event}${suffix}`
}

function appendLocal(line: string): void {
  try {
    const stamped = `${new Date().toISOString()} ${line}\n`
    const existing = window.localStorage.getItem(LOCAL_KEY) ?? ''
    const next = `${existing}${stamped}`
    window.localStorage.setItem(LOCAL_KEY, trimDiagnosticsLog(next))
  } catch {
    // Diagnostics must never affect alarm scheduling.
  }
}

function readLocal(): string {
  try {
    return window.localStorage.getItem(LOCAL_KEY) ?? ''
  } catch {
    return ''
  }
}

function repeatExempt(line: string): boolean {
  return (
    line.startsWith('sync:calendar-auto-sync-write-') ||
    line.startsWith('sync:calendar-auto-sync-manual-')
  )
}

function repeatEligible(line: string): boolean {
  return (
    line.startsWith('alarm:') ||
    line.startsWith('alarm-sync') ||
    line.startsWith('alarm-reuse') ||
    line.startsWith('la:') ||
    line.startsWith('LA ') ||
    line.startsWith('primed ') ||
    line.startsWith('request failed state=') ||
    line.startsWith('sync:calendar-auto-sync-instance-skip') ||
    line.startsWith('sync:calendar-auto-sync-evaluate-no-writes')
  )
}

function suppressesRepeat(line: string, now = Date.now()): boolean {
  if (repeatExempt(line) || !repeatEligible(line)) return false
  const lastLogged = recentLines.get(line)
  if (lastLogged != null && now - lastLogged < REPEAT_SUPPRESS_MS) return true
  if (lastLogged != null) recentLines.delete(line)
  recentLines.set(line, now)
  while (recentLines.size > MAX_REPEAT_ENTRIES) {
    const oldest = recentLines.keys().next().value
    if (oldest == null) break
    recentLines.delete(oldest)
  }
  return false
}

/** Append a persistent local diagnostic. On iOS this lands in the shared app-group log. */
export function logDiagnostic(
  area: string,
  event: string,
  details?: Record<string, unknown>,
): void {
  const line = capDiagnosticLine(diagnosticLine(area, event, details))
  if (suppressesRepeat(line)) return
  if (!isIOS()) {
    appendLocal(line)
    return
  }
  try {
    const appendDiag = TimeBlockBridge.appendDiag
    if (typeof appendDiag !== 'function') {
      appendLocal(line)
      return
    }
    void appendDiag({ line }).catch(() => appendLocal(line))
  } catch {
    appendLocal(line)
  }
}

export async function readDiagnostics(): Promise<string> {
  if (isIOS()) {
    try {
      const { text } = await TimeBlockBridge.readDiag()
      if (text) return text
    } catch {
      // Older native builds fall through to the webview-local copy.
    }
  }
  return readLocal()
}

export function resetDiagnosticRepeatState(): void {
  recentLines.clear()
}

export async function clearDiagnostics(): Promise<void> {
  resetDiagnosticRepeatState()
  try {
    window.localStorage.removeItem(LOCAL_KEY)
  } catch {
    // ignore
  }
  if (isIOS()) await TimeBlockBridge.clearDiag().catch(() => {})
}
