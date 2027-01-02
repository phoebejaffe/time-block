import { useCallback, useEffect, useRef, useState } from 'react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { deleteField } from 'firebase/firestore'
import { getFirebaseAuth, isFirebaseConfigured } from '../lib/firebase'
import { linkFirebaseFromGoogleSession } from '../lib/google'
import {
  InvalidSyncedDataError,
  canonicalSerialize,
  migrateLegacyPlanArchive,
  savePlanArchive,
  saveUserState,
  SYNC_DOC_KEYS,
  subscribePlanArchive,
  subscribeUserState,
  executionOwnerGeneration,
  type ExecutionOwner,
} from '../lib/userDataSync'
import {
  loadLegacyPushedEvents,
  loadLegacyPushSnapshots,
  mergePushedEvents,
  normalizePushSnapshots,
  normalizePushedEvents,
  clearGroupDayPushSnapshots,
  clearGroupDayCalendarPushSnapshot,
  upsertPushSnapshot,
  type PushSnapshot,
  type PushedEvent,
} from '../lib/pushedEvents'
import {
  normalizeCalendarAutoSyncs,
  removeCalendarAutoSync,
  upsertCalendarAutoSync,
  type CalendarAutoSync,
} from '../lib/calendarAutoSync'
import {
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
import { logDiagnostic } from '../lib/appDiagnostics'
import {
  commitExecutionTransition,
  executionOwnerMirrorPatch,
  executionRefForRun,
  executionRunSortKey,
  legacyExecutionFromUserDoc,
  newExecutionRunId,
  patchExecutionOwner,
  sameExecutionRun,
  sameLegacyExecutionRunIdentity,
  subscribeExecutionState,
  trustedLegacyImportedRun,
  type ExecutionActiveRun,
  type ExecutionOwnerPatch,
  type ExecutionRunRef,
  type ExecutionStateSnapshot,
  type ExecutionTransferOwner,
} from '../lib/executionSync'
import {
  addExecutionOutboxEntry,
  executionOutboxForUid,
  rebaseExecutionOutboxStartsAfter,
  removeExecutionOutboxEntry,
  type ExecutionOutboxEntry,
} from '../lib/executionOutbox'

/** Wait for a pause in edits before pushing — most edits arrive in bursts. */
const PUSH_DEBOUNCE_MS = 2_000
const PUSH_RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000, 300_000]

/** The field set a push writes — same shape as the old whole-doc payload. */
function syncFieldMap(s: {
  plan: Plan
  blockLibrary: BlockLibrary
  targetCalendarId: string
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  calendarAutoSyncs: CalendarAutoSync[]
  savedCalendarUsers: SavedCalendarUser[]
  settings: UserSettings
  usage: UsageMeter
  billing: BillingEntitlement
  customSounds: CustomSoundMap
  changelogSeen: string
}): Record<string, unknown> {
  return {
    plan: s.plan,
    blockLibrary: s.blockLibrary,
    targetCalendarId: s.targetCalendarId,
    pushedEvents: s.pushedEvents,
    pushSnapshots: s.pushSnapshots,
    calendarAutoSyncs: s.calendarAutoSyncs,
    savedCalendarUsers: s.savedCalendarUsers,
    settings: s.settings,
    usage: s.usage,
    billing: s.billing,
    customSounds: s.customSounds,
    changelogSeen: s.changelogSeen,
  }
}

function shortLogId(value: string | null | undefined): string | null {
  return value ? value.slice(0, 8) : null
}

function ownerLogDetails(owner: ExecutionOwner | null) {
  if (!owner) return null
  return {
    deviceId: shortLogId(owner.deviceId),
    platform: owner.platform,
    label: owner.label,
    startedAt: owner.startedAt,
  }
}

function executionLogDetails(
  groupId: string | null,
  owner: ExecutionOwner | null,
) {
  return {
    groupId,
    owner: ownerLogDetails(owner),
  }
}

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
export type ExecutionTransferOutcome =
  | 'queued'
  | 'already-owner'
  | 'no-run'
  | 'invalid-owner'

/**
 * An ownership transfer this device has enqueued but not yet seen commit.
 * Pending state is display-only: it must never authorize scheduler adoption,
 * alarm scheduling, owner-delivery publication, or any other
 * ownership-gated side effect — those follow the committed synced owner.
 */
export type ExecutionTransferPending = {
  runId: string
  owner: ExecutionTransferOwner
}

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
  const [calendarAutoSyncs, setCalendarAutoSyncs] = useState<CalendarAutoSync[]>([])
  const [executionRuns, setExecutionRunsState] = useState<ExecutionActiveRun[]>([])
  const [executionTransfersPending, setExecutionTransfersPendingState] = useState<
    ExecutionTransferPending[]
  >([])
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
  const [executionLoading, setExecutionLoading] = useState(false)
  const [status, setStatus] = useState<SyncStatus>('idle')
  const [syncError, setSyncError] = useState<string | null>(null)
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => {
    if (!isFirebaseConfigured()) return null
    return getFirebaseAuth().currentUser
  })
  const [firebaseLinkFailed, setFirebaseLinkFailed] = useState(false)

  const skipNextPushRef = useRef(false)
  const syncSuspendedRef = useRef(false)
  const pushPendingRef = useRef(false)
  /**
   * Calendar push/delete tracking skips the sync debounce: Google-side
   * writes have already landed by the time applyCalendarSync runs, so the
   * bookkeeping must reach Firestore as fast as possible — a close or
   * failure inside the debounce window would duplicate or resurrect events
   * on the next sync.
   */
  const pushImmediateRef = useRef(false)
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const userWriteChainRef = useRef<Promise<void>>(Promise.resolve())
  const pushRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pushRetryResolveRef = useRef<(() => void) | null>(null)
  const executionRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drainExecutionOutboxRef = useRef<((reason: string) => void) | null>(null)
  const executionRetryAttemptsRef = useRef(0)
  const executionDrainPromiseRef = useRef<Promise<void> | null>(null)
  const executionSnapshotRef = useRef<ExecutionStateSnapshot | null>(null)
  const executionSnapshotResolvedRef = useRef(false)
  const mainExecutionRef = useRef<ExecutionActiveRun | null>(null)
  const mainExecutionMirrorRevisionRef = useRef<number | null>(null)
  const mainExecutionMirrorWriteIdRef = useRef<string | null>(null)
  const mainUserDocResolvedRef = useRef(false)
  const executionRevisionRef = useRef(0)
  const executionTransfersPendingRef = useRef<ExecutionTransferPending[]>([])
  const executionRepairLogKeysRef = useRef(new Set<string>())
  const legacyMirrorRepairKeysRef = useRef(new Set<string>())
  const userUnsubRef = useRef<(() => void) | null>(null)
  const executionUnsubRef = useRef<(() => void) | null>(null)
  /**
   * Canonical hashes of the user doc's raw content fields as last seen
   * (seeded from every listener snapshot and updated optimistically by our
   * own writes). The apply gate compares incoming hashes against this map:
   * execution-mirror transactions bump the doc's updatedAt without touching
   * content, and treating those echoes as fresh whole-doc updates would
   * reimpose the last synced plan/settings over unsaved local edits.
   */
  const lastRemoteContentRef = useRef(new Map<string, string>())
  /**
   * Serialized snapshot of what the user doc holds per top-level field —
   * seeded from remote applies and our own successful writes. The push diffs
   * against it to write only changed fields; unknown remote fields never
   * enter the map so they're never touched.
   */
  const lastDocFieldsRef = useRef(new Map<string, string>())
  const seededRef = useRef(false)

  const planArchiveLoadedRef = useRef(false)
  const planArchiveUnsubRef = useRef<(() => void) | null>(null)
  const planArchiveLoadPromiseRef = useRef<Promise<void> | null>(null)
  const skipNextArchivePushRef = useRef(false)
  const archivePushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const archiveWriteChainRef = useRef<Promise<void>>(Promise.resolve())
  const archiveDestructiveWriteRef = useRef<PlanArchive | null>(null)
  /**
   * Canonical serialization of the archive fragment as last applied or
   * written. Like the user doc, archive freshness is decided by content
   * rather than the writing device's `updatedAt` clock.
   */
  const lastArchiveContentRef = useRef<string | null>(null)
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
    calendarAutoSyncs,
    executionRuns,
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
    calendarAutoSyncs,
    executionRuns,
    savedCalendarUsers,
    settings,
    usage,
    billing,
    customSounds,
    changelogSeen,
  }

  const onRemotePlanRef = useRef(onRemotePlan)
  onRemotePlanRef.current = onRemotePlan

  const persistExecutionOutboxEntry = useCallback((entry: ExecutionOutboxEntry) => {
    addExecutionOutboxEntry(entry)
  }, [])

  const executionEntryId = useCallback(
    () =>
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `execution-${Date.now().toString(36)}-${Math.random()
            .toString(36)
            .slice(2, 12)}`,
    [],
  )

  const visibleExecutionRun = useCallback(
    (target?: ExecutionRunRef): ExecutionActiveRun | null => {
      const runs = stateRef.current.executionRuns
      if (target) {
        return runs.find((run) => sameExecutionRun(run, target)) ?? null
      }
      // Optional-target compatibility is only unambiguous for the legacy
      // single-run case. Multi-run callers pass the run they mean.
      return runs.length === 1 ? runs[0]! : null
    },
    [],
  )

  const currentExecutionRunRef = useCallback(
    (target?: ExecutionRunRef): ExecutionRunRef | null => {
      const run = visibleExecutionRun(target)
      return run ? executionRefForRun(run) : null
    },
    [visibleExecutionRun],
  )

  // A divergent mirror is by definition a legacy-client write. Preserve a
  // valid legacy-generated run id, but replace one proven stale by the
  // immutable group/start mismatch with the deterministic legacy triple id.
  const legacyImportedMirrorRun = useCallback(
    (run: ExecutionActiveRun): ExecutionActiveRun => {
      const snapshot = executionSnapshotRef.current
      return trustedLegacyImportedRun(
        run,
        snapshot?.activeRuns ?? (snapshot?.active ? [snapshot.active] : []),
        snapshot?.endFacts ?? [],
      )
    },
    [],
  )

  const sameMirrorRun = (
    a: ExecutionActiveRun | null,
    b: ExecutionActiveRun | null,
  ): boolean => {
    if (!a || !b) return a == null && b == null
    return sameLegacyExecutionRunIdentity(a, b)
  }

  const reconcileExecutionState = useCallback(
    (reason: string, planOverride?: Plan) => {
      if (syncSuspendedRef.current) return
      const uid = firebaseUser?.uid
      const snapshot = executionSnapshotRef.current
      const authoritativeRuns = snapshot?.exists
        ? // Test doubles and pre-migration snapshots may carry only the
          // legacy mirror slot; production normalization always supplies
          // activeRuns, but reconcile should degrade rather than crash.
          (snapshot.activeRuns ?? (snapshot.active ? [snapshot.active] : []))
        : mainExecutionRef.current
          ? [mainExecutionRef.current]
          : []
      const effective = new Map<string, ExecutionActiveRun>()
      for (const run of authoritativeRuns) effective.set(run.runId, run)
      const outbox = uid ? executionOutboxForUid(uid) : []

      // Mixed-version reconciliation: new clients keep the fragment mirror
      // (the earliest-started active run) and the compatibility mirror
      // atomically identical, so a divergence means an old client wrote the
      // mirror directly. Legacy clients only know that one run; importing
      // their write therefore starts/ends/replaces the mirror run without
      // disturbing additional concurrent runs they could not see.
      if (uid && snapshot?.exists && mainUserDocResolvedRef.current) {
        const fragmentRun = snapshot.active
        const mirrorRun = mainExecutionRef.current
        const sameRun = sameMirrorRun(fragmentRun, mirrorRun)
        const ownerPatch =
          sameRun && fragmentRun && mirrorRun
            ? executionOwnerMirrorPatch(fragmentRun.owner, mirrorRun.owner)
            : null
        const ownershipTransfer =
          sameRun &&
          fragmentRun &&
          mirrorRun &&
          (fragmentRun.owner.deviceId !== mirrorRun.owner.deviceId ||
            fragmentRun.owner.platform !== mirrorRun.owner.platform ||
            fragmentRun.owner.label !== mirrorRun.owner.label ||
            executionOwnerGeneration(fragmentRun.owner) !==
              executionOwnerGeneration(mirrorRun.owner))
            ? {
                deviceId: mirrorRun.owner.deviceId,
                platform: mirrorRun.owner.platform,
                label: mirrorRun.owner.label,
              }
            : null
        const mirrorRevision = mainExecutionMirrorRevisionRef.current
        const mirrorWriteId = mainExecutionMirrorWriteIdRef.current
        const fragmentWriteId = snapshot.mirrorWriteId
        // New execution transactions stamp the same random write id into the
        // authoritative fragment and compatibility mirror. Legacy clients
        // merge-write the mirror without touching that id, so matching ids
        // mean a content divergence is a real legacy write rather than
        // listener tearing; mismatched ids mean one listener is merely
        // behind. Pre-write-id deployments fall back to the older revision
        // gate.
        const usesWriteIds = fragmentWriteId != null || mirrorWriteId != null
        const mirrorIsSynchronized =
          (sameRun && !ownerPatch && !ownershipTransfer) ||
          (usesWriteIds
            ? mirrorWriteId !== fragmentWriteId
            : mirrorRevision != null && mirrorRevision !== snapshot.revision)
        if (!mirrorIsSynchronized) {
          const repairKey = [
            snapshot.revision,
            fragmentRun?.runId ?? 'none',
            mirrorRun?.runId ?? 'none',
            JSON.stringify(ownerPatch ?? null),
            JSON.stringify(ownershipTransfer ?? null),
          ].join(':')
          if (!legacyMirrorRepairKeysRef.current.has(repairKey)) {
            legacyMirrorRepairKeysRef.current.add(repairKey)
            if (ownershipTransfer && fragmentRun && mirrorRun) {
              const target = executionRefForRun(fragmentRun)
              const baseGeneration = executionOwnerGeneration(fragmentRun.owner)
              const alreadyQueued = outbox.some(
                (entry) =>
                  entry.type === 'transfer-owner' &&
                  sameExecutionRun(entry.target, target) &&
                  entry.owner.deviceId === ownershipTransfer.deviceId,
              )
              if (!alreadyQueued) {
                persistExecutionOutboxEntry({
                  id: `legacy-import-transfer-${target.runId}-${baseGeneration}-${executionOwnerGeneration(mirrorRun.owner)}`,
                  uid,
                  createdAt: new Date().toISOString(),
                  type: 'transfer-owner',
                  target,
                  owner: ownershipTransfer,
                  baseGeneration,
                  disabledAlarmKeys: [
                    ...(mirrorRun.owner.disabledAlarmKeys ?? []),
                  ],
                  muteAllForRun: mirrorRun.owner.muteAllForRun === true,
                })
                logDiagnostic('sync', 'execution-legacy-mirror-import', {
                  direction: 'transfer-owner',
                  runId: target.runId,
                  groupId: target.groupId,
                  ownerDeviceId: ownershipTransfer.deviceId,
                })
                drainExecutionOutboxRef.current?.('execution-legacy-mirror')
              }
            } else if (ownerPatch && fragmentRun && mirrorRun) {
              const target = executionRefForRun(fragmentRun)
              const generation = executionOwnerGeneration(fragmentRun.owner)
              const alreadyQueued = outbox.some(
                (entry) =>
                  entry.type === 'owner-patch' &&
                  sameExecutionRun(entry.target, target) &&
                  (entry.generation ?? 0) === generation,
              )
              if (!alreadyQueued) {
                persistExecutionOutboxEntry({
                  id: `legacy-import-owner-${target.runId}-${generation}`,
                  uid,
                  createdAt: new Date().toISOString(),
                  type: 'owner-patch',
                  target,
                  generation,
                  patch: ownerPatch,
                })
                logDiagnostic('sync', 'execution-legacy-mirror-import', {
                  direction: 'owner-patch',
                  runId: target.runId,
                  groupId: target.groupId,
                })
                drainExecutionOutboxRef.current?.('execution-legacy-mirror')
              }
            } else if (!fragmentRun && mirrorRun) {
              const importedRun = legacyImportedMirrorRun(mirrorRun)
              const alreadyQueued = outbox.some(
                (entry) =>
                  entry.type === 'start' && sameExecutionRun(entry.run, importedRun),
              )
              if (!alreadyQueued) {
                persistExecutionOutboxEntry({
                  id: `legacy-import-start-${importedRun.runId}`,
                  uid,
                  createdAt: new Date().toISOString(),
                  type: 'start',
                  run: importedRun,
                  baseRevision: snapshot.revision,
                })
                logDiagnostic('sync', 'execution-legacy-mirror-import', {
                  direction: 'start',
                  runId: importedRun.runId,
                  groupId: importedRun.groupId,
                })
                drainExecutionOutboxRef.current?.('execution-legacy-mirror')
              }
            } else if (fragmentRun && !mirrorRun) {
              const ref = executionRefForRun(fragmentRun)
              const alreadyQueued = outbox.some(
                (entry) =>
                  entry.type === 'end' && sameExecutionRun(entry.target, ref),
              )
              if (!alreadyQueued) {
                persistExecutionOutboxEntry({
                  id: `legacy-import-end-${ref.runId}`,
                  uid,
                  createdAt: new Date().toISOString(),
                  type: 'end',
                  target: ref,
                  endedAt: new Date().toISOString(),
                })
                logDiagnostic('sync', 'execution-legacy-mirror-import', {
                  direction: 'end',
                  runId: ref.runId,
                  groupId: ref.groupId,
                })
                drainExecutionOutboxRef.current?.('execution-legacy-mirror')
              }
            } else if (fragmentRun && mirrorRun) {
              const importedRun = legacyImportedMirrorRun(mirrorRun)
              const alreadyQueued = outbox.some(
                (entry) =>
                  entry.type === 'start' && sameExecutionRun(entry.run, importedRun),
              )
              if (!alreadyQueued) {
                persistExecutionOutboxEntry({
                  id: `legacy-import-replace-${importedRun.runId}`,
                  uid,
                  createdAt: new Date().toISOString(),
                  type: 'start',
                  run: importedRun,
                  baseRevision: snapshot.revision,
                  endTarget: executionRefForRun(fragmentRun),
                })
                logDiagnostic('sync', 'execution-legacy-mirror-import', {
                  direction: 'replace',
                  runId: importedRun.runId,
                  groupId: importedRun.groupId,
                  replacedRunId: fragmentRun.runId,
                })
                drainExecutionOutboxRef.current?.('execution-legacy-mirror')
              }
            }
          }
        }
      }

      const projectedOutbox = uid ? executionOutboxForUid(uid) : []
      for (const entry of projectedOutbox) {
        if (entry.type === 'end') {
          const matched = [...effective.values()].find((run) =>
            sameExecutionRun(run, entry.target),
          )
          if (matched) {
            // A pending end hides the run locally before it commits — the
            // intended design for in-flight ends, but also the prime suspect
            // when a run "vanishes" with no server trace, so log it.
            logDiagnostic('sync', 'execution-outbox-suppressed', {
              reason,
              entryType: 'end',
              entryId: entry.id,
              runId: entry.target.runId,
              groupId: entry.target.groupId,
            })
            effective.delete(matched.runId)
          }
        } else if (entry.type === 'start') {
          const endTargets = [
            ...(entry.endTarget ? [entry.endTarget] : []),
            ...(entry.endTargets ?? []),
          ]
          for (const target of endTargets) {
            const matched = [...effective.values()].find((run) =>
              sameExecutionRun(run, target),
            )
            if (matched) effective.delete(matched.runId)
          }
          effective.set(entry.run.runId, entry.run)
        } else if (entry.type === 'auto-end') {
          // Auto-end is deliberately not optimistic: the transaction may
          // reject it against a newer synced plan, so the visible run and
          // owner-device alarms stay alive until validation commits.
        } else if (entry.type === 'owner-patch') {
          const matched = [...effective.values()].find((run) =>
            sameExecutionRun(run, entry.target),
          )
          if (matched) {
            effective.set(matched.runId, {
              ...matched,
              owner: patchExecutionOwner(matched.owner, entry.patch),
            })
          }
        }
        // transfer-owner entries are deliberately NOT projected here. A
        // queued/offline or soon-to-conflict transfer must never read as
        // ownership: the scheduler and every other ownership-authorized
        // side effect key off this state, so ownership only changes when
        // the committed sync snapshot says so. The entries still surface
        // separately as executionTransfersPending for copy.
      }

      for (const run of [...effective.values()]) {
        const ref = executionRefForRun(run)
        // End facts are the only terminal truth: a run the fragment says
        // ended must never reappear, even if a stale mirror or legacy
        // import still shows it active. Pending outbox ends already
        // projected away above cover the not-yet-committed window.
        const remoteEndFact = snapshot?.endFacts.some((fact) =>
          sameExecutionRun(fact, ref),
        )
        if (remoteEndFact) {
          if (
            uid &&
            !projectedOutbox.some(
              (entry) =>
                entry.type === 'end' && sameExecutionRun(entry.target, ref),
            )
          ) {
            persistExecutionOutboxEntry({
              id: `repair-${ref.runId}`,
              uid,
              createdAt: new Date().toISOString(),
              type: 'end',
              target: ref,
              endedAt: new Date().toISOString(),
            })
          }
          if (!executionRepairLogKeysRef.current.has(ref.runId)) {
            executionRepairLogKeysRef.current.add(ref.runId)
            logDiagnostic('sync', 'execution-stale-blocked', {
              reason,
              runId: ref.runId,
              groupId: ref.groupId,
              ownerDeviceId: shortLogId(ref.ownerDeviceId),
            })
          }
          effective.delete(run.runId)
        }
      }

      const planForValidation = planOverride ?? stateRef.current.plan
      const planValidationReady =
        planOverride != null || mainUserDocResolvedRef.current
      const visibleRuns = [...effective.values()]
        .filter((run) => {
          const visible =
            !planValidationReady ||
            planForValidation.groups.some((group) => group.id === run.groupId)
          if (!visible) {
            // The run is live per execution state but its group is absent
            // from the loaded plan — hidden by the visible filter,
            // indistinguishable from "not running" in the UI. Log it:
            // run-disappearance forensics depend on knowing which
            // suppression path fired.
            logDiagnostic('sync', 'execution-group-missing', {
              reason,
              runId: run.runId,
              groupId: run.groupId,
              planGroupCount: planForValidation.groups.length,
            })
          }
          return visible
        })
        .sort((a, b) =>
          executionRunSortKey(a) < executionRunSortKey(b) ? -1 : 1,
        )

      // Display-only pending transfer state, keyed by run. Transfers are
      // initiated on the target device, so a pending entry here always means
      // "moving to this device" — but ownership itself stays with the
      // committed owner until the fragment snapshot says otherwise.
      const nextTransfers: ExecutionTransferPending[] = []
      for (const run of visibleRuns) {
        const pendingEntry = projectedOutbox.find(
          (entry) =>
            entry.type === 'transfer-owner' &&
            sameExecutionRun(run, entry.target) &&
            entry.target.groupId === run.groupId &&
            entry.target.startedAt === run.owner.startedAt,
        )
        if (pendingEntry?.type === 'transfer-owner') {
          nextTransfers.push({
            runId: pendingEntry.target.runId,
            owner: {
              deviceId: pendingEntry.owner.deviceId,
              platform: pendingEntry.owner.platform,
              label: pendingEntry.owner.label,
            },
          })
        }
      }
      if (
        JSON.stringify(executionTransfersPendingRef.current) !==
        JSON.stringify(nextTransfers)
      ) {
        executionTransfersPendingRef.current = nextTransfers
        setExecutionTransfersPendingState(nextTransfers)
      }

      const previous = stateRef.current.executionRuns
      if (JSON.stringify(previous) !== JSON.stringify(visibleRuns)) {
        const previousPrimary = previous[0] ?? null
        const nextPrimary = visibleRuns[0] ?? null
        logDiagnostic('sync', 'execution-remote', {
          reason,
          from: executionLogDetails(
            previousPrimary?.groupId ?? null,
            previousPrimary?.owner ?? null,
          ),
          to: executionLogDetails(
            nextPrimary?.groupId ?? null,
            nextPrimary?.owner ?? null,
          ),
          runId: nextPrimary?.runId ?? null,
          runCount: visibleRuns.length,
        })
        stateRef.current.executionRuns = visibleRuns
        setExecutionRunsState(visibleRuns)
      }
    },
    [firebaseUser?.uid, persistExecutionOutboxEntry, legacyImportedMirrorRun],
  )

  const drainExecutionOutbox = useCallback(
    (reason: string) => {
      const uid = firebaseUser?.uid
      if (
        syncSuspendedRef.current ||
        !signedIn ||
        !uid ||
        executionDrainPromiseRef.current
      ) {
        return
      }
      if (!executionSnapshotResolvedRef.current) return
      const entries = executionOutboxForUid(uid)
      if (entries.length === 0) return
      const initialEntryIds = new Set(entries.map((entry) => entry.id))
      logDiagnostic('sync', 'execution-outbox-drain', {
        reason,
        count: entries.length,
      })
      setStatus('syncing')
      setSyncError(null)
      // The outbox is one ordered causal chain. Entries can be appended while
      // an earlier transaction is in flight, so drain by rereading the queue
      // rather than iterating only the initially visible snapshot. After each
      // transaction, starts behind it may be based on the revision that
      // transaction produced — but only while the transaction's initial read
      // proves no remote execution change entered the chain in between.
      let causalRevision: number | null = null
      let causalChainIntact = true
      const drain = (async () => {
        for (;;) {
          if (syncSuspendedRef.current) return
          const [stored] = executionOutboxForUid(uid)
          if (!stored) return
          const entry =
            stored.type === 'start' &&
            causalRevision != null &&
            causalChainIntact
              ? { ...stored, baseRevision: causalRevision }
              : stored
          try {
            const revisionBeforeCommit = executionRevisionRef.current
            const result = await commitExecutionTransition(uid, entry)
            if (causalRevision == null) {
              causalChainIntact = revisionBeforeCommit === result.initialRevision
            } else {
              causalChainIntact =
                causalChainIntact && causalRevision === result.initialRevision
            }
            causalRevision = result.state.revision
            if (causalChainIntact) {
              rebaseExecutionOutboxStartsAfter({
                uid,
                afterEntryId: stored.id,
                baseRevision: causalRevision,
              })
            }
            // A listener may already have delivered a newer snapshot while
            // this transaction was in flight. Never regress the cached
            // revision/fragment to the transaction's older read — a later
            // start would then be based on state we know is stale.
            const adoptResultState =
              result.state.revision >= executionRevisionRef.current
            if (adoptResultState) {
              executionSnapshotRef.current = result.state
              executionRevisionRef.current = result.state.revision
            }
            if (
              (result.outcome === 'committed' || result.writeCommitted === true) &&
              adoptResultState
            ) {
              // The mirror write is part of the same transaction. Mirror the
              // commit locally at once so independent listener ordering is
              // not mistaken for a legacy-client write.
              mainExecutionRef.current = result.state.active
              mainExecutionMirrorRevisionRef.current = result.state.revision
              mainExecutionMirrorWriteIdRef.current = result.state.mirrorWriteId
            }
            removeExecutionOutboxEntry(stored.id)
            if (result.outcome === 'conflict' && stored.type === 'start') {
              setSyncError(
                result.reason === 'run-already-ended'
                  ? 'That run was already ended on another device.'
                  : 'A newer run change from another device replaced this start.',
              )
            }
            if (result.outcome === 'conflict' && stored.type === 'transfer-owner') {
              setSyncError(
                result.reason === 'execution-owner-conflict'
                  ? 'Alarms could not move — ownership of this run changed on another device. Check which device owns it and try again.'
                  : 'Alarms could not move — the run ended or changed before the transfer finished.',
              )
            }
            logDiagnostic('sync', 'execution-outbox-entry-result', {
              id: stored.id,
              type: stored.type,
              outcome: result.outcome,
              ...(result.reason ? { reason: result.reason } : {}),
            })
          } catch (err) {
            logDiagnostic('sync', 'execution-outbox-entry-fail', {
              id: stored.id,
              type: stored.type,
              error: err instanceof Error ? err.message : String(err),
            })
            throw err
          }
        }
      })()
      executionDrainPromiseRef.current = drain
        .then(() => {
          executionRetryAttemptsRef.current = 0
          if (!syncSuspendedRef.current) setStatus('synced')
        })
        .catch((err) => {
          if (syncSuspendedRef.current) return
          const attempt = executionRetryAttemptsRef.current
          const delayMs =
            PUSH_RETRY_DELAYS_MS[
              Math.min(attempt, PUSH_RETRY_DELAYS_MS.length - 1)
            ]!
          executionRetryAttemptsRef.current += 1
          if (!executionRetryTimerRef.current) {
            executionRetryTimerRef.current = setTimeout(() => {
              executionRetryTimerRef.current = null
              drainExecutionOutbox('execution-outbox-retry')
            }, delayMs)
          }
          setStatus('error')
          setSyncError(
            err instanceof Error ? err.message : 'Could not save execution state',
          )
        })
        .finally(() => {
          executionDrainPromiseRef.current = null
          if (syncSuspendedRef.current) return
          reconcileExecutionState('execution-outbox-drained')
          const hasNewEntries = executionOutboxForUid(uid).some(
            (entry) => !initialEntryIds.has(entry.id),
          )
          if (hasNewEntries && !executionRetryTimerRef.current) {
            drainExecutionOutbox('execution-outbox-continue')
          }
        })
    },
    [signedIn, firebaseUser?.uid, reconcileExecutionState],
  )
  useEffect(() => {
    drainExecutionOutboxRef.current = drainExecutionOutbox
  }, [drainExecutionOutbox])

  useEffect(() => {
    if (signedIn && firebaseUser) syncSuspendedRef.current = false
  }, [signedIn, firebaseUser])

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
      // No shrink guard here: a shrunk remote is always an explicit delete
      // on another device, because only allowDestructive writes can reduce
      // plan/folder counts (pushArchiveNow rejects implicit reductions).
      // Dropping it stranded remote deletes — and our next non-destructive
      // push then re-uploaded the removed plan, resurrecting it. A clock
      // comparison could drop one the same way, so only an unchanged
      // archive (our own echo) is skipped.
      const normalized = normalizePlanArchive(remote.planArchive)
      const content = canonicalSerialize(normalized)
      if (content === lastArchiveContentRef.current) return
      skipNextArchivePushRef.current = true
      stateRef.current.planArchive = normalized
      setPlanArchive(normalized)
      lastArchiveContentRef.current = content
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
      calendarAutoSyncs?: unknown
      executingGroupId?: unknown
      executionOwner?: unknown
      executionRunId?: unknown
      executionMirrorRevision?: unknown
      executionMirrorWriteId?: unknown
      savedCalendarUsers?: unknown
      settings?: unknown
      usage?: unknown
      billing?: unknown
      customSounds?: unknown
      changelogSeen?: unknown
    }) => {
      const migrated = migratePlan(remote.plan)
      if (!migrated) {
        setStatus('error')
        setSyncError(
          'The synced plan is invalid. Your current data was kept; try again after the account data is repaired.',
        )
        setLoading(true)
        return false
      }
      skipNextPushRef.current = true
      const appliedPlan = migrated
      stateRef.current.plan = appliedPlan
      onRemotePlanRef.current(appliedPlan)
      const appliedBlockLibrary =
        remote.blockLibrary != null
          ? normalizeBlockLibrary(remote.blockLibrary)
          : defaultBlockLibrary()
      setBlockLibrary(appliedBlockLibrary)
      if (remote.legacyPlanArchive != null) {
        legacyPlanArchiveRef.current = remote.legacyPlanArchive
      }
      const appliedTargetCalendarId =
        typeof remote.targetCalendarId === 'string' ? remote.targetCalendarId : ''
      setTargetCalendarIdState(appliedTargetCalendarId)
      const remoteEvents = normalizePushedEvents(remote.pushedEvents)
      const legacyEvents =
        remoteEvents.length === 0 ? loadLegacyPushedEvents() : []
      const remoteSnapshots = normalizePushSnapshots(remote.pushSnapshots)
      const legacySnapshots =
        remoteSnapshots.length === 0 ? loadLegacyPushSnapshots() : []
      const appliedPushedEvents =
        remoteEvents.length > 0 ? remoteEvents : legacyEvents
      const appliedPushSnapshots =
        remoteSnapshots.length > 0 ? remoteSnapshots : legacySnapshots
      setPushedEvents(appliedPushedEvents)
      setPushSnapshots(appliedPushSnapshots)
      const appliedCalendarAutoSyncs = normalizeCalendarAutoSyncs(
        remote.calendarAutoSyncs,
      )
      setCalendarAutoSyncs(appliedCalendarAutoSyncs)
      reconcileExecutionState('userdoc-remote', appliedPlan)
      const appliedSavedCalendarUsers = normalizeSavedCalendarUsers(
        remote.savedCalendarUsers,
      )
      setSavedCalendarUsers(appliedSavedCalendarUsers)
      const appliedSettings =
        remote.settings != null
          ? normalizeUserSettings(remote.settings)
          : defaultUserSettings()
      setSettings(appliedSettings)
      const appliedUsage = normalizeUsage(remote.usage)
      setUsage(appliedUsage)
      const appliedBilling = normalizeBilling(remote.billing)
      setBilling(appliedBilling)
      const appliedCustomSounds = normalizeCustomSounds(remote.customSounds)
      setCustomSoundsState(appliedCustomSounds)
      const appliedChangelogSeen =
        typeof remote.changelogSeen === 'string' ? remote.changelogSeen : ''
      setChangelogSeenState(appliedChangelogSeen)

      // Seed the doc baseline with the applied state so the next push writes
      // only fields that diverge — not a whole-doc echo of remote content.
      const appliedFields = syncFieldMap({
        plan: appliedPlan,
        blockLibrary: appliedBlockLibrary,
        targetCalendarId: appliedTargetCalendarId,
        pushedEvents: appliedPushedEvents,
        pushSnapshots: appliedPushSnapshots,
        calendarAutoSyncs: appliedCalendarAutoSyncs,
        savedCalendarUsers: appliedSavedCalendarUsers,
        settings: appliedSettings,
        usage: appliedUsage,
        billing: appliedBilling,
        customSounds: appliedCustomSounds,
        changelogSeen: appliedChangelogSeen,
      })
      const baseline = lastDocFieldsRef.current
      for (const key of SYNC_DOC_KEYS) {
        // Legacy fill: the doc lacks the migrated values — leave the
        // baseline stale so the next push actually writes them.
        if (
          (key === 'pushedEvents' && legacyEvents.length > 0) ||
          (key === 'pushSnapshots' && legacySnapshots.length > 0)
        ) {
          baseline.delete(key)
          continue
        }
        if (key === 'planArchive') {
          // Legacy inline archive: track presence so the next push deletes
          // it (matching the old whole-doc wipe), but only if it exists.
          if (remote.legacyPlanArchive != null) baseline.set(key, 'remote')
          else baseline.delete(key)
          continue
        }
        baseline.set(key, JSON.stringify(appliedFields[key] ?? null))
      }
      if (legacyEvents.length > 0 || legacySnapshots.length > 0) {
        skipNextPushRef.current = false
      }
      return true
    },
    [reconcileExecutionState],
  )

  const pushNow = useCallback(async (uid: string) => {
    if (syncSuspendedRef.current) return
    if (archiveMigratePromiseRef.current) {
      await archiveMigratePromiseRef.current
    }
    if (syncSuspendedRef.current) return
    // Field-scoped write: only top-level fields that actually changed are
    // sent (merge), so an incidental write like changelogSeen can never
    // clobber a plan edit another device made moments ago — under the old
    // whole-doc write every pushed field rode along, including stale ones.
    const fields = syncFieldMap(stateRef.current)
    const baseline = lastDocFieldsRef.current
    const changed: Record<string, unknown> = {}
    const written: string[] = []
    const deleted: string[] = []
    for (const key of SYNC_DOC_KEYS) {
      if (key in fields) {
        const serialized = JSON.stringify(fields[key] ?? null)
        if (baseline.get(key) !== serialized) {
          changed[key] = fields[key]
          written.push(key)
        }
      } else if (baseline.has(key)) {
        // Baseline had the field, payload drops it — delete remotely too
        // (notably legacy planArchive after migration).
        changed[key] = deleteField()
        deleted.push(key)
      }
    }
    if (written.length === 0 && deleted.length === 0) return
    const updatedAt = new Date().toISOString()
    try {
      await saveUserState(uid, { updatedAt, ...changed })
    } catch (err) {
      logDiagnostic('sync', 'push-fail', {
        written,
        deleted,
        error: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
    for (const key of written) {
      baseline.set(key, JSON.stringify(fields[key] ?? null))
      // The echo of this write must hash to the same content — otherwise
      // a later execution-mirror echo (whose updatedAt IS newer) would
      // look like a content change and reapply our own write over newer
      // unsynced edits.
      lastRemoteContentRef.current.set(key, canonicalSerialize(fields[key] ?? null))
    }
    for (const key of deleted) {
      baseline.delete(key)
      lastRemoteContentRef.current.delete(key)
    }
  }, [])

  const enqueuePushNow = useCallback(
    (uid: string): Promise<void> => {
      if (syncSuspendedRef.current) return Promise.resolve()
      const write = userWriteChainRef.current.then(() => pushNow(uid))
      userWriteChainRef.current = write.catch(() => undefined)
      return write
    },
    [pushNow],
  )

  const pushWithRetry = useCallback(
    async (uid: string, reason: string): Promise<void> => {
      for (let attempt = 0; ; attempt += 1) {
        if (syncSuspendedRef.current) return
        try {
          await enqueuePushNow(uid)
          return
        } catch (err) {
          if (syncSuspendedRef.current) return
          if (attempt >= PUSH_RETRY_DELAYS_MS.length) {
            logDiagnostic('sync', 'push-retry-exhausted', {
              reason,
              error: err instanceof Error ? err.message : String(err),
            })
            throw err
          }
          const delayMs = PUSH_RETRY_DELAYS_MS[attempt]!
          logDiagnostic('sync', 'push-retry-scheduled', {
            reason,
            attempt: attempt + 1,
            delayMs,
            error: err instanceof Error ? err.message : String(err),
          })
          await new Promise<void>((resolve) => {
            const finish = () => {
              pushRetryTimerRef.current = null
              pushRetryResolveRef.current = null
              resolve()
            }
            pushRetryResolveRef.current = finish
            pushRetryTimerRef.current = setTimeout(finish, delayMs)
          })
        }
      }
    },
    [enqueuePushNow],
  )

  const pushArchiveNow = useCallback(
    async (uid: string, archive = stateRef.current.planArchive) => {
      if (syncSuspendedRef.current) return
      const updatedAt = new Date().toISOString()
      const allowDestructive = archiveDestructiveWriteRef.current === archive
      let saved = false
      const write = archiveWriteChainRef.current.then(async () => {
        if (syncSuspendedRef.current) return
        if (
          !allowDestructive &&
          planArchiveShrinks(archive, stateRef.current.planArchive)
        ) {
          return
        }
        await savePlanArchive(uid, {
          updatedAt,
          planArchive: archive,
        })
        saved = true
      })
      archiveWriteChainRef.current = write.catch(() => undefined)
      await write
      if (saved) lastArchiveContentRef.current = canonicalSerialize(archive)
    },
    [],
  )

  const startLegacyArchiveMigration = useCallback((uid: string, legacy: unknown) => {
    if (syncSuspendedRef.current || archiveMigrateStartedRef.current) return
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
          if (syncSuspendedRef.current) return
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
            lastArchiveContentRef.current = canonicalSerialize(normalized)
            legacyPlanArchiveRef.current = null
            void pushArchiveNow(uid, normalized).then(settleOk).catch(settleErr)
            return
          }
          // Nothing local changed — don't push an empty default archive over
          // a fragment another device may have just created.
          skipNextArchivePushRef.current = true
          settleOk()
        },
        (err) => {
          if (!syncSuspendedRef.current) settleErr(err)
        },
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
        if (syncSuspendedRef.current) return
        if (remote) {
          // Execution-mirror bookkeeping tracks every snapshot regardless
          // of whole-doc freshness: execution transactions rewrite the
          // mirror without touching user content, and skipping these
          // snapshots entirely would lose the mirror's actual state.
          mainUserDocResolvedRef.current = true
          mainExecutionRef.current = legacyExecutionFromUserDoc(remote)
          mainExecutionMirrorRevisionRef.current =
            typeof remote.executionMirrorRevision === 'number' &&
            Number.isFinite(remote.executionMirrorRevision)
              ? Math.max(0, Math.floor(remote.executionMirrorRevision))
              : null
          mainExecutionMirrorWriteIdRef.current =
            typeof remote.executionMirrorWriteId === 'string' &&
            remote.executionMirrorWriteId
              ? remote.executionMirrorWriteId
              : null
          // The apply gate is content-based, not timestamp-based. An
          // execution-only mirror write bumps updatedAt, and applying its
          // echo as a whole-doc update would reimpose the last synced
          // plan/settings over edits the user hasn't synced yet. Snapshots
          // whose content fields are byte-identical to what the doc last
          // held carry no new information — only the mirror changed.
          //
          // `updatedAt` deliberately does NOT gate content: it is stamped
          // from the writing device's own clock, so a device running ahead
          // would reject a peer's genuine edit as "not newer", adopt its
          // hashes as the new baseline (masking it from then on), and then
          // overwrite it on the next local edit. The document is the single
          // source of truth and only changes when someone writes, so a
          // content change is always news worth applying.
          let contentChanged = true
          let nextRemoteContent: Map<string, string> | null = null
          if (remote.fieldHashes) {
            contentChanged = false
            const previousHashes = lastRemoteContentRef.current
            const keys = new Set([
              ...Object.keys(remote.fieldHashes),
              ...previousHashes.keys(),
            ])
            for (const key of keys) {
              if (previousHashes.get(key) !== remote.fieldHashes[key]) {
                contentChanged = true
                break
              }
            }
            nextRemoteContent = new Map(Object.entries(remote.fieldHashes))
          }
          if (contentChanged) {
            if (!applyRemote(remote)) return
            if (nextRemoteContent) {
              lastRemoteContentRef.current = nextRemoteContent
            }
            if (remote.legacyPlanArchive != null) {
              startLegacyArchiveMigration(uid, remote.legacyPlanArchive)
            }
          } else {
            if (nextRemoteContent) {
              lastRemoteContentRef.current = nextRemoteContent
            }
            reconcileExecutionState('userdoc-mirror-only')
          }
          setSyncError(null)
          setStatus('synced')
          setLoading(false)
        } else if (!seededRef.current) {
          seededRef.current = true
          lastDocFieldsRef.current.clear()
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
        if (syncSuspendedRef.current) return
        setStatus('error')
        setSyncError(err.message)
        setLoading(err instanceof InvalidSyncedDataError)
      },
    )
    userUnsubRef.current = unsubscribe

    return () => {
      unsubscribe()
      if (userUnsubRef.current === unsubscribe) userUnsubRef.current = null
      seededRef.current = false
    }
  }, [signedIn, firebaseUser, applyRemote, pushNow, startLegacyArchiveMigration, reconcileExecutionState])

  useEffect(() => {
    if (!signedIn || !firebaseUser) {
      executionSnapshotRef.current = null
      executionSnapshotResolvedRef.current = false
      mainExecutionRef.current = null
      mainExecutionMirrorRevisionRef.current = null
      mainExecutionMirrorWriteIdRef.current = null
      mainUserDocResolvedRef.current = false
      executionRevisionRef.current = 0
      stateRef.current.executionRuns = []
      setExecutionRunsState([])
      setExecutionLoading(false)
      return
    }

    setExecutionLoading(true)
    const unsubscribe = subscribeExecutionState(
      firebaseUser.uid,
      (snapshot) => {
        if (syncSuspendedRef.current) return
        executionSnapshotRef.current = snapshot
        executionSnapshotResolvedRef.current = true
        executionRevisionRef.current = snapshot.revision
        setExecutionLoading(false)
        reconcileExecutionState('execution-remote')
      },
      (err) => {
        if (syncSuspendedRef.current) return
        setExecutionLoading(false)
        setStatus('error')
        setSyncError(err.message)
      },
    )
    executionUnsubRef.current = unsubscribe
    return () => {
      unsubscribe()
      if (executionUnsubRef.current === unsubscribe) {
        executionUnsubRef.current = null
      }
    }
  }, [signedIn, firebaseUser, reconcileExecutionState])

  useEffect(() => {
    if (!signedIn || !firebaseUser || executionLoading) return
    drainExecutionOutbox('execution-outbox-ready')
  }, [signedIn, firebaseUser, executionLoading, drainExecutionOutbox])

  const flushExecutionNow = useCallback(
    (reason: string) => {
      if (syncSuspendedRef.current || !signedIn || !firebaseUser) return
      setStatus('syncing')
      setSyncError(null)
      void pushWithRetry(firebaseUser.uid, reason)
        .then(() => setStatus('synced'))
        .catch((err) => {
          setStatus('error')
          setSyncError(
            err instanceof Error ? err.message : 'Could not save to Firestore',
          )
        })
    },
    [signedIn, firebaseUser, pushWithRetry],
  )

  useEffect(() => {
    const flushPendingWrite = () => {
      if (!signedIn || !firebaseUser || loading) return
      drainExecutionOutbox('background-flush')
      if (!pushPendingRef.current) return
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
      pushPendingRef.current = false
      flushExecutionNow('background-flush')
    }
    const flushForBackground = () => {
      if (document.visibilityState !== 'hidden') return
      flushPendingWrite()
    }
    // Some close/navigation paths can reach pagehide without a separate
    // visibilitychange first; that is exactly the write-loss window this
    // flush exists to close.
    const flushForPageHide = () => flushPendingWrite()
    document.addEventListener('visibilitychange', flushForBackground)
    window.addEventListener('pagehide', flushForPageHide)
    return () => {
      document.removeEventListener('visibilitychange', flushForBackground)
      window.removeEventListener('pagehide', flushForPageHide)
    }
  }, [signedIn, firebaseUser, loading, flushExecutionNow, drainExecutionOutbox])

  useEffect(() => {
    const retrySync = () => {
      if (!signedIn || !firebaseUser || loading) return
      if (document.visibilityState !== 'visible') return
      drainExecutionOutbox('foreground-or-online')
      if (status !== 'error') return
      flushExecutionNow('foreground-or-online')
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') retrySync()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', retrySync)
    window.addEventListener('online', retrySync)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', retrySync)
      window.removeEventListener('online', retrySync)
    }
  }, [signedIn, firebaseUser, loading, status, flushExecutionNow, drainExecutionOutbox])

  // Debounced push whenever synced user data changes.
  useEffect(() => {
    if (
      syncSuspendedRef.current ||
      !signedIn ||
      !firebaseUser ||
      loading
    ) {
      return
    }
    if (skipNextPushRef.current) {
      skipNextPushRef.current = false
      return
    }

    pushPendingRef.current = true
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    const pushDelay = pushImmediateRef.current ? 0 : PUSH_DEBOUNCE_MS
    pushImmediateRef.current = false
    pushTimerRef.current = setTimeout(() => {
      pushPendingRef.current = false
      setStatus('syncing')
      setSyncError(null)
      pushWithRetry(firebaseUser.uid, 'debounced-edit')
        .then(() => setStatus('synced'))
        .catch((err) => {
          setStatus('error')
          setSyncError(
            err instanceof Error ? err.message : 'Could not save to Firestore',
          )
        })
    }, pushDelay)

    return () => {
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    }
  }, [plan, blockLibrary, targetCalendarId, pushedEvents, pushSnapshots, calendarAutoSyncs, savedCalendarUsers, settings, usage, billing, customSounds, changelogSeen, signedIn, firebaseUser, loading, pushWithRetry])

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
    if (
      syncSuspendedRef.current ||
      !signedIn ||
      !firebaseUser ||
      !planArchiveSyncEnabled
    ) {
      return
    }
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

  /**
   * Atomically start a synced run. Starts are additive in the multi-run
   * model: callers pass explicit endTargets only for runs the new start is
   * required to retire (the completed non-overlapping auto-end rule, or a
   * legacy-mirror replacement import).
   */
  const setExecution = useCallback(
    (
      groupId: string,
      owner: ExecutionOwner,
      options: { endTargets?: ExecutionRunRef[]; endedAt?: string } = {},
    ) => {
      if (syncSuspendedRef.current) return
      const endedAt = options.endedAt ?? new Date().toISOString()
      const endTargets = options.endTargets ?? []
      const runId = newExecutionRunId()
      // New runs open at ownership epoch 1 (legacy pre-generation records
      // behave as epoch 0) so the first transfer lands on epoch 2 and every
      // mutation written against the starting epoch is recognizable.
      const stampedOwner: ExecutionOwner = {
        ...owner,
        generation: executionOwnerGeneration(owner) || 1,
      }
      const run: ExecutionActiveRun = { runId, groupId, owner: stampedOwner }
      // No local tombstone for retired runs: their end is part of the start
      // transition itself, so it only becomes terminal truth if the start
      // actually commits. The queued outbox entry already projects the
      // transition locally — a start that loses a cross-device conflict must
      // leave the existing runs alone.
      logDiagnostic('sync', 'execution-start-intent', {
        runId,
        groupId,
        owner: ownerLogDetails(owner),
        endTargets: endTargets.map((target) => target.runId),
      })
      const uid = firebaseUser?.uid
      if (uid) {
        persistExecutionOutboxEntry({
          id: executionEntryId(),
          uid,
          createdAt: endedAt,
          type: 'start',
          run,
          baseRevision: executionRevisionRef.current,
          ...(endTargets.length ? { endTargets, endedAt } : {}),
        })
      }
      const nextRuns = [
        ...stateRef.current.executionRuns.filter(
          (candidate) =>
            !sameExecutionRun(candidate, run) &&
            !endTargets.some((target) => sameExecutionRun(candidate, target)),
        ),
        run,
      ].sort((a, b) =>
        executionRunSortKey(a) < executionRunSortKey(b) ? -1 : 1,
      )
      stateRef.current.executionRuns = nextRuns
      setExecutionRunsState(nextRuns)
      drainExecutionOutbox('execution-start')
      return runId
    },
    [
      drainExecutionOutbox,
      executionEntryId,
      firebaseUser?.uid,
      persistExecutionOutboxEntry,
    ],
  )

  /** Atomically end one synced run. Omitting the target is only unambiguous in the legacy single-run case. */
  const clearExecution = useCallback(
    (targetInput?: ExecutionRunRef) => {
      if (syncSuspendedRef.current) return
      const target = targetInput ?? currentExecutionRunRef()
      const endedAt = new Date().toISOString()
      if (target) {
        // The pending outbox end is the local suppression: it survives
        // relaunch, projects the run away before commit, and the fragment's
        // end facts take over once committed — no separate tombstone store.
        const uid = firebaseUser?.uid
        if (uid) {
          persistExecutionOutboxEntry({
            id: executionEntryId(),
            uid,
            createdAt: endedAt,
            type: 'end',
            target,
            endedAt,
          })
        }
      }
      const endingRun = target
        ? stateRef.current.executionRuns.find((run) =>
            sameExecutionRun(run, target),
          )
        : null
      logDiagnostic('sync', 'execution-end-intent', {
        ending: executionLogDetails(
          endingRun?.groupId ?? target?.groupId ?? null,
          endingRun?.owner ?? null,
        ),
        runId: target?.runId ?? null,
      })
      if (target) {
        const nextRuns = stateRef.current.executionRuns.filter(
          (run) => !sameExecutionRun(run, target),
        )
        stateRef.current.executionRuns = nextRuns
        setExecutionRunsState(nextRuns)
      }
      drainExecutionOutbox('execution-end')
    },
    [
      currentExecutionRunRef,
      drainExecutionOutbox,
      executionEntryId,
      firebaseUser?.uid,
      persistExecutionOutboxEntry,
    ],
  )

  /**
   * Queue a validated auto-end notice for one run. Unlike a user end, this
   * is not projected locally: the execution transaction recomputes the
   * deadline from the newest synced plan/settings and may reject it, in
   * which case the run — and its owner-device alarms — must never have been
   * torn down optimistically.
   */
  const autoEndExecution = useCallback(
    (targetInput?: ExecutionRunRef) => {
      if (syncSuspendedRef.current) return
      const target = targetInput ?? currentExecutionRunRef()
      if (!target) return
      const observedAt = new Date().toISOString()
      const uid = firebaseUser?.uid
      let alreadyQueued = false
      if (uid) {
        alreadyQueued = executionOutboxForUid(uid).some(
          (entry) =>
            entry.type === 'auto-end' && sameExecutionRun(entry.target, target),
        )
        if (!alreadyQueued) {
          persistExecutionOutboxEntry({
            id: `auto-end-${target.runId}`,
            uid,
            createdAt: observedAt,
            type: 'auto-end',
            target,
            observedAt,
          })
        }
      }
      if (!alreadyQueued) {
        const endingRun = stateRef.current.executionRuns.find((run) =>
          sameExecutionRun(run, target),
        )
        logDiagnostic('sync', 'execution-auto-end-intent', {
          ending: executionLogDetails(
            endingRun?.groupId ?? target.groupId,
            endingRun?.owner ?? null,
          ),
          runId: target.runId,
        })
      }
      drainExecutionOutbox('execution-auto-end')
    },
    [
      currentExecutionRunRef,
      drainExecutionOutbox,
      firebaseUser?.uid,
      persistExecutionOutboxEntry,
    ],
  )

  const queueExecutionOwnerPatch = useCallback(
    (
      target: ExecutionRunRef,
      deviceId: string,
      patch: ExecutionOwnerPatch,
      optimisticOwner: ExecutionOwner,
    ) => {
      if (syncSuspendedRef.current) return
      if (target.ownerDeviceId !== deviceId) return
      const uid = firebaseUser?.uid
      if (uid) {
        persistExecutionOutboxEntry({
          id: executionEntryId(),
          uid,
          createdAt: new Date().toISOString(),
          type: 'owner-patch',
          target,
          generation: executionOwnerGeneration(optimisticOwner),
          patch,
        })
      }
      const nextRuns = stateRef.current.executionRuns.map((run) =>
        sameExecutionRun(run, target) ? { ...run, owner: optimisticOwner } : run,
      )
      stateRef.current.executionRuns = nextRuns
      setExecutionRunsState(nextRuns)
      drainExecutionOutbox('execution-owner-patch')
    },
    [
      drainExecutionOutbox,
      executionEntryId,
      firebaseUser?.uid,
      persistExecutionOutboxEntry,
    ],
  )

  const setExecutionAlarmDelivery = useCallback(
    (
      deviceId: string,
      alarmDelivery: NonNullable<ExecutionOwner['alarmDelivery']>,
      targetInput?: ExecutionRunRef,
    ) => {
      const run = visibleExecutionRun(targetInput)
      const owner = run?.owner
      if (
        !run ||
        !owner ||
        owner.deviceId !== deviceId ||
        (owner.alarmDelivery === alarmDelivery && owner.deliveryUpdatedAt)
      ) {
        return
      }
      const deliveryUpdatedAt = new Date().toISOString()
      queueExecutionOwnerPatch(
        executionRefForRun(run),
        deviceId,
        { alarmDelivery, deliveryUpdatedAt },
        { ...owner, alarmDelivery, deliveryUpdatedAt },
      )
    },
    [queueExecutionOwnerPatch, visibleExecutionRun],
  )

  /**
   * The owning device mirrors its run-only alarm switches onto the synced
   * owner record so other devices render the true armed set. Guarded by
   * deviceId like alarm delivery — only the owner may publish.
   */
  const setExecutionRunControls = useCallback(
    (
      deviceId: string,
      disabledAlarmKeys: string[],
      muteAllForRun: boolean,
      targetInput?: ExecutionRunRef,
    ) => {
      const run = visibleExecutionRun(targetInput)
      const owner = run?.owner
      if (!run || !owner || owner.deviceId !== deviceId) {
        return
      }
      const sameKeys =
        [...(owner.disabledAlarmKeys ?? [])].sort().join('\n') ===
        [...disabledAlarmKeys].sort().join('\n')
      if (sameKeys && (owner.muteAllForRun === true) === muteAllForRun) return
      const next: ExecutionOwner = { ...owner }
      if (disabledAlarmKeys.length) next.disabledAlarmKeys = [...disabledAlarmKeys]
      else delete next.disabledAlarmKeys
      if (muteAllForRun) next.muteAllForRun = true
      else delete next.muteAllForRun
      queueExecutionOwnerPatch(
        executionRefForRun(run),
        deviceId,
        { disabledAlarmKeys, muteAllForRun },
        next,
      )
    },
    [queueExecutionOwnerPatch, visibleExecutionRun],
  )

  /**
   * User-initiated same-run ownership transfer. Validates against current
   * local state and enqueues the device-generic substrate transition
   * (run-only controls carry — no overrides). Commit ordering, conflict
   * fencing, and retry semantics live in the execution outbox/transaction
   * layer; a conflict surfaces through syncError. Ownership is deliberately
   * not projected optimistically.
   */
  const transferExecutionOwner = useCallback(
    (
      nextOwner: ExecutionTransferOwner,
      targetInput?: ExecutionRunRef,
    ): ExecutionTransferOutcome => {
      if (
        !nextOwner ||
        typeof nextOwner.deviceId !== 'string' ||
        !nextOwner.deviceId ||
        (nextOwner.platform !== 'ios' && nextOwner.platform !== 'web') ||
        typeof nextOwner.label !== 'string' ||
        !nextOwner.label.trim()
      ) {
        return 'invalid-owner'
      }
      if (syncSuspendedRef.current) return 'no-run'
      const run = visibleExecutionRun(targetInput)
      const owner = run?.owner
      const target = run ? executionRefForRun(run) : null
      if (!run || !owner || !target) {
        return 'no-run'
      }
      if (owner.deviceId === nextOwner.deviceId) return 'already-owner'
      const uid = firebaseUser?.uid
      if (!uid) return 'no-run'
      logDiagnostic('sync', 'execution-transfer-intent', {
        runId: target.runId,
        groupId: target.groupId,
        from: ownerLogDetails(owner),
        to: {
          deviceId: shortLogId(nextOwner.deviceId),
          platform: nextOwner.platform,
          label: nextOwner.label,
        },
      })
      const alreadyQueued = executionOutboxForUid(uid).some(
        (entry) =>
          entry.type === 'transfer-owner' &&
          sameExecutionRun(entry.target, target) &&
          entry.owner.deviceId === nextOwner.deviceId,
      )
      if (!alreadyQueued) {
        persistExecutionOutboxEntry({
          id: executionEntryId(),
          uid,
          createdAt: new Date().toISOString(),
          type: 'transfer-owner',
          target,
          baseGeneration: executionOwnerGeneration(owner),
          owner: {
            deviceId: nextOwner.deviceId,
            platform: nextOwner.platform,
            label: nextOwner.label,
          },
        })
      }
      // No optimistic ownership projection: the committed snapshot alone
      // authorizes adoption/scheduling. Reconcile exposes the entry as
      // display-only pending state right away.
      reconcileExecutionState('execution-transfer')
      drainExecutionOutbox('execution-transfer')
      return 'queued'
    },
    [
      drainExecutionOutbox,
      executionEntryId,
      firebaseUser?.uid,
      persistExecutionOutboxEntry,
      reconcileExecutionState,
      visibleExecutionRun,
    ],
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

  const setCalendarAutoSyncEnabled = useCallback(
    (groupId: string, dayKey: string, enabled: boolean) => {
      setCalendarAutoSyncs((prev) =>
        enabled
          ? upsertCalendarAutoSync(prev, groupId, dayKey)
          : removeCalendarAutoSync(prev, groupId, dayKey),
      )
    },
    [],
  )

  const applyCalendarSync = useCallback(
    (
      baseEvents: PushedEvent[],
      events: PushedEvent[],
      snapshots: PushSnapshot[],
      removedCalendarIds: { calendarId: string; groupId: string; dayKey: string }[] = [],
    ) => {
      pushImmediateRef.current = true
      setPushedEvents((prev) => mergePushedEvents(baseEvents, events, prev))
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
    (
      baseEvents: PushedEvent[],
      events: PushedEvent[],
      groupId: string,
      dayKey: string,
    ) => {
      pushImmediateRef.current = true
      setPushedEvents((prev) => mergePushedEvents(baseEvents, events, prev))
      setPushSnapshots((prev) =>
        events.some((e) => e.groupId === groupId && e.dayKey === dayKey)
          ? prev
          : clearGroupDayPushSnapshots(prev, groupId, dayKey),
      )
      setCalendarAutoSyncs((prev) =>
        removeCalendarAutoSync(prev, groupId, dayKey),
      )
    },
    [],
  )

  const suspendSyncForAccountDeletion = useCallback(async () => {
    syncSuspendedRef.current = true
    pushPendingRef.current = false
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    pushTimerRef.current = null
    if (pushRetryTimerRef.current) clearTimeout(pushRetryTimerRef.current)
    pushRetryTimerRef.current = null
    pushRetryResolveRef.current?.()
    pushRetryResolveRef.current = null
    if (archivePushTimerRef.current) clearTimeout(archivePushTimerRef.current)
    archivePushTimerRef.current = null
    if (executionRetryTimerRef.current) clearTimeout(executionRetryTimerRef.current)
    executionRetryTimerRef.current = null

    userUnsubRef.current?.()
    userUnsubRef.current = null
    executionUnsubRef.current?.()
    executionUnsubRef.current = null
    planArchiveUnsubRef.current?.()
    planArchiveUnsubRef.current = null

    await Promise.allSettled([
      userWriteChainRef.current,
      archiveWriteChainRef.current,
      executionDrainPromiseRef.current ?? Promise.resolve(),
      archiveMigratePromiseRef.current ?? Promise.resolve(),
    ])
  }, [])

  // Bind the registry writer so uploadCustomSound/deleteCustomSound in
  // customSounds.ts persist through the normal debounced sync path.
  useEffect(() => {
    bindCustomSoundStore(firebaseUser?.uid ?? null, setCustomSounds)
  }, [firebaseUser?.uid, setCustomSounds])

  /** Reset to blank, in-memory only — call on sign-out. */
  const reset = useCallback(() => {
    syncSuspendedRef.current = true
    skipNextPushRef.current = false
    skipNextArchivePushRef.current = false
    pushPendingRef.current = false
    pushImmediateRef.current = false
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    if (pushRetryTimerRef.current) clearTimeout(pushRetryTimerRef.current)
    pushTimerRef.current = null
    pushRetryTimerRef.current = null
    pushRetryResolveRef.current?.()
    pushRetryResolveRef.current = null
    if (archivePushTimerRef.current) clearTimeout(archivePushTimerRef.current)
    userUnsubRef.current?.()
    userUnsubRef.current = null
    executionUnsubRef.current?.()
    executionUnsubRef.current = null
    planArchiveUnsubRef.current?.()
    planArchiveUnsubRef.current = null
    planArchiveLoadPromiseRef.current = null
    planArchiveLoadedRef.current = false
    lastArchiveContentRef.current = null
    lastDocFieldsRef.current.clear()
    lastRemoteContentRef.current.clear()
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
    setCalendarAutoSyncs([])
    stateRef.current.executionRuns = []
    executionSnapshotRef.current = null
    executionSnapshotResolvedRef.current = false
    mainExecutionRef.current = null
    mainExecutionMirrorRevisionRef.current = null
    mainExecutionMirrorWriteIdRef.current = null
    mainUserDocResolvedRef.current = false
    executionRevisionRef.current = 0
    if (executionRetryTimerRef.current) clearTimeout(executionRetryTimerRef.current)
    executionRetryTimerRef.current = null
    executionDrainPromiseRef.current = null
    executionRetryAttemptsRef.current = 0
    executionRepairLogKeysRef.current.clear()
    legacyMirrorRepairKeysRef.current.clear()
    setExecutionRunsState([])
    executionTransfersPendingRef.current = []
    setExecutionTransfersPendingState([])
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

  // Legacy single-run view: the earliest-started run, exactly the run the
  // compatibility mirror represents. Consumers are being migrated to
  // executionRuns; these fields remain only so intermediate surfaces keep
  // compiling and degrade to mirror semantics.
  const primaryExecutionRun = executionRuns[0] ?? null
  const executingGroupId = primaryExecutionRun?.groupId ?? null
  const executionOwner = primaryExecutionRun?.owner ?? null
  const executionRunId = primaryExecutionRun?.runId ?? null
  const executionTransferPending = executionTransfersPending[0] ?? null

  return {
    blockLibrary,
    planArchive,
    planArchiveLoading,
    ensurePlanArchiveLoaded,
    targetCalendarId,
    pushedEvents,
    pushSnapshots,
    calendarAutoSyncs,
    executionRuns,
    executionTransfersPending,
    executingGroupId,
    executionOwner,
    executionRunId,
    executionTransferPending,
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
      executionLoading ||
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
    autoEndExecution,
    setExecutionAlarmDelivery,
    setExecutionRunControls,
    transferExecutionOwner,
    replaceSavedCalendarUsers,
    replaceSettings,
    patchSettings,
    setCalendarAutoSyncEnabled,
    applyCalendarSync,
    applyCalendarDelete,
    suspendSyncForAccountDeletion,
    reset,
  }
}
