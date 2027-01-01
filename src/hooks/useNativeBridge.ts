import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { App } from '@capacitor/app'
import { isIOS } from '../lib/platform'
import {
  TimeBlockBridge,
  isPendingAction,
  isLaPushRegistration,
  isLaPushToStartToken,
  serializeActivity,
  serializeSnapshot,
  type LiveActivityUpcomingAlarm,
  type PendingAction,
} from '../lib/nativeBridge'
import {
  cancelAllBlockNotifications,
  listenBlockActions,
  registerBlockActionType,
} from '../lib/iosNotifications'
import { buildWidgetSnapshot } from '../lib/widgetSnapshot'
import { getDeviceIdentity } from '../lib/deviceIdentity'
import { logDiagnostic } from '../lib/appDiagnostics'
import {
  publishLiveActivityPush,
  endLiveActivityPush,
  type LaPushRegistration,
} from '../lib/laPush'
import { laEndpoint, laEndpointResolution } from '../lib/laEndpoint'
import {
  addPendingLiveActivityEnd,
  clearActiveLiveActivityRun,
  incrementPendingLiveActivityEndAttempt,
  loadActiveLiveActivityRun,
  loadActiveLiveActivityRuns,
  pendingLiveActivityEndsForUid,
  removePendingLiveActivityEnd,
  saveActiveLiveActivityRun,
  type LiveActivityEndTarget,
  type PendingLiveActivityEnd,
} from '../lib/laEndOutbox'
import { getFirebaseAuth } from '../lib/firebase'
import type { ExecutionRunRef } from '../lib/executionSync'
import type { BlockGroup } from '../lib/tasks'

const PUSH_DEBOUNCE_MS = 2_000
const EMPTY_UPCOMING_ALARMS: readonly LiveActivityUpcomingAlarm[] = []

// iOS bridge calls should never fail on-device — surface the reason when
// they do instead of swallowing silently.
const warn = (what: string) => (e: unknown) =>
  console.warn(`[TimeBlock] ${what} failed`, e)

export type NativeExecutionRunInput = {
  runId: string
  groupId: string
  ownerDeviceId?: string
  startedAt?: string
  /** Owner-device enabled alarms (past + future) to serialize into this run's activity. */
  upcomingAlarms?: readonly LiveActivityUpcomingAlarm[]
}

type NativeBridgeProps = {
  groups: BlockGroup[]
  /** Multi-run input. When present it is authoritative over the legacy scalars. */
  runs?: readonly NativeExecutionRunInput[]
  /** Legacy single-run input retained while older callers/tests migrate. */
  executingGroupId?: string | null
  executionRunId?: string | null
  signedIn: boolean
  /** Block every native publish/retry while account deletion is in progress. */
  accountDeleting?: boolean
  /** Wait until synced execution state is loaded before retiring persisted activities. */
  executionStateReady: boolean
  onAction: (action: PendingAction) => void
  /** Settings toggle; false prevents starts/updates and retires any existing activity. */
  executionLiveActivityEnabled?: boolean
  /** Legacy single-run alarm input, used only when `runs` is absent. */
  upcomingAlarms?: readonly LiveActivityUpcomingAlarm[]
  onRunEndSuppressed?: (target: ExecutionRunRef) => void
}

type LaStartFailure = {
  signature: string
  error: string
  count: number
  nextRetryAt: number
}

type RunRuntime = {
  liveActivityGroupId: string | null
  signature: string | null
  attributes: string | null
  startFailure: LaStartFailure | null
  startRetryTimer: ReturnType<typeof setTimeout> | null
  pushRegistration: LaPushRegistration | null
  lastActivityId: string | null
  publishedGroupJson: string | null
  dirty: boolean
  dirtyJson: string | null
  retiredActivityOnly: boolean
}

function createRunRuntime(): RunRuntime {
  return {
    liveActivityGroupId: null,
    signature: null,
    attributes: null,
    startFailure: null,
    startRetryTimer: null,
    pushRegistration: null,
    lastActivityId: null,
    publishedGroupJson: null,
    dirty: false,
    dirtyJson: null,
    retiredActivityOnly: false,
  }
}

/**
 * Owns the JS↔native channel on iOS: pushes the resolved widget snapshot on
 * every plan/execution change, keeps block notifications reconciled to the
 * same snapshot, drives one execution Live Activity per run, and drains the
 * pending-action queue written by widget/Live-Activity buttons. Firestore's
 * own listener already pushes remote changes into `groups` while the app is
 * open, so no polling heartbeat is needed here.
 *
 * Everything is a no-op off the iOS platform.
 */
export function useNativeBridge({
  groups,
  runs,
  executingGroupId = null,
  executionRunId = null,
  signedIn,
  accountDeleting = false,
  executionStateReady,
  onAction,
  executionLiveActivityEnabled = true,
  upcomingAlarms,
  onRunEndSuppressed,
}: NativeBridgeProps) {
  const effectiveRuns = useMemo<readonly NativeExecutionRunInput[]>(() => {
    if (runs) return runs.filter((run) => run.runId && run.groupId)
    if (!executingGroupId || !executionRunId) return []
    return [{
      runId: executionRunId,
      groupId: executingGroupId,
      upcomingAlarms: upcomingAlarms ?? EMPTY_UPCOMING_ALARMS,
    }]
  }, [runs, executingGroupId, executionRunId, upcomingAlarms])

  const onActionRef = useRef(onAction)
  onActionRef.current = onAction
  const onRunEndSuppressedRef = useRef(onRunEndSuppressed)
  onRunEndSuppressedRef.current = onRunEndSuppressed
  const accountDeletingRef = useRef(accountDeleting)
  accountDeletingRef.current = accountDeleting
  const effectiveRunsRef = useRef(effectiveRuns)
  effectiveRunsRef.current = effectiveRuns

  const runtimesRef = useRef(new Map<string, RunRuntime>())
  const laEndpointConfigSource = useRef<string | null>(null)
  const pushToStartToken = useRef<string | null>(null)
  const installationId = useRef<string | null>(null)
  // (activityId, token) pairs the backend's immediate push already 410'd —
  // APNs revoked them for good. Re-emits of the same credential are
  // ignored; a rotated token for the same id revives it.
  const laDeadActivityIds = useRef(new Set<string>())
  const laSeenTokens = useRef(new Map<string, string>())
  const laEndedForDisabledSetting = useRef(false)
  const noExecutionReconciled = useRef(false)
  const boundaryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const publishRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [laRetryTick, setLaRetryTick] = useState(0)
  // Edge-triggered pushes (run start/end, token events, app resume) skip the
  // debounce — it exists to coalesce content churn, not to stall arming.
  const laImmediate = useRef(false)
  const prevRunIds = useRef<string[]>([])
  const prevExecutionStateReady = useRef(false)
  const laPublishOps = useRef(0)
  const laBackgroundWorkActive = useRef(false)
  const laEndInFlight = useRef(new Set<string>())
  const laEndRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function runtimeFor(runId: string): RunRuntime {
    const existing = runtimesRef.current.get(runId)
    if (existing) return existing
    const created = createRunRuntime()
    runtimesRef.current.set(runId, created)
    return created
  }

  function anyRunDirty(): boolean {
    for (const runtime of runtimesRef.current.values()) {
      if (runtime.dirty) return true
    }
    return false
  }

  function updateLiveActivityPublishBackgroundWork(): void {
    if (!isIOS()) return
    const active = anyRunDirty() || laPublishOps.current > 0
    if (laBackgroundWorkActive.current === active) return
    laBackgroundWorkActive.current = active
    void TimeBlockBridge.setLiveActivityPublishBackgroundWork({ active }).catch(
      () => {},
    )
  }

  function setRunDirty(
    runtime: RunRuntime,
    dirty: boolean,
    json: string | null = null,
  ): void {
    runtime.dirty = dirty
    runtime.dirtyJson = dirty ? json : null
    updateLiveActivityPublishBackgroundWork()
  }

  function trackLaPublishPost(post: Promise<unknown>): void {
    laPublishOps.current += 1
    updateLiveActivityPublishBackgroundWork()
    void post
      .finally(() => {
        laPublishOps.current -= 1
        updateLiveActivityPublishBackgroundWork()
      })
      .catch(() => {})
  }

  function scheduleEndOutboxRetry() {
    if (laEndRetryTimer.current) return
    laEndRetryTimer.current = setTimeout(() => {
      laEndRetryTimer.current = null
      drainPendingEnds()
    }, 10_000)
  }

  function endTargetKey(target: LiveActivityEndTarget): string {
    if (target.runId) return `run:${target.runId}`
    const scope = target.activityOnly === true ? 'activity-only' : 'activity'
    return `${scope}:${target.activityId ?? ''}`
  }

  function attemptPendingEnd(
    target: PendingLiveActivityEnd,
    source: 'direct' | 'outbox',
  ): void {
    if (accountDeletingRef.current) return
    const key = endTargetKey(target)
    if (!target.activityId && !target.runId) return
    if (laEndInFlight.current.has(key)) return
    laEndInFlight.current.add(key)
    const logId = (target.activityId ?? target.runId ?? '').slice(0, 8)
    if (source === 'outbox') {
      logDiagnostic('la', 'end-retry-begin', {
        id: logId,
        runScoped: Boolean(target.runId),
      })
    }
    void endLiveActivityPush(target)
      .then(() => {
        removePendingLiveActivityEnd(target)
        if (target.runId) clearActiveLiveActivityRun(target.runId)
        logDiagnostic('la', 'end-ok', {
          id: logId,
          runScoped: Boolean(target.runId),
          source,
        })
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        logDiagnostic('la', 'end-fail', {
          id: logId,
          runScoped: Boolean(target.runId),
          source,
          err: message,
        })
        // A definitive server non-acceptance usually means the exact legacy
        // activity doc is already gone. Retry a few times to close the
        // publish/end race, then stop the otherwise endless 10s retry loop.
        // Transport/auth failures are not counted: they remain durable and
        // retry on recovery/foreground.
        if (
          err &&
          typeof err === 'object' &&
          'code' in err &&
          err.code === 'la-end-not-accepted'
        ) {
          const attempts = incrementPendingLiveActivityEndAttempt(target)
          if (attempts >= 6) {
            removePendingLiveActivityEnd(target)
            logDiagnostic('la', 'end-give-up', {
              id: logId,
              runScoped: Boolean(target.runId),
              attempts,
            })
            return
          }
        }
        scheduleEndOutboxRetry()
      })
      .finally(() => {
        laEndInFlight.current.delete(key)
      })
  }

  function drainPendingEnds(): void {
    if (accountDeletingRef.current) return
    // Ends are account-scoped: replaying another user's entry under the
    // current sign-in would be accepted by the server as a no-op (its
    // runId/activityId don't exist there) and deleted — losing the
    // original account's end. Foreign entries stay dormant until their
    // own account signs back in.
    const ends = pendingLiveActivityEndsForUid(
      getFirebaseAuth().currentUser?.uid,
    )
    if (ends.length === 0) return
    logDiagnostic('la', 'end-outbox-drain', { count: ends.length })
    for (const end of ends) attemptPendingEnd(end, 'outbox')
  }

  function queueLiveActivityEnd(target: LiveActivityEndTarget): void {
    if (!target.activityId && !target.runId) return
    const uid = getFirebaseAuth().currentUser?.uid
    if (!uid) return
    const pending = { ...target, uid, createdAt: new Date().toISOString() }
    addPendingLiveActivityEnd(pending, uid)
    attemptPendingEnd(pending, 'direct')
  }

  function clearRuntimeRegistration(
    runId: string,
    activityId?: string,
  ): void {
    const runtime = runtimesRef.current.get(runId)
    if (!runtime) return
    if (
      activityId &&
      runtime.lastActivityId !== activityId &&
      runtime.pushRegistration?.activityId !== activityId
    ) {
      return
    }
    runtime.lastActivityId = null
    runtime.pushRegistration = null
    runtime.publishedGroupJson = null
    setRunDirty(runtime, false)
  }

  // Tell the seam-push backend the activity/run ended — pending seam tasks
  // no-op from then on and end pushes clear any lingering presentations.
  const publishEnd = (explicitTarget: LiveActivityEndTarget) => {
    const runId = explicitTarget.runId
    const runtime = runId ? runtimesRef.current.get(runId) : undefined
    const association = runId ? loadActiveLiveActivityRun(runId) : null
    const activityId =
      explicitTarget.activityId ??
      runtime?.lastActivityId ??
      association?.activityId
    if (!activityId && !runId) return
    if (runId) clearRuntimeRegistration(runId, activityId)
    const target = {
      ...(activityId ? { activityId } : {}),
      ...(runId ? { runId } : {}),
      ...(explicitTarget.activityOnly === true ? { activityOnly: true } : {}),
    }
    logDiagnostic('la', 'end-begin', {
      id: (activityId ?? runId ?? '').slice(0, 8),
      runScoped: Boolean(runId),
    })
    queueLiveActivityEnd(target)
  }

  // Cleanup-only retirement (sign-out, idle reconciliation, missing groups,
  // or the LA settings toggle) must not terminally end the run lineage: the
  // run may still be active, and re-enabling the setting should be able to
  // publish it again. Explicit execution ends use publishEnd/endLiveActivityForRun.
  const publishActivityOnlyEndForRun = (runId: string) => {
    const runtime = runtimesRef.current.get(runId)
    const association = loadActiveLiveActivityRun(runId)
    const activityId = runtime?.lastActivityId ?? association?.activityId
    if (!activityId) return
    clearRuntimeRegistration(runId, activityId)
    queueLiveActivityEnd({ activityId, activityOnly: true })
  }

  const publishAllActivityOnlyEnds = () => {
    const activityIds = new Set<string>()
    for (const association of Object.values(loadActiveLiveActivityRuns())) {
      if (association.activityId) activityIds.add(association.activityId)
    }
    for (const runtime of runtimesRef.current.values()) {
      if (runtime.lastActivityId) activityIds.add(runtime.lastActivityId)
      if (runtime.pushRegistration?.activityId) {
        activityIds.add(runtime.pushRegistration.activityId)
      }
    }
    for (const activityId of activityIds) {
      queueLiveActivityEnd({ activityId, activityOnly: true })
    }
    for (const [runId, runtime] of runtimesRef.current) {
      clearRuntimeRegistration(runId, runtime.lastActivityId ?? undefined)
    }
  }

  const endLiveActivityForRun = useCallback((runId: string) => {
    if (!runId) return
    publishEnd({ runId })
  }, [])

  const endNativeRunActivity = (runId: string, activityOnly = false) => {
    void TimeBlockBridge.endLiveActivity({
      runId,
      ...(activityOnly ? { activityOnly: true } : {}),
    }).catch(warn('endLiveActivity'))
  }

  function resetRunRuntimeForRetire(runtime: RunRuntime): void {
    runtime.liveActivityGroupId = null
    runtime.signature = null
    runtime.attributes = null
    runtime.startFailure = null
    if (runtime.startRetryTimer) clearTimeout(runtime.startRetryTimer)
    runtime.startRetryTimer = null
  }

  function retireRunActivityOnly(runId: string): void {
    const runtime = runtimeFor(runId)
    if (runtime.retiredActivityOnly) return
    runtime.retiredActivityOnly = true
    resetRunRuntimeForRetire(runtime)
    endNativeRunActivity(runId, true)
    publishActivityOnlyEndForRun(runId)
  }

  function retireAllActivitiesOnly(): void {
    for (const runtime of runtimesRef.current.values()) {
      resetRunRuntimeForRetire(runtime)
      runtime.retiredActivityOnly = true
    }
    void TimeBlockBridge.endLiveActivity({ activityOnly: true }).catch(
      warn('endLiveActivity'),
    )
    publishAllActivityOnlyEnds()
  }

  // Native work-active state survives a webview reload. Reset it before the
  // push effect republishes this session's real pending state.
  useEffect(() => {
    if (!isIOS()) return
    laBackgroundWorkActive.current = false
    void TimeBlockBridge.setLiveActivityPublishBackgroundWork({
      active: false,
    }).catch(() => {})
  }, [])

  useEffect(() => {
    drainPendingEnds()
    const retryEnds = () => drainPendingEnds()
    const onVisible = () => {
      if (document.visibilityState === 'visible') retryEnds()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', retryEnds)
    window.addEventListener('online', retryEnds)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', retryEnds)
      window.removeEventListener('online', retryEnds)
      if (laEndRetryTimer.current) clearTimeout(laEndRetryTimer.current)
      laEndRetryTimer.current = null
    }
  }, [])

  useEffect(() => {
    if (!isIOS()) return
    let cancelled = false
    const cleanups: (() => void)[] = []
    const trackListener = (
      registration: Promise<{ remove: () => Promise<void> }>,
      name: string,
    ) => {
      void registration
        .then((handle) => {
          const remove = () => {
            void handle
              .remove()
              .catch((err) =>
                logDiagnostic('la', 'listener-remove-fail', {
                  listener: name,
                  err: String(err),
                }),
              )
          }
          if (cancelled) remove()
          else cleanups.push(remove)
        })
        .catch((err) =>
          logDiagnostic('la', 'listener-register-fail', {
            listener: name,
            err: String(err),
          }),
        )
    }

    const drainPendingActions = async () => {
      try {
        const result: unknown = await TimeBlockBridge.consumePendingActions()
        const rawActions =
          result && typeof result === 'object'
            ? (result as { actions?: unknown }).actions
            : null
        if (!Array.isArray(rawActions)) {
          logDiagnostic('bridge', 'pending-actions-invalid', {
            reason: 'actions-not-array',
          })
          return
        }
        const actions = rawActions.filter(isPendingAction)
        if (actions.length !== rawActions.length) {
          logDiagnostic('bridge', 'pending-actions-invalid', {
            rejected: rawActions.length - actions.length,
          })
        }
        if (!cancelled && !accountDeletingRef.current && actions.length > 0) {
          console.log(`[TimeBlock] drained ${actions.length} pending action(s)`, actions)
          actions.forEach((a) => onActionRef.current(a))
        }
      } catch {
        // bridge absent (web dev) — nothing to drain
      }
    }

    void registerBlockActionType().catch(() => {})
    trackListener(
      listenBlockActions((a) => onActionRef.current(a)),
      'block-actions',
    )
    // APNs seam pushes: the plugin emits the activity's push token on issue
    // and every rotation — force a republish so the scheduler always aims
    // at the live token.
    trackListener(TimeBlockBridge.addListener('laPushToken', (event) => {
      if (!isLaPushRegistration(event)) {
        logDiagnostic('bridge', 'la-push-token-invalid')
        return
      }
      const e = event
      if (accountDeletingRef.current) return
      const prevToken = laSeenTokens.current.get(e.activityId)
      laSeenTokens.current.set(e.activityId, e.token)
      // A credential the server already 410'd stays dead — same token,
      // same result. A rotated token is a fresh credential: revive the id.
      let dead = false
      if (laDeadActivityIds.current.has(e.activityId)) {
        if (prevToken === e.token) {
          dead = true
        } else {
          laDeadActivityIds.current.delete(e.activityId)
        }
      }

      const activeRunIds = new Set(
        effectiveRunsRef.current.map((run) => run.runId),
      )
      const associations = loadActiveLiveActivityRuns()
      let runId = e.runId ?? null
      if (!runId) {
        for (const [candidateRunId, runtime] of runtimesRef.current) {
          if (
            runtime.lastActivityId === e.activityId ||
            runtime.pushRegistration?.activityId === e.activityId
          ) {
            runId = candidateRunId
            break
          }
        }
      }
      if (!runId) {
        runId = Object.values(associations).find(
          (association) => association.activityId === e.activityId,
        )?.runId ?? null
      }
      // Older native builds do not stamp runId onto token events. In the
      // legacy single-run case the only active run is the correct fallback;
      // with several runs an unstamped unknown activity is not safe to claim.
      if (!runId && activeRunIds.size === 1) {
        runId = effectiveRunsRef.current[0]?.runId ?? null
      }
      if (!runId || (!activeRunIds.has(runId) && !associations[runId])) return

      const runtime = runtimeFor(runId)
      // Identical re-emits carry nothing new — the plugin emits the same
      // token from several paths, and each republish costs a POST.
      const dup =
        runtime.pushRegistration?.activityId === e.activityId &&
        runtime.pushRegistration.token === e.token
      logDiagnostic('la', 'token-js', {
        id: e.activityId.slice(0, 8),
        runId: runId.slice(0, 8),
        dup,
        dead,
        env: e.env,
      })
      if (dup || dead) return
      runtime.pushRegistration = {
        activityId: e.activityId,
        token: e.token,
        env: e.env,
        ...(runId ? { runId } : {}),
      }
      runtime.lastActivityId = e.activityId
      runtime.publishedGroupJson = null
      saveActiveLiveActivityRun(runId, e.activityId)
      laImmediate.current = true
      setLaRetryTick((t) => t + 1)
    }), 'laPushToken')
    // The device-level push-to-start token lets the backend push-start a
    // successor before the activity's ~8h expiry. Tokens rotate like the
    // per-activity ones — republish whenever a fresh one lands.
    void TimeBlockBridge.getPushToStartToken()
      .then((token) => {
        if (!isLaPushToStartToken(token)) {
          logDiagnostic('bridge', 'la-start-token-invalid')
          return
        }
        if (token.token) pushToStartToken.current = token.token
      })
      .catch(() => {})
    trackListener(TimeBlockBridge.addListener('laPushToStartToken', (event) => {
      if (!isLaPushToStartToken(event)) {
        logDiagnostic('bridge', 'la-start-token-invalid')
        return
      }
      const e = event
      if (accountDeletingRef.current) return
      if (e.token === pushToStartToken.current) return
      pushToStartToken.current = e.token
      for (const runtime of runtimesRef.current.values()) {
        runtime.publishedGroupJson = null
      }
      laImmediate.current = true
      setLaRetryTick((t) => t + 1)
    }), 'laPushToStartToken')
    // Hand the plugin the backend URL once — it publishes tokens natively
    // when the webview isn't running (locked-phone background launch).
    // The token re-sync is chained after it so the endpoint is persisted
    // before the plugin's native publishes can fire on a first launch.
    // The backend stores push-to-start tokens under the installation id.
    void getDeviceIdentity()
      .then((id) => {
        installationId.current = id.deviceId
      })
      .catch(() => {})
    trackListener(App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        void drainPendingActions()
        // Ask the plugin to re-emit current tokens rather than forcing a
        // republish: a token rotated while suspended comes back different
        // and republishes via laPushToken (pushTokenUpdates is unreliable
        // off-foreground), while an unchanged token dedupes away — an
        // ordinary resume posts nothing and never spins.
        void TimeBlockBridge.syncLiveActivityTokens().catch(() => {})
        laImmediate.current = true
        setLaRetryTick((t) => t + 1)
      }
    }), 'appStateChange')
    void drainPendingActions()
    // Widget/Live-Activity buttons can enqueue while the app is already
    // foreground — no appStateChange fires in that case, so poll too.
    const drainPoll = setInterval(drainPendingActions, 4_000)
    cleanups.push(() => clearInterval(drainPoll))
    // Heartbeat repush while a run is live: re-runs the push effect every
    // 15s so a boundary timer that fired late/early still catches the seam
    // (the signature check then swaps in a fresh activity).
    const repushPoll = setInterval(() => {
      if (effectiveRunsRef.current.length > 0) setLaRetryTick((t) => t + 1)
    }, 15_000)
    cleanups.push(() => clearInterval(repushPoll))
    cleanups.push(() => {
      if (publishRetryTimer.current) clearTimeout(publishRetryTimer.current)
      for (const runtime of runtimesRef.current.values()) {
        if (runtime.startRetryTimer) clearTimeout(runtime.startRetryTimer)
        runtime.startRetryTimer = null
      }
    })

    return () => {
      cancelled = true
      cleanups.forEach((fn) => fn())
    }
  }, [])

  useEffect(() => {
    if (!isIOS() || !signedIn || accountDeleting) return
    const endpointResolution = laEndpointResolution()
    if (laEndpointConfigSource.current !== endpointResolution.source) {
      laEndpointConfigSource.current = endpointResolution.source
      logDiagnostic('la', 'endpoint-config', { source: endpointResolution.source })
    }
    void TimeBlockBridge.configureLaPublish({
      endpoint: endpointResolution.endpoint,
      uid: getFirebaseAuth().currentUser?.uid ?? null,
    })
      .then(() => TimeBlockBridge.syncLiveActivityTokens())
      .catch((e) =>
        logDiagnostic('la', 'configure-fail', { err: String(e) }),
      )
  }, [signedIn, accountDeleting])

  // Block-start/finish notifications are disabled — the Live Activity is
  // the surface. Re-enabling = request permission here + swap
  // cancelAllBlockNotifications for syncBlockNotifications below.

  useEffect(() => {
    if (!isIOS() || !executionStateReady) return
    if (accountDeleting) return
    const currentRunIds = effectiveRuns.map((run) => run.runId)
    const currentRunIdSet = new Set(currentRunIds)
    const previousRunIds = prevRunIds.current
    const removedRunIds = previousRunIds.filter((runId) => !currentRunIdSet.has(runId))
    const execEdge =
      currentRunIds.join('|') !== previousRunIds.join('|')
    prevRunIds.current = currentRunIds
    if (signedIn) {
      for (const runId of removedRunIds) {
        endLiveActivityForRun(runId)
        endNativeRunActivity(runId)
      }
    }
    const readyEdge =
      executionStateReady && !prevExecutionStateReady.current
    prevExecutionStateReady.current = executionStateReady
    const immediate = laImmediate.current || execEdge || readyEdge
    laImmediate.current = false

    const runList = effectiveRuns.map((run) => ({
      runId: run.runId,
      groupId: run.groupId,
    }))
    const mergedUpcomingAlarms = effectiveRuns.flatMap(
      (run) => run.upcomingAlarms ?? EMPTY_UPCOMING_ALARMS,
    )
    // Built at entry rather than inside the debounce so the pending-publish
    // spinner reflects the change now, not when the timer fires.
    const snapshot = buildWidgetSnapshot(
      groups,
      effectiveRuns.map((run) => run.groupId),
      new Date(),
      mergedUpcomingAlarms,
      currentRunIds[0] ?? null,
      runList,
    )

    for (const run of effectiveRuns) {
      const runtime = runtimeFor(run.runId)
      const executing = snapshot.groups.find(
        (group) => group.id === run.groupId && group.executing,
      )
      const runAlarms = run.upcomingAlarms ?? EMPTY_UPCOMING_ALARMS
      const publishable = Boolean(
        signedIn &&
          executing &&
          laEndpoint() &&
          executionLiveActivityEnabled &&
          localStorage.getItem('tbSeamPush') !== '0',
      )
      const entryJson =
        publishable && executing
          ? JSON.stringify({ group: executing, alarms: runAlarms, runId: run.runId })
          : null
      if (!publishable) {
        setRunDirty(runtime, false)
      } else if (entryJson !== runtime.publishedGroupJson) {
        setRunDirty(runtime, true, entryJson)
      } else if (runtime.dirtyJson === entryJson) {
        setRunDirty(runtime, false)
      }
    }

    const timer = setTimeout(
      () => {
      const now = new Date()
      const resetLaStartCircuit = (runtime: RunRuntime) => {
        runtime.startFailure = null
        if (runtime.startRetryTimer) clearTimeout(runtime.startRetryTimer)
        runtime.startRetryTimer = null
      }
      const noteLaStartFailure = (
        runtime: RunRuntime,
        signature: string,
        error: unknown,
      ) => {
        const errorText = error instanceof Error ? error.message : String(error)
        const previous = runtime.startFailure
        const count =
          previous?.signature === signature && previous.error === errorText
            ? previous.count + 1
            : 1
        const delay = Math.min(300_000, 4_000 * 2 ** Math.min(count - 1, 7))
        runtime.startFailure = {
          signature,
          error: errorText,
          count,
          nextRetryAt: Date.now() + delay,
        }
        if (runtime.startRetryTimer) clearTimeout(runtime.startRetryTimer)
        runtime.startRetryTimer = setTimeout(() => {
          runtime.startRetryTimer = null
          setLaRetryTick((t) => t + 1)
        }, delay)
        logDiagnostic('la', 'start-circuit', { count, delayMs: delay })
      }
      const retireIfIdle = () => {
        if (effectiveRunsRef.current.length > 0) return
        const hasKnownActivity =
          Object.keys(loadActiveLiveActivityRuns()).length > 0 ||
          [...runtimesRef.current.values()].some(
            (runtime) =>
              runtime.liveActivityGroupId != null || runtime.lastActivityId != null,
          )
        if (noExecutionReconciled.current && !hasKnownActivity) return
        noExecutionReconciled.current = true
        logDiagnostic('la', 'retire-idle', {
          hadRegistration: hasKnownActivity,
          signedIn,
        })
        retireAllActivitiesOnly()
      }
      if (!signedIn) {
        void TimeBlockBridge.pushSnapshot({ snapshot: '' }).catch(warn('pushSnapshot'))
        void cancelAllBlockNotifications().catch(warn('cancelAllBlockNotifications'))
        retireIfIdle()
        return
      }
      void TimeBlockBridge.pushSnapshot({
        snapshot: serializeSnapshot(snapshot),
      }).catch(warn('pushSnapshot'))
      // Fallback block notifications disabled — cancel anything pending.
      void cancelAllBlockNotifications().catch(warn('cancelAllBlockNotifications'))

      console.log(
        `[TimeBlock] push: groups=${snapshot.groups.length} executing=${effectiveRuns.length}`,
      )

      const startRunLiveActivity = (
        runId: string,
        activity: string,
        groupId: string,
        signature: string,
        attrSig: string,
        onStarted?: () => void,
      ) => {
        const runtime = runtimeFor(runId)
        const failure = runtime.startFailure
        if (
          failure?.signature === signature &&
          Date.now() < failure.nextRetryAt
        ) {
          return
        }
        void TimeBlockBridge.startLiveActivity({ activity, runId })
          .then(() => {
            console.log(`[TimeBlock] live activity started for ${groupId}`)
            runtime.liveActivityGroupId = groupId
            runtime.signature = signature
            runtime.attributes = attrSig
            runtime.retiredActivityOnly = false
            resetLaStartCircuit(runtime)
            onStarted?.()
          })
          .catch((e) => {
            warn('startLiveActivity')(e)
            noteLaStartFailure(runtime, signature, e)
          })
      }

      if (executionLiveActivityEnabled) laEndedForDisabledSetting.current = false
      if (!executionLiveActivityEnabled) {
        // The settings toggle is authoritative even across relaunches, where
        // native activity state is unknown — end every native activity as a
        // cleanup-only retirement, never as a terminal run end.
        for (const runtime of runtimesRef.current.values()) {
          resetRunRuntimeForRetire(runtime)
          runtime.retiredActivityOnly = true
        }
        noExecutionReconciled.current = effectiveRuns.length === 0
        if (!laEndedForDisabledSetting.current) {
          laEndedForDisabledSetting.current = true
          retireAllActivitiesOnly()
        }
      } else if (effectiveRuns.length === 0) {
        // ActivityKit activities persist across app launches, but these refs
        // do not. Reconcile native state after synced execution state loads
        // so orphaned Live Activities cannot outlive explicitly started runs.
        retireIfIdle()
      } else {
        noExecutionReconciled.current = false
        for (const run of effectiveRuns) {
          const runtime = runtimeFor(run.runId)
          const executing = snapshot.groups.find(
            (group) => group.id === run.groupId && group.executing,
          )
          const runAlarms = run.upcomingAlarms ?? EMPTY_UPCOMING_ALARMS
          if (!executing) {
            retireRunActivityOnly(run.runId)
            continue
          }
          runtime.retiredActivityOnly = false
          const activity = serializeActivity(
            executing,
            now,
            runAlarms,
            run.runId,
          )
          // When the rendered content changes, replace the activity instead
          // of updating it: iOS can permanently brick an activity's
          // update-render channel, while Activity.request always renders.
          // The signature covers the payload AND which blocks the view
          // resolves as current/up-next — a block seam changes what the
          // view draws without changing the baked payload itself.
          const nowMs = now.getTime()
          const curBlock = executing.blocks.find(
            (b) =>
              !b.done && Date.parse(b.startAt) <= nowMs && Date.parse(b.endAt) > nowMs,
          )
          const nextBlock = executing.blocks.find(
            (b) => !b.done && Date.parse(b.startAt) > nowMs,
          )
          const signature = JSON.stringify({
            g: executing,
            cur: curBlock?.id ?? null,
            nxt: nextBlock?.id ?? null,
            alarms: runAlarms,
            runId: run.runId,
          })
          // When the seam-push backend is reachable (signed-in + endpoint
          // configured + a push token was issued — iOS 17.2+ only) one
          // activity holds the whole run: app-side updates keep its state
          // fresh and scheduled APNs pushes render each boundary — replacing
          // would rotate the push token every seam.
          // localStorage.tbSeamPush='0' reverts to replace-on-change.
          const seamPush =
            signedIn &&
            Boolean(laEndpoint()) &&
            runtime.pushRegistration != null &&
            localStorage.getItem('tbSeamPush') !== '0'
          // groupName/groupColor are immutable Activity attributes — a push
          // can't change them, so a rename/recolor must replace the activity
          // even in seam-push mode (which otherwise always updates).
          const attrSig = JSON.stringify([executing.name, executing.color])
          if (
            runtime.liveActivityGroupId === executing.id &&
            attrSig === runtime.attributes &&
            (signature === runtime.signature || seamPush)
          ) {
            runtime.signature = signature
            void TimeBlockBridge.updateLiveActivity({
              activity,
              runId: run.runId,
              keepActivityId:
                runtime.pushRegistration?.activityId ??
                runtime.lastActivityId ??
                undefined,
              deadActivityIds: laDeadActivityIds.current.size
                ? [...laDeadActivityIds.current]
                : undefined,
            })
              .then(({ count }) => {
                console.log(`[TimeBlock] updateLiveActivity count=${count}`)
                // 0 = the activity is gone (dismissed/expired) — restart it.
                if (count === 0) {
                  runtime.liveActivityGroupId = null
                  const deadId = runtime.lastActivityId
                  startRunLiveActivity(
                    run.runId,
                    activity,
                    executing.id,
                    signature,
                    attrSig,
                    () => {
                      if (deadId) {
                        queueLiveActivityEnd({
                          activityId: deadId,
                          activityOnly: true,
                        })
                      }
                    },
                  )
                }
              })
              .catch(warn('updateLiveActivity'))
          } else {
            // Any prior activity for this run gets retired by the plugin once
            // the fresh one primes — an end push is what actually dismisses
            // its card (app-side end leaves zombie presentations bound to
            // surfaces). Fire it only AFTER the replacement is confirmed.
            const retiringId = runtime.lastActivityId
            startRunLiveActivity(
              run.runId,
              activity,
              executing.id,
              signature,
              attrSig,
              () => {
                if (retiringId) {
                  queueLiveActivityEnd({
                    activityId: retiringId,
                    activityOnly: true,
                  })
                }
              },
            )
            if (retiringId) {
              // If the start fails, the next tick republishes whichever
              // registration survives instead of leaving the old doc dead.
              runtime.publishedGroupJson = null
            }
          }

          // Publish the push registration whenever the rendered group content
          // changes — the backend derives seam times from the baked blocks,
          // so no per-seam publish is needed. Token events clear the per-run
          // published JSON to force a republish.
          const groupJson = JSON.stringify({
            group: executing,
            alarms: runAlarms,
            runId: run.runId,
          })
          if (
            runtime.pushRegistration &&
            groupJson !== runtime.publishedGroupJson
          ) {
            const reg = runtime.pushRegistration
            saveActiveLiveActivityRun(run.runId, reg.activityId)
            const post = publishLiveActivityPush(reg, activity, {
              installationId: installationId.current ?? undefined,
              pushToStartToken: pushToStartToken.current ?? undefined,
              runId: run.runId,
            })
            trackLaPublishPost(post)
            void post.catch(() => {})
            logDiagnostic('la', 'publish-begin', {
              id: reg.activityId.slice(0, 8),
              runId: run.runId.slice(0, 8),
            })
            void post
              .then((r) => {
                if (r.endedRun === true) {
                  logDiagnostic('la', 'publish-ended-run', {
                    id: reg.activityId.slice(0, 8),
                    runId: run.runId.slice(0, 8),
                  })
                  if (run.ownerDeviceId && run.startedAt) {
                    onRunEndSuppressedRef.current?.({
                      runId: run.runId,
                      groupId: run.groupId,
                      ownerDeviceId: run.ownerDeviceId,
                      startedAt: run.startedAt,
                    })
                  }
                  return
                }
                if (r.deadToken) {
                  // APNs revoked the posted credential (~8h wall or a
                  // replaced activity): stop aiming publishes at it, mark it
                  // dead so its token re-emits are ignored, and re-sync —
                  // the activity that's actually live re-registers while the
                  // dead one gets retired on the next update.
                  laDeadActivityIds.current.add(reg.activityId)
                  if (
                    runtime.pushRegistration?.activityId === reg.activityId &&
                    runtime.pushRegistration.token === reg.token
                  ) {
                    runtime.pushRegistration = null
                  }
                  if (runtime.lastActivityId === reg.activityId) {
                    runtime.lastActivityId = null
                  }
                  logDiagnostic('la', 'publish-deadtoken', {
                    id: reg.activityId.slice(0, 8),
                    runId: run.runId.slice(0, 8),
                  })
                  void TimeBlockBridge.syncLiveActivityTokens().catch(() => {})
                  return
                }
                logDiagnostic('la', 'publish-ok', {
                  id: reg.activityId.slice(0, 8),
                  runId: run.runId.slice(0, 8),
                })
                // Mark only on success — a failed publish retries on the next
                // repush tick rather than silently skipping the whole run.
                runtime.publishedGroupJson = groupJson
                if (runtime.dirtyJson === groupJson) {
                  setRunDirty(runtime, false)
                }
              })
              .catch((e) => {
                warn('laPublish')(e)
                logDiagnostic('la', 'publish-fail', {
                  id: reg.activityId.slice(0, 8),
                  runId: run.runId.slice(0, 8),
                  err: String(e),
                })
                // A lost publish (suspended mid-flight, server hiccup) leaves
                // the run's seam pushes unarmed — retry shortly while the app
                // is alive instead of waiting for a foreground or an edit.
                if (!publishRetryTimer.current) {
                  publishRetryTimer.current = setTimeout(() => {
                    publishRetryTimer.current = null
                    if (anyRunDirty()) setLaRetryTick((t) => t + 1)
                  }, 10_000)
                }
              })
          } else if (
            !runtime.pushRegistration &&
            groupJson !== runtime.publishedGroupJson
          ) {
            logDiagnostic('la', 'publish-deferred', {
              reason: 'no-registration',
              groupId: executing.id,
              runId: run.runId.slice(0, 8),
              upcomingAlarmCount: runAlarms.length,
              executionStateReady,
            })
          }
        }
      }

      // Repush just past the next block boundary so the signature check
      // swaps each Live Activity onto the next block while the app is open.
      // (While the app is dead the widget extension's boundary wakes do
      // this, but those only fire when a TimeBlock widget is installed.)
      const nextBoundary = snapshot.groups
        .flatMap((g) => g.blocks)
        .flatMap((b) => [Date.parse(b.startAt), Date.parse(b.endAt)])
        .filter((t) => t > now.getTime())
        .sort((a, b) => a - b)[0]
      if (boundaryTimer.current) clearTimeout(boundaryTimer.current)
      boundaryTimer.current = nextBoundary
        ? setTimeout(
            () => setLaRetryTick((t) => t + 1),
            nextBoundary - now.getTime() + 1_500,
          )
        : null
      },
      immediate ? 0 : PUSH_DEBOUNCE_MS,
    )
    return () => {
      clearTimeout(timer)
      if (boundaryTimer.current) clearTimeout(boundaryTimer.current)
    }
  }, [groups, effectiveRuns, signedIn, accountDeleting, executionStateReady, executionLiveActivityEnabled, laRetryTick, endLiveActivityForRun])

  return { endLiveActivityForRun }
}
