import {
  LocalNotifications,
  type LocalNotificationSchema,
} from '@capacitor/local-notifications'
import { getAlarmSound } from './alarmSounds'
import {
  customSoundFilename,
  customSoundIds,
  getCustomSoundMeta,
  isCustomSoundId,
} from './customSounds'
import type { ResolvedBlockAlarm } from './blockAlarms'
import { logDiagnostic } from './appDiagnostics'
import { notificationId } from './blockNotifications'
import { RUN_ALARM_ACTION_TYPE } from './iosNotifications'
import { TimeBlockBridge, type SyncAlarmsResult } from './nativeBridge'
import {
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
} from './tasks'

/** The fields the alarm surfaces need out of a resolved block alarm. */
export type RunAlarmView = Pick<
  ResolvedBlockAlarm,
  | 'key'
  | 'groupId'
  | 'taskId'
  | 'alarmId'
  | 'fireAt'
  | 'taskTitle'
  | 'name'
  | 'suppressedReason'
  | 'alertTitle'
  | 'alertBody'
  | 'effectiveSoundId'
  | 'timingLabel'
>

export const RUN_ALARM_NOTIFICATION_NAMESPACE = 'timeblock-run-alarm'
export const DELAY5_GRACE_MS = 10 * 60_000
export const RECENTLY_DUE_ALARM_GRACE_MS = 120_000
/** iOS silently drops pending local notifications past 64 per app, and
 * block-start notifications (§12.5) share that budget. */
export const FALLBACK_PENDING_NOTIFICATION_LIMIT = 64
export const TEST_ALARM_LEAD_SECONDS = 15

/**
 * Native/fallback registration keys are delivery-private and run-scoped. The
 * logical alarm key remains group-derived for UI and run controls; prefixing
 * it with the immutable execution run id lets one run be hard-cancelled
 * without touching concurrent siblings or a later restart of the same plan.
 */
export function scopedRunAlarmDeliveryKey(scope: string, key: string): string {
  return `run:${scope}:${key}`
}

export function scopedRunAlarmDeliveryPrefix(scope: string): string {
  return `run:${scope}:`
}

/** Bundled Core Audio filename for an effective sound id, when one is known. */
export function alarmSoundFile(soundId: string): string | undefined {
  if (isCustomSoundId(soundId)) return customSoundFilename(soundId)
  return getAlarmSound(soundId)?.nativeFilename
}

/**
 * Install every custom sound the desired alarms reference into
 * Library/Sounds and prune installed custom files no longer needed.
 * Both native surfaces (AlarmKit and the notification fallback) resolve
 * sounds from Library/Sounds, so this runs regardless of delivery path.
 */
export async function syncLibrarySoundsForAlarms(
  alarms: RunAlarmView[],
): Promise<void> {
  const desired = new Map<string, string>()
  for (const alarm of alarms) {
    if (!isCustomSoundId(alarm.effectiveSoundId)) continue
    const meta = getCustomSoundMeta(alarm.effectiveSoundId)
    if (!meta) continue
    desired.set(customSoundFilename(alarm.effectiveSoundId), meta.downloadUrl)
  }
  // The prune whitelist is every registered sound — not just the ones this
  // run's alarms reference — so an installed-but-unreferenced file isn't
  // deleted and re-downloaded on the next reconcile.
  const keep = [...customSoundIds()].map(customSoundFilename)
  await TimeBlockBridge.syncLibrarySounds({
    sounds: JSON.stringify(
      [...desired].map(([name, url]) => ({ name, url })),
    ),
    keep: JSON.stringify(keep),
  })
}

/** Download a registered custom sound into Library/Sounds (preview path). */
export async function ensureCustomSoundInstalled(id: string): Promise<void> {
  const meta = getCustomSoundMeta(id)
  if (!meta) return
  await TimeBlockBridge.installAlarmSound({
    soundFile: customSoundFilename(id),
    url: meta.downloadUrl,
  })
}

/** Best-effort removal of an installed custom sound file. */
export async function removeLibrarySound(soundFile: string): Promise<void> {
  await TimeBlockBridge.removeLibrarySound({ soundFile })
}

export async function syncNativeRunAlarms(
  alarms: RunAlarmView[],
): Promise<SyncAlarmsResult | void> {
  await syncLibrarySoundsForAlarms(alarms).catch((err) => {
    logDiagnostic('alarm', 'library-sounds-sync-error', {
      error: err instanceof Error ? err.message : String(err),
    })
  })
  logDiagnostic('alarm', 'native-sync-request', { desiredCount: alarms.length })
  const result = await TimeBlockBridge.syncAlarms({
    alarms: JSON.stringify(
      alarms.map((alarm) => {
        const soundFile = alarmSoundFile(alarm.effectiveSoundId)
        return {
          key: alarm.key,
          fireAt: new Date(alarm.fireAt).toISOString(),
          title: alarm.alertTitle,
          body: alarm.alertBody,
          ...(soundFile ? { soundFile } : {}),
          groupId: alarm.groupId,
          taskId: alarm.taskId,
        }
      }),
    ),
  })
  logDiagnostic('alarm', 'native-sync-returned', {
    result: result && typeof result === 'object' ? result : null,
  })
  return result
}

export async function cancelNativeRunAlarms(): Promise<void> {
  logDiagnostic('alarm', 'native-cancel-request')
  await TimeBlockBridge.cancelAlarms()
  logDiagnostic('alarm', 'native-cancel-complete')
}

/** Settings-page diagnostic: a real one-shot alarm ~15s out through whichever path this device uses. */
export async function scheduleTestAlarm(
  soundId: string,
): Promise<{ delivery: 'alarmkit' | 'notifications' | 'unavailable' }> {
  const soundFile = alarmSoundFile(soundId)
  return TimeBlockBridge.testAlarm({
    title: 'Time Block test alarm',
    body: 'This is what a block alarm looks and sounds like.',
    inSeconds: TEST_ALARM_LEAD_SECONDS,
    ...(soundFile ? { soundFile } : {}),
  })
}

/** Spike: install the synthesized Library/Sounds tone, then fire a real test alarm with it. */
export async function scheduleLibrarySoundsTestAlarm(): Promise<{
  delivery: 'alarmkit' | 'notifications' | 'unavailable'
}> {
  const installed = await TimeBlockBridge.installSpikeLibrarySound()
  logDiagnostic('alarm', 'spike-libsound-installed', {
    path: installed.path,
    soundFile: installed.soundFile,
  })
  return TimeBlockBridge.testAlarm({
    title: 'Time Block Library/Sounds test',
    body: 'This alarm is using a sound installed outside the app bundle.',
    inSeconds: TEST_ALARM_LEAD_SECONDS,
    soundFile: installed.soundFile,
  })
}

/** Spike: install the tone and play it through the native preview path. */
export async function previewLibrarySoundsTestTone(): Promise<void> {
  const installed = await TimeBlockBridge.installSpikeLibrarySound()
  await TimeBlockBridge.playAlarmSoundPreview({
    soundFile: installed.soundFile,
    playbackId: `spike-preview-${Date.now()}`,
  })
}

function fingerprint(alarm: RunAlarmView): string {
  return JSON.stringify([
    alarm.fireAt,
    alarm.alertTitle,
    alarm.alertBody,
    alarm.effectiveSoundId,
    alarm.taskId,
  ])
}

/** Local-notification schema for the pre-iOS-26 fallback surface. */
export function fallbackAlarmNotificationSchemas(
  alarms: RunAlarmView[],
): LocalNotificationSchema[] {
  return alarms.map((alarm) => {
    const soundFile = alarmSoundFile(alarm.effectiveSoundId)
    return {
      id: notificationId(`${RUN_ALARM_NOTIFICATION_NAMESPACE}:${alarm.key}`),
      title: alarm.alertTitle,
      body: alarm.alertBody,
      schedule: { at: new Date(alarm.fireAt), allowWhileIdle: true },
      actionTypeId: RUN_ALARM_ACTION_TYPE,
      interruptionLevel: 'timeSensitive',
      ...(soundFile ? { sound: soundFile } : {}),
      extra: {
        alarmNamespace: RUN_ALARM_NOTIFICATION_NAMESPACE,
        fingerprint: fingerprint(alarm),
        fireAt: alarm.fireAt,
        key: alarm.key,
        groupId: alarm.groupId,
        taskId: alarm.taskId,
      },
    }
  })
}

type PendingFallbackNotification = {
  id: number
  extra?: {
    alarmNamespace?: unknown
    fingerprint?: unknown
    fireAt?: unknown
    key?: unknown
  }
}

/** Diff pending fallback notifications by stable namespaced id plus payload fingerprint. */
export function reconcileFallbackAlarmNotifications(
  pending: PendingFallbackNotification[],
  desired: LocalNotificationSchema[],
  nowMs = Date.now(),
): { cancel: number[]; schedule: LocalNotificationSchema[] } {
  const ours = pending.filter(
    (n) => n.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE,
  )
  const desiredById = new Map(desired.map((n) => [n.id, n]))
  const cancel = ours
    .filter((n) => {
      const next = desiredById.get(n.id)
      const stale = !next || next.extra?.fingerprint !== n.extra?.fingerprint
      if (!stale) return false
      // A changed alarm supersedes its pending twin even inside the grace
      // window — keeping it would fire the old payload alongside the new
      // schedule (the delay-5-at-fire-time reschedule hit exactly this).
      if (next) return true
      const fireAt = n.extra?.fireAt
      // A reconcile can cross the fire instant while local-notification
      // delivery is slightly late. Don't rescind an alarm that is due now;
      // the next reconcile after the grace window cleans it up.
      return !(
        typeof fireAt === 'number' &&
        fireAt <= nowMs &&
        nowMs - fireAt <= RECENTLY_DUE_ALARM_GRACE_MS
      )
    })
    .map((n) => n.id)
  const pendingUnchanged = new Set(
    ours
      .filter((n) => {
        const next = desiredById.get(n.id)
        return next && next.extra?.fingerprint === n.extra?.fingerprint
      })
      .map((n) => n.id),
  )
  return {
    cancel,
    schedule: desired.filter((n) => !pendingUnchanged.has(n.id)),
  }
}

/** Reconcile fallback alarm notifications without touching legacy block-start notifications. */
export async function syncFallbackAlarmNotifications(
  alarms: RunAlarmView[],
): Promise<{ scheduled: number; warning: string | null }> {
  await syncLibrarySoundsForAlarms(alarms).catch((err) => {
    logDiagnostic('alarm', 'library-sounds-sync-error', {
      error: err instanceof Error ? err.message : String(err),
    })
  })
  const desired = fallbackAlarmNotificationSchemas(alarms)
  const { notifications: pending } = await LocalNotifications.getPending()
  const ours = pending.filter(
    (n) => n.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE,
  ) as PendingFallbackNotification[]
  // Clamp the desired set to the pending-notification budget actually left
  // after other app notifications (block-start alerts share the 64 cap);
  // otherwise iOS silently drops the overflow.
  const budget = Math.max(
    0,
    FALLBACK_PENDING_NOTIFICATION_LIMIT - (pending.length - ours.length),
  )
  const capped =
    desired.length <= budget
      ? desired
      : [...desired]
          .sort((a, b) => Number(a.extra?.fireAt) - Number(b.extra?.fireAt))
          .slice(0, budget)
  const warning =
    capped.length < desired.length
      ? `iOS limits pending notifications, so the latest ${desired.length - capped.length} alarm${desired.length - capped.length === 1 ? '' : 's'} won't fire`
      : null
  const { cancel, schedule } = reconcileFallbackAlarmNotifications(ours, capped)
  logDiagnostic('alarm', 'fallback-reconcile', {
    desiredCount: desired.length,
    cappedCount: capped.length,
    warning,
    pendingCount: ours.length,
    cancelIds: cancel,
    scheduleCount: schedule.length,
    schedule: schedule.map((notification) => ({
      id: notification.id,
      fireAt: notification.extra?.fireAt,
      title: notification.title,
    })),
  })
  if (cancel.length) {
    await LocalNotifications.cancel({
      notifications: cancel.map((id) => ({ id })),
    })
  }
  if (schedule.length) {
    await LocalNotifications.schedule({ notifications: schedule })
  }

  const desiredIds = new Set(capped.map((n) => n.id))
  const { notifications: delivered } =
    await LocalNotifications.getDeliveredNotifications()
  const staleDelivered = delivered
    .filter(
      (n) =>
        n.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE &&
        !desiredIds.has(n.id),
    )
    .map((n) => n.id)
  if (staleDelivered.length) {
    await LocalNotifications.removeDeliveredNotificationsById({
      ids: staleDelivered,
    })
    logDiagnostic('alarm', 'fallback-remove-stale-delivered', { ids: staleDelivered })
  }
  return { scheduled: capped.length, warning }
}

export async function cancelFallbackAlarmNotifications(): Promise<void> {
  const { notifications: pending } = await LocalNotifications.getPending()
  const ours = pending
    .filter((n) => n.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE)
    .map((n) => ({ id: n.id }))
  if (ours.length) await LocalNotifications.cancel({ notifications: ours })

  const { notifications: delivered } =
    await LocalNotifications.getDeliveredNotifications()
  const deliveredIds = delivered
    .filter((n) => n.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE)
    .map((n) => n.id)
  if (deliveredIds.length) {
    await LocalNotifications.removeDeliveredNotificationsById({
      ids: deliveredIds,
    })
  }
  logDiagnostic('alarm', 'fallback-cancel-complete', {
    pendingCancelled: ours.length,
    deliveredRemoved: deliveredIds.length,
  })
}

/** Cancel only fallback run-alarm notifications whose delivery keys share one run scope. */
export async function cancelFallbackAlarmNotificationsWithKeyPrefix(
  keyPrefix: string,
): Promise<void> {
  const matches = (notification: PendingFallbackNotification) =>
    notification.extra?.alarmNamespace === RUN_ALARM_NOTIFICATION_NAMESPACE &&
    typeof notification.extra.key === 'string' &&
    notification.extra.key.startsWith(keyPrefix)

  const { notifications: pending } = await LocalNotifications.getPending()
  const pendingIds = (pending as PendingFallbackNotification[])
    .filter(matches)
    .map((notification) => ({ id: notification.id }))
  if (pendingIds.length) {
    await LocalNotifications.cancel({ notifications: pendingIds })
  }

  const { notifications: delivered } =
    await LocalNotifications.getDeliveredNotifications()
  const deliveredIds = (delivered as PendingFallbackNotification[])
    .filter(matches)
    .map((notification) => notification.id)
  if (deliveredIds.length) {
    await LocalNotifications.removeDeliveredNotificationsById({ ids: deliveredIds })
  }
  logDiagnostic('alarm', 'fallback-cancel-scope-complete', {
    pendingCancelled: pendingIds.length,
    deliveredRemoved: deliveredIds.length,
  })
}

/**
 * Hard-cancel one run-scoped slice of both iOS alarm surfaces. Unlike routine
 * desired-set sync, this is explicit cleanup: even a currently alerting alarm
 * in the scope is stopped, while sibling run scopes stay registered.
 */
export async function cancelRunAlarmsWithKeyPrefix(
  keyPrefix: string,
): Promise<void> {
  const results = await Promise.allSettled([
    TimeBlockBridge.cancelAlarmsWithKeyPrefix({ keyPrefix }),
    cancelFallbackAlarmNotificationsWithKeyPrefix(keyPrefix),
  ])
  const failures = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${index === 0 ? 'native' : 'notification'}: ${String(result.reason)}`]
      : [],
  )
  if (failures.length > 0) {
    throw new Error(`Could not cancel scoped run alarms (${failures.join('; ')})`)
  }
}

/**
 * Routine reconciliation with no future desired alarms. Unlike explicit
 * cancellation, this lets the native/fallback surfaces preserve an alarm that
 * is currently alerting or just crossed its fire time.
 */
export async function syncEmptyRunAlarmSurfaces(): Promise<void> {
  const results = await Promise.allSettled([
    syncNativeRunAlarms([]),
    syncFallbackAlarmNotifications([]),
  ])
  const failures = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${index === 0 ? 'native' : 'notification'}: ${String(result.reason)}`]
      : [],
  )
  if (failures.length > 0) {
    throw new Error(`Could not reconcile empty alarm surfaces (${failures.join('; ')})`)
  }
}

/** Cancel both alarm surfaces; a missing native method must not skip fallback cleanup. */
export async function cancelAllRunAlarms(): Promise<void> {
  const results = await Promise.allSettled([
    cancelNativeRunAlarms(),
    cancelFallbackAlarmNotifications(),
  ])
  const failures = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${index === 0 ? 'native' : 'notification'}: ${String(result.reason)}`]
      : [],
  )
  if (failures.length > 0) {
    throw new Error(`Could not cancel all run alarms (${failures.join('; ')})`)
  }
}

export async function checkFallbackAlarmPermission(): Promise<'granted' | 'prompt' | 'denied'> {
  const res = await LocalNotifications.checkPermissions()
  return res.display === 'granted'
    ? 'granted'
    : res.display === 'denied'
      ? 'denied'
      : 'prompt'
}

export async function requestFallbackAlarmPermission(): Promise<boolean> {
  const res = await LocalNotifications.requestPermissions()
  return res.display === 'granted'
}

/**
 * Pick the block a Delay-5 alarm action should extend: the active block, or
 * the most recently ended block still inside the overrun grace window.
 * Returns the task id so callers mutate the authoritative task object.
 */
export function selectDelay5TargetId(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
  now: Date = new Date(),
  graceMs = DELAY5_GRACE_MS,
  alarmFireAt?: Date,
): string | null {
  const resolved = resolveStack(group.tasks, group.anchor).filter(
    (task) => !isTaskDisabled(task) && task.done !== true,
  )
  const activeAt = (ms: number) =>
    resolved.find(
      (task) => task.start.getTime() <= ms && task.end.getTime() > ms,
    )
  const justEndedAt = (ms: number) => {
    let best: { id: string; endMs: number } | null = null
    for (const task of resolved) {
      const endMs = task.end.getTime()
      const elapsed = ms - endMs
      if (elapsed < 0 || elapsed > graceMs) continue
      if (!best || endMs > best.endMs) best = { id: task.id, endMs }
    }
    return best
  }

  // Alarm actions mean “the block that was current when this alarm fired”.
  // A one-millisecond epsilon makes exact end/start boundary alarms resolve
  // to the block that was ending rather than the block about to begin.
  const fireAtMs = alarmFireAt?.getTime()
  if (typeof fireAtMs === 'number' && Number.isFinite(fireAtMs)) {
    const atFireTime =
      activeAt(fireAtMs - 1) ?? justEndedAt(fireAtMs)
    if (atFireTime) return atFireTime.id
  }

  const nowMs = now.getTime()
  const active = activeAt(nowMs)
  if (active) return active.id
  return justEndedAt(nowMs)?.id ?? null
}
