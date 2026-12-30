import { afterEach, describe, expect, it } from 'vitest'
import {
  attachmentObjectName,
  attachmentStoragePath,
  buildDiagnosticsPayload,
  buildProblemReportPayload,
  laEndpoint,
  PROBLEM_REPORT_MAX_ATTACHMENTS,
  PROBLEM_REPORT_MAX_ATTACHMENT_BYTES,
  PROBLEM_REPORT_MAX_LOG_CHARS,
  PROBLEM_REPORT_TTL_MS,
  validateAttachments,
} from './problemReports'

const env = import.meta.env as Record<string, string | undefined>
const originalEndpoint = env.VITE_LA_ENDPOINT

afterEach(() => {
  if (originalEndpoint === undefined) delete env.VITE_LA_ENDPOINT
  else env.VITE_LA_ENDPOINT = originalEndpoint
})

describe('buildDiagnosticsPayload', () => {
  it('bounds the log and clips metadata', () => {
    const lines = Array.from(
      { length: 400 },
      (_, index) => `2026-01-02T03:04:05Z other:line-${index} ${'x'.repeat(900)}`,
    )
    const payload = buildDiagnosticsPayload(
      `${lines.join('\n')}\n`,
      {
        deviceId: 'device-id',
        label: 'Web browser',
        platform: 'web',
      },
    )
    expect(payload.log.length).toBeLessThanOrEqual(PROBLEM_REPORT_MAX_LOG_CHARS)
    expect(payload.log).not.toContain('other:line-0 ')
    expect(payload.log).toContain('other:line-399 ')
    expect(payload.deviceId).toBe('device-id')
    expect(payload.platform).toBe('web')
  })
})

describe('buildProblemReportPayload', () => {
  it('expires seven days after creation and trims text', () => {
    const now = new Date('2026-01-02T03:04:05.000Z')
    const payload = buildProblemReportPayload('report-id', 'uid-123', {
      summary: '  alarm silent  ',
      description: '  nothing played  ',
      reporterEmail: 'user@example.com',
      attachments: [
        {
          name: 'shot.png',
          size: 1000,
          contentType: 'image/png',
          storagePath: 'problemReports/uid-123/report-id/att-0-shot.png',
        },
      ],
    }, now)
    expect(payload.schemaVersion).toBe(2)
    expect(payload.summary).toBe('alarm silent')
    expect(payload.description).toBe('nothing played')
    expect(payload.reporterEmail).toBe('user@example.com')
    expect(payload.attachments).toHaveLength(1)
    expect(payload.expiresAt.getTime() - now.getTime()).toBe(
      PROBLEM_REPORT_TTL_MS,
    )
  })

  it('omits the email when absent and caps attachments', () => {
    const attachments = Array.from(
      { length: PROBLEM_REPORT_MAX_ATTACHMENTS + 2 },
      (_, index) => ({
        name: `f${index}.png`,
        size: 1,
        contentType: 'image/png',
        storagePath: `p/att-${index}-f.png`,
      }),
    )
    const payload = buildProblemReportPayload('r', 'u', {
      summary: 's',
      description: '',
      reporterEmail: null,
      attachments,
    })
    expect(payload.reporterEmail).toBeUndefined()
    expect(payload.attachments).toHaveLength(PROBLEM_REPORT_MAX_ATTACHMENTS)
  })
})

describe('validateAttachments', () => {
  it('rejects over-size and over-count selections', () => {
    expect(
      validateAttachments([{ size: PROBLEM_REPORT_MAX_ATTACHMENT_BYTES + 1 }])
        ?.code,
    ).toBe('attachment-too-large')
    expect(
      validateAttachments(
        Array.from({ length: PROBLEM_REPORT_MAX_ATTACHMENTS + 1 }, () => ({
          size: 1,
        })),
      )?.code,
    ).toBe('too-many-attachments')
    expect(validateAttachments([{ size: 1 }])).toBeNull()
  })
})

describe('attachment object naming', () => {
  it('stays inside the storage-rules charset', () => {
    const name = attachmentObjectName(2, 'my screen recording (final).mov')
    expect(name).toMatch(/^att-[0-3]-[A-Za-z0-9._-]{1,160}$/)
    expect(attachmentStoragePath('uid', 'report', name)).toBe(
      `problemReports/uid/report/${name}`,
    )
  })
})

describe('laEndpoint', () => {
  it('honors the env override and strips trailing slashes', () => {
    env.VITE_LA_ENDPOINT = 'https://example.test/la/'
    expect(laEndpoint()).toBe('https://example.test/la')
  })
})
