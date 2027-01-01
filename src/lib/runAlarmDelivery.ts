import {
  cancelAllRunAlarms,
  checkFallbackAlarmPermission,
  requestFallbackAlarmPermission,
  syncEmptyRunAlarmSurfaces,
  syncFallbackAlarmNotifications,
  syncNativeRunAlarms,
  type RunAlarmView,
} from './iosAlarms'
import {
  TimeBlockBridge,
  type AlarmCapabilities,
  type AlarmDelivery,
} from './nativeBridge'
import type { RunAlarmRecord } from './alarmRunStorage'
import { logDiagnostic } from './appDiagnostics'

export type RunAlarmDeliveryPreparation = {
  delivery: AlarmDelivery
  capabilities: AlarmCapabilities | null
}

export type RunAlarmDeliveryResult = RunAlarmDeliveryPreparation & {
  warning: string | null
}

/**
 * Delivery seam owned by the platform adapter. Ownership and adoption live
 * in the scheduler-independent ownership module; a future web adapter only
 * needs to implement these operations, not reinterpret native AlarmKit or
 * local-notification policy.
 */
export type RunAlarmDeliveryAdapter = {
  prepareDelivery(
    record: RunAlarmRecord,
    markAuthorizationRequested: () => void,
  ): Promise<RunAlarmDeliveryPreparation>
  syncEmpty(): Promise<void>
  sync(
    alarms: RunAlarmView[],
    preparation: RunAlarmDeliveryPreparation,
  ): Promise<RunAlarmDeliveryResult>
  cancelAll(): Promise<void>
}

function authorizationGranted(value: string | undefined): boolean {
  const normalized = value?.toLowerCase() ?? ''
  return ['authorized', 'granted', 'provisional', 'ephemeral'].includes(normalized)
}

function authorizationDenied(value: string | undefined): boolean {
  const normalized = value?.toLowerCase() ?? ''
  return ['denied', 'rejected'].includes(normalized)
}

function deliveryFromCapabilities(capabilities: AlarmCapabilities): AlarmDelivery {
  if (capabilities.delivery !== 'unknown') return capabilities.delivery
  if (capabilities.supported) return 'alarmkit'
  const major = Number.parseInt(capabilities.osVersion.split('.')[0] ?? '', 10)
  if (Number.isFinite(major) && major >= 18 && major < 26) return 'notifications'
  return 'unavailable'
}

/** Native iOS/iPadOS delivery through AlarmKit with the notification fallback. */
export const iosRunAlarmDeliveryAdapter: RunAlarmDeliveryAdapter = {
  async prepareDelivery(record, markAuthorizationRequested) {
    let caps: AlarmCapabilities | null = null
    try {
      caps = await TimeBlockBridge.getAlarmCapabilities()
    } catch {
      caps = null
    }

    let nextDelivery: AlarmDelivery = caps
      ? deliveryFromCapabilities(caps)
      : 'notifications'

    if (nextDelivery === 'alarmkit' && caps) {
      if (!authorizationGranted(caps.authorization)) {
        if (!record.authorizationRequested && !authorizationDenied(caps.authorization)) {
          markAuthorizationRequested()
          try {
            caps = await TimeBlockBridge.requestAlarmAuthorization()
          } catch {
            caps = null
          }
        }
      }
      if (!caps || !authorizationGranted(caps.authorization)) {
        nextDelivery = 'unavailable'
      }
    } else if (nextDelivery === 'notifications') {
      let permission = await checkFallbackAlarmPermission().catch(() => 'denied' as const)
      if (permission === 'prompt' && !record.authorizationRequested) {
        markAuthorizationRequested()
        const granted = await requestFallbackAlarmPermission().catch(() => false)
        permission = granted ? 'granted' : 'denied'
      }
      if (permission !== 'granted') nextDelivery = 'unavailable'
    }

    logDiagnostic('alarm', 'capabilities', {
      delivery: nextDelivery,
      supported: caps?.supported,
      authorization: caps?.authorization,
      osVersion: caps?.osVersion,
    })
    return { delivery: nextDelivery, capabilities: caps }
  },

  async syncEmpty() {
    await syncEmptyRunAlarmSurfaces()
  },

  async sync(alarms, preparation) {
    const nextDelivery = preparation.delivery
    const capabilities = preparation.capabilities
    if (nextDelivery === 'alarmkit') {
      const result = await syncNativeRunAlarms(alarms)
      const warning = typeof result?.warning === 'string' ? result.warning : null
      logDiagnostic('alarm', 'alarmkit-sync-result', {
        result: result && typeof result === 'object' ? result : null,
      })
      return {
        capabilities,
        warning,
        delivery: warning
          ? typeof result?.scheduled === 'number' && result.scheduled > 0
            ? 'partial'
            : 'unavailable'
          : 'alarmkit',
      }
    }
    if (nextDelivery === 'notifications') {
      const result = await syncFallbackAlarmNotifications(alarms)
      logDiagnostic('alarm', 'fallback-sync-complete', {
        desiredCount: alarms.length,
        warning: result.warning,
      })
      return {
        capabilities,
        warning: result.warning,
        delivery: result.warning
          ? result.scheduled > 0
            ? 'partial'
            : 'unavailable'
          : 'notifications',
      }
    }

    await cancelAllRunAlarms()
    logDiagnostic('alarm', 'alarms-unavailable-cancelled')
    return {
      capabilities,
      warning: 'Alarms are unavailable on this device.',
      delivery: 'unavailable',
    }
  },

  async cancelAll() {
    await cancelAllRunAlarms()
  },
}
