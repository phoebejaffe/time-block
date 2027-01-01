import type { RunAlarmView } from './iosAlarms'
import {
  cancelAllRunAlarms,
  syncEmptyRunAlarmSurfaces,
  syncFallbackAlarmNotifications,
  syncNativeRunAlarms,
} from './iosAlarms'
import {
  iosRunAlarmDeliveryAdapter,
  type RunAlarmDeliveryAdapter,
} from './runAlarmDelivery'
import type { AlarmCapabilities, AlarmDelivery } from './nativeBridge'

type NativeSyncResult = Awaited<ReturnType<typeof syncNativeRunAlarms>>
type FallbackSyncResult = Awaited<ReturnType<typeof syncFallbackAlarmNotifications>>

type MergedSyncResults = {
  nativeResult: NativeSyncResult
  fallbackResult: FallbackSyncResult | null
}

/**
 * Factory for run-scoped iOS delivery adapters sharing one declarative native
 * surface. AlarmKit and fallback notification sync calls are whole-desired-set
 * operations, so independent per-run schedulers must merge their contributions
 * rather than letting the last run clobber every other run's alarms.
 */
export function createCoordinatedIOSRunAlarmDeliveryFactory(): (
  scope: string,
) => RunAlarmDeliveryAdapter {
  const nativeDesired = new Map<string, RunAlarmView[]>()
  const fallbackDesired = new Map<string, RunAlarmView[]>()
  let chain: Promise<void> = Promise.resolve()

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const operation = chain.then(work)
    chain = operation.then(
      () => undefined,
      () => undefined,
    )
    return operation
  }

  function merged(map: Map<string, RunAlarmView[]>): RunAlarmView[] {
    return [...map.values()].flat()
  }

  function hasDesiredAlarms(): boolean {
    return merged(nativeDesired).length > 0 || merged(fallbackDesired).length > 0
  }

  async function syncMergedSurfaces(): Promise<MergedSyncResults> {
    const nativeResult = await syncNativeRunAlarms(merged(nativeDesired))
    const fallbackResult = await syncFallbackAlarmNotifications(
      merged(fallbackDesired),
    )
    return { nativeResult, fallbackResult }
  }

  async function syncEmptyMergedSurfaces(): Promise<void> {
    if (!hasDesiredAlarms()) {
      await syncEmptyRunAlarmSurfaces()
      return
    }
    await syncMergedSurfaces()
  }

  function nativeResultFor(
    delivery: AlarmDelivery,
    capabilities: AlarmCapabilities | null,
    result: NativeSyncResult,
  ): {
    capabilities: AlarmCapabilities | null
    warning: string | null
    delivery: AlarmDelivery
  } {
    const warning =
      result && typeof result === 'object' && typeof result.warning === 'string'
        ? result.warning
        : null
    return {
      capabilities,
      warning,
      delivery: warning
        ? result &&
          typeof result === 'object' &&
          typeof result.scheduled === 'number' &&
          result.scheduled > 0
          ? 'partial'
          : 'unavailable'
        : delivery,
    }
  }

  return (scope) => ({
    prepareDelivery(record, markAuthorizationRequested) {
      return iosRunAlarmDeliveryAdapter.prepareDelivery(
        record,
        markAuthorizationRequested,
      )
    },

    async syncEmpty() {
      nativeDesired.delete(scope)
      fallbackDesired.delete(scope)
      await enqueue(syncEmptyMergedSurfaces)
    },

    async sync(alarms, preparation) {
      if (preparation.delivery === 'alarmkit') {
        nativeDesired.set(scope, alarms)
        fallbackDesired.delete(scope)
      } else if (preparation.delivery === 'notifications') {
        fallbackDesired.set(scope, alarms)
        nativeDesired.delete(scope)
      } else {
        nativeDesired.delete(scope)
        fallbackDesired.delete(scope)
      }

      if (preparation.delivery === 'alarmkit') {
        const results = await enqueue(syncMergedSurfaces)
        return nativeResultFor(
          preparation.delivery,
          preparation.capabilities,
          results.nativeResult,
        )
      }
      if (preparation.delivery === 'notifications') {
        const results = await enqueue(syncMergedSurfaces)
        const warning = results.fallbackResult!.warning
        return {
          capabilities: preparation.capabilities,
          warning,
          delivery: warning
            ? results.fallbackResult!.scheduled > 0
              ? 'partial'
              : 'unavailable'
            : 'notifications',
        }
      }

      await enqueue(async () => {
        if (hasDesiredAlarms()) await syncMergedSurfaces()
        else await cancelAllRunAlarms()
      })
      return {
        capabilities: preparation.capabilities,
        warning: 'Alarms are unavailable on this device.',
        delivery: 'unavailable',
      }
    },

    async cancelAll() {
      nativeDesired.delete(scope)
      fallbackDesired.delete(scope)
      await enqueue(async () => {
        // AlarmKit has no selective hard cancel API in the current bridge.
        // Canceling globally and immediately republishing the surviving
        // desired sets removes the ended run's ringing alarm without
        // permanently dropping concurrent runs.
        await cancelAllRunAlarms()
        if (hasDesiredAlarms()) await syncMergedSurfaces()
      })
    },
  })
}
