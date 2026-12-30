import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  diagnosticLine,
  logDiagnostic,
  mergeDiagnosticsLogs,
  readDiagnostics,
  resetDiagnosticRepeatState,
} from './appDiagnostics'
import {
  capDiagnosticLine,
  DIAGNOSTIC_LINE_MAX_CHARS,
  DIAGNOSTICS_MAX_CHARS,
  diagnosticsAreaForLine,
  trimDiagnosticsLog,
} from './diagnosticsLimits'

const LOCAL_KEY = 'timeblock.appDiagnostics.v1'

function localLogLines(): string[] {
  return (window.localStorage.getItem(LOCAL_KEY) ?? '')
    .split('\n')
    .filter(Boolean)
}

afterEach(() => {
  vi.useRealTimers()
  window.localStorage.removeItem(LOCAL_KEY)
  resetDiagnosticRepeatState()
})

describe('diagnosticLine', () => {
  it('canonicalizes object key order so equivalent results dedupe', () => {
    expect(
      diagnosticLine('alarm', 'result', {
        z: 1,
        a: { d: 2, c: 3 },
      }),
    ).toBe('alarm:result {"a":{"c":3,"d":2},"z":1}')
  })
})

describe('repeat diagnostics', () => {
  it('suppresses identical routine lines for five minutes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'))
    const details = { reason: 'no-endpoint' }

    logDiagnostic('la', 'post-skip', details)
    logDiagnostic('la', 'post-skip', details)
    expect(localLogLines()).toHaveLength(1)

    vi.advanceTimersByTime(5 * 60 * 1000 + 1)
    logDiagnostic('la', 'post-skip', details)
    const lines = localLogLines()
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('la:repeat-suppressed')
    expect(lines[1]).toContain('"suppressed":1')
    expect(lines[1]).toContain('"occurrences":2')
  })

  it('flushes suppressed-repeat counts when diagnostics are read', async () => {
    const details = { reason: 'no-endpoint' }
    logDiagnostic('la', 'post-skip', details)
    logDiagnostic('la', 'post-skip', details)
    logDiagnostic('la', 'post-skip', details)

    const text = await readDiagnostics()
    expect(text).toContain('la:repeat-suppressed')
    expect(text).toContain('"suppressed":2')
    expect(text).toContain('"occurrences":3')
  })

  it('does not suppress calendar-write boundaries', () => {
    const details = { source: 'manual', groupId: 'group', dayKey: '2026-01-02' }
    logDiagnostic('sync', 'calendar-auto-sync-write-start', details)
    logDiagnostic('sync', 'calendar-auto-sync-write-start', details)
    expect(localLogLines()).toHaveLength(2)
  })
})

describe('diagnostics trimming', () => {
  it('classifies stamped structured and native-style lines', () => {
    expect(
      diagnosticsAreaForLine('2026-01-02T03:04:05Z sync:calendar-write {}'),
    ).toBe('sync')
    expect(
      diagnosticsAreaForLine('2026-01-02T03:04:05Z alarm-sync-begin desired=1'),
    ).toBe('alarm')
    expect(
      diagnosticsAreaForLine('2026-01-02T03:04:05Z request failed state=0: x'),
    ).toBe('la')
    expect(
      diagnosticsAreaForLine('2026-01-02T03:04:05Z request retry failed state=0: x'),
    ).toBe('la')
    expect(
      diagnosticsAreaForLine('2026-01-02T03:04:05Z request concurrency-cap failure — retiring existing activities'),
    ).toBe('la')
    expect(diagnosticsAreaForLine('sync:calendar-write {}')).toBe('sync')
  })

  it('keeps rare sync lines when alarm output exceeds its area budget', () => {
    const syncLine = '2026-01-02T03:04:05Z sync:calendar-auto-sync-manual-commit-result {"sentinel":true}'
    const lines = [syncLine]
    const alarmLine = (index: number) =>
      `2026-01-02T03:04:${String(index % 60).padStart(2, '0')}Z alarm:native-sync-returned ${'x'.repeat(100)} index=${index}`
    let alarmBytes = 0
    let index = 0
    while (alarmBytes < DIAGNOSTICS_MAX_CHARS + 20_000) {
      const line = alarmLine(index)
      lines.push(line)
      alarmBytes += line.length + 1
      index += 1
    }

    const trimmed = trimDiagnosticsLog(`${lines.join('\n')}\n`)
    expect(trimmed).toContain(syncLine)
    expect(trimmed.length).toBeLessThanOrEqual(DIAGNOSTICS_MAX_CHARS)
    expect(trimmed).not.toContain('index=0\n')
  })


  it('keeps rare LA lifecycle lines when routine LA output floods the log', () => {
    const priorityLine = '2026-01-02T03:04:05Z la:start-failure {"errorClass":"attributesTooLarge"}'
    const lines = [priorityLine]
    for (let index = 0; index < 3_200; index += 1) {
      lines.push(
        `2026-01-02T03:05:${String(index % 60).padStart(2, '0')}Z la:publish-deferred ${'x'.repeat(100)} index=${index}`,
      )
    }

    const trimmed = trimDiagnosticsLog(`${lines.join('\n')}\n`)
    expect(trimmed).toContain(priorityLine)
    expect(trimmed.length).toBeLessThanOrEqual(DIAGNOSTICS_MAX_CHARS)
    expect(trimmed).not.toContain('index=0\n')
  })

  it('merges native and fallback diagnostics in timestamp order', () => {
    const merged = mergeDiagnosticsLogs(
      '2026-01-02T03:04:06.000Z la:native\n',
      '2026-01-02T03:04:05.000Z sync:fallback\n',
    )
    expect(merged.indexOf('sync:fallback')).toBeLessThan(
      merged.indexOf('la:native'),
    )
  })

  it('caps oversized diagnostic lines', () => {
    const capped = capDiagnosticLine('x'.repeat(DIAGNOSTIC_LINE_MAX_CHARS + 100))
    expect(capped.length).toBeLessThanOrEqual(DIAGNOSTIC_LINE_MAX_CHARS)
    expect(capped.endsWith('…[truncated]')).toBe(true)
  })
})
