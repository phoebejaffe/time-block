import {
  doc,
  getDoc,
  onSnapshot,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore'
import type { Plan, BlockLibrary } from './tasks'
import { defaultBlockLibrary, normalizeBlockLibrary } from './tasks'
import {
  defaultPlanArchive,
  normalizePlanArchive,
  type PlanArchive,
} from './planArchive'
import type { PushSnapshot, PushedEvent } from './pushedEvents'
import {
  normalizePushSnapshots,
  normalizePushedEvents,
} from './pushedEvents'
import {
  normalizeCalendarAutoSyncs,
  type CalendarAutoSync,
} from './calendarAutoSync'
import {
  normalizeSavedCalendarUsers,
  type SavedCalendarUser,
} from './savedCalendarUsers'
import {
  defaultUserSettings,
  normalizeUserSettings,
  type UserSettings,
} from './userSettings'
import {
  normalizeBilling,
  normalizeUsage,
  type BillingEntitlement,
  type UsageMeter,
} from './billing'
import {
  normalizeCustomSounds,
  type CustomSoundMap,
} from './customSounds'
import { getFirestoreDb } from './firebase'

export type ExecutionOwner = {
  deviceId: string
  platform: 'ios' | 'web'
  label: string
  startedAt: string
  alarmDelivery?:
    | 'unknown'
    | 'alarmkit'
    | 'notifications'
    | 'partial'
    | 'unavailable'
  /** ISO time when the current declarative alarm-delivery state was published. */
  deliveryUpdatedAt?: string
  /**
   * Run-level alarm switches, mirrored by the owning device so other
   * devices can render the true armed set. Absent until the owner first
   * publishes them.
   */
  disabledAlarmKeys?: string[]
  /** Run-level blanket mute; covers alarms resolved after it was set. */
  muteAllForRun?: boolean
  /**
   * Ownership epoch: monotonically increasing counter that changes on every
   * ownership transfer. New runs start at 1; legacy owner records predate
   * the field and behave as epoch 0. Owner patches and transfers carry the
   * generation they were written against, so stale mutations from a previous
   * ownership epoch — even ones naming the same device again after an
   * A→B→A round trip — are recognized as stale and dropped.
   */
  generation?: number
}

/** Ownership epoch of a possibly-legacy owner record; missing means 0. */
export function executionOwnerGeneration(
  owner: Pick<ExecutionOwner, 'generation'> | null | undefined,
): number {
  return typeof owner?.generation === 'number' &&
    Number.isFinite(owner.generation) &&
    owner.generation >= 0
    ? Math.floor(owner.generation)
    : 0
}

const ALARM_DELIVERIES = new Set<NonNullable<ExecutionOwner['alarmDelivery']>>([
  'unknown',
  'alarmkit',
  'notifications',
  'partial',
  'unavailable',
])

/** Robustly normalize synced execution ownership; malformed/legacy data becomes absent. */
export function normalizeExecutionOwner(raw: unknown): ExecutionOwner | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionOwner>
  if (
    typeof value.deviceId !== 'string' ||
    !value.deviceId ||
    (value.platform !== 'ios' && value.platform !== 'web') ||
    typeof value.startedAt !== 'string' ||
    !value.startedAt ||
    Number.isNaN(Date.parse(value.startedAt))
  ) {
    return null
  }
  const label =
    typeof value.label === 'string' && value.label.trim()
      ? value.label
      : value.platform === 'ios'
        ? 'This iPhone'
        : 'Web browser'
  const disabledAlarmKeys = Array.isArray(value.disabledAlarmKeys)
    ? value.disabledAlarmKeys.filter(
        (key): key is string => typeof key === 'string' && key.length > 0,
      )
    : []
  const alarmDelivery =
    typeof value.alarmDelivery === 'string' &&
    ALARM_DELIVERIES.has(value.alarmDelivery as NonNullable<ExecutionOwner['alarmDelivery']>)
      ? (value.alarmDelivery as NonNullable<ExecutionOwner['alarmDelivery']>)
      : undefined
  return {
    deviceId: value.deviceId,
    platform: value.platform,
    label,
    startedAt: value.startedAt,
    ...(alarmDelivery ? { alarmDelivery } : {}),
    ...(alarmDelivery &&
    typeof value.deliveryUpdatedAt === 'string' &&
    !Number.isNaN(Date.parse(value.deliveryUpdatedAt))
      ? { deliveryUpdatedAt: value.deliveryUpdatedAt }
      : {}),
    ...(disabledAlarmKeys.length ? { disabledAlarmKeys } : {}),
    ...(value.muteAllForRun === true ? { muteAllForRun: true } : {}),
    ...(typeof value.generation === 'number' &&
    Number.isFinite(value.generation) &&
    value.generation >= 1
      ? { generation: Math.floor(value.generation) }
      : {}),
  }
}

/**
 * Cross-device sync via Firestore — one document per signed-in user.
 * Real-time listeners replace Drive polling; last-write-wins by `updatedAt`.
 *
 * Archived plans live in a separate fragment document so the main user doc
 * can load without parsing/hydrating the archive on sign-in.
 */

export type SyncPayload = {
  updatedAt: string
  plan: Plan
  blockLibrary: BlockLibrary
  targetCalendarId: string
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  /** Plan-day instances opted into automatic Google Calendar synchronization. */
  calendarAutoSyncs: CalendarAutoSync[]
  /** Group currently being executed, if any. */
  executingGroupId: string | null
  /** Device that started the run; absent for legacy/interrupted sync. */
  executionOwner?: ExecutionOwner
  /** Immutable id of the active execution run, mirrored from the execution fragment. */
  executionRunId?: string
  /** Fragment revision last mirrored transactionally; legacy clients leave it unchanged. */
  executionMirrorRevision?: number
  /** Random transaction id shared by the authoritative execution fragment and mirror. */
  executionMirrorWriteId?: string
  savedCalendarUsers: SavedCalendarUser[]
  settings: UserSettings
  /** Execution runs this calendar month — soft paywall meter. */
  usage: UsageMeter
  /** Account-wide entitlement, set by the checkout webhook. */
  billing: BillingEntitlement
  /** User-uploaded alarm sounds (registry; audio lives in Firebase Storage). */
  customSounds: CustomSoundMap
  /** Fingerprint of CHANGELOG_ENTRIES when What's new was last opened. */
  changelogSeen?: string
}

export type UserStateSnapshot = SyncPayload & {
  /** Inline archive on older documents — migrate to the fragment, then ignore. */
  legacyPlanArchive?: unknown
  /**
   * Canonical serialization of each synced content field exactly as stored
   * in the raw document (keyed by top-level field name; absent fields are
   * missing). Execution-mirror writes (executingGroupId/executionOwner/
   * executionRunId/executionMirrorRevision/executionMirrorWriteId/updatedAt) are deliberately
   * excluded: they change the document without changing user content, and
   * the listener uses these hashes to tell a real content edit apart from
   * an execution-only echo. Applying the latter as a whole-doc update would
   * reimpose the last synced plan over unsaved local edits.
   */
  fieldHashes?: Record<string, string>
}

/**
 * Deterministic JSON serialization: object keys sort recursively so two
 * Firestore round-trips of the same value hash identically regardless of
 * the key order the document happened to store.
 */
export function canonicalSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalSerialize).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalSerialize(
            (value as Record<string, unknown>)[key],
          )}`,
      )
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** User-doc content keys used for both field writes and freshness hashes. */
export const SYNC_DOC_KEYS = [
  'plan',
  'blockLibrary',
  'targetCalendarId',
  'pushedEvents',
  'pushSnapshots',
  'calendarAutoSyncs',
  'savedCalendarUsers',
  'settings',
  'usage',
  'billing',
  'customSounds',
  'changelogSeen',
  'planArchive',
] as const

/** Execution mirror fields and updatedAt are deliberately excluded. */
export const SYNC_CONTENT_HASH_KEYS = SYNC_DOC_KEYS

/** Hash the raw document's content fields for mirror-echo detection. */
export function contentFieldHashes(
  data: Record<string, unknown>,
): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const key of SYNC_CONTENT_HASH_KEYS) {
    if (key in data) hashes[key] = canonicalSerialize(data[key])
  }
  return hashes
}

export type PlanArchiveSyncPayload = {
  updatedAt: string
  planArchive: PlanArchive
}

export class InvalidSyncedDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidSyncedDataError'
  }
}

function isValidUpdatedAt(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Number.isFinite(Date.parse(value))
  )
}

class UserDataSyncError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserDataSyncError'
  }
}

function userDocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid)
}

function planArchiveDocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid, 'fragments', 'planArchive')
}

/** Live updates for this user's synced state (including the initial snapshot). */
export function subscribeUserState(
  uid: string,
  onData: (payload: UserStateSnapshot | null) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    userDocRef(uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null)
        return
      }
      const data = snap.data() as Partial<SyncPayload> & { planArchive?: unknown }
      if (!isValidUpdatedAt(data.updatedAt)) {
        onError(
          new InvalidSyncedDataError(
            'Synced user data has an invalid updatedAt value.',
          ),
        )
        return
      }
      if (!data.plan || typeof data.plan !== 'object') {
        onError(
          new InvalidSyncedDataError(
            'Synced user data is missing a valid plan.',
          ),
        )
        return
      }
      const executionOwner = normalizeExecutionOwner(data.executionOwner)
      onData({
        updatedAt: data.updatedAt,
        plan: data.plan as Plan,
        blockLibrary:
          data.blockLibrary != null
            ? normalizeBlockLibrary(data.blockLibrary)
            : defaultBlockLibrary(),
        targetCalendarId:
          typeof data.targetCalendarId === 'string' ? data.targetCalendarId : '',
        pushedEvents: normalizePushedEvents(data.pushedEvents),
        pushSnapshots: normalizePushSnapshots(data.pushSnapshots),
        calendarAutoSyncs: normalizeCalendarAutoSyncs(data.calendarAutoSyncs),
        executingGroupId:
          typeof data.executingGroupId === 'string' && data.executingGroupId
            ? data.executingGroupId
            : null,
        ...(executionOwner ? { executionOwner } : {}),
        ...(typeof data.executionRunId === 'string' && data.executionRunId
          ? { executionRunId: data.executionRunId }
          : {}),
        ...(typeof data.executionMirrorRevision === 'number' &&
        Number.isFinite(data.executionMirrorRevision)
          ? {
              executionMirrorRevision: Math.max(
                0,
                Math.floor(data.executionMirrorRevision),
              ),
            }
          : {}),
        ...(typeof data.executionMirrorWriteId === 'string' &&
        data.executionMirrorWriteId
          ? { executionMirrorWriteId: data.executionMirrorWriteId }
          : {}),
        savedCalendarUsers: normalizeSavedCalendarUsers(data.savedCalendarUsers),
        settings:
          data.settings != null
            ? normalizeUserSettings(data.settings)
            : defaultUserSettings(),
        usage: normalizeUsage(data.usage),
        billing: normalizeBilling(data.billing),
        customSounds: normalizeCustomSounds(data.customSounds),
        changelogSeen:
          typeof data.changelogSeen === 'string' ? data.changelogSeen : '',
        legacyPlanArchive: data.planArchive,
        fieldHashes: contentFieldHashes(data as Record<string, unknown>),
      })
    },
    (err) => onError(err instanceof Error ? err : new Error(String(err))),
  )
}

/**
 * Write the user's synced state document. Callers pass the full payload or
 * only the fields that changed — the write merges, so untouched fields keep
 * their remote values and FieldValue sentinels (e.g. deleteField) apply.
 * A partial write can never clobber fields it doesn't name.
 */
export async function saveUserState(
  uid: string,
  payload: { updatedAt: string } & Record<string, unknown>,
): Promise<void> {
  try {
    await setDoc(userDocRef(uid), payload, { merge: true })
  } catch (err) {
    throw new UserDataSyncError(
      err instanceof Error ? err.message : 'Could not save to Firestore',
    )
  }
}

/** One-time read of the archived-plans fragment (null when missing). */
export async function fetchPlanArchive(
  uid: string,
): Promise<PlanArchiveSyncPayload | null> {
  const snap = await getDoc(planArchiveDocRef(uid))
  if (!snap.exists()) return null
  const data = snap.data() as Partial<PlanArchiveSyncPayload>
  if (!isValidUpdatedAt(data.updatedAt)) {
    throw new InvalidSyncedDataError(
      'Synced archive data has an invalid updatedAt value.',
    )
  }
  return {
    updatedAt: data.updatedAt,
    planArchive:
      data.planArchive != null
        ? normalizePlanArchive(data.planArchive)
        : defaultPlanArchive(),
  }
}

/** Live updates for archived plans (including the initial snapshot). */
export function subscribePlanArchive(
  uid: string,
  onData: (payload: PlanArchiveSyncPayload | null) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    planArchiveDocRef(uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null)
        return
      }
      const data = snap.data() as Partial<PlanArchiveSyncPayload>
      if (!isValidUpdatedAt(data.updatedAt)) {
        onError(
          new InvalidSyncedDataError(
            'Synced archive data has an invalid updatedAt value.',
          ),
        )
        return
      }
      onData({
        updatedAt: data.updatedAt,
        planArchive:
          data.planArchive != null
            ? normalizePlanArchive(data.planArchive)
            : defaultPlanArchive(),
      })
    },
    (err) => onError(err instanceof Error ? err : new Error(String(err))),
  )
}

/** Create or overwrite the archived-plans fragment document. */
export async function savePlanArchive(
  uid: string,
  payload: PlanArchiveSyncPayload,
): Promise<void> {
  try {
    await setDoc(planArchiveDocRef(uid), payload)
  } catch (err) {
    throw new UserDataSyncError(
      err instanceof Error ? err.message : 'Could not save archived plans',
    )
  }
}

/** Copy inline archive from a legacy user doc into the fragment when needed. */
export async function migrateLegacyPlanArchive(
  uid: string,
  legacy: unknown,
  save: typeof savePlanArchive = savePlanArchive,
): Promise<void> {
  const existing = await fetchPlanArchive(uid)
  if (existing) return
  const planArchive = normalizePlanArchive(legacy)
  await save(uid, {
    updatedAt: planArchive.updatedAt || new Date().toISOString(),
    planArchive,
  })
}
