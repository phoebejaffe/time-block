import { useCallback, useEffect, useRef, useState } from 'react'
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
  pendingLiveActivityEndsForUid,
  removePendingLiveActivityEnd,
  saveActiveLiveActivityRun,
  type LiveActivityEndTarget,
  type PendingLiveActivityEnd,
} from '../lib/laEndOutbox'
import { getFirebaseAuth } from '../lib/firebase'
import type { BlockGroup } from '../lib/tasks'

const PUSH_DEBOUNCE_MS = 2_000

// iOS bridge calls should never fail on-device — surface the reason when
// they do instead of swallowing silently.
const warn = (what: string) => (e: unknown) =>
  console.warn(`[TimeBlock] ${what} failed`, e)

/**
 * Owns the JS↔native channel on iOS: pushes the resolved widget snapshot on
 * every plan/execution change, keeps block notifications reconciled to the
 * same snapshot, drives the execution Live Activity, and drains the
 * pending-action queue written by widget/Live-Activity buttons. Firestore's
 * own listener already pushes remote changes into `groups` while the app is
 * open, so no polling heartbeat is needed here.
 *
 * Everything is a no-op off the iOS platform.
 */
export function useNativeBridge({
  groups,
  executingGroupId,
  executionRunId,
  signedIn,
  accountDeleting = false,
  executionStateReady,
  onAction,
  executionLiveActivityEnabled = true,
  upcomingAlarms = [],
}: {
  groups: BlockGroup[]
  executingGroupId: string | null
  executionRunId: string | null
  signedIn: boolean
  /** Block every native publish/retry while account deletion is in progress. */
  accountDeleting?: boolean
  /** Wait until synced execution state is loaded before retiring persisted activities. */
  executionStateReady: boolean
  onAction: (action: PendingAction) => void
  /** Settings toggle; false prevents starts/updates and retires any existing activity. */
  executionLiveActivityEnabled?: boolean
  /** Owner-device enabled alarms (past + future) to serialize into the activity state. */
  upcomingAlarms?: LiveActivityUpcomingAlarm[]
}) {
  const onActionRef = useRef(onAction)
  onActionRef.current = onAction
  const accountDeletingRef = useRef(accountDeleting)
  accountDeletingRef.current = accountDeleting
  const executingRef = useRef(executingGroupId)
  executingRef.current = executingGroupId
  const executionRunIdRef = useRef(executionRunId)
  executionRunIdRef.current = executionRunId
  const liveActivityGroupId = useRef<string | null>(null)
  const laSignature = useRef<string | null>(null)
  const laAttributes = useRef<string | null>(null)
  const laStartFailure = useRef<{
    signature: string
    error: string
    count: number
    nextRetryAt: number
  } | null>(null)
  const laEndpointConfigSource = useRef<string | null>(null)
  const laStartRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const laPushRegistration = useRef<LaPushRegistration | null>(null)
  const pushToStartToken = useRef<string | null>(null)
  const installationId = useRef<string | null>(null)
  const laLastActivityId = useRef<string | null>(null)
  const laPublishedGroup = useRef<string | null>(null)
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
  const prevExecGroupId = useRef<string | null>(null)
  const prevExecutionRunId = useRef<string | null>(null)
  const prevExecutionStateReady = useRef(false)
  // laDirty = an LA-affecting change hasn't reached the seam-push backend —
  // content awaiting its publish, retried by re-ticking the push effect.
  const laDirty = useRef(false)
  const laDirtyJson = useRef<string | null>(null)
  const laPublishOps = useRef(0)
  const laBackgroundWorkActive = useRef(false)
  const laEndInFlight = useRef(new Set<string>())
  const laEndRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function updateLiveActivityPublishBackgroundWork(): void {
    if (!isIOS()) return
    const active = laDirty.current || laPublishOps.current > 0
    if (laBackgroundWorkActive.current === active) return
    laBackgroundWorkActive.current = active
    void TimeBlockBridge.setLiveActivityPublishBackgroundWork({ active }).catch(
      () => {},
    )
  }

  function setLaDirty(dirty: boolean, json: string | null = null): void {
    laDirty.current = dirty
    laDirtyJson.current = dirty ? json : null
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

  // Tell the seam-push backend the activity/run ended — pending seam tasks
  // no-op from then on and end pushes clear any lingering presentations.
  const publishEnd = (explicitTarget?: LiveActivityEndTarget) => {
    const association = loadActiveLiveActivityRun()
    const currentRunId = executionRunIdRef.current
    const activityId = explicitTarget
      ? explicitTarget.activityId
      : (laLastActivityId.current ?? association?.activityId)
    const runId = explicitTarget
      ? explicitTarget.runId
      : (currentRunId ??
        (association && (!activityId || association.activityId === activityId)
          ? association.runId
          : undefined))
    if (!activityId && !runId) return
    const affectsLiveRegistration = Boolean(
      (runId && runId === currentRunId) ||
        (activityId && activityId === laLastActivityId.current) ||
        (!currentRunId && !laLastActivityId.current),
    )
    if (affectsLiveRegistration) {
      laLastActivityId.current = null
      laPushRegistration.current = null
      laPublishedGroup.current = null
      setLaDirty(false)
    }
    const target = {
      ...(activityId ? { activityId } : {}),
      ...(runId ? { runId } : {}),
    }
    logDiagnostic('la', 'end-begin', {
      id: (activityId ?? runId ?? '').slice(0, 8),
      runScoped: Boolean(runId),
    })
    queueLiveActivityEnd(target)
  }

  // Cleanup-only retirement (sign-out, idle reconciliation, or the LA
  // settings toggle) must not terminally end the run lineage: the run may
  // still be active, and re-enabling the setting should be able to publish
  // it again. Explicit execution ends use publishEnd/endLiveActivityForRun.
  const publishActivityOnlyEnd = () => {
    const association = loadActiveLiveActivityRun()
    const activityId = laLastActivityId.current ?? association?.activityId
    if (!activityId) return
    if (activityId === laLastActivityId.current) {
      laLastActivityId.current = null
      laPushRegistration.current = null
      laPublishedGroup.current = null
      setLaDirty(false)
    }
    queueLiveActivityEnd({ activityId, activityOnly: true })
  }

  const endLiveActivityForRun = useCallback((runId: string) => {
    if (!runId) return
    const association = loadActiveLiveActivityRun()
    const activityId =
      association?.runId === runId
        ? association.activityId
        : executionRunIdRef.current === runId
          ? (laLastActivityId.current ?? undefined)
          : undefined
    publishEnd({ runId, ...(activityId ? { activityId } : {}) })
  }, [])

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
      // Identical re-emits carry nothing new — the plugin emits the same
      // token from several paths, and each republish costs a POST.
      const dup =
        laPushRegistration.current?.activityId === e.activityId &&
        laPushRegistration.current.token === e.token
      logDiagnostic('la', 'token-js', {
        id: e.activityId.slice(0, 8),
        dup,
        dead,
        env: e.env,
      })
      if (dup || dead) return
      laPushRegistration.current = {
        activityId: e.activityId,
        token: e.token,
        env: e.env,
      }
      laLastActivityId.current = e.activityId
      laPublishedGroup.current = null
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
      laPublishedGroup.current = null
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
        // Re-run the push effect on every activate: an LA start deferred
        // natively may have been lost with a suspended process, and this
        // re-issues it when the app comes forward again.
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
      if (executingRef.current) setLaRetryTick((t) => t + 1)
    }, 15_000)
    cleanups.push(() => clearInterval(repushPoll))
    cleanups.push(() => {
      if (publishRetryTimer.current) clearTimeout(publishRetryTimer.current)
      if (laStartRetryTimer.current) clearTimeout(laStartRetryTimer.current)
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
    // Edges (run start/end, token events, app resume) run immediately — the
    // debounce only coalesces content churn like mid-run edits and the
    // heartbeat repush.
    const previousRunId = prevExecutionRunId.current
    const execEdge =
      executingGroupId !== prevExecGroupId.current ||
      executionRunId !== previousRunId
    prevExecGroupId.current = executingGroupId
    prevExecutionRunId.current = executionRunId
    if (signedIn && previousRunId && previousRunId !== executionRunId) {
      endLiveActivityForRun(previousRunId)
    }
    const readyEdge =
      executionStateReady && !prevExecutionStateReady.current
    prevExecutionStateReady.current = executionStateReady
    const immediate = laImmediate.current || execEdge || readyEdge
    laImmediate.current = false
    // Built at entry rather than inside the debounce so the pending-publish
    // spinner reflects the change now, not when the timer fires.
    const snapshot = buildWidgetSnapshot(
      groups,
      executingGroupId,
      new Date(),
      upcomingAlarms,
      executionRunId,
    )
    const executing = snapshot.groups.find((g) => g.executing)
    // A run the backend needs to hear about — registration deliberately not
    // required, so the wait for a fresh push token is covered too.
    const publishable = Boolean(
      signedIn &&
        executing &&
        laEndpoint() &&
        executionLiveActivityEnabled &&
        localStorage.getItem('tbSeamPush') !== '0',
    )
    const entryJson =
      publishable && executing
        ? JSON.stringify({ group: executing, alarms: upcomingAlarms, runId: executionRunId })
        : null
    if (!publishable) {
      setLaDirty(false)
    } else if (entryJson !== laPublishedGroup.current) {
      setLaDirty(true, entryJson)
    } else if (laDirtyJson.current === entryJson) {
      setLaDirty(false)
    }
    const timer = setTimeout(
      () => {
      const now = new Date()
      // Failed starts back off exponentially while the same rendered content
      // keeps failing; content/run changes retry immediately.
      const resetLaStartCircuit = () => {
        laStartFailure.current = null
        if (laStartRetryTimer.current) clearTimeout(laStartRetryTimer.current)
        laStartRetryTimer.current = null
      }
      const noteLaStartFailure = (signature: string, error: unknown) => {
        const errorText = error instanceof Error ? error.message : String(error)
        const previous = laStartFailure.current
        const count =
          previous?.signature === signature && previous.error === errorText
            ? previous.count + 1
            : 1
        const delay = Math.min(300_000, 4_000 * 2 ** Math.min(count - 1, 7))
        laStartFailure.current = {
          signature,
          error: errorText,
          count,
          nextRetryAt: Date.now() + delay,
        }
        if (laStartRetryTimer.current) clearTimeout(laStartRetryTimer.current)
        laStartRetryTimer.current = setTimeout(() => {
          laStartRetryTimer.current = null
          setLaRetryTick((t) => t + 1)
        }, delay)
        logDiagnostic('la', 'start-circuit', { count, delayMs: delay })
      }
      const retireIfIdle = () => {
        if (executingRef.current) return
        if (
          noExecutionReconciled.current &&
          !liveActivityGroupId.current &&
          !laLastActivityId.current
        ) {
          return
        }
        noExecutionReconciled.current = true
        liveActivityGroupId.current = null
        laSignature.current = null
        laAttributes.current = null
        resetLaStartCircuit()
        logDiagnostic('la', 'retire-idle', {
          hadRegistration: Boolean(laLastActivityId.current),
          signedIn,
        })
        void TimeBlockBridge.endLiveActivity({ activityOnly: true }).catch(warn('endLiveActivity'))
        publishActivityOnlyEnd()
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
        `[TimeBlock] push: groups=${snapshot.groups.length} executing=${executing?.id ?? '-'} la=${liveActivityGroupId.current ?? '-'}`,
      )
      const startLiveActivity = (
        activity: string,
        groupId: string,
        signature: string,
        attrSig: string,
        onStarted?: () => void,
      ) => {
        const failure = laStartFailure.current
        if (
          failure?.signature === signature &&
          Date.now() < failure.nextRetryAt
        ) {
          return
        }
        void TimeBlockBridge.startLiveActivity({ activity })
          .then(() => {
            console.log(`[TimeBlock] live activity started for ${groupId}`)
            liveActivityGroupId.current = groupId
            laSignature.current = signature
            laAttributes.current = attrSig
            resetLaStartCircuit()
            onStarted?.()
          })
          .catch((e) => {
            warn('startLiveActivity')(e)
            noteLaStartFailure(signature, e)
          })
      }
      if (executionLiveActivityEnabled) laEndedForDisabledSetting.current = false
      if (!executionLiveActivityEnabled) {
        // The settings toggle is authoritative even across relaunches, where
        // liveActivityGroupId is unknown — end any native activity outright.
        liveActivityGroupId.current = null
        laSignature.current = null
        laAttributes.current = null
        noExecutionReconciled.current = !executing
        resetLaStartCircuit()
        if (!laEndedForDisabledSetting.current) {
          laEndedForDisabledSetting.current = true
          void TimeBlockBridge.endLiveActivity({ activityOnly: true }).catch(warn('endLiveActivity'))
          publishActivityOnlyEnd()
        }
      } else if (executing) {
        noExecutionReconciled.current = false
        const activity = serializeActivity(
          executing,
          now,
          upcomingAlarms,
          executionRunId,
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
          alarms: upcomingAlarms,
          runId: executionRunId,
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
          laPushRegistration.current != null &&
          localStorage.getItem('tbSeamPush') !== '0'
        // groupName/groupColor are immutable Activity attributes — a push
        // can't change them, so a rename/recolor must replace the activity
        // even in seam-push mode (which otherwise always updates).
        const attrSig = JSON.stringify([executing.name, executing.color])
        if (
          liveActivityGroupId.current === executing.id &&
          attrSig === laAttributes.current &&
          (signature === laSignature.current || seamPush)
        ) {
          laSignature.current = signature
          void TimeBlockBridge.updateLiveActivity({
            activity,
            keepActivityId:
              laPushRegistration.current?.activityId ??
              laLastActivityId.current ??
              undefined,
            deadActivityIds: laDeadActivityIds.current.size
              ? [...laDeadActivityIds.current]
              : undefined,
          })
            .then(({ count }) => {
              console.log(`[TimeBlock] updateLiveActivity count=${count}`)
              // 0 = the activity is gone (dismissed/expired) — restart it.
              if (count === 0) {
                liveActivityGroupId.current = null
                const deadId = laLastActivityId.current
                startLiveActivity(activity, executing.id, signature, attrSig, () => {
                  if (deadId) {
                    queueLiveActivityEnd({
                      activityId: deadId,
                      activityOnly: true,
                    })
                  }
                })
              }
            })
            .catch(warn('updateLiveActivity'))
        } else {
          // Any prior activity gets retired by the plugin once the fresh
          // one primes — an end push is what actually dismisses its card
          // (app-side end leaves zombie presentations bound to surfaces).
          // Fire it only AFTER the replacement is confirmed: the request
          // can pend while the app is backgrounded or fail outright, and
          // an early end-push leaves a card-less live activity whose
          // recreated doc keeps pushing to a presentation nobody sees.
          const retiringId = laLastActivityId.current
          startLiveActivity(activity, executing.id, signature, attrSig, () => {
            if (retiringId) {
              queueLiveActivityEnd({
                activityId: retiringId,
                activityOnly: true,
              })
            }
          })
          if (retiringId) {
            // If the start fails, the next tick republishes whichever
            // registration survives instead of leaving the old doc dead.
            laPublishedGroup.current = null
          }
        }

        // Publish the push registration whenever the rendered group content
        // changes — the backend derives seam times from the baked blocks,
        // so no per-seam publish is needed. Token events clear
        // laPublishedGroup to force a republish.
        const groupJson = JSON.stringify({
          group: executing,
          alarms: upcomingAlarms,
          runId: executionRunId,
        })
        if (
          laPushRegistration.current &&
          groupJson !== laPublishedGroup.current
        ) {
          const reg = laPushRegistration.current
          if (executionRunId) {
            saveActiveLiveActivityRun(executionRunId, reg.activityId)
          }
          const post = publishLiveActivityPush(reg, activity, {
            installationId: installationId.current ?? undefined,
            pushToStartToken: pushToStartToken.current ?? undefined,
            runId: executionRunId ?? undefined,
          })
          trackLaPublishPost(post)
          void post.catch(() => {})
          logDiagnostic('la', 'publish-begin', { id: reg.activityId.slice(0, 8) })
          void post
            .then((r) => {
              if (r.deadToken) {
                // APNs revoked the posted credential (~8h wall or a
                // replaced activity): stop aiming publishes at it, mark it
                // dead so its token re-emits are ignored, and re-sync —
                // the activity that's actually live re-registers while the
                // dead one gets retired on the next update.
                laDeadActivityIds.current.add(reg.activityId)
                if (
                  laPushRegistration.current?.activityId === reg.activityId &&
                  laPushRegistration.current.token === reg.token
                ) {
                  laPushRegistration.current = null
                }
                if (laLastActivityId.current === reg.activityId) {
                  laLastActivityId.current = null
                }
                logDiagnostic('la', 'publish-deadtoken', {
                  id: reg.activityId.slice(0, 8),
                })
                void TimeBlockBridge.syncLiveActivityTokens().catch(() => {})
                return
              }
              logDiagnostic('la', 'publish-ok', { id: reg.activityId.slice(0, 8) })
              // Mark only on success — a failed publish retries on the next
              // repush tick rather than silently skipping the whole run.
              laPublishedGroup.current = groupJson
              if (laDirtyJson.current === groupJson) {
                setLaDirty(false)
              }
            })
            .catch((e) => {
              warn('laPublish')(e)
              logDiagnostic('la', 'publish-fail', {
                id: reg.activityId.slice(0, 8),
                err: String(e),
              })
              // A lost publish (suspended mid-flight, server hiccup) leaves
              // the run's seam pushes unarmed — retry shortly while the app
              // is alive instead of waiting for a foreground or an edit.
              if (!publishRetryTimer.current) {
                publishRetryTimer.current = setTimeout(() => {
                  publishRetryTimer.current = null
                  if (laDirty.current) setLaRetryTick((t) => t + 1)
                }, 10_000)
              }
            })
        } else if (
          !laPushRegistration.current &&
          groupJson !== laPublishedGroup.current
        ) {
          logDiagnostic('la', 'publish-deferred', {
            reason: 'no-registration',
            groupId: executing.id,
            upcomingAlarmCount: upcomingAlarms.length,
            executionStateReady,
          })
        }
      } else {
        // ActivityKit activities persist across app launches, but these refs
        // do not. Reconcile native state after synced execution state loads
        // so an orphaned Live Activity cannot outlive its explicitly started
        // run or re-register itself for background pushes.
        retireIfIdle()
      }

      // Repush just past the next block boundary so the signature check
      // swaps the Live Activity onto the next block while the app is open.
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
  }, [groups, executingGroupId, executionRunId, signedIn, accountDeleting, executionStateReady, executionLiveActivityEnabled, upcomingAlarms, laRetryTick, endLiveActivityForRun])

  return { endLiveActivityForRun }
}
