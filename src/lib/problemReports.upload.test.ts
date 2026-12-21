import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fileProblemReportTicket,
  ProblemReportError,
  PROBLEM_REPORT_TTL_MS,
  submitProblemReport,
} from './problemReports'

const fake = vi.hoisted(() => ({
  user: null as null | { uid: string; email: string; getIdToken: () => Promise<string> },
  setDoc: vi.fn(),
  uploadBytes: vi.fn(),
  serverTimestampSentinel: { serverTimestamp: true },
}))

vi.mock('./firebase', () => ({
  getFirebaseApp: () => ({}),
  getFirebaseAuth: () => ({ currentUser: fake.user }),
  getFirestoreDb: () => ({}),
  isFirebaseConfigured: () => true,
}))

vi.mock('./deviceIdentity', () => ({
  getDeviceIdentity: vi.fn(async () => ({
    deviceId: 'device-123',
    label: 'Web browser',
    platform: 'web',
  })),
}))

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') })),
  setDoc: fake.setDoc,
  serverTimestamp: () => fake.serverTimestampSentinel,
  Timestamp: {
    fromDate: (date: Date) => ({ date }),
  },
}))

vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  ref: vi.fn((_storage: unknown, path: string) => ({ path })),
  uploadBytes: fake.uploadBytes,
}))

const env = import.meta.env as Record<string, string | undefined>
const originalEndpoint = env.VITE_LA_ENDPOINT

function makeFile(name: string, type: string, size = 128): File {
  const file = new File([new Uint8Array(size)], name, { type })
  return file
}

function baseInput(overrides: Partial<Parameters<typeof submitProblemReport>[0]> = {}) {
  return {
    summary: 'alarm silent',
    description: 'nothing played',
    includeDiagnostics: true,
    diagnosticsLog: 'log line',
    attachments: [] as File[],
    ...overrides,
  }
}

function mockTicketResponse(body: unknown, status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch
}

describe('submitProblemReport', () => {
  beforeEach(() => {
    env.VITE_LA_ENDPOINT = 'https://backend.test/la'
    fake.user = {
      uid: 'uid-123',
      email: 'user@example.com',
      getIdToken: async () => 'id-token',
    }
    fake.setDoc.mockReset().mockResolvedValue(undefined)
    fake.uploadBytes.mockReset().mockResolvedValue({})
    vi.stubGlobal('fetch', mockTicketResponse({ ticketId: 'TB-42' }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (originalEndpoint === undefined) delete env.VITE_LA_ENDPOINT
    else env.VITE_LA_ENDPOINT = originalEndpoint
  })

  it('uploads attachments, writes the report, then files the ticket', async () => {
    const calls: string[] = []
    fake.uploadBytes.mockImplementation(async () => {
      calls.push('storage')
      return {}
    })
    fake.setDoc.mockImplementation(async () => {
      calls.push('firestore')
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls.push('ticket')
        return { ok: true, status: 200, json: async () => ({ ticketId: 'TB-42' }) }
      }),
    )

    const result = await submitProblemReport(
      baseInput({ attachments: [makeFile('shot.png', 'image/png')] }),
    )

    expect(result.ticketId).toBe('TB-42')
    expect(calls).toEqual(['storage', 'firestore', 'ticket'])

    const [storageRef, , metadata] = fake.uploadBytes.mock.calls[0] as [
      { path: string },
      unknown,
      { contentType: string },
    ]
    expect(storageRef.path).toMatch(
      /^problemReports\/uid-123\/[^/]+\/att-0-shot\.png$/,
    )
    expect(metadata.contentType).toBe('image/png')

    const [docRef, value] = fake.setDoc.mock.calls[0] as [
      { path: string },
      Record<string, unknown>,
    ]
    expect(docRef.path).toBe(`problemReports/${result.reportId}`)
    expect(value.schemaVersion).toBe(2)
    expect(value.uid).toBe('uid-123')
    expect(value.reporterEmail).toBe('user@example.com')
    expect(value.summary).toBe('alarm silent')
    expect(value.log).toBe('log line')
    expect(value.createdAt).toBe(fake.serverTimestampSentinel)
    const expiry = (value.expiresAt as { date: Date }).date
    expect(
      Math.abs(expiry.getTime() - Date.now() - PROBLEM_REPORT_TTL_MS),
    ).toBeLessThan(5_000)
    const attachments = value.attachments as { storagePath: string }[]
    expect(attachments[0].storagePath).toBe(storageRef.path)

    const [, ticketInit] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ]
    expect(JSON.parse(ticketInit.body)).toEqual({
      idToken: 'id-token',
      reportId: result.reportId,
    })
  })

  it('omits diagnostics when consent is off', async () => {
    await submitProblemReport(baseInput({ includeDiagnostics: false }))
    const [, value] = fake.setDoc.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ]
    expect(value.log).toBeUndefined()
    expect(value.deviceId).toBeUndefined()
  })

  it('requires a signed-in user before any upload', async () => {
    fake.user = null
    await expect(submitProblemReport(baseInput())).rejects.toMatchObject({
      code: 'not-signed-in',
    })
    expect(fake.uploadBytes).not.toHaveBeenCalled()
    expect(fake.setDoc).not.toHaveBeenCalled()
  })

  it('rejects oversized attachments client-side', async () => {
    const big = makeFile('big.mov', 'video/quicktime')
    Object.defineProperty(big, 'size', { value: 65 * 1024 * 1024 })
    await expect(
      submitProblemReport(baseInput({ attachments: [big] })),
    ).rejects.toMatchObject({ code: 'attachment-too-large' })
    expect(fake.uploadBytes).not.toHaveBeenCalled()
  })

  it('fails at the attachments stage when storage rejects', async () => {
    fake.uploadBytes.mockRejectedValueOnce(new Error('unauthorized'))
    await expect(
      submitProblemReport(
        baseInput({ attachments: [makeFile('shot.png', 'image/png')] }),
      ),
    ).rejects.toMatchObject({ stage: 'attachments', code: 'upload-failed' })
    expect(fake.setDoc).not.toHaveBeenCalled()
  })

  it('carries the reportId when only the ticket filing fails', async () => {
    vi.stubGlobal('fetch', mockTicketResponse({ error: 'x' }, 502))
    let caught: unknown
    await submitProblemReport(baseInput()).catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ProblemReportError)
    expect((caught as ProblemReportError).stage).toBe('ticket')
    expect((caught as ProblemReportError).reportId).toBeTruthy()
  })
})

describe('fileProblemReportTicket', () => {
  beforeEach(() => {
    env.VITE_LA_ENDPOINT = 'https://backend.test/la'
    fake.user = {
      uid: 'uid-123',
      email: 'user@example.com',
      getIdToken: async () => 'id-token',
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (originalEndpoint === undefined) delete env.VITE_LA_ENDPOINT
    else env.VITE_LA_ENDPOINT = originalEndpoint
  })

  it('posts only the report id and returns the ticket id', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ticketId: 'TB-7' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const ticketId = await fileProblemReportTicket('report-abc')
    expect(ticketId).toBe('TB-7')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ]
    expect(url).toBe('https://backend.test/la/problem-report')
    expect(JSON.parse(init.body).reportId).toBe('report-abc')
  })
})
