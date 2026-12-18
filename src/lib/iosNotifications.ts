import {
  LocalNotifications,
  type LocalNotificationSchema,
} from '@capacitor/local-notifications'
import type { PluginListenerHandle } from '@capacitor/core'
import {
  computeBlockNotifications,
  reconcileBlockNotifications,
  staleDeliveredIds,
  type BlockNotification,
} from './blockNotifications'
import type { PendingAction } from './nativeBridge'
import type { WidgetSnapshot } from './widgetSnapshot'

export const BLOCK_ACTION_TYPE = 'TIMEBLOCK_BLOCK'
export const BLOCK_ACTION_IDS = ['done', 'delay', 'skip'] as const
export const RUN_ALARM_ACTION_TYPE = 'TIMEBLOCK_RUN_ALARM'
export const RUN_ALARM_ACTION_IDS = ['delay5'] as const

export async function registerBlockActionType(): Promise<void> {
  await LocalNotifications.registerActionTypes({
    types: [
      {
        id: BLOCK_ACTION_TYPE,
        actions: [
          { id: 'done', title: 'Done' },
          { id: 'delay', title: 'Delay 10 min' },
          { id: 'skip', title: 'Skip' },
        ],
      },
      {
        id: RUN_ALARM_ACTION_TYPE,
        actions: [{ id: 'delay5', title: 'Delay 5 min', foreground: true }],
      },
    ],
  })
}

export async function requestBlockNotificationPermission(): Promise<boolean> {
  const res = await LocalNotifications.requestPermissions()
  return res.display === 'granted'
}

function toSchema(n: BlockNotification): LocalNotificationSchema {
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    schedule: { at: new Date(n.at), allowWhileIdle: true },
    actionTypeId: BLOCK_ACTION_TYPE,
    extra: {
      key: n.key,
      groupId: n.groupId,
      taskId: n.taskId,
      kind: n.kind,
    },
  }
}

/** Reconcile pending alerts to the current snapshot's desired set. */
export async function syncBlockNotifications(
  snapshot: WidgetSnapshot,
  nowMs: number,
): Promise<void> {
  const desired = computeBlockNotifications(snapshot, nowMs)
  const { notifications: pending } = await LocalNotifications.getPending()
  const ours = pending.filter(
    (n) => typeof n.extra?.key === 'string',
  ) as { id: number; extra?: { key?: string } }[]
  const { cancel, schedule } = reconcileBlockNotifications(ours, desired)
  if (cancel.length) {
    await LocalNotifications.cancel({ notifications: cancel.map((id) => ({ id })) })
  }
  if (schedule.length) {
    await LocalNotifications.schedule({ notifications: schedule.map(toSchema) })
  }
  const { notifications: delivered } = await LocalNotifications.getDeliveredNotifications()
  const stale = staleDeliveredIds(
    delivered.filter((n) => typeof n.extra?.key === 'string'),
    snapshot,
    nowMs,
  )
  if (stale.length) {
    await LocalNotifications.removeDeliveredNotificationsById({ ids: stale })
  }
}

export async function cancelAllBlockNotifications(): Promise<void> {
  const { notifications: pending } = await LocalNotifications.getPending()
  const ours = pending
    .filter((n) => typeof n.extra?.key === 'string')
    .map((n) => ({ id: n.id }))
  if (ours.length) await LocalNotifications.cancel({ notifications: ours })
}

export async function clearAccountNotifications(): Promise<void> {
  const [{ notifications: pending }, { notifications: delivered }] =
    await Promise.all([
      LocalNotifications.getPending(),
      LocalNotifications.getDeliveredNotifications(),
    ])
  const isTimeBlockNotification = (notification: {
    extra?: Record<string, unknown>
  }) =>
    typeof notification.extra?.key === 'string' ||
    notification.extra?.alarmNamespace === 'time-block-run-alarm'
  const pendingIds = pending
    .filter(isTimeBlockNotification)
    .map((notification) => ({ id: notification.id }))
  if (pendingIds.length) {
    await LocalNotifications.cancel({ notifications: pendingIds })
  }
  const deliveredIds = delivered
    .filter(isTimeBlockNotification)
    .map((notification) => notification.id)
  if (deliveredIds.length) {
    await LocalNotifications.removeDeliveredNotificationsById({
      ids: deliveredIds,
    })
  }
}

type ActionHandler = (action: PendingAction) => void

/**
 * Notification action taps deliver through the plugin event channel — they
 * don't go through the shared pending-action file that widget buttons use.
 * actionId 'tap' (body tap) is ignored; the app opens anyway.
 */
export function listenBlockActions(
  onAction: ActionHandler,
): Promise<PluginListenerHandle> {
  return LocalNotifications.addListener(
    'localNotificationActionPerformed',
    (performed) => {
      const { actionId, notification } = performed
      const isBlockAction = BLOCK_ACTION_IDS.includes(
        actionId as (typeof BLOCK_ACTION_IDS)[number],
      )
      const isRunAlarmAction = RUN_ALARM_ACTION_IDS.includes(
        actionId as (typeof RUN_ALARM_ACTION_IDS)[number],
      )
      if (!isBlockAction && !isRunAlarmAction) return
      const groupId = notification.extra?.groupId
      if (typeof groupId !== 'string' || !groupId) return
      const alarmFireAt = notification.extra?.fireAt
      onAction({
        type: actionId as PendingAction['type'],
        groupId,
        taskId:
          typeof notification.extra?.taskId === 'string'
            ? notification.extra.taskId
            : undefined,
        alarmFireAt:
          typeof alarmFireAt === 'number' && Number.isFinite(alarmFireAt)
            ? new Date(alarmFireAt).toISOString()
            : undefined,
      })
    },
  )
}
