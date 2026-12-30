import { isIOS } from './platform'
import { TimeBlockBridge } from './nativeBridge'
import {
  capDiagnosticLine,
  diagnosticsAreaForLine,
  trimDiagnosticsLog,
} from './diagnosticsLimits'

const LOCAL_KEY = 'timeblock.appDiagnostics.v1'
const REPEAT_SUPPRESS_MS = 5 * 60 * 1000
const MAX_REPEAT_ENTRIES = 1_024
const REPEAT_SAMPLE_CHARS = 160
const NATIVE_APPEND_TIMEOUT_MS = 1_000

type RepeatState = {
  lastLoggedAt: number
  occurrenceCount: number
  suppressedCount: number
  firstSuppressedAt: number | null
  lastSuppressedAt: number | null
}

const recentLines = new Map<string, RepeatState>()
let writeQueue: Promise<void> = Promise.resolve()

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

async function appendPersistentLine(line: string): Promise<void> {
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
    await Promise.race([
      appendDiag({ line }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(
          () => reject(new Error('native diagnostic append timeout')),
          NATIVE_APPEND_TIMEOUT_MS,
        )
      }),
    ])
  } catch {
    appendLocal(line)
  }
}

function queueAppend(line: string): Promise<void> {
  if (!isIOS()) {
    appendLocal(line)
    return Promise.resolve()
  }
  writeQueue = writeQueue.then(() => appendPersistentLine(line))
  return writeQueue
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
    line.startsWith('request ') ||
    line.startsWith('sync:calendar-auto-sync-instance-skip') ||
    line.startsWith('sync:calendar-auto-sync-evaluate-no-writes')
  )
}

function repeatSummaryLine(line: string, state: RepeatState): string {
  const suppressed = state.suppressedCount
  return diagnosticLine(diagnosticsAreaForLine(line), 'repeat-suppressed', {
    firstSuppressedAt: state.firstSuppressedAt == null
      ? null
      : new Date(state.firstSuppressedAt).toISOString(),
    lastSuppressedAt: state.lastSuppressedAt == null
      ? null
      : new Date(state.lastSuppressedAt).toISOString(),
    occurrences: state.occurrenceCount,
    sample: line.slice(0, REPEAT_SAMPLE_CHARS),
    suppressed,
  })
}

function consumeRepeatSummaries(now: number, force: boolean): string[] {
  const summaries: string[] = []
  for (const [line, state] of recentLines) {
    if (
      state.suppressedCount === 0 ||
      (!force && now - state.lastLoggedAt < REPEAT_SUPPRESS_MS)
    ) {
      continue
    }
    summaries.push(repeatSummaryLine(line, state))
    state.occurrenceCount = 0
    state.suppressedCount = 0
    state.firstSuppressedAt = null
    state.lastSuppressedAt = null
  }
  return summaries
}

function repeatDecision(
  line: string,
  now = Date.now(),
): { suppress: boolean; summaries: string[] } {
  const summaries = consumeRepeatSummaries(now, false)
  if (repeatExempt(line) || !repeatEligible(line)) {
    return { suppress: false, summaries }
  }
  const state = recentLines.get(line)
  if (state != null && now - state.lastLoggedAt < REPEAT_SUPPRESS_MS) {
    state.occurrenceCount += 1
    state.suppressedCount += 1
    if (state.firstSuppressedAt == null) state.firstSuppressedAt = now
    state.lastSuppressedAt = now
    recentLines.delete(line)
    recentLines.set(line, state)
    return { suppress: true, summaries }
  }
  recentLines.set(line, {
    lastLoggedAt: now,
    occurrenceCount: 1,
    suppressedCount: 0,
    firstSuppressedAt: null,
    lastSuppressedAt: null,
  })
  while (recentLines.size > MAX_REPEAT_ENTRIES) {
    const oldest = recentLines.keys().next().value
    if (oldest == null) break
    recentLines.delete(oldest)
  }
  return { suppress: false, summaries }
}

/** Append a persistent local diagnostic. On iOS this lands in the shared app-group log. */
export function logDiagnostic(
  area: string,
  event: string,
  details?: Record<string, unknown>,
): void {
  const line = capDiagnosticLine(diagnosticLine(area, event, details))
  const decision = repeatDecision(line)
  for (const summary of decision.summaries) void queueAppend(summary)
  if (decision.suppress) return
  void queueAppend(line)
}

function diagnosticTimestamp(line: string): number | null {
  const firstToken = line.split(/\s/, 1)[0] ?? ''
  const time = Date.parse(firstToken)
  return Number.isNaN(time) ? null : time
}

/** Merge timestamped native and webview-fallback copies without dropping either source. */
export function mergeDiagnosticsLogs(nativeText: string, localText: string): string {
  const entries: Array<{ line: string; time: number; order: number }> = []
  const seen = new Set<string>()
  let order = 0
  for (const text of [nativeText, localText]) {
    for (const line of text.split('\n')) {
      if (!line || seen.has(line)) continue
      seen.add(line)
      entries.push({
        line,
        time: diagnosticTimestamp(line) ?? Number.MAX_SAFE_INTEGER,
        order,
      })
      order += 1
    }
  }
  entries.sort((a, b) => a.time - b.time || a.order - b.order)
  if (entries.length === 0) return ''
  return trimDiagnosticsLog(`${entries.map((entry) => entry.line).join('\n')}\n`)
}

export async function readDiagnostics(): Promise<string> {
  for (const summary of consumeRepeatSummaries(Date.now(), true)) {
    await queueAppend(summary)
  }
  let nativeText = ''
  if (isIOS()) {
    try {
      const { text } = await TimeBlockBridge.readDiag()
      nativeText = text
    } catch {
      // Older native builds fall through to the webview-local copy.
    }
  }
  const localText = readLocal()
  if (nativeText && localText) return mergeDiagnosticsLogs(nativeText, localText)
  return nativeText || localText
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
