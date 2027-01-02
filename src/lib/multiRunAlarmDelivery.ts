import type { RunAlarmView } from './iosAlarms'
import {
  cancelRunAlarmsWithKeyPrefix,
  scopedRunAlarmDeliveryKey,
  scopedRunAlarmDeliveryPrefix,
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

function scopedForDelivery(scope: string, alarms: RunAlarmView[]): RunAlarmView[] {
  return alarms.map((alarm) => ({
    ...alarm,
    key: scopedRunAlarmDeliveryKey(scope, alarm.key),
  }))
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
  // Adapter creation registers an active run scope before its scheduler starts
  // reconciling. A zero-alarm run is therefore distinguishable from a scope
  // whose first delivery pass has not finished yet; global empty reconciliation
  // must wait for the latter or it can cancel a sibling run's existing alarms
  // during startup.
  const knownScopes = new Set<string>()
  const reconciledScopes = new Set<string>()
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

  function everyKnownScopeReconciled(): boolean {
    for (const scope of knownScopes) {
      if (!reconciledScopes.has(scope)) return false
    }
    return true
  }

  async function syncEmptyMergedSurfaces(): Promise<void> {
    if (hasDesiredAlarms()) {
      await syncMergedSurfaces()
      return
    }
    if (everyKnownScopeReconciled()) await syncEmptyRunAlarmSurfaces()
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

  return (scope) => {
    knownScopes.add(scope)
    return {
    prepareDelivery(record, markAuthorizationRequested) {
      return iosRunAlarmDeliveryAdapter.prepareDelivery(
        record,
        markAuthorizationRequested,
      )
    },

    async syncEmpty() {
      nativeDesired.delete(scope)
      fallbackDesired.delete(scope)
      reconciledScopes.add(scope)
      await enqueue(syncEmptyMergedSurfaces)
    },

    async sync(alarms, preparation) {
      reconciledScopes.add(scope)
      const deliveryAlarms = scopedForDelivery(scope, alarms)
      if (preparation.delivery === 'alarmkit') {
        nativeDesired.set(scope, deliveryAlarms)
        fallbackDesired.delete(scope)
      } else if (preparation.delivery === 'notifications') {
        fallbackDesired.set(scope, deliveryAlarms)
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
        await cancelRunAlarmsWithKeyPrefix(scopedRunAlarmDeliveryPrefix(scope))
        if (hasDesiredAlarms()) await syncMergedSurfaces()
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
      reconciledScopes.add(scope)
      await enqueue(async () => {
        // Explicit end/ownership loss must stop even a currently ringing
        // alarm for this run, but that hard cancellation is scoped by run id
        // so it cannot silence siblings or a later restart of the same plan.
        await cancelRunAlarmsWithKeyPrefix(scopedRunAlarmDeliveryPrefix(scope))
        if (hasDesiredAlarms()) await syncMergedSurfaces()
      })
    },
  }
  }
}
