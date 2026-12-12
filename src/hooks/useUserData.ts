import { useCallback, useEffect, useRef, useState } from 'react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { getFirebaseAuth, isFirebaseConfigured } from '../lib/firebase'
import { linkFirebaseFromGoogleSession } from '../lib/google'
import {
  migrateLegacyPlanArchive,
  savePlanArchive,
  saveUserState,
  subscribePlanArchive,
  subscribeUserState,
  type ExecutionOwner,
} from '../lib/userDataSync'
import {
  loadLegacyPushedEvents,
  loadLegacyPushSnapshots,
  normalizePushSnapshots,
  normalizePushedEvents,
  prunePushedEvents,
  clearGroupDayPushSnapshots,
  clearGroupDayCalendarPushSnapshot,
  upsertPushSnapshot,
  type PushSnapshot,
  type PushedEvent,
} from '../lib/pushedEvents'
import {
  defaultPlan,
  defaultBlockLibrary,
  migratePlan,
  normalizeBlockLibrary,
  type BlockLibrary,
  type Plan,
} from '../lib/tasks'
import {
  planArchiveShrinks,
  defaultPlanArchive,
  normalizePlanArchive,
  type PlanArchive,
  type PlanArchiveChangeOptions,
  type PlanArchiveUpdate,
} from '../lib/planArchive'
import {
  normalizeSavedCalendarUsers,
  type SavedCalendarUser,
} from '../lib/savedCalendarUsers'
import {
  defaultUserSettings,
  normalizeUserSettings,
  type UserSettings,
} from '../lib/userSettings'
import {
  emptyUsage,
  incrementUsage,
  normalizeBilling,
  normalizeUsage,
  type BillingEntitlement,
  type UsageMeter,
} from '../lib/billing'
import {
  bindCustomSoundStore,
  normalizeCustomSounds,
  setAlarmSoundOrder,
  setCustomSoundRegistry,
  type CustomSoundMap,
} from '../lib/customSounds'
import { changelogFingerprint } from '../lib/changelog'

/** Wait for a pause in edits before pushing — most edits arrive in bursts. */
const PUSH_DEBOUNCE_MS = 2_000

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error'

type UseUserDataOptions = {
  signedIn: boolean
  plan: Plan
  onRemotePlan: (plan: Plan) => void
}

/**
 * Owns everything that syncs across devices — the plan (via the caller's
 * `onRemotePlan`), block library, archived plans, saved calendar users,
 * and the target-calendar
 * choice — backed by Firestore under `users/{uid}`. A real-time listener
 * applies remote edits instantly; local edits are debounced and written
 * back with last-write-wins on `updatedAt`.
 *
 * Archived plans sync from a separate Firestore fragment document and load
 * on demand (see `ensurePlanArchiveLoaded`).
 *
 * Requires Firebase Auth (see `signInToFirebase` in lib/google.ts), which
 * runs after the Google OAuth exchange using the returned ID token.
 */
export function useUserData({ signedIn, plan, onRemotePlan }: UseUserDataOptions) {
  const [blockLibrary, setBlockLibrary] = useState<BlockLibrary>(() =>
    defaultBlockLibrary(),
  )
  const [planArchive, setPlanArchive] = useState<PlanArchive>(() =>
    defaultPlanArchive(),
  )
  const [planArchiveLoading, setPlanArchiveLoading] = useState(false)
  const [planArchiveSyncEnabled, setPlanArchiveSyncEnabled] = useState(false)
  const [targetCalendarId, setTargetCalendarIdState] = useState('')
  const [pushedEvents, setPushedEvents] = useState<PushedEvent[]>([])
  const [pushSnapshots, setPushSnapshots] = useState<PushSnapshot[]>([])
  const [executingGroupId, setExecutingGroupIdState] = useState<string | null>(
    null,
  )
  const [executionOwner, setExecutionOwnerState] = useState<ExecutionOwner | null>(
    null,
  )
  const [savedCalendarUsers, setSavedCalendarUsers] = useState<
    SavedCalendarUser[]
  >([])
  const [settings, setSettings] = useState<UserSettings>(() =>
    defaultUserSettings(),
  )
  const [usage, setUsage] = useState<UsageMeter>(() => emptyUsage(new Date()))
  const [billing, setBilling] = useState<BillingEntitlement>({})
  const [customSounds, setCustomSoundsState] = useState<CustomSoundMap>({})
  const [changelogSeen, setChangelogSeenState] = useState('')
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<SyncStatus>('idle')
  const [syncError, setSyncError] = useState<string | null>(null)
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => {
    if (!isFirebaseConfigured()) return null
    return getFirebaseAuth().currentUser
  })
  const [firebaseLinkFailed, setFirebaseLinkFailed] = useState(false)

  const skipNextPushRef = useRef(false)
  const pushPendingRef = useRef(false)
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSyncedAtRef = useRef<string | null>(null)
  const seededRef = useRef(false)

  const planArchiveLoadedRef = useRef(false)
  const planArchiveUnsubRef = useRef<(() => void) | null>(null)
  const planArchiveLoadPromiseRef = useRef<Promise<void> | null>(null)
  const skipNextArchivePushRef = useRef(false)
  const archivePushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const archiveWriteChainRef = useRef<Promise<void>>(Promise.resolve())
  const archiveDestructiveWriteRef = useRef<PlanArchive | null>(null)
  const lastArchiveSyncedAtRef = useRef<string | null>(null)
  const legacyPlanArchiveRef = useRef<unknown>(null)
  const archiveMigrateStartedRef = useRef(false)
  const archiveMigratePromiseRef = useRef<Promise<void> | null>(null)

  const stateRef = useRef({
    plan,
    blockLibrary,
    planArchive,
    targetCalendarId,
    pushedEvents,
    pushSnapshots,
    executingGroupId,
    executionOwner,
    savedCalendarUsers,
    settings,
    usage,
    billing,
    customSounds,
    changelogSeen,
  })
  stateRef.current = {
    plan,
    blockLibrary,
    planArchive,
    targetCalendarId,
    pushedEvents,
    pushSnapshots,
    executingGroupId,
    executionOwner,
    savedCalendarUsers,
    settings,
    usage,
    billing,
    customSounds,
    changelogSeen,
  }

  const onRemotePlanRef = useRef(onRemotePlan)
  onRemotePlanRef.current = onRemotePlan

  useEffect(() => {
    if (!signedIn || !isFirebaseConfigured()) {
      setFirebaseUser(null)
      setFirebaseLinkFailed(false)
      return
    }
    const auth = getFirebaseAuth()
    if (auth.currentUser) {
      setFirebaseUser(auth.currentUser)
      setFirebaseLinkFailed(false)
    }
    return onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user)
      if (user) setFirebaseLinkFailed(false)
    })
  }, [signedIn])

  useEffect(() => {
    if (!signedIn || !isFirebaseConfigured() || firebaseUser || firebaseLinkFailed) {
      return
    }

    let cancelled = false
    void (async () => {
      try {
        const linked = await linkFirebaseFromGoogleSession()
        if (cancelled || linked || getFirebaseAuth().currentUser) return
        setSyncError(
          'Could not link Google sign-in to sync. Try Recover session below.',
        )
        setFirebaseLinkFailed(true)
        setLoading(false)
      } catch (err) {
        if (cancelled) return
        setSyncError(
          err instanceof Error
            ? err.message
            : 'Could not link Google sign-in to sync',
        )
        setFirebaseLinkFailed(true)
        setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [signedIn, firebaseUser, firebaseLinkFailed])

  const applyRemoteArchive = useCallback(
    (remote: { updatedAt: string; planArchive: PlanArchive }) => {
      const isNewer =
        !lastArchiveSyncedAtRef.current ||
        new Date(remote.updatedAt) > new Date(lastArchiveSyncedAtRef.current)
      if (!isNewer) return
      // No shrink guard here: a shrunk remote is always an explicit delete
      // on another device, because only allowDestructive writes can reduce
      // plan/folder counts (pushArchiveNow rejects implicit reductions).
      // Dropping it stranded remote deletes — and our next non-destructive
      // push then re-uploaded the removed plan, resurrecting it.
      skipNextArchivePushRef.current = true
      const normalized = normalizePlanArchive(remote.planArchive)
      stateRef.current.planArchive = normalized
      setPlanArchive(normalized)
      lastArchiveSyncedAtRef.current = remote.updatedAt
    },
    [],
  )

  const applyRemote = useCallback(
    (remote: {
      updatedAt: string
      plan: unknown
      blockLibrary: unknown
      legacyPlanArchive?: unknown
      targetCalendarId: unknown
      pushedEvents: unknown
      pushSnapshots: unknown
      executingGroupId?: unknown
      executionOwner?: unknown
      savedCalendarUsers?: unknown
      settings?: unknown
      usage?: unknown
      billing?: unknown
      customSounds?: unknown
      changelogSeen?: unknown
    }) => {
      skipNextPushRef.current = true
      const migrated = migratePlan(remote.plan)
      onRemotePlanRef.current(migrated ?? defaultPlan())
      setBlockLibrary(
        remote.blockLibrary != null
          ? normalizeBlockLibrary(remote.blockLibrary)
          : defaultBlockLibrary(),
      )
      if (remote.legacyPlanArchive != null) {
        legacyPlanArchiveRef.current = remote.legacyPlanArchive
      }
      setTargetCalendarIdState(
        typeof remote.targetCalendarId === 'string' ? remote.targetCalendarId : '',
      )
      const remoteEvents = normalizePushedEvents(remote.pushedEvents)
      const legacyEvents =
        remoteEvents.length === 0 ? loadLegacyPushedEvents() : []
      const remoteSnapshots = normalizePushSnapshots(remote.pushSnapshots)
      const legacySnapshots =
        remoteSnapshots.length === 0 ? loadLegacyPushSnapshots() : []
      setPushedEvents(remoteEvents.length > 0 ? remoteEvents : legacyEvents)
      setPushSnapshots(
        remoteSnapshots.length > 0 ? remoteSnapshots : legacySnapshots,
      )
      const remoteExecuting =
        typeof remote.executingGroupId === 'string' && remote.executingGroupId
          ? remote.executingGroupId
          : null
      const planGroupIds = new Set(
        (migrated?.groups ?? []).map((group) => group.id),
      )
      const nextExecutingGroupId =
        remoteExecuting && planGroupIds.has(remoteExecuting)
          ? remoteExecuting
          : null
      const nextExecutionOwner =
        nextExecutingGroupId && remote.executionOwner
          ? (remote.executionOwner as ExecutionOwner)
          : null
      stateRef.current.executingGroupId = nextExecutingGroupId
      stateRef.current.executionOwner = nextExecutionOwner
      setExecutingGroupIdState(nextExecutingGroupId)
      setExecutionOwnerState(nextExecutionOwner)
      setSavedCalendarUsers(
        normalizeSavedCalendarUsers(remote.savedCalendarUsers),
      )
      setSettings(
        remote.settings != null
          ? normalizeUserSettings(remote.settings)
          : defaultUserSettings(),
      )
      setUsage(normalizeUsage(remote.usage))
      setBilling(normalizeBilling(remote.billing))
      setCustomSoundsState(normalizeCustomSounds(remote.customSounds))
      setChangelogSeenState(
        typeof remote.changelogSeen === 'string' ? remote.changelogSeen : '',
      )
      if (legacyEvents.length > 0 || legacySnapshots.length > 0) {
        skipNextPushRef.current = false
      }
      lastSyncedAtRef.current = remote.updatedAt
    },
    [],
  )

  const pushNow = useCallback(async (uid: string) => {
    if (archiveMigratePromiseRef.current) {
      await archiveMigratePromiseRef.current
    }
    const {
      plan: p,
      blockLibrary: bl,
      targetCalendarId: tc,
      pushedEvents: pe,
      pushSnapshots: ps,
      executingGroupId: eg,
      executionOwner: eo,
      savedCalendarUsers: su,
      settings: st,
      usage: us,
      billing: bi,
      customSounds: cs,
      changelogSeen: cl,
    } = stateRef.current
    const updatedAt = new Date().toISOString()
    await saveUserState(uid, {
      updatedAt,
      plan: p,
      blockLibrary: bl,
      targetCalendarId: tc,
      pushedEvents: pe,
      pushSnapshots: ps,
      executingGroupId: eg,
      ...(eg && eo ? { executionOwner: eo } : {}),
      savedCalendarUsers: su,
      settings: st,
      usage: us,
      billing: bi,
      customSounds: cs,
      changelogSeen: cl,
    })
    lastSyncedAtRef.current = updatedAt
  }, [])

  const pushArchiveNow = useCallback(
    async (uid: string, archive = stateRef.current.planArchive) => {
      const updatedAt = new Date().toISOString()
      const allowDestructive = archiveDestructiveWriteRef.current === archive
      lastArchiveSyncedAtRef.current = updatedAt
      const write = archiveWriteChainRef.current.then(() => {
        if (
          !allowDestructive &&
          planArchiveShrinks(archive, stateRef.current.planArchive)
        ) {
          return
        }
        return savePlanArchive(uid, {
          updatedAt,
          planArchive: archive,
        })
      })
      archiveWriteChainRef.current = write.catch(() => undefined)
      await write
    },
    [],
  )

  const startLegacyArchiveMigration = useCallback((uid: string, legacy: unknown) => {
    if (archiveMigrateStartedRef.current) return
    archiveMigrateStartedRef.current = true
    archiveMigratePromiseRef.current = migrateLegacyPlanArchive(
      uid,
      legacy,
      (archiveUid, payload) => pushArchiveNow(archiveUid, payload.planArchive),
    ).catch(
      (err) => {
        archiveMigrateStartedRef.current = false
        archiveMigratePromiseRef.current = null
        throw err
      },
    )
  }, [pushArchiveNow])

  const finishPlanArchiveLoad = useCallback(() => {
    planArchiveLoadedRef.current = true
    setPlanArchiveSyncEnabled(true)
    setPlanArchiveLoading(false)
    planArchiveLoadPromiseRef.current = null
  }, [])

  const ensurePlanArchiveLoaded = useCallback((): Promise<void> => {
    if (planArchiveLoadedRef.current) return Promise.resolve()
    if (planArchiveLoadPromiseRef.current) return planArchiveLoadPromiseRef.current
    if (!signedIn || !firebaseUser) return Promise.resolve()

    const uid = firebaseUser.uid
    setPlanArchiveLoading(true)

    planArchiveLoadPromiseRef.current = new Promise<void>((resolve, reject) => {
      let settled = false
      let initial = true

      const settleOk = () => {
        if (settled) return
        settled = true
        finishPlanArchiveLoad()
        resolve()
      }
      const settleErr = (err: Error) => {
        if (settled) return
        settled = true
        setPlanArchiveLoading(false)
        planArchiveLoadPromiseRef.current = null
        reject(err)
      }

      planArchiveUnsubRef.current = subscribePlanArchive(
        uid,
        (remote) => {
          if (remote) {
            applyRemoteArchive(remote)
            if (initial) {
              initial = false
              settleOk()
            }
            return
          }
          if (!initial) return
          initial = false
          if (legacyPlanArchiveRef.current != null) {
            const normalized = normalizePlanArchive(legacyPlanArchiveRef.current)
            skipNextArchivePushRef.current = true
            stateRef.current.planArchive = normalized
            setPlanArchive(normalized)
            lastArchiveSyncedAtRef.current = normalized.updatedAt
            legacyPlanArchiveRef.current = null
            void pushArchiveNow(uid, normalized).then(settleOk).catch(settleErr)
            return
          }
          // Nothing local changed — don't push an empty default archive over
          // a fragment another device may have just created.
          skipNextArchivePushRef.current = true
          settleOk()
        },
        settleErr,
      )
    })

    return planArchiveLoadPromiseRef.current
  }, [
    signedIn,
    firebaseUser,
    applyRemoteArchive,
    finishPlanArchiveLoad,
    pushArchiveNow,
  ])

  // Real-time Firestore subscription for this user.
  useEffect(() => {
    if (!signedIn || !firebaseUser) {
      seededRef.current = false
      if (!signedIn) setLoading(false)
      return
    }

    setLoading(true)
    setStatus('syncing')
    setSyncError(null)

    const uid = firebaseUser.uid
    const unsubscribe = subscribeUserState(
      uid,
      (remote) => {
        if (remote) {
          const isNewer =
            !lastSyncedAtRef.current ||
            new Date(remote.updatedAt) > new Date(lastSyncedAtRef.current)
          if (isNewer) {
            applyRemote(remote)
            if (remote.legacyPlanArchive != null) {
              startLegacyArchiveMigration(uid, remote.legacyPlanArchive)
            }
          }
          setStatus('synced')
          setLoading(false)
        } else if (!seededRef.current) {
          seededRef.current = true
          const legacyEvents = loadLegacyPushedEvents()
          const legacySnapshots = loadLegacyPushSnapshots()
          if (legacyEvents.length > 0) {
            setPushedEvents(legacyEvents)
            stateRef.current.pushedEvents = legacyEvents
          }
          if (legacySnapshots.length > 0) {
            setPushSnapshots(legacySnapshots)
            stateRef.current.pushSnapshots = legacySnapshots
          }
          // A brand-new doc starts "seen" — entries older than the account
          // aren't news and shouldn't dot the menu on first sign-in.
          setChangelogSeenState(changelogFingerprint())
          setStatus('syncing')
          setLoading(false)
        } else {
          setStatus('synced')
          setLoading(false)
        }
      },
      (err) => {
        setStatus('error')
        setSyncError(err.message)
        setLoading(false)
      },
    )

    return () => {
      unsubscribe()
      seededRef.current = false
    }
  }, [signedIn, firebaseUser, applyRemote, pushNow, startLegacyArchiveMigration])

  // Debounced push whenever synced user data changes.
  useEffect(() => {
    if (!signedIn || !firebaseUser || loading) return
    if (skipNextPushRef.current) {
      skipNextPushRef.current = false
      return
    }

    pushPendingRef.current = true
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    pushTimerRef.current = setTimeout(() => {
      pushPendingRef.current = false
      setStatus('syncing')
      setSyncError(null)
      pushNow(firebaseUser.uid)
        .then(() => setStatus('synced'))
        .catch((err) => {
          setStatus('error')
          setSyncError(
            err instanceof Error ? err.message : 'Could not save to Firestore',
          )
        })
    }, PUSH_DEBOUNCE_MS)

    return () => {
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    }
  }, [plan, blockLibrary, targetCalendarId, pushedEvents, pushSnapshots, executingGroupId, executionOwner, savedCalendarUsers, settings, usage, billing, customSounds, changelogSeen, signedIn, firebaseUser, loading, pushNow])

  // Mirror the synced registry into the module store customSounds.ts uses.
  useEffect(() => {
    setCustomSoundRegistry(customSounds)
  }, [customSounds])

  // Same for the saved alarms ordering (bundled + custom ids intermingled).
  useEffect(() => {
    setAlarmSoundOrder(settings.alarmSoundOrder)
  }, [settings])

  // Debounced push when archived plans change (after first load).
  useEffect(() => {
    if (!signedIn || !firebaseUser || !planArchiveSyncEnabled) return
    if (skipNextArchivePushRef.current) {
      skipNextArchivePushRef.current = false
      return
    }

    if (archivePushTimerRef.current) clearTimeout(archivePushTimerRef.current)
    archivePushTimerRef.current = setTimeout(() => {
      setStatus('syncing')
      setSyncError(null)
      pushArchiveNow(firebaseUser.uid)
        .then(() => setStatus('synced'))
        .catch((err) => {
          setStatus('error')
          setSyncError(
            err instanceof Error ? err.message : 'Could not save archived plans',
          )
        })
    }, PUSH_DEBOUNCE_MS)

    return () => {
      if (archivePushTimerRef.current) clearTimeout(archivePushTimerRef.current)
    }
  }, [planArchive, planArchiveSyncEnabled, signedIn, firebaseUser, pushArchiveNow])

  const replaceBlockLibrary = useCallback((next: BlockLibrary) => {
    setBlockLibrary(next)
  }, [])

  const replacePlanArchive = useCallback(
    (next: PlanArchiveUpdate, options: PlanArchiveChangeOptions = {}) => {
      const resolved =
        typeof next === 'function' ? next(stateRef.current.planArchive) : next
      if (
        !options.allowDestructive &&
        planArchiveShrinks(resolved, stateRef.current.planArchive)
      ) {
        return
      }
      archiveDestructiveWriteRef.current = options.allowDestructive
        ? resolved
        : null
      stateRef.current.planArchive = resolved
      // A local edit batched with a remote apply still needs its own push.
      skipNextArchivePushRef.current = false
      planArchiveLoadedRef.current = true
      setPlanArchiveSyncEnabled(true)
      setPlanArchive(resolved)
    },
    [],
  )

  const setTargetCalendarId = useCallback((id: string) => {
    setTargetCalendarIdState(id)
  }, [])

  /** Atomically start/replace the synced run state — the id and owner never drift apart. */
  const setExecution = useCallback((groupId: string, owner: ExecutionOwner) => {
    stateRef.current.executingGroupId = groupId
    stateRef.current.executionOwner = owner
    setExecutingGroupIdState(groupId)
    setExecutionOwnerState(owner)
  }, [])

  /** Atomically end/clear the synced run state. */
  const clearExecution = useCallback(() => {
    stateRef.current.executingGroupId = null
    stateRef.current.executionOwner = null
    setExecutingGroupIdState(null)
    setExecutionOwnerState(null)
  }, [])

  const setExecutionAlarmDelivery = useCallback(
    (
      deviceId: string,
      alarmDelivery: NonNullable<ExecutionOwner['alarmDelivery']>,
    ) => {
      const owner = stateRef.current.executionOwner
      if (
        !stateRef.current.executingGroupId ||
        !owner ||
        owner.deviceId !== deviceId ||
        owner.alarmDelivery === alarmDelivery
      ) {
        return
      }
      const next = { ...owner, alarmDelivery }
      stateRef.current.executionOwner = next
      setExecutionOwnerState(next)
    },
    [],
  )

  const replaceSavedCalendarUsers = useCallback((next: SavedCalendarUser[]) => {
    setSavedCalendarUsers(normalizeSavedCalendarUsers(next))
  }, [])

  const setCustomSounds = useCallback((next: CustomSoundMap) => {
    const normalized = normalizeCustomSounds(next)
    stateRef.current.customSounds = normalized
    setCustomSoundRegistry(normalized)
    setCustomSoundsState(normalized)
  }, [])

  const replaceSettings = useCallback((next: UserSettings) => {
    setSettings(normalizeUserSettings(next))
  }, [])

  /** Stamp the current changelog fingerprint — clears the What's-new dot on every device. */
  const markChangelogSeen = useCallback(() => {
    setChangelogSeenState(changelogFingerprint())
  }, [])

  const patchSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => normalizeUserSettings({ ...prev, ...patch }))
  }, [])

  /** Count one execution run against this month's free-tier meter. */
  const recordRun = useCallback(() => {
    setUsage((prev) => incrementUsage(prev, new Date()))
  }, [])

  const applyCalendarSync = useCallback(
    (
      events: PushedEvent[],
      snapshots: PushSnapshot[],
      removedCalendarIds: { calendarId: string; groupId: string; dayKey: string }[] = [],
    ) => {
      setPushedEvents(prunePushedEvents(events))
      setPushSnapshots((prev) => {
        let next = prev
        for (const removed of removedCalendarIds) {
          next = clearGroupDayCalendarPushSnapshot(
            next,
            removed.calendarId,
            removed.groupId,
            removed.dayKey,
          )
        }
        for (const snapshot of snapshots) {
          next = upsertPushSnapshot(
            next,
            snapshot.calendarId,
            snapshot.groupId,
            snapshot.dayKey,
            snapshot.fingerprint,
          )
        }
        return next
      })
    },
    [],
  )

  const applyCalendarDelete = useCallback(
    (events: PushedEvent[], groupId: string, dayKey: string) => {
      setPushedEvents(prunePushedEvents(events))
      setPushSnapshots((prev) =>
        events.some((e) => e.groupId === groupId && e.dayKey === dayKey)
          ? prev
          : clearGroupDayPushSnapshots(prev, groupId, dayKey),
      )
    },
    [],
  )

  // Bind the registry writer so uploadCustomSound/deleteCustomSound in
  // customSounds.ts persist through the normal debounced sync path.
  useEffect(() => {
    bindCustomSoundStore(firebaseUser?.uid ?? null, setCustomSounds)
  }, [firebaseUser?.uid, setCustomSounds])

  /** Reset to blank, in-memory only — call on sign-out. */
  const reset = useCallback(() => {
    skipNextPushRef.current = false
    skipNextArchivePushRef.current = false
    pushPendingRef.current = false
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    if (archivePushTimerRef.current) clearTimeout(archivePushTimerRef.current)
    planArchiveUnsubRef.current?.()
    planArchiveUnsubRef.current = null
    planArchiveLoadPromiseRef.current = null
    planArchiveLoadedRef.current = false
    lastSyncedAtRef.current = null
    lastArchiveSyncedAtRef.current = null
    legacyPlanArchiveRef.current = null
    archiveMigrateStartedRef.current = false
    archiveMigratePromiseRef.current = null
    seededRef.current = false
    setBlockLibrary(defaultBlockLibrary())
    setPlanArchive(defaultPlanArchive())
    setPlanArchiveLoading(false)
    setPlanArchiveSyncEnabled(false)
    setTargetCalendarIdState('')
    setPushedEvents([])
    setPushSnapshots([])
    stateRef.current.executingGroupId = null
    stateRef.current.executionOwner = null
    setExecutingGroupIdState(null)
    setExecutionOwnerState(null)
    setSavedCalendarUsers([])
    setSettings(defaultUserSettings())
    setUsage(emptyUsage(new Date()))
    setBilling({})
    stateRef.current.customSounds = {}
    setCustomSoundsState({})
    setChangelogSeenState('')
    setStatus('idle')
    setSyncError(null)
    setFirebaseLinkFailed(false)
    setLoading(false)
    setFirebaseUser(null)
  }, [])

  return {
    blockLibrary,
    planArchive,
    planArchiveLoading,
    ensurePlanArchiveLoaded,
    targetCalendarId,
    pushedEvents,
    pushSnapshots,
    executingGroupId,
    executionOwner,
    savedCalendarUsers,
    settings,
    usage,
    billing,
    customSounds,
    setCustomSounds,
    changelogSeen,
    markChangelogSeen,
    recordRun,
    firebaseUser,
    loading:
      loading ||
      (signedIn &&
        !firebaseUser &&
        isFirebaseConfigured() &&
        !firebaseLinkFailed),
    status,
    syncError,
    replaceBlockLibrary,
    replacePlanArchive,
    setTargetCalendarId,
    setExecution,
    clearExecution,
    setExecutionAlarmDelivery,
    replaceSavedCalendarUsers,
    replaceSettings,
    patchSettings,
    applyCalendarSync,
    applyCalendarDelete,
    reset,
  }
}
