export const DIAGNOSTICS_MAX_CHARS = 256 * 1024
export const DIAGNOSTIC_LINE_MAX_CHARS = 4 * 1024

export type DiagnosticsArea = 'sync' | 'alarm' | 'la' | 'other'

export const DIAGNOSTICS_AREA_BUDGET_CHARS: Record<DiagnosticsArea, number> = {
  sync: 96 * 1024,
  alarm: 64 * 1024,
  la: 48 * 1024,
  other: 48 * 1024,
}

function diagnosticBody(line: string): string {
  const firstSpace = line.indexOf(' ')
  if (firstSpace < 0) return line
  const firstToken = line.slice(0, firstSpace)
  return /^\d{4}-\d{2}-\d{2}T/.test(firstToken)
    ? line.slice(firstSpace + 1)
    : line
}

export function diagnosticsAreaForLine(line: string): DiagnosticsArea {
  const body = diagnosticBody(line)
  const token = body.split(/\s/, 1)[0] ?? ''
  const lowerToken = token.toLowerCase()
  const lowerBody = body.toLowerCase()
  if (lowerToken.startsWith('sync:')) return 'sync'
  if (lowerToken.startsWith('alarm')) return 'alarm'
  if (
    lowerToken.startsWith('la') ||
    lowerToken.startsWith('primed') ||
    lowerToken.startsWith('retire') ||
    lowerBody.startsWith('request failed state=')
  ) {
    return 'la'
  }
  return 'other'
}

export function capDiagnosticLine(line: string): string {
  if (line.length <= DIAGNOSTIC_LINE_MAX_CHARS) return line
  return `${line.slice(0, DIAGNOSTIC_LINE_MAX_CHARS - 12)}…[truncated]`
}

export function trimDiagnosticsLog(log: string): string {
  const hadTrailingNewline = log.endsWith('\n')
  const lines = log.split('\n').map(capDiagnosticLine)
  if (lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) return ''

  const used: Record<DiagnosticsArea, number> = {
    sync: 0,
    alarm: 0,
    la: 0,
    other: 0,
  }
  const keep = new Array<boolean>(lines.length).fill(false)
  let total = 0

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!
    const area = diagnosticsAreaForLine(line)
    const size = line.length + 1
    if (used[area] + size > DIAGNOSTICS_AREA_BUDGET_CHARS[area]) continue
    used[area] += size
    total += size
    keep[index] = true
  }

  for (let index = lines.length - 1; index >= 0 && total < DIAGNOSTICS_MAX_CHARS; index -= 1) {
    if (keep[index]) continue
    const size = lines[index]!.length + 1
    if (total + size > DIAGNOSTICS_MAX_CHARS) continue
    total += size
    keep[index] = true
  }

  const kept = lines.filter((_, index) => keep[index])
  if (kept.length === 0) return log.slice(-DIAGNOSTICS_MAX_CHARS)
  return `${kept.join('\n')}${hadTrailingNewline ? '\n' : ''}`
}
