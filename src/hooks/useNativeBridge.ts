import { useEffect, useRef, useState } from 'react'
import { App } from '@capacitor/app'
import { isIOS } from '../lib/platform'
import {
  TimeBlockBridge,
  serializeActivity,
  serializeSnapshot,
  type PendingAction,
} from '../lib/nativeBridge'
import {
  cancelAllBlockNotifications,
  listenBlockActions,
  registerBlockActionType,
  requestBlockNotificationPermission,
  syncBlockNotifications,
} from '../lib/iosNotifications'
import { buildWidgetSnapshot } from '../lib/widgetSnapshot'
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
  signedIn,
  onAction,
}: {
  groups: BlockGroup[]
  executingGroupId: string | null
  signedIn: boolean
  onAction: (action: PendingAction) => void
}): void {
  const onActionRef = useRef(onAction)
  onActionRef.current = onAction
  const executingRef = useRef(executingGroupId)
  executingRef.current = executingGroupId
  const liveActivityGroupId = useRef<string | null>(null)
  const laRetries = useRef(0)
  const boundaryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [laRetryTick, setLaRetryTick] = useState(0)

  useEffect(() => {
    if (!isIOS()) return
    let cancelled = false
    const cleanups: (() => void)[] = []

    const drainPendingActions = async () => {
      try {
        const { actions } = await TimeBlockBridge.consumePendingActions()
        if (!cancelled && actions.length > 0) {
          console.log(`[TimeBlock] drained ${actions.length} pending action(s)`, actions)
          actions.forEach((a) => onActionRef.current(a))
        }
      } catch {
        // bridge absent (web dev) — nothing to drain
      }
      try {
        const { lines } = await TimeBlockBridge.drainDiag()
        if (!cancelled) {
          lines.forEach((line) => console.log(`[TimeBlock:ext] ${line}`))
        }
      } catch {
        // older native builds lack drainDiag — skip silently
      }
    }

    void registerBlockActionType().catch(() => {})
    void listenBlockActions((a) => onActionRef.current(a)).then((h) => {
      cleanups.push(() => void h.remove())
    })
    void App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        void drainPendingActions()
        // Re-run the push effect on every activate: an LA start deferred
        // natively may have been lost with a suspended process, and this
        // re-issues it when the app comes forward again.
        laRetries.current = 0
        setLaRetryTick((t) => t + 1)
      }
    }).then((h) => cleanups.push(() => void h.remove()))
    void drainPendingActions()
    // Widget/Live-Activity buttons can enqueue while the app is already
    // foreground — no appStateChange fires in that case, so poll too.
    const drainPoll = setInterval(drainPendingActions, 4_000)
    cleanups.push(() => clearInterval(drainPoll))
    // Heartbeat repush while a run is live: the Live Activity only
    // re-renders on real updates (boundary timers can starve to a busy
    // push stream, and LA TimelineView ticks proved unreliable), so every
    // 15s forces a fresh snapshot → update → seam rollover within ≤15s.
    const repushPoll = setInterval(() => {
      if (executingRef.current) setLaRetryTick((t) => t + 1)
    }, 15_000)
    cleanups.push(() => clearInterval(repushPoll))

    return () => {
      cancelled = true
      cleanups.forEach((fn) => fn())
    }
  }, [])

  // Notification permission on first execution start — not cold launch.
  useEffect(() => {
    if (isIOS() && signedIn && executingGroupId) {
      void requestBlockNotificationPermission()
    }
  }, [signedIn, executingGroupId])

  useEffect(() => {
    if (!isIOS()) return
    const timer = setTimeout(() => {
      const now = new Date()
      if (!signedIn) {
        void TimeBlockBridge.pushSnapshot({ snapshot: '' }).catch(warn('pushSnapshot'))
        void cancelAllBlockNotifications().catch(warn('cancelAllBlockNotifications'))
        if (liveActivityGroupId.current) {
          liveActivityGroupId.current = null
          void TimeBlockBridge.endLiveActivity().catch(warn('endLiveActivity'))
        }
        return
      }
      const snapshot = buildWidgetSnapshot(groups, executingGroupId, now)
      void TimeBlockBridge.pushSnapshot({
        snapshot: serializeSnapshot(snapshot),
      }).catch(warn('pushSnapshot'))
      void syncBlockNotifications(snapshot, now.getTime()).catch(warn('syncBlockNotifications'))

      const executing = snapshot.groups.find((g) => g.executing)
      console.log(
        `[TimeBlock] push: groups=${snapshot.groups.length} executing=${executing?.id ?? '-'} la=${liveActivityGroupId.current ?? '-'}`,
      )
      // The ref is set only after start resolves — a failed start retries on
      // the next push (and via a short retry loop), otherwise the activity
      // would be silently skipped for the whole session.
      const startLiveActivity = (activity: string, groupId: string) => {
        void TimeBlockBridge.startLiveActivity({ activity })
          .then(() => {
            console.log(`[TimeBlock] live activity started for ${groupId}`)
            liveActivityGroupId.current = groupId
            laRetries.current = 0
          })
          .catch((e) => {
            warn('startLiveActivity')(e)
            if (laRetries.current++ < 4) {
              setTimeout(() => setLaRetryTick((t) => t + 1), 4_000)
            }
          })
      }
      if (executing) {
        const activity = serializeActivity(executing, now)
        if (liveActivityGroupId.current === executing.id) {
          void TimeBlockBridge.updateLiveActivity({ activity })
            .then(({ count }) => {
              console.log(`[TimeBlock] updateLiveActivity count=${count}`)
              // 0 = the activity is gone (dismissed/expired) — restart it.
              if (count === 0) {
                liveActivityGroupId.current = null
                startLiveActivity(activity, executing.id)
              }
            })
            .catch(warn('updateLiveActivity'))
        } else {
          startLiveActivity(activity, executing.id)
        }
      } else if (liveActivityGroupId.current) {
        liveActivityGroupId.current = null
        void TimeBlockBridge.endLiveActivity().catch(warn('endLiveActivity'))
      }

      // Repush just past the next block boundary so the Live Activity
      // re-renders onto the next block while the app is open — the view's
      // Date()-based current/next logic is otherwise frozen between updates.
      // (While the app is dead the widget extension's boundary wakes do this,
      // but those only fire when a TimeBlock widget is installed.)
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
    }, PUSH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      if (boundaryTimer.current) clearTimeout(boundaryTimer.current)
    }
  }, [groups, executingGroupId, signedIn, laRetryTick])
}
