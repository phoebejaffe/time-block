import { afterEach, describe, expect, it } from 'vitest'
import {
  buildDiagnosticReportPayload,
  buildYouTrackReportUrl,
  DIAGNOSTIC_REPORT_MAX_LOG_CHARS,
  DIAGNOSTIC_REPORT_TTL_MS,
  youTrackReportFormUrl,
} from './problemReports'

const env = import.meta.env as Record<string, string | undefined>
const originalFormUrl = env.VITE_YOUTRACK_FORM_URL

afterEach(() => {
  if (originalFormUrl === undefined) {
    delete env.VITE_YOUTRACK_FORM_URL
  } else {
    env.VITE_YOUTRACK_FORM_URL = originalFormUrl
  }
})

describe('buildDiagnosticReportPayload', () => {
  it('bounds the log and expires seven days after creation', () => {
    const now = new Date('2026-01-02T03:04:05.000Z')
    const payload = buildDiagnosticReportPayload(
      'report-id',
      'uid-123',
      `old${'x'.repeat(DIAGNOSTIC_REPORT_MAX_LOG_CHARS)}`,
      {
        deviceId: 'device-id',
        label: 'Web browser',
        platform: 'web',
      },
      now,
    )

    expect(payload.schemaVersion).toBe(1)
    expect(payload.reportId).toBe('report-id')
    expect(payload.uid).toBe('uid-123')
    expect(payload.log).toHaveLength(DIAGNOSTIC_REPORT_MAX_LOG_CHARS)
    expect(payload.log.startsWith('old')).toBe(false)
    expect(payload.expiresAt.getTime() - now.getTime()).toBe(
      DIAGNOSTIC_REPORT_TTL_MS,
    )
    expect(payload.platform).toBe('web')
    expect(payload.deviceId).toBe('device-id')
  })
})

describe('YouTrack report form URLs', () => {
  it('is unconfigured without or with an invalid form URL', () => {
    delete env.VITE_YOUTRACK_FORM_URL
    expect(youTrackReportFormUrl()).toBeNull()
    expect(buildYouTrackReportUrl('report-id')).toBeNull()

    env.VITE_YOUTRACK_FORM_URL = 'not a url'
    expect(youTrackReportFormUrl()).toBeNull()
  })

  it('prefills the description with the diagnostics ID', () => {
    env.VITE_YOUTRACK_FORM_URL =
      'https://support.example.com/form/abc-123?theme=light#send'
    const url = buildYouTrackReportUrl('report-456')
    expect(url).not.toBeNull()
    const parsed = new URL(url!)
    expect(parsed.origin).toBe('https://support.example.com')
    expect(parsed.pathname).toBe('/form/abc-123')
    expect(parsed.searchParams.get('theme')).toBe('light')
    expect(parsed.searchParams.get('description')).toBe(
      'Diagnostics ID: report-456\n\nWhat happened:\n',
    )
    expect(parsed.hash).toBe('#send')
  })

  it('prefills a bare prompt when diagnostics are not attached', () => {
    env.VITE_YOUTRACK_FORM_URL = 'https://support.example.com/form/abc-123'
    const parsed = new URL(buildYouTrackReportUrl()!)
    expect(parsed.searchParams.get('description')).toBe('What happened:\n')
  })
})
