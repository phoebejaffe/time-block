import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import {
  compactWidgetSnapshotAlarm,
  type WidgetSnapshot,
  type WidgetSnapshotAlarm,
} from './widgetSnapshot'
import type { LaPushRegistration } from './laPush'

/**
 * Actions enqueued by native surfaces the JS app doesn't own — widget
 * buttons and Live Activity launches. Notification actions arrive through
 * @capacitor/local-notifications' own event channel instead.
 */
export type PendingAction = {
  type: 'done' | 'delay' | 'delay5' | 'skip' | 'openRun'
  /** Empty for openRun when the native snapshot was unavailable at tap time. */
  groupId: string
  taskId?: string
  /** Fire time when the action came from a run alarm. */
  alarmFireAt?: string
  /** When the native side queued the action; absent on notification taps. */
  enqueuedAt?: string
}

const PENDING_ACTION_TYPES = new Set<PendingAction['type']>([
  'done',
  'delay',
  'delay5',
  'skip',
  'openRun',
])

export function isPendingAction(value: unknown): value is PendingAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const action = value as Record<string, unknown>
  if (
    typeof action.type !== 'string' ||
    !PENDING_ACTION_TYPES.has(action.type as PendingAction['type']) ||
    typeof action.groupId !== 'string' ||
    (action.type !== 'openRun' && action.groupId.length === 0)
  ) {
    return false
  }
  return (
    (action.taskId === undefined ||
      (typeof action.taskId === 'string' && action.taskId.length > 0)) &&
    (action.alarmFireAt === undefined ||
      (typeof action.alarmFireAt === 'string' &&
        Number.isFinite(Date.parse(action.alarmFireAt)))) &&
    (action.enqueuedAt === undefined ||
      (typeof action.enqueuedAt === 'string' &&
        Number.isFinite(Date.parse(action.enqueuedAt))))
  )
}

function isNonEmptyToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    value.trim() === value &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 0x20)
  )
}

function isActivityEnvironment(
  value: unknown,
): value is 'sandbox' | 'production' {
  return value === 'sandbox' || value === 'production'
}

export function isLaPushRegistration(
  value: unknown,
): value is LaPushRegistration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const registration = value as Record<string, unknown>
  return (
    typeof registration.activityId === 'string' &&
    /^[A-Za-z0-9_-]{1,200}$/.test(registration.activityId) &&
    isNonEmptyToken(registration.token) &&
    isActivityEnvironment(registration.env)
  )
}

export function isLaPushToStartToken(
  value: unknown,
): value is LaPushToStartToken {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const registration = value as Record<string, unknown>
  return (
    (registration.token === null || isNonEmptyToken(registration.token)) &&
    isActivityEnvironment(registration.env)
  )
}

/**
 * Whether a drained native action is too old to apply: a tap only means
 * something near when it happened — one queued while the app was dead
 * must not mutate whatever run is live when it finally drains. delay5
 * keys off the alarm's fire time; widget taps key off the enqueue stamp.
 * Actions with neither timestamp (older native builds) stay permissive.
 */
export function isPendingActionStale(
  action: Pick<PendingAction, 'alarmFireAt' | 'enqueuedAt'>,
  nowMs: number,
  graceMs: number,
): boolean {
  const actionAtMs = Math.max(
    Date.parse(action.alarmFireAt ?? '') || 0,
    Date.parse(action.enqueuedAt ?? '') || 0,
  )
  return actionAtMs > 0 && nowMs - actionAtMs > graceMs
}

export type NativeDeviceIdentity = {
  deviceId: string
  label: string
  platform: 'ios'
  /** Hardware family ("iPhone"/"iPad") — absent on older native builds. */
  model?: string
}

export type AlarmDelivery =
  | 'unknown'
  | 'alarmkit'
  | 'notifications'
  | 'partial'
  | 'unavailable'

export type AlarmCapabilityDelivery = Exclude<AlarmDelivery, 'partial'>

export type AlarmCapabilities = {
  supported: boolean
  authorization: string
  delivery: AlarmCapabilityDelivery
  osVersion: string
}

export type SyncAlarmsResult = {
  scheduled?: number
  warning?: string
}

export type TestAlarmResult = {
  delivery: 'alarmkit' | 'notifications' | 'unavailable'
}

export interface TimeBlockBridgePlugin {
  pushSnapshot(options: { snapshot: string }): Promise<void>
  consumePendingActions(): Promise<{ actions: PendingAction[] }>
  /** Legacy destructive diagnostic drain kept for compatibility with older web bundles. */
  drainDiag(): Promise<{ lines: string[] }>
  appendDiag(options: { line: string }): Promise<void>
  readDiag(): Promise<{ text: string }>
  clearDiag(): Promise<void>
  getStorefrontCountry(): Promise<{ country: string }>
  getDeviceIdentity(): Promise<NativeDeviceIdentity>
  getAlarmCapabilities(): Promise<AlarmCapabilities>
  requestAlarmAuthorization(): Promise<AlarmCapabilities>
  /** Desired future run alarms, serialized as a JSON array by iosAlarms.ts. */
  syncAlarms(options: { alarms: string }): Promise<SyncAlarmsResult | void>
  cancelAlarms(): Promise<void>
  /** Hard-cancel AlarmKit registrations whose delivery keys share one run scope prefix. */
  cancelAlarmsWithKeyPrefix(options: { keyPrefix: string }): Promise<void>
  stopAlarm(options: { key: string }): Promise<void>
  /** One-shot diagnostic alarm through the real delivery path (not desired-set managed). */
  testAlarm(options: {
    title: string
    body: string
    inSeconds: number
    soundFile?: string
  }): Promise<TestAlarmResult>
  playAlarmSoundPreview(options: {
    soundFile: string
    playbackId: string
  }): Promise<{ duration: number }>
  stopAlarmSoundPreview(options: { playbackId?: string }): Promise<void>
  /** Spike: synthesize a distinctive tone into Library/Sounds for AlarmKit resolution testing. */
  installSpikeLibrarySound(): Promise<{ path: string; soundFile: string }>
  /** Download a custom sound into ~/Library/Sounds (no-op if already installed). */
  installAlarmSound(options: {
    soundFile: string
    url: string
  }): Promise<{ installed: boolean }>
  /** Delete a sound file from ~/Library/Sounds. */
  removeLibrarySound(options: { soundFile: string }): Promise<void>
  /**
   * Reconcile ~/Library/Sounds for run alarms: install missing custom files
   * from `sounds` (JSON [{name,url}]) and delete custom-* files not in the
   * `keep` whitelist (JSON [name]) — which covers every registered sound,
   * not just the ones this run references. Older payloads without `keep`
   * prune against `sounds` only.
   */
  syncLibrarySounds(options: { sounds: string; keep?: string }): Promise<void>
  /**
   * Awaitably clear account-scoped native state during account deletion.
   * `uid` scopes the pending Live Activity end cleanup to the deleting
   * account (ends queued for a different account survive); when omitted
   * the plugin falls back to the last uid it stamped at sign-in.
   */
  clearAccountState(options?: { uid?: string }): Promise<void>
  /** Deep-link to this app's page in iOS Settings (alarm/notification permission recovery). */
  openSettings(): Promise<void>
  startLiveActivity(options: { activity: string; runId?: string }): Promise<void>
  /**
   * count = activities updated; 0 means none alive (restart), -1 N/A.
   * `keepActivityId` names the activity the backend is aimed at — the
   * plugin ends any other listed activity (plus anything in
   * `deadActivityIds`, tokens the server has 410'd) instead of updating
   * it, so stale presentations can't linger as frozen cards.
   */
  updateLiveActivity(options: {
    activity: string
    keepActivityId?: string
    deadActivityIds?: string[]
    runId?: string
  }): Promise<{ count: number }>
  endLiveActivity(options?: { activityOnly?: boolean; runId?: string }): Promise<void>
  /** Latest push-to-start token (iOS 17.2+); token is null when unsupported. */
  getPushToStartToken(): Promise<LaPushToStartToken>
  /**
   * Re-emit `laPushToken` for every live activity — covers tokens issued
   * before JS listeners attach (push-started successors wake the app into
   * a cold webview).
   */
  syncLiveActivityTokens(): Promise<void>
  /**
   * Whether automatic calendar sync currently has pending or active writes.
   * Native uses this foreground-known state to take a finite task assertion
   * if the app backgrounds before the write has finished.
   */
  setCalendarSyncBackgroundWork(options: { active: boolean }): Promise<void>
  /**
   * Mirrors pending/in-flight Live Activity backend registration work so the
   * native shell can briefly extend it across a background transition.
   */
  setLiveActivityPublishBackgroundWork(options: { active: boolean }): Promise<void>
  /** Hand the plugin the la backend URL so it can publish tokens natively
   * when the webview isn't running (locked-phone background launch). */
  configureLaPublish(opts: {
    endpoint?: string | null
    uid?: string | null
  }): Promise<void>
  /** Fires on first issue and every rotation of an activity's APNs token. */
  addListener(
    eventName: 'laPushToken',
    listenerFunc: (event: LaPushRegistration) => void,
  ): Promise<PluginListenerHandle>
  /** Fires on issue + rotation of the device-level push-to-start token. */
  addListener(
    eventName: 'laPushToStartToken',
    listenerFunc: (event: LaPushToStartToken) => void,
  ): Promise<PluginListenerHandle>
}

export type LaPushToStartToken = {
  token: string | null
  env: 'sandbox' | 'production'
}

export type LiveActivityUpcomingAlarm = WidgetSnapshotAlarm

export type LiveActivityState = {
  group: WidgetSnapshot['groups'][number]
  startedAt: string
  /** Immutable execution-run lineage shared by rotated successor activities. */
  executionRunId?: string
  /**
   * All of the alarm-owner's enabled run alarms — including already-fired
   * entries so the widget can dim their ticks. The field keeps its original
   * name for wire compatibility (server/la.js converts `fireAt` under this
   * key) and stays optional so older Swift decoders remain tolerant.
   */
  upcomingAlarms?: LiveActivityUpcomingAlarm[]
}

export function serializeSnapshot(snapshot: WidgetSnapshot): string {
  return JSON.stringify(snapshot)
}

export function serializeActivity(
  group: WidgetSnapshot['groups'][number],
  startedAt: Date,
  upcomingAlarms: readonly LiveActivityUpcomingAlarm[] = [],
  executionRunId?: string | null,
): string {
  const state: LiveActivityState = {
    group,
    startedAt: startedAt.toISOString(),
    ...(executionRunId ? { executionRunId } : {}),
    ...(upcomingAlarms.length > 0
      ? { upcomingAlarms: upcomingAlarms.map(compactWidgetSnapshotAlarm) }
      : {}),
  }
  return JSON.stringify(state)
}

export const TimeBlockBridge =
  registerPlugin<TimeBlockBridgePlugin>('TimeBlockBridge')
