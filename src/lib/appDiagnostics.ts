import { isIOS } from './platform'
import { TimeBlockBridge } from './nativeBridge'

const LOCAL_KEY = 'timeblock.appDiagnostics.v1'
const MAX_LOCAL_CHARS = 65_536

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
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
    window.localStorage.setItem(
      LOCAL_KEY,
      next.length > MAX_LOCAL_CHARS ? next.slice(-MAX_LOCAL_CHARS) : next,
    )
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

/** Append a persistent local diagnostic. On iOS this lands in the shared app-group log. */
export function logDiagnostic(
  area: string,
  event: string,
  details?: Record<string, unknown>,
): void {
  const line = diagnosticLine(area, event, details)
  if (!isIOS()) {
    appendLocal(line)
    return
  }
  if (typeof TimeBlockBridge.appendDiag === 'function') {
    void TimeBlockBridge.appendDiag({ line }).catch(() => appendLocal(line))
  } else {
    appendLocal(line)
  }
}

export async function readDiagnostics(): Promise<string> {
  if (isIOS()) {
    try {
      if (typeof TimeBlockBridge.readDiag === 'function') {
        const { text } = await TimeBlockBridge.readDiag()
        if (text) return text
      }
    } catch {
      // Older native builds fall through to the webview-local copy.
    }
  }
  return readLocal()
}

export async function clearDiagnostics(): Promise<void> {
  try {
    window.localStorage.removeItem(LOCAL_KEY)
  } catch {
    // ignore
  }
  if (isIOS() && typeof TimeBlockBridge.clearDiag === 'function') {
    await TimeBlockBridge.clearDiag().catch(() => {})
  }
}
