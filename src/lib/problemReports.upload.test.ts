import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIAGNOSTIC_REPORT_TTL_MS,
  DiagnosticsUploadError,
  uploadDiagnosticReport,
} from './problemReports'

const fake = vi.hoisted(() => ({
  user: { uid: 'uid-123' } as { uid: string } | null,
  setDoc: vi.fn(),
  serverTimestampSentinel: { serverTimestamp: true },
}))

vi.mock('./firebase', () => ({
  getFirebaseAuth: () => ({ currentUser: fake.user }),
  getFirestoreDb: () => ({}),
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

describe('uploadDiagnosticReport', () => {
  beforeEach(() => {
    fake.user = { uid: 'uid-123' }
    fake.setDoc.mockReset().mockResolvedValue(undefined)
  })

  it('writes a bounded report under its diagnostics ID', async () => {
    const result = await uploadDiagnosticReport('line one\nline two\n')

    expect(result.reportId).toBeTruthy()
    expect(fake.setDoc).toHaveBeenCalledTimes(1)
    const [ref, value] = fake.setDoc.mock.calls[0] as [
      { path: string },
      Record<string, unknown>,
    ]
    expect(ref.path).toBe(`diagnosticReports/${result.reportId}`)
    expect(value.schemaVersion).toBe(1)
    expect(value.reportId).toBe(result.reportId)
    expect(value.uid).toBe('uid-123')
    expect(value.log).toBe('line one\nline two\n')
    expect(value.deviceId).toBe('device-123')
    expect(value.deviceLabel).toBe('Web browser')
    expect(value.platform).toBe('web')
    expect(value.createdAt).toBe(fake.serverTimestampSentinel)
    const expiry = (value.expiresAt as { date: Date }).date
    expect(expiry.getTime() - result.expiresAt.getTime()).toBe(0)
    expect(Math.abs(result.expiresAt.getTime() - Date.now() - DIAGNOSTIC_REPORT_TTL_MS)).toBeLessThan(5_000)
  })

  it('requires a signed-in Firebase user', async () => {
    fake.user = null
    await expect(uploadDiagnosticReport('log')).rejects.toMatchObject({
      name: 'DiagnosticsUploadError',
      code: 'not-signed-in',
    })
    expect(fake.setDoc).not.toHaveBeenCalled()
  })

  it('wraps Firestore failures', async () => {
    fake.setDoc.mockRejectedValueOnce(new Error('permission denied'))
    const promise = uploadDiagnosticReport('log')
    await expect(promise).rejects.toBeInstanceOf(DiagnosticsUploadError)
    await expect(promise).rejects.toMatchObject({ code: 'upload-failed' })
  })
})
