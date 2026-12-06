import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { WidgetSnapshot } from './widgetSnapshot'
import type { LaPushRegistration } from './laPush'

/**
 * Actions enqueued by native surfaces the JS app doesn't own — interactive
 * widget buttons, Live Activity buttons. Notification actions arrive through
 * @capacitor/local-notifications' own event channel instead.
 */
export type PendingAction = {
  type: 'done' | 'delay' | 'skip'
  groupId: string
  taskId?: string
}

export interface TimeBlockBridgePlugin {
  pushSnapshot(options: { snapshot: string }): Promise<void>
  consumePendingActions(): Promise<{ actions: PendingAction[] }>
  /** Extension/native diagnostic lines appended to the shared diag file. */
  drainDiag(): Promise<{ lines: string[] }>
  getStorefrontCountry(): Promise<{ country: string }>
  startLiveActivity(options: { activity: string }): Promise<void>
  /** count = activities updated; 0 means none alive (restart), -1 N/A. */
  updateLiveActivity(options: {
    activity: string
    alertTitle?: string
    alertBody?: string
  }): Promise<{ count: number }>
  endLiveActivity(): Promise<void>
  /** Fires on first issue and every rotation of an activity's APNs token. */
  addListener(
    eventName: 'laPushToken',
    listenerFunc: (event: LaPushRegistration) => void,
  ): Promise<PluginListenerHandle>
}

export type LiveActivityState = {
  group: WidgetSnapshot['groups'][number]
  startedAt: string
}

export function serializeSnapshot(snapshot: WidgetSnapshot): string {
  return JSON.stringify(snapshot)
}

export function serializeActivity(
  group: WidgetSnapshot['groups'][number],
  startedAt: Date,
): string {
  return JSON.stringify({ group, startedAt: startedAt.toISOString() })
}

export const TimeBlockBridge =
  registerPlugin<TimeBlockBridgePlugin>('TimeBlockBridge')
