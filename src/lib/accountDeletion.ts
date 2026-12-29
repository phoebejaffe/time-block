import { CALENDAR_SYNC_OUTBOX_STORAGE_KEY } from './calendarSyncOutbox'

const DELETE_ACCOUNT_ENDPOINT =
  import.meta.env.VITE_LA_ENDPOINT as string | undefined

export const ACCOUNT_DELETION_PENDING_KEY =
  'time-block:account-deletion-pending:v1'

export type PendingAccountDeletion = {
  uid: string
  stage: 'server-pending' | 'local-cleanup'
}

export const ACCOUNT_LOCAL_STORAGE_KEYS = [
  'time-block:run-alarms:v1',
  'time-block:execution-outbox:v1',
  'time-block:la-end-outbox:v1',
  'time-block:la-active-run:v1',
  CALENDAR_SYNC_OUTBOX_STORAGE_KEY,
  'time-blocking.google-session',
  'time-blocking.google-remember',
  'time-blocking.committed-days',
  'time-blocking.pushed-events',
  'time-blocking.pushed-snapshots',
  'timeblock.appDiagnostics.v1',
  ACCOUNT_DELETION_PENDING_KEY,
] as const

export const PRESERVED_DEVICE_LOCAL_STORAGE_KEYS = [
  'time-block:theme',
  'time-block:font-scale',
  'time-block:calendar-open',
  'time-block:last-seen-build-time',
  'time-blocking.mobile-split-calendar',
  'time-blocking.sidebar-width',
  'time-blocking.help-nudge-dismissed',
  'tbSeamPush',
  'time-block:device-id:v1',
] as const

export class AccountDeletionError extends Error {
  readonly code: string
  readonly remaining: string[]

  constructor(code: string, message: string, remaining: string[] = []) {
    super(message)
    this.name = 'AccountDeletionError'
    this.code = code
    this.remaining = remaining
  }
}

type PreflightResult = {
  ready: boolean
  pending?: boolean
  completed?: boolean
  version?: number
}

type DeleteResult = {
  ok: boolean
  alreadyComplete?: boolean
  error?: string
  remaining?: string[]
}

const REMAINING_LABELS: Record<string, string> = {
  'live-activity-data': 'Live Activity records',
  'live-activity-start-tokens': 'device Live Activity credentials',
  'live-activity-tasks': 'scheduled Live Activity cleanup',
  'live-activity-end-pushes': 'active Live Activities',
  'storage-sounds': 'uploaded alarm sounds',
  'problem-reports': 'problem reports and attachments',
  'linear-tickets': 'filed problem-report tickets',
  'firestore-user-data': 'synced plans, settings, and archives',
  'firebase-auth': 'the Time Block sign-in account',
}

function endpointUrl(path: string): string {
  const base = DELETE_ACCOUNT_ENDPOINT?.replace(/\/+$/, '')
  if (!base) {
    throw new AccountDeletionError(
      'deletion_unavailable',
      'Account deletion is temporarily unavailable. Please try again later.',
    )
  }
  return `${base}/delete-account${path}`
}

async function requestJson<T>(
  path: string,
  idToken: string,
): Promise<{ response: Response; body: T }> {
  let response: Response
  try {
    response = await fetch(endpointUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    })
  } catch {
    throw new AccountDeletionError(
      'network_unavailable',
      'Could not reach the deletion service. Check your connection and retry.',
    )
  }

  let body: T
  try {
    body = (await response.json()) as T
  } catch {
    throw new AccountDeletionError(
      'invalid_response',
      'The deletion service returned an unreadable response. Retry to check the deletion status.',
    )
  }
  return { response, body }
}

export async function preflightAccountDeletion(
  idToken: string,
): Promise<PreflightResult> {
  const { response, body } = await requestJson<PreflightResult>(
    '/preflight',
    idToken,
  )
  if (!response.ok || !body.ready) {
    if (body.pending === false) {
      // The server only sends an explicit pending:false after verifying no
      // tombstone exists — a definitive "nothing started", unlike the
      // ambiguous deletion_unavailable a network/lookup failure produces.
      throw new AccountDeletionError(
        'deletion_not_started',
        'Account deletion is unavailable right now. No deletion has started; your account is unchanged.',
      )
    }
    throw new AccountDeletionError(
      'deletion_unavailable',
      'Account deletion is temporarily unavailable. Your account has not been deleted.',
    )
  }
  if (body.version !== 1) {
    throw new AccountDeletionError(
      'unsupported_version',
      'This app needs an update before it can delete your account.',
    )
  }
  return body
}

export async function deleteAccountOnServer(
  idToken: string,
): Promise<DeleteResult> {
  const { response, body } = await requestJson<DeleteResult>(
    '',
    idToken,
  )
  if (!response.ok || !body.ok) {
    const remaining = Array.isArray(body.remaining) ? body.remaining : []
    if (body.error === 'recent_auth_required') {
      throw new AccountDeletionError(
        'recent_auth_required',
        'Sign in again with Google, then retry account deletion.',
      )
    }
    if (body.error === 'deletion_unavailable') {
      throw new AccountDeletionError(
        'deletion_unavailable',
        'Account deletion is unavailable. Your account has not been deleted; retry when the service is available.',
      )
    }
    throw new AccountDeletionError(
      typeof body.remaining === 'undefined'
        ? 'deletion_failed'
        : 'deletion_incomplete',
      remaining.length
        ? `Deletion is still in progress. Time Block could not yet remove: ${remaining
            .map((item) => REMAINING_LABELS[item] ?? 'some account data')
            .join(', ')}. Retry to finish cleanup.`
        : 'Deletion has not been confirmed. Retry to check and finish cleanup.',
      remaining,
    )
  }
  return body
}

export function savePendingAccountDeletion(
  uid: string,
  stage: PendingAccountDeletion['stage'] = 'server-pending',
  storage: Storage = window.localStorage,
): void {
  storage.setItem(
    ACCOUNT_DELETION_PENDING_KEY,
    JSON.stringify({ uid, stage } satisfies PendingAccountDeletion),
  )
}

export function readPendingAccountDeletionRecord(
  storage: Storage = window.localStorage,
): PendingAccountDeletion | null {
  const raw = storage.getItem(ACCOUNT_DELETION_PENDING_KEY)
  if (!raw) return null
  try {
    const record = JSON.parse(raw) as Partial<PendingAccountDeletion>
    if (
      typeof record.uid === 'string' &&
      record.uid &&
      (record.stage === 'server-pending' || record.stage === 'local-cleanup')
    ) {
      return { uid: record.uid, stage: record.stage }
    }
  } catch {
    // Older builds stored the uid directly.
  }
  // The legacy fallback still requires a plausible uid: corrupted storage
  // (a JSON fragment, markup, whitespace-padded garbage) must not lock the
  // app behind a deletion gate keyed to nonsense. Firebase uids are
  // alphanumeric, at most 128 chars.
  if (/^[A-Za-z0-9]{8,128}$/.test(raw)) {
    return { uid: raw, stage: 'server-pending' }
  }
  return null
}

export function readPendingAccountDeletion(
  storage: Storage = window.localStorage,
): string | null {
  return readPendingAccountDeletionRecord(storage)?.uid ?? null
}

export function clearPendingAccountDeletion(
  storage: Storage = window.localStorage,
): void {
  storage.removeItem(ACCOUNT_DELETION_PENDING_KEY)
}

export function clearAccountLocalStorage(
  storage: Storage = window.localStorage,
): void {
  for (const key of ACCOUNT_LOCAL_STORAGE_KEYS) storage.removeItem(key)
}

export function accountDeletionErrorMessage(error: unknown): string {
  if (error instanceof AccountDeletionError) return error.message
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === 'auth/requires-recent-login'
  ) {
    return 'Sign in again with Google, then retry account deletion.'
  }
  return error instanceof Error
    ? error.message
    : 'Account deletion could not be completed. Retry or contact privacy@timeblock.day.'
}
