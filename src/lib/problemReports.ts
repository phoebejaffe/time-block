import {
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
} from 'firebase/firestore'
import { getDeviceIdentity, type DeviceIdentity } from './deviceIdentity'
import { getFirebaseAuth, getFirestoreDb } from './firebase'

export const DIAGNOSTIC_REPORT_COLLECTION = 'diagnosticReports'
export const DIAGNOSTIC_REPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DIAGNOSTIC_REPORT_MAX_LOG_CHARS = 65_536

export type DiagnosticsUploadResult = {
  reportId: string
  expiresAt: Date
}

export class DiagnosticsUploadError extends Error {
  readonly code: 'not-signed-in' | 'upload-failed'

  constructor(code: 'not-signed-in' | 'upload-failed', message: string) {
    super(message)
    this.name = 'DiagnosticsUploadError'
    this.code = code
  }
}

type DiagnosticReportPayload = {
  schemaVersion: 1
  reportId: string
  uid: string
  log: string
  deviceId: string
  deviceLabel: string
  platform: 'ios' | 'web'
  appBuildTime: string
  expiresAt: Date
  userAgent?: string
  language?: string
  timeZone?: string
}

function clip(value: string, maxChars: number): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value
}

export function randomDiagnosticsReportId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `report-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 12)}`
}

/** Builds the bounded, non-PII-beyond-identifiers payload stored for support. */
export function buildDiagnosticReportPayload(
  reportId: string,
  uid: string,
  log: string,
  identity: DeviceIdentity,
  now = new Date(),
): DiagnosticReportPayload {
  const payload: DiagnosticReportPayload = {
    schemaVersion: 1,
    reportId: clip(reportId, 128),
    uid,
    log:
      log.length > DIAGNOSTIC_REPORT_MAX_LOG_CHARS
        ? log.slice(-DIAGNOSTIC_REPORT_MAX_LOG_CHARS)
        : log,
    deviceId: clip(identity.deviceId, 128),
    deviceLabel: clip(identity.label, 200),
    platform: identity.platform,
    appBuildTime: clip(__BUILD_TIME__, 64),
    expiresAt: new Date(now.getTime() + DIAGNOSTIC_REPORT_TTL_MS),
  }
  if (typeof navigator !== 'undefined') {
    if (navigator.userAgent) {
      payload.userAgent = clip(navigator.userAgent, 512)
    }
    if (navigator.language) payload.language = clip(navigator.language, 64)
  }
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (timeZone) payload.timeZone = clip(timeZone, 128)
  } catch {
    // Optional metadata must never block a report.
  }
  return payload
}

/** Uploads the current device log as a private, TTL-expiring support report. */
export async function uploadDiagnosticReport(
  log: string,
): Promise<DiagnosticsUploadResult> {
  const user = getFirebaseAuth().currentUser
  if (!user) {
    throw new DiagnosticsUploadError(
      'not-signed-in',
      'Sign in before uploading diagnostics.',
    )
  }
  const reportId = randomDiagnosticsReportId()
  const identity = await getDeviceIdentity()
  const payload = buildDiagnosticReportPayload(
    reportId,
    user.uid,
    log,
    identity,
  )
  try {
    await setDoc(
      doc(getFirestoreDb(), DIAGNOSTIC_REPORT_COLLECTION, reportId),
      {
        ...payload,
        expiresAt: Timestamp.fromDate(payload.expiresAt),
        createdAt: serverTimestamp(),
      },
    )
  } catch {
    throw new DiagnosticsUploadError(
      'upload-failed',
      'Could not upload diagnostics.',
    )
  }
  return { reportId, expiresAt: payload.expiresAt }
}

/** Configured YouTrack Helpdesk online-form URL, if the deployment has one. */
export function youTrackReportFormUrl(): string | null {
  const raw = (
    import.meta.env.VITE_YOUTRACK_FORM_URL as string | undefined
  )?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.toString()
  } catch {
    return null
  }
}

/** YouTrack online forms accept summary/description URL parameters. */
export function buildYouTrackReportUrl(reportId?: string): string | null {
  const configured = youTrackReportFormUrl()
  if (!configured) return null
  const url = new URL(configured)
  const description = reportId
    ? `Diagnostics ID: ${reportId}\n\nWhat happened:\n`
    : 'What happened:\n'
  url.searchParams.set('description', description)
  return url.toString()
}
