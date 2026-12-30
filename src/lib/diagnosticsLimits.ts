export const DIAGNOSTICS_MAX_CHARS = 256 * 1024
export const DIAGNOSTIC_LINE_MAX_CHARS = 4 * 1024

export type DiagnosticsArea = 'sync' | 'alarm' | 'la' | 'other'

export const DIAGNOSTICS_AREA_BUDGET_CHARS: Record<DiagnosticsArea, number> = {
  sync: 96 * 1024,
  alarm: 64 * 1024,
  la: 48 * 1024,
  other: 48 * 1024,
}

/** Newest rare LA lifecycle evidence reserved inside the LA area budget. */
export const DIAGNOSTICS_LA_PRIORITY_BUDGET_CHARS = 12 * 1024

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
    lowerBody.startsWith('request ')
  ) {
    return 'la'
  }
  return 'other'
}

export function protectedLaDiagnostic(line: string): boolean {
  const body = diagnosticBody(line).toLowerCase()
  return (
    body.startsWith('la:start-failure') ||
    body.startsWith('la:apns-state') ||
    body.startsWith('la:start-circuit') ||
    body.startsWith('la:endpoint-config') ||
    body.startsWith('la:configure-fail') ||
    body.startsWith('la:retire-idle') ||
    body.startsWith('la:repeat-suppressed') ||
    body.startsWith('la:publish-begin') ||
    body.startsWith('la:publish-ok') ||
    body.startsWith('la:publish-fail') ||
    body.startsWith('la:publish-deadtoken') ||
    body.startsWith('la:end-') ||
    body.startsWith('primed activity') ||
    body.startsWith('request ') ||
    body.startsWith('retire stray activity') ||
    body.includes(' zombie reaped') ||
    body.includes(' native publish') ||
    body.includes(' native end publish') ||
    body.includes(' locally ended after account publish')
  )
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
  let laPriorityUsed = 0

  // Rare lifecycle evidence is more valuable than routine LA noise. Give it
  // a small reserve inside the LA area before routine lines compete for the
  // rest of that area's budget.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!
    const size = line.length + 1
    if (
      diagnosticsAreaForLine(line) !== 'la' ||
      !protectedLaDiagnostic(line) ||
      laPriorityUsed + size > DIAGNOSTICS_LA_PRIORITY_BUDGET_CHARS ||
      used.la + size > DIAGNOSTICS_AREA_BUDGET_CHARS.la
    ) {
      continue
    }
    laPriorityUsed += size
    used.la += size
    total += size
    keep[index] = true
  }

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (keep[index]) continue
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
