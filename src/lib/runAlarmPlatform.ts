import {
  clearRunAlarmRecord,
  loadRunAlarmRecord,
  saveRunAlarmRecord,
  type RunAlarmRecord,
} from './alarmRunStorage'
import {
  iosRunAlarmDeliveryAdapter,
  type RunAlarmDeliveryAdapter,
} from './runAlarmDelivery'
import {
  createWebAlarmLeadership,
  type RunAlarmDeliveryLeadership,
} from './runAlarmLeadership'
import { createWebRunAlarmDeliveryAdapter } from './webRunAlarmDelivery'
import type { ExecutionOwner } from './userDataSync'
import { getLocalDeviceIdentity } from './deviceIdentity'

export type RunAlarmOwnershipStore = {
  load(): RunAlarmRecord | null
  save(record: RunAlarmRecord): void
  clear(): void
}

/**
 * Platform capabilities needed by the ownership state machine. The default
 * native platform is iOS/iPadOS; the web platform supplies browser ownership,
 * tab leadership, and delivery through the same seam without changing the
 * ownership/adoption logic.
 */
export type RunAlarmSchedulerPlatform = {
  ownerPlatform: ExecutionOwner['platform']
  canOwn: boolean
  requiresResolvedDeviceIdentity: boolean
  ownershipStore: RunAlarmOwnershipStore
  delivery: RunAlarmDeliveryAdapter
  /**
   * Device-local arbitration for platforms where several app instances share
   * one synced device identity (browser tabs). Native single-process platforms
   * omit it and are always delivery leaders.
   */
  leadership?: RunAlarmDeliveryLeadership
  /** Contextual, user-initiated delivery-permission request when one exists. */
  requestDeliveryPermission?: () => Promise<boolean>
}

export type RunAlarmPlatformOverrides = {
  ownershipStore?: RunAlarmOwnershipStore
  delivery?: RunAlarmDeliveryAdapter
  leadership?: RunAlarmDeliveryLeadership
}

export function createIOSRunAlarmPlatform(
  overrides: RunAlarmPlatformOverrides = {},
): RunAlarmSchedulerPlatform {
  return {
    ownerPlatform: 'ios',
    canOwn: true,
    requiresResolvedDeviceIdentity: true,
    ownershipStore: overrides.ownershipStore ?? {
      load: () => loadRunAlarmRecord(),
      save: (record) => saveRunAlarmRecord(record),
      clear: () => clearRunAlarmRecord(),
    },
    delivery: overrides.delivery ?? iosRunAlarmDeliveryAdapter,
  }
}

export function createWebRunAlarmPlatform(
  overrides: RunAlarmPlatformOverrides = {},
): RunAlarmSchedulerPlatform {
  const defaultDelivery = overrides.delivery
    ? null
    : createWebRunAlarmDeliveryAdapter()
  const delivery = overrides.delivery ?? defaultDelivery!
  return {
    ownerPlatform: 'web',
    canOwn: true,
    requiresResolvedDeviceIdentity: false,
    ownershipStore: overrides.ownershipStore ?? {
      load: () => loadRunAlarmRecord(),
      save: (record) => saveRunAlarmRecord(record),
      clear: () => clearRunAlarmRecord(),
    },
    delivery,
    leadership:
      overrides.leadership ??
      createWebAlarmLeadership(getLocalDeviceIdentity().deviceId),
    requestDeliveryPermission: defaultDelivery
      ? () => defaultDelivery.requestPermission()
      : undefined,
  }
}
