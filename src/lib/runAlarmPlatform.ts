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
import type { ExecutionOwner } from './userDataSync'

export type RunAlarmOwnershipStore = {
  load(): RunAlarmRecord | null
  save(record: RunAlarmRecord): void
  clear(): void
}

/**
 * Platform capabilities needed by the ownership state machine. The default
 * native platform is iOS/iPadOS; tests or a future web adapter can supply a
 * different owner platform and delivery implementation without changing the
 * ownership/adoption logic.
 */
export type RunAlarmSchedulerPlatform = {
  ownerPlatform: ExecutionOwner['platform']
  canOwn: boolean
  requiresResolvedDeviceIdentity: boolean
  ownershipStore: RunAlarmOwnershipStore
  delivery: RunAlarmDeliveryAdapter
}

const noopAsync = async () => {}

export function createIOSRunAlarmPlatform(): RunAlarmSchedulerPlatform {
  return {
    ownerPlatform: 'ios',
    canOwn: true,
    requiresResolvedDeviceIdentity: true,
    ownershipStore: {
      load: loadRunAlarmRecord,
      save: saveRunAlarmRecord,
      clear: clearRunAlarmRecord,
    },
    delivery: iosRunAlarmDeliveryAdapter,
  }
}

export function createInactiveRunAlarmPlatform(): RunAlarmSchedulerPlatform {
  const store: RunAlarmOwnershipStore = {
    load: () => null,
    save: () => {},
    clear: () => {},
  }
  return {
    ownerPlatform: 'web',
    canOwn: false,
    requiresResolvedDeviceIdentity: false,
    ownershipStore: store,
    delivery: {
      prepareDelivery: async () => ({ delivery: 'unavailable', capabilities: null }),
      syncEmpty: noopAsync,
      sync: async (_alarms, preparation) => ({
        delivery: preparation.delivery,
        capabilities: preparation.capabilities,
        warning: null,
      }),
      cancelAll: noopAsync,
    },
  }
}
