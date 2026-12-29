import {
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
} from 'firebase/firestore'
import {
  getStorage,
  ref,
  uploadBytes,
} from 'firebase/storage'
import {
  getFirebaseApp,
  getFirebaseAuth,
  getFirestoreDb,
  isFirebaseConfigured,
} from './firebase'
import { getDeviceIdentity, type DeviceIdentity } from './deviceIdentity'
import {
  DIAGNOSTICS_MAX_CHARS,
  trimDiagnosticsLog,
} from './diagnosticsLimits'

export const PROBLEM_REPORT_COLLECTION = 'problemReports'
export const PROBLEM_REPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const PROBLEM_REPORT_MAX_LOG_CHARS = DIAGNOSTICS_MAX_CHARS
export const PROBLEM_REPORT_MAX_SUMMARY_CHARS = 200
export const PROBLEM_REPORT_MAX_DESCRIPTION_CHARS = 4_000
export const PROBLEM_REPORT_MAX_ATTACHMENTS = 4
/** storage.rules enforces the same per-object cap. */
export const PROBLEM_REPORT_MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024

/** Production `la` backend — public, non-secret, mirrors PRODUCTION_FIREBASE. */
const PRODUCTION_LA_ENDPOINT =
  'https://us-west1-time-blocker-502417.cloudfunctions.net/la'

export type ProblemReportAttachmentMeta = {
  name: string
  size: number
  contentType: string
  storagePath: string
}

export type ProblemReportSubmission = {
  reportId: string
  ticketId?: string
}

export class ProblemReportError extends Error {
  readonly code:
    | 'not-signed-in'
    | 'unavailable'
    | 'attachment-too-large'
    | 'too-many-attachments'
    | 'upload-failed'
    | 'ticket-failed'
  readonly stage: 'attachments' | 'report' | 'ticket'
  /** Set when the report document already exists, so a retry can skip re-uploading. */
  reportId?: string

  constructor(
    code: ProblemReportError['code'],
    stage: ProblemReportError['stage'],
    message: string,
  ) {
    super(message)
    this.name = 'ProblemReportError'
    this.code = code
    this.stage = stage
  }
}

/** Backend base URL for the la function: env override, else production in prod builds. */
export function laEndpoint(): string | null {
  const raw = (import.meta.env.VITE_LA_ENDPOINT as string | undefined)?.trim()
  if (raw) return raw.replace(/\/+$/, '')
  if (import.meta.env.PROD) return PRODUCTION_LA_ENDPOINT
  return null
}

/** True when the client can theoretically submit a report (endpoint + Firebase). */
export function problemReportsAvailable(): boolean {
  return laEndpoint() != null && isFirebaseConfigured()
}

function clip(value: string, maxChars: number): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value
}

export function randomProblemReportId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `report-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 12)}`
}

/** Object names stay inside the charset storage.rules allows. */
export function attachmentObjectName(index: number, fileName: string): string {
  const cleaned = fileName
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .slice(-160)
  return `att-${index}-${cleaned || 'file'}`
}

export function attachmentStoragePath(
  uid: string,
  reportId: string,
  objectName: string,
): string {
  return `problemReports/${uid}/${reportId}/${objectName}`
}

export function validateAttachments(
  files: readonly { size: number }[],
): ProblemReportError | null {
  if (files.length > PROBLEM_REPORT_MAX_ATTACHMENTS) {
    return new ProblemReportError(
      'too-many-attachments',
      'attachments',
      `Attach at most ${PROBLEM_REPORT_MAX_ATTACHMENTS} files.`,
    )
  }
  if (files.some((file) => file.size > PROBLEM_REPORT_MAX_ATTACHMENT_BYTES)) {
    return new ProblemReportError(
      'attachment-too-large',
      'attachments',
      'Each attachment must be 64 MB or smaller.',
    )
  }
  return null
}

type DiagnosticsPayload = {
  log: string
  deviceId: string
  deviceLabel: string
  platform: 'ios' | 'web'
  appBuildTime: string
  userAgent?: string
  language?: string
  timeZone?: string
}

/** Bounded, consented diagnostics bundle stored with the report. */
export function buildDiagnosticsPayload(
  log: string,
  identity: DeviceIdentity,
): DiagnosticsPayload {
  const trimmedLog = trimDiagnosticsLog(log)
  const payload: DiagnosticsPayload = {
    log:
      trimmedLog.length > PROBLEM_REPORT_MAX_LOG_CHARS
        ? trimmedLog.slice(-PROBLEM_REPORT_MAX_LOG_CHARS)
        : trimmedLog,
    deviceId: clip(identity.deviceId, 128),
    deviceLabel: clip(identity.label, 200),
    platform: identity.platform,
    appBuildTime: clip(__BUILD_TIME__, 64),
  }
  if (typeof navigator !== 'undefined') {
    if (navigator.userAgent) payload.userAgent = clip(navigator.userAgent, 512)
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

export type ProblemReportPayload = {
  schemaVersion: 2
  reportId: string
  uid: string
  reporterEmail?: string
  summary: string
  description: string
  attachments: ProblemReportAttachmentMeta[]
  expiresAt: Date
} & Partial<DiagnosticsPayload>

export function buildProblemReportPayload(
  reportId: string,
  uid: string,
  input: {
    summary: string
    description: string
    reporterEmail?: string | null
    attachments: ProblemReportAttachmentMeta[]
    diagnostics?: DiagnosticsPayload
  },
  now = new Date(),
): ProblemReportPayload {
  const payload: ProblemReportPayload = {
    schemaVersion: 2,
    reportId: clip(reportId, 128),
    uid,
    summary: clip(input.summary.trim(), PROBLEM_REPORT_MAX_SUMMARY_CHARS),
    description: clip(
      input.description.trim(),
      PROBLEM_REPORT_MAX_DESCRIPTION_CHARS,
    ),
    attachments: input.attachments.slice(0, PROBLEM_REPORT_MAX_ATTACHMENTS),
    expiresAt: new Date(now.getTime() + PROBLEM_REPORT_TTL_MS),
  }
  const email = input.reporterEmail?.trim()
  if (email) payload.reporterEmail = clip(email, 320)
  if (input.diagnostics) Object.assign(payload, input.diagnostics)
  return payload
}

export type SubmitProblemReportInput = {
  summary: string
  description: string
  includeDiagnostics: boolean
  diagnosticsLog?: string
  attachments: File[]
  onProgress?: (stage: 'attachments' | 'report' | 'ticket', detail?: string) => void
}

/**
 * Uploads attachments, writes the Firestore report, then asks the backend to
 * file the triage ticket. Attachments and the report document are the durable
 * record; the ticket is a notification convenience — if it fails, retrying
 * the submission is safe because the backend dedupes on reportId.
 */
export async function submitProblemReport(
  input: SubmitProblemReportInput,
): Promise<ProblemReportSubmission> {
  const user = getFirebaseAuth().currentUser
  if (!user) {
    throw new ProblemReportError(
      'not-signed-in',
      'report',
      'Sign in before sending a report.',
    )
  }
  const invalid = validateAttachments(input.attachments)
  if (invalid) throw invalid

  const reportId = randomProblemReportId()
  const uid = user.uid

  // 1. Attachments → Firebase Storage (create-only; orphans die with the
  //    7-day bucket lifecycle if a later step fails).
  const attachmentMetas: ProblemReportAttachmentMeta[] = []
  for (let index = 0; index < input.attachments.length; index += 1) {
    const file = input.attachments[index]
    input.onProgress?.(
      'attachments',
      `${index + 1}/${input.attachments.length}`,
    )
    const objectName = attachmentObjectName(index, file.name || 'attachment')
    const storagePath = attachmentStoragePath(uid, reportId, objectName)
    try {
      const storageRef = ref(getStorage(getFirebaseApp()), storagePath)
      await uploadBytes(storageRef, file, {
        contentType: file.type || 'application/octet-stream',
      })
    } catch {
      throw new ProblemReportError(
        'upload-failed',
        'attachments',
        'Could not upload an attachment.',
      )
    }
    attachmentMetas.push({
      name: clip(file.name || objectName, 200),
      size: file.size,
      contentType: clip(file.type || 'application/octet-stream', 100),
      storagePath,
    })
  }

  // 2. Report document → Firestore.
  input.onProgress?.('report')
  let diagnostics: DiagnosticsPayload | undefined
  if (input.includeDiagnostics) {
    const identity = await getDeviceIdentity()
    diagnostics = buildDiagnosticsPayload(input.diagnosticsLog ?? '', identity)
  }
  const payload = buildProblemReportPayload(reportId, uid, {
    summary: input.summary,
    description: input.description,
    reporterEmail: user.email,
    attachments: attachmentMetas,
    diagnostics,
  })
  try {
    await setDoc(
      doc(getFirestoreDb(), PROBLEM_REPORT_COLLECTION, reportId),
      {
        ...payload,
        expiresAt: Timestamp.fromDate(payload.expiresAt),
        createdAt: serverTimestamp(),
      },
    )
  } catch {
    throw new ProblemReportError(
      'upload-failed',
      'report',
      'Could not save the report.',
    )
  }

  // 3. Backend files the triage ticket. Failure here does not lose the
  //    report — it is already durable in Firestore/Storage.
  input.onProgress?.('ticket')
  try {
    const ticketId = await fileProblemReportTicket(reportId)
    return { reportId, ticketId }
  } catch (error) {
    if (error instanceof ProblemReportError) error.reportId = reportId
    throw error
  }
}

/**
 * Asks the backend to file (or look up) the triage ticket for a report that
 * already exists in Firestore. Safe to retry — the backend dedupes on
 * reportId, so no duplicate tickets are created.
 */
export async function fileProblemReportTicket(
  reportId: string,
): Promise<string | undefined> {
  const user = getFirebaseAuth().currentUser
  if (!user) {
    throw new ProblemReportError(
      'not-signed-in',
      'ticket',
      'Sign in before sending a report.',
    )
  }
  const endpoint = laEndpoint()
  if (!endpoint) {
    throw new ProblemReportError(
      'unavailable',
      'ticket',
      'The report service is not configured.',
    )
  }
  try {
    const idToken = await user.getIdToken()
    const response = await fetch(`${endpoint}/problem-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, reportId }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = (await response.json().catch(() => ({}))) as {
      ticketId?: string
      error?: string
    }
    if (!response.ok) {
      throw new Error(body.error || `ticket_${response.status}`)
    }
    return body.ticketId
  } catch (error) {
    if (error instanceof ProblemReportError) throw error
    throw new ProblemReportError(
      'ticket-failed',
      'ticket',
      'The report was saved but the support ticket could not be filed yet.',
    )
  }
}
