import { registerPlugin } from '@capacitor/core'
import type { WidgetSnapshot } from './widgetSnapshot'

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
  getStorefrontCountry(): Promise<{ country: string }>
  startLiveActivity(options: { activity: string }): Promise<void>
  updateLiveActivity(options: { activity: string }): Promise<void>
  endLiveActivity(): Promise<void>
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
