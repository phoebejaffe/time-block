import {
  deleteField,
  doc,
  onSnapshot,
  runTransaction,
  type Unsubscribe,
} from 'firebase/firestore'
import { getFirestoreDb } from './firebase'
import {
  executionActiveSpan,
  executionAutoEndAt,
  executionSpansOverlap,
  migratePlan,
} from './tasks'
import {
  executionAutoEndAfterMs,
  normalizeUserSettings,
} from './userSettings'
import {
  executionOwnerGeneration,
  normalizeExecutionOwner,
  type ExecutionOwner,
} from './userDataSync'

const EXECUTION_FRAGMENT = 'execution'
const EXECUTION_V2_FRAGMENT = 'executionV2'
const MAX_END_FACTS = 100

export type ExecutionRunRef = {
  runId: string
  groupId: string
  ownerDeviceId: string
  startedAt: string
}

export type ExecutionActiveRun = {
  runId: string
  groupId: string
  owner: ExecutionOwner
}

export type ExecutionEndFact = ExecutionRunRef & {
  endedAt: string
}

export type ExecutionStateSnapshot = {
  exists: boolean
  revision: number
  /**
   * All live runs, sorted by startedAt ascending (ties by runId).
   * Authoritative for multi-run clients.
   */
  activeRuns: ExecutionActiveRun[]
  /**
   * Legacy single-run mirror: the earliest-started active run, or null.
   * Old clients read and write execution state through this field alone;
   * new clients keep it atomically consistent with `activeRuns` so a
   * mixed-version fleet degrades to single-run behavior instead of
   * diverging.
   */
  active: ExecutionActiveRun | null
  endFacts: ExecutionEndFact[]
  mirrorWriteId: string | null
  legacyRevision: number | null
}

export type ExecutionOwnerPatch = {
  alarmDelivery?: ExecutionOwner['alarmDelivery']
  /** ISO time associated with an alarmDelivery update. */
  deliveryUpdatedAt?: string
  disabledAlarmKeys?: string[]
  muteAllForRun?: boolean
}

/** Device-generic identity metadata for the next owner of an existing run. */
export type ExecutionTransferOwner = Pick<
  ExecutionOwner,
  'deviceId' | 'platform' | 'label'
>

export type ExecutionOwnershipTransferControls = {
  /**
   * Undefined carries the current run-only switches. An explicit array
   * (including []) or boolean overrides them for the transferred owner.
   */
  disabledAlarmKeys?: string[]
  muteAllForRun?: boolean
}

/**
 * Build the owner record for a same-run ownership transfer. The run's
 * startedAt is part of run identity and never changes; delivery resets to
 * unknown because the new owner has not yet confirmed what it scheduled.
 */
export function executionOwnerAfterTransfer(
  currentOwner: ExecutionOwner,
  nextOwner: ExecutionTransferOwner,
  controls: ExecutionOwnershipTransferControls = {},
): ExecutionOwner {
  const disabledAlarmKeys =
    controls.disabledAlarmKeys === undefined
      ? currentOwner.disabledAlarmKeys
      : controls.disabledAlarmKeys
  const muteAllForRun =
    controls.muteAllForRun === undefined
      ? currentOwner.muteAllForRun === true
      : controls.muteAllForRun
  return {
    deviceId: nextOwner.deviceId,
    platform: nextOwner.platform,
    label: nextOwner.label,
    startedAt: currentOwner.startedAt,
    alarmDelivery: 'unknown',
    // Every transfer advances the ownership epoch, including a transfer
    // back to a device that owned the run before: mutations written against
    // the earlier epoch must stay stale after the round trip.
    generation: executionOwnerGeneration(currentOwner) + 1,
    ...(disabledAlarmKeys?.length
      ? { disabledAlarmKeys: [...disabledAlarmKeys] }
      : {}),
    ...(muteAllForRun ? { muteAllForRun: true } : {}),
  }
}

export type ExecutionTransition =
  | {
      type: 'start'
      run: ExecutionActiveRun
      baseRevision: number
      endTarget?: ExecutionRunRef
      /**
       * Additional runs retired atomically by this start — completed runs
       * whose occurrences do not overlap the newly starting plan end when
       * the next plan starts (TB-40). `endTarget` is the legacy singular
       * spelling; both are normalized into one list.
       */
      endTargets?: ExecutionRunRef[]
      endedAt?: string
    }
  | {
      type: 'end'
      target: ExecutionRunRef
      endedAt: string
    }
  | {
      type: 'auto-end'
      target: ExecutionRunRef
      observedAt: string
    }
  | {
      type: 'owner-patch'
      target: ExecutionRunRef
      patch: ExecutionOwnerPatch
      /**
       * Ownership epoch the patch was written against. Missing means a
       * legacy entry, which only ever saw epoch-0 owners — the apply logic
       * normalizes both sides through executionOwnerGeneration, so exact
       * equality is the universal fence.
       */
      generation?: number
    }
  | {
      type: 'transfer-owner'
      target: ExecutionRunRef
      owner: ExecutionTransferOwner
      /**
       * Ownership epoch the transferring device observed when the user
       * acted. The commit only applies while the epoch is unchanged; a
       * retry finding its own commit already applied is a no-op, and an
       * epoch that moved past it can never rewind newer ownership.
       */
      baseGeneration?: number
      disabledAlarmKeys?: string[]
      muteAllForRun?: boolean
    }

export type ExecutionTransitionResult = {
  outcome: 'committed' | 'noop' | 'conflict'
  state: ExecutionStateSnapshot
  /** Fragment revision read inside this transaction before applying the transition. */
  initialRevision: number
  reason?: string
  /**
   * Whether the transaction wrote reconciliation/migration state, including
   * when the requested transition conflicted or no-op'd.
   */
  writeCommitted?: boolean
}

function executionDocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid, 'fragments', EXECUTION_FRAGMENT)
}

function executionV2DocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid, 'fragments', EXECUTION_V2_FRAGMENT)
}

function userDocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid)
}

export function newExecutionRunId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function legacyExecutionRunId(
  groupId: string,
  ownerDeviceId: string,
  startedAt: string,
): string {
  // Deterministic compatibility id for runs that predate generated run ids.
  // Keep it inside the backend's safe id charset ([A-Za-z0-9_-]) — the raw
  // group/device ids are retained on the run ref itself, not packed into a
  // separator-delimited id that would need parsing later.
  const input = `${groupId}\u0000${ownerDeviceId}\u0000${startedAt}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `legacy-${hash.toString(36)}-${Date.parse(startedAt).toString(36)}`
}

export function executionRefForRun(run: ExecutionActiveRun): ExecutionRunRef {
  return {
    runId: run.runId,
    groupId: run.groupId,
    ownerDeviceId: run.owner.deviceId,
    startedAt: run.owner.startedAt,
  }
}

export function sameExecutionRun(
  a: ExecutionRunRef | ExecutionActiveRun | null | undefined,
  b: ExecutionRunRef | ExecutionActiveRun | null | undefined,
): boolean {
  if (!a || !b) return false
  const aRunId = 'runId' in a ? a.runId : undefined
  const bRunId = 'runId' in b ? b.runId : undefined
  return Boolean(aRunId && bRunId && aRunId === bRunId)
}

function normalizeRunRef(raw: unknown): ExecutionRunRef | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionRunRef>
  if (
    typeof value.groupId !== 'string' ||
    !value.groupId ||
    typeof value.ownerDeviceId !== 'string' ||
    !value.ownerDeviceId ||
    typeof value.startedAt !== 'string' ||
    Number.isNaN(Date.parse(value.startedAt))
  ) {
    return null
  }
  return {
    runId:
      typeof value.runId === 'string' && value.runId
        ? value.runId
        : legacyExecutionRunId(value.groupId, value.ownerDeviceId, value.startedAt),
    groupId: value.groupId,
    ownerDeviceId: value.ownerDeviceId,
    startedAt: value.startedAt,
  }
}

function normalizeActiveRun(raw: unknown): ExecutionActiveRun | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { groupId?: unknown; owner?: unknown; runId?: unknown }
  if (typeof value.groupId !== 'string' || !value.groupId) return null
  const owner = normalizeExecutionOwner(value.owner)
  if (!owner) return null
  return {
    runId:
      typeof value.runId === 'string' && value.runId
        ? value.runId
        : legacyExecutionRunId(value.groupId, owner.deviceId, owner.startedAt),
    groupId: value.groupId,
    owner,
  }
}

function normalizeEndFact(raw: unknown): ExecutionEndFact | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionEndFact>
  const ref = normalizeRunRef(value)
  if (
    !ref ||
    typeof value.endedAt !== 'string' ||
    Number.isNaN(Date.parse(value.endedAt))
  ) {
    return null
  }
  return { ...ref, endedAt: value.endedAt }
}

export function executionRunSortKey(run: ExecutionActiveRun): string {
  return `${run.owner.startedAt}${run.runId}`
}

function sortActiveRuns(runs: ExecutionActiveRun[]): ExecutionActiveRun[] {
  return [...runs].sort((a, b) =>
    executionRunSortKey(a) < executionRunSortKey(b) ? -1 : 1,
  )
}

/** The legacy mirror always names the earliest-started live run. */
export function executionMirrorRun(
  activeRuns: ExecutionActiveRun[],
): ExecutionActiveRun | null {
  return sortActiveRuns(activeRuns)[0] ?? null
}

function normalizeActiveRuns(raw: unknown): ExecutionActiveRun[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const runs: ExecutionActiveRun[] = []
  for (const candidate of raw) {
    const run = normalizeActiveRun(candidate)
    if (!run || seen.has(run.runId)) continue
    seen.add(run.runId)
    runs.push(run)
  }
  return sortActiveRuns(runs)
}

function normalizeSnapshot(raw: unknown, exists: boolean): ExecutionStateSnapshot {
  if (!exists || !raw || typeof raw !== 'object') {
    return {
      exists,
      revision: 0,
      activeRuns: [],
      active: null,
      endFacts: [],
      mirrorWriteId: null,
      legacyRevision: null,
    }
  }
  const value = raw as {
    revision?: unknown
    active?: unknown
    activeRuns?: unknown
    endFacts?: unknown
    mirrorWriteId?: unknown
    legacyRevision?: unknown
  }
  const legacyActive = normalizeActiveRun(value.active)
  // `activeRuns` is the authoritative collection. Documents written by
  // single-run clients lack it entirely; importing the legacy slot keeps
  // their writes visible instead of dropping the run they know about.
  const activeRuns =
    value.activeRuns !== undefined
      ? normalizeActiveRuns(value.activeRuns)
      : legacyActive
        ? [legacyActive]
        : []
  return {
    exists,
    revision:
      typeof value.revision === 'number' && Number.isFinite(value.revision)
        ? Math.max(0, Math.floor(value.revision))
        : 0,
    activeRuns,
    active: executionMirrorRun(activeRuns),
    endFacts: Array.isArray(value.endFacts)
      ? value.endFacts
          .map(normalizeEndFact)
          .filter((fact): fact is ExecutionEndFact => fact != null)
      : [],
    mirrorWriteId:
      typeof value.mirrorWriteId === 'string' && value.mirrorWriteId
        ? value.mirrorWriteId
        : null,
    legacyRevision:
      typeof value.legacyRevision === 'number' &&
      Number.isFinite(value.legacyRevision)
        ? Math.max(0, Math.floor(value.legacyRevision))
        : null,
  }
}

export function legacyExecutionFromUserDoc(raw: unknown): ExecutionActiveRun | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as {
    executingGroupId?: unknown
    executionOwner?: unknown
    executionRunId?: unknown
  }
  if (
    typeof value.executingGroupId !== 'string' ||
    !value.executingGroupId
  ) {
    return null
  }
  const owner = normalizeExecutionOwner(value.executionOwner)
  if (!owner) return null
  return {
    runId:
      typeof value.executionRunId === 'string' && value.executionRunId
        ? value.executionRunId
        : legacyExecutionRunId(
            value.executingGroupId,
            owner.deviceId,
            owner.startedAt,
          ),
    groupId: value.executingGroupId,
    owner,
  }
}

function legacyMirrorSnapshotFromUserDoc(raw: unknown): ExecutionStateSnapshot {
  const active = legacyExecutionFromUserDoc(raw)
  const value = raw && typeof raw === 'object'
    ? raw as { executionMirrorWriteId?: unknown; executionMirrorRevision?: unknown }
    : null
  return {
    exists: true,
    revision:
      typeof value?.executionMirrorRevision === 'number' &&
      Number.isFinite(value.executionMirrorRevision)
        ? Math.max(0, Math.floor(value.executionMirrorRevision))
        : 0,
    activeRuns: active ? [active] : [],
    active,
    endFacts: [],
    mirrorWriteId:
      typeof value?.executionMirrorWriteId === 'string' &&
      value.executionMirrorWriteId
        ? value.executionMirrorWriteId
        : null,
    legacyRevision: null,
  }
}

export function subscribeExecutionState(
  uid: string,
  onData: (snapshot: ExecutionStateSnapshot) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  let legacyRaw: unknown
  let legacyExists = false
  let legacySeen = false
  let v2Raw: unknown
  let v2Exists = false
  let v2Seen = false
  const emit = () => {
    if (!legacySeen || !v2Seen) return
    const legacy = normalizeSnapshot(legacyRaw, legacyExists)
    const v2 = normalizeSnapshot(v2Raw, v2Exists)
    onData(v2.exists ? v2 : legacy)
  }
  const handleError = (err: unknown) =>
    onError(err instanceof Error ? err : new Error(String(err)))
  const unsubscribeLegacy = onSnapshot(
    executionDocRef(uid),
    (snap) => {
      legacyRaw = snap.data()
      legacyExists = snap.exists()
      legacySeen = true
      emit()
    },
    handleError,
  )
  const unsubscribeV2 = onSnapshot(
    executionV2DocRef(uid),
    (snap) => {
      v2Raw = snap.data()
      v2Exists = snap.exists()
      v2Seen = true
      emit()
    },
    handleError,
  )
  return () => {
    unsubscribeLegacy()
    unsubscribeV2()
  }
}

function upsertEndFact(
  facts: ExecutionEndFact[],
  fact: ExecutionEndFact,
): ExecutionEndFact[] {
  return [
    ...facts.filter((candidate) => !sameExecutionRun(candidate, fact)),
    fact,
  ].slice(-MAX_END_FACTS)
}

/**
 * Owner-control fields a legacy mirror write can change independently of
 * the run's identity or ownership epoch. Returns null when the mirrored
 * owner carries no semantic difference.
 */
export function executionOwnerMirrorPatch(
  current: ExecutionOwner,
  mirrored: ExecutionOwner,
): ExecutionOwnerPatch | null {
  const patch: ExecutionOwnerPatch = {}
  if (
    mirrored.alarmDelivery &&
    (mirrored.alarmDelivery !== current.alarmDelivery ||
      mirrored.deliveryUpdatedAt !== current.deliveryUpdatedAt)
  ) {
    patch.alarmDelivery = mirrored.alarmDelivery
    patch.deliveryUpdatedAt = mirrored.deliveryUpdatedAt
  }
  const currentDisabled = current.disabledAlarmKeys ?? []
  const mirroredDisabled = mirrored.disabledAlarmKeys ?? []
  if (JSON.stringify(currentDisabled) !== JSON.stringify(mirroredDisabled)) {
    patch.disabledAlarmKeys = [...mirroredDisabled]
  }
  if ((current.muteAllForRun === true) !== (mirrored.muteAllForRun === true)) {
    patch.muteAllForRun = mirrored.muteAllForRun === true
  }
  return Object.keys(patch).length > 0 ? patch : null
}

function sameExecutionMirrorOwnerState(
  current: ExecutionOwner,
  mirrored: ExecutionOwner,
): boolean {
  return (
    current.deviceId === mirrored.deviceId &&
    current.platform === mirrored.platform &&
    current.label === mirrored.label &&
    executionOwnerGeneration(current) === executionOwnerGeneration(mirrored) &&
    executionOwnerMirrorPatch(current, mirrored) == null
  )
}

export function patchExecutionOwner(
  owner: ExecutionOwner,
  patch: ExecutionOwnerPatch,
): ExecutionOwner {
  const next: ExecutionOwner = { ...owner }
  if (patch.alarmDelivery) {
    next.alarmDelivery = patch.alarmDelivery
    next.deliveryUpdatedAt =
      patch.deliveryUpdatedAt ?? new Date().toISOString()
  }
  if (patch.disabledAlarmKeys) {
    if (patch.disabledAlarmKeys.length > 0) {
      next.disabledAlarmKeys = [...patch.disabledAlarmKeys]
    } else {
      delete next.disabledAlarmKeys
    }
  }
  if (patch.muteAllForRun === true) next.muteAllForRun = true
  if (patch.muteAllForRun === false) delete next.muteAllForRun
  return next
}

function sameLegacyRunTriple(
  a: ExecutionActiveRun,
  b: ExecutionActiveRun,
): boolean {
  return (
    a.groupId === b.groupId &&
    a.owner.deviceId === b.owner.deviceId &&
    a.owner.startedAt === b.owner.startedAt
  )
}

/**
 * Legacy run identity before run ids was the group/device/start triple.
 * Current legacy clients preserve the stable run id across ownership
 * transfer, so accept that stronger identity even when the owner device
 * changed; fall back to the triple for pre-run-id mirror writes.
 */
export function sameLegacyExecutionRunIdentity(
  a: ExecutionActiveRun,
  b: ExecutionActiveRun,
): boolean {
  if (
    a.runId === b.runId &&
    a.groupId === b.groupId &&
    a.owner.startedAt === b.owner.startedAt
  ) {
    return true
  }
  if (!sameLegacyRunTriple(a, b)) return false
  const legacyId = legacyExecutionRunId(
    a.groupId,
    a.owner.deviceId,
    a.owner.startedAt,
  )
  // The triple is only a compatibility fallback for records whose missing
  // run id was deterministically reconstructed. Two different writer-generated
  // random ids remain distinct runs even if their legacy triples collide.
  return a.runId === legacyId || b.runId === legacyId
}

/**
 * Preserve a legacy run id when it can be the id generated by the legacy
 * writer. Very old mirror writers can instead leave a dead run's stale id
 * beside replacement metadata; because run ids are immutable, a group or
 * run-start mismatch proves that collision and falls back to the
 * deterministic legacy triple id.
 */
export function trustedLegacyImportedRun(
  run: ExecutionActiveRun,
  activeRuns: ExecutionActiveRun[],
  endFacts: ExecutionEndFact[],
): ExecutionActiveRun {
  const conflictsWithActive = activeRuns.some(
    (candidate) =>
      candidate.runId === run.runId &&
      (candidate.groupId !== run.groupId ||
        candidate.owner.startedAt !== run.owner.startedAt),
  )
  const conflictsWithEndFact = endFacts.some(
    (fact) =>
      fact.runId === run.runId &&
      (fact.groupId !== run.groupId || fact.startedAt !== run.owner.startedAt),
  )
  if (!conflictsWithActive && !conflictsWithEndFact) return run
  return {
    ...run,
    runId: legacyExecutionRunId(
      run.groupId,
      run.owner.deviceId,
      run.owner.startedAt,
    ),
  }
}

/**
 * Fold one overwritten legacy fragment into the authoritative v2 state.
 * Legacy clients can only express the earliest mirrored run; concurrent
 * runs absent from that mirror are preserved rather than treated as ended.
 */
function reconcileLegacyFragmentState(
  activeRunsInput: ExecutionActiveRun[],
  endFactsInput: ExecutionEndFact[],
  legacySnapshot: ExecutionStateSnapshot,
): {
  activeRuns: ExecutionActiveRun[]
  endFacts: ExecutionEndFact[]
  changed: boolean
} {
  let activeRuns = [...activeRunsInput]
  let endFacts = [...endFactsInput]
  let changed = false

  for (const fact of legacySnapshot.endFacts) {
    if (!endFacts.some((candidate) => sameExecutionRun(candidate, fact))) {
      endFacts = upsertEndFact(endFacts, fact)
      changed = true
    }
  }

  const retireMirror = (mirror: ExecutionActiveRun) => {
    const mirrorRef = executionRefForRun(mirror)
    const legacyFact = legacySnapshot.endFacts.find((fact) =>
      sameExecutionRun(fact, mirrorRef),
    ) ?? legacySnapshot.endFacts.find(
      (fact) =>
        fact.groupId === mirror.groupId &&
        fact.ownerDeviceId === mirror.owner.deviceId &&
        fact.startedAt === mirror.owner.startedAt,
    )
    if (!endFacts.some((fact) => sameExecutionRun(fact, mirrorRef))) {
      endFacts = upsertEndFact(endFacts, {
        ...mirrorRef,
        endedAt: legacyFact?.endedAt ?? new Date().toISOString(),
      })
      changed = true
    }
    if (activeRuns.some((run) => sameExecutionRun(run, mirrorRef))) {
      activeRuns = activeRuns.filter(
        (run) => !sameExecutionRun(run, mirrorRef),
      )
      changed = true
    }
  }

  const mirror = executionMirrorRun(activeRuns)
  const legacyRun = legacySnapshot.active
  const importedLegacyRun = legacyRun
    ? trustedLegacyImportedRun(legacyRun, activeRuns, endFacts)
    : null
  if (!legacyRun || !importedLegacyRun) {
    if (mirror) retireMirror(mirror)
    return { activeRuns: sortActiveRuns(activeRuns), endFacts, changed }
  }

  const sameMirror = mirror != null && sameLegacyExecutionRunIdentity(mirror, importedLegacyRun)
  if (!mirror) {
    const existing = activeRuns.find((run) => sameLegacyExecutionRunIdentity(run, importedLegacyRun))
    if (!existing) {
      activeRuns.push(importedLegacyRun)
      changed = true
    }
  } else if (!sameMirror) {
    retireMirror(mirror)
    const existing = activeRuns.find((run) => sameLegacyExecutionRunIdentity(run, importedLegacyRun))
    if (!existing) {
      activeRuns.push(importedLegacyRun)
      changed = true
    }
  }

  activeRuns = sortActiveRuns(activeRuns)
  const target = activeRuns.find((run) => sameLegacyExecutionRunIdentity(run, importedLegacyRun))
  if (target) {
    const ownershipChanged =
      target.owner.deviceId !== legacyRun.owner.deviceId ||
      target.owner.platform !== legacyRun.owner.platform ||
      target.owner.label !== legacyRun.owner.label ||
      executionOwnerGeneration(target.owner) !==
        executionOwnerGeneration(legacyRun.owner)
    if (ownershipChanged) {
      // A legacy ownership transfer rewrites the owner record in place. Use
      // the transferred record wholesale so absent alarm-delivery/control
      // fields are cleared rather than surviving through an object spread.
      activeRuns = activeRuns.map((run) =>
        run === target ? { ...run, owner: legacyRun.owner } : run,
      )
      changed = true
    } else {
      const patch = executionOwnerMirrorPatch(target.owner, legacyRun.owner)
      if (patch) {
        activeRuns = activeRuns.map((run) =>
          run === target ? { ...run, owner: patchExecutionOwner(run.owner, patch) } : run,
        )
        changed = true
      }
    }
  }

  return { activeRuns, endFacts, changed }
}

function serializeState(
  state: ExecutionStateSnapshot,
  updatedAt: string,
  revision = state.revision,
) {
  return {
    schemaVersion: 1,
    revision,
    activeRuns: state.activeRuns,
    active: executionMirrorRun(state.activeRuns),
    endFacts: state.endFacts,
    updatedAt,
  }
}

function serializeV2State(state: ExecutionStateSnapshot, updatedAt: string) {
  return {
    ...serializeState(state, updatedAt),
    schemaVersion: 2,
    mirrorWriteId: state.mirrorWriteId,
    legacyRevision: state.legacyRevision,
  }
}

type AutoEndValidation =
  | { ok: true; deadlineAt: number }
  | { ok: false; reason: string }

/**
 * Recompute auto-end eligibility from the user document read inside the
 * execution transaction. The observer's local plan/settings are only a
 * hint; this check is the authority that lets a stale notice no-op.
 */
export function validateExecutionAutoEnd(
  userDoc: unknown,
  target: ExecutionRunRef,
  nowMs: number,
  otherActiveRuns: Array<Pick<ExecutionActiveRun, 'groupId'>> = [],
): AutoEndValidation {
  if (!userDoc || typeof userDoc !== 'object') {
    return { ok: false, reason: 'auto-end-user-document-missing' }
  }
  const value = userDoc as { plan?: unknown; settings?: unknown }
  const plan = migratePlan(value.plan)
  if (!plan) return { ok: false, reason: 'auto-end-plan-invalid' }
  const group = plan.groups.find((candidate) => candidate.id === target.groupId)
  if (!group) return { ok: false, reason: 'auto-end-group-missing' }
  const deadlineAt = executionAutoEndAt(
    group,
    executionAutoEndAfterMs(normalizeUserSettings(value.settings)),
  )
  if (deadlineAt == null) {
    return { ok: false, reason: 'auto-end-no-active-blocks' }
  }
  if (nowMs >= deadlineAt) {
    return { ok: true, deadlineAt }
  }

  // TB-40 overlap rule: when a completed run's blocks overlap another
  // active run, it may linger only fifteen minutes past completion. The
  // transaction validates against the currently active collection rather
  // than trusting the observer that queued the notice.
  const completedAt = executionAutoEndAt(group, 0)
  const overlapDeadlineAt =
    completedAt == null ? null : completedAt + 15 * 60_000
  if (overlapDeadlineAt != null && nowMs >= overlapDeadlineAt) {
    const targetSpan = executionActiveSpan(group)
    const overlapsActiveRun = Boolean(
      targetSpan &&
        otherActiveRuns.some((run) => {
          if (run.groupId === target.groupId) return false
          const otherGroup = plan.groups.find(
            (candidate) => candidate.id === run.groupId,
          )
          if (!otherGroup) return false
          const otherSpan = executionActiveSpan(otherGroup)
          return Boolean(
            otherSpan && executionSpansOverlap(targetSpan, otherSpan),
          )
        }),
    )
    if (overlapsActiveRun) {
      return { ok: true, deadlineAt: overlapDeadlineAt }
    }
  }
  return { ok: false, reason: 'auto-end-not-due' }
}

/**
 * Apply run-only cleanup to the exact plan object read in the transaction,
 * preserving unrelated fields instead of replacing the document from a
 * stale editing buffer. Only the current grouped plan shape can be patched;
 * legacy shapes are left untouched because their generated group ids cannot
 * be matched safely back to the stored run.
 */
export function applyExecutionRunCleanupToPlan(
  rawPlan: unknown,
  groupId: string,
  options: { collapseGroup?: boolean } = {},
): { plan: unknown; changed: boolean } {
  if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) {
    return { plan: rawPlan, changed: false }
  }
  const container = rawPlan as Record<string, unknown>
  if (!Array.isArray(container.groups)) {
    return { plan: rawPlan, changed: false }
  }

  let changed = false
  const groups = container.groups.map((rawGroup) => {
    if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
      return rawGroup
    }
    const source = rawGroup as Record<string, unknown>
    if (source.id !== groupId) return rawGroup

    let groupChanged = false
    const group: Record<string, unknown> = { ...source }
    if ('intendedEndAt' in group) {
      delete group.intendedEndAt
      groupChanged = true
    }
    if (options.collapseGroup === true && group.enabled !== false) {
      group.enabled = false
      groupChanged = true
    }
    if (Array.isArray(group.tasks)) {
      let tasksChanged = false
      const tasks = group.tasks.map((rawTask) => {
        if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) {
          return rawTask
        }
        const task = rawTask as Record<string, unknown>
        if (task.done !== true) return rawTask
        const next = { ...task }
        delete next.done
        tasksChanged = true
        return next
      })
      if (tasksChanged) {
        group.tasks = tasks
        groupChanged = true
      }
    }
    if (!groupChanged) return rawGroup
    changed = true
    return group
  })

  if (!changed) return { plan: rawPlan, changed: false }
  return { plan: { ...container, groups }, changed: true }
}

/**
 * Commit one execution transition atomically with its compatibility mirror.
 * The fragment is authoritative for new clients; the main user document is
 * updated in the same transaction so older clients still see execution state.
 */
export async function commitExecutionTransition(
  uid: string,
  transition: ExecutionTransition,
): Promise<ExecutionTransitionResult> {
  return runTransaction(getFirestoreDb(), async (transaction) => {
    const fragmentRef = executionDocRef(uid)
    const v2Ref = executionV2DocRef(uid)
    const userRef = userDocRef(uid)
    const fragmentSnap = await transaction.get(fragmentRef)
    const v2Snap = await transaction.get(v2Ref)
    const userSnap = await transaction.get(userRef)
    const fragmentExists = fragmentSnap.exists()
    const v2Exists = v2Snap.exists()
    const fragmentSnapshot = normalizeSnapshot(fragmentSnap.data(), fragmentExists)
    const v2Snapshot = normalizeSnapshot(v2Snap.data(), v2Exists)
    const initial: ExecutionStateSnapshot = v2Exists
      ? v2Snapshot
      : fragmentExists
        ? fragmentSnapshot
        : (() => {
            const legacy = legacyExecutionFromUserDoc(
              userSnap.exists() ? userSnap.data() : null,
            )
            return {
              exists: false,
              revision: 0,
              activeRuns: legacy ? [legacy] : [],
              active: legacy,
              endFacts: [],
              mirrorWriteId: null,
              legacyRevision: null,
            }
          })()

    let activeRuns = initial.activeRuns
    let endFacts = initial.endFacts
    let semanticChanged = false
    let reconciliationChanged = false
    let conflict: string | null = null
    let cleanup: { groupId: string; collapseGroup: boolean } | null = null
    const userData = userSnap.exists() ? userSnap.data() : null

    // A legacy client cannot write the v2 fragment. Its overwrite is instead
    // visible here as a primary-fragment revision ahead of the revision last
    // synchronized into v2. Fold that single-run mirror change into the
    // authoritative state before applying the current transition; otherwise
    // the repair write below would erase the user's end/start/control edit.
    const synchronizedLegacyRevision =
      initial.legacyRevision ?? initial.revision
    if (
      v2Exists &&
      fragmentExists &&
      fragmentSnapshot.revision !== synchronizedLegacyRevision
    ) {
      const reconciled = reconcileLegacyFragmentState(
        activeRuns,
        endFacts,
        fragmentSnapshot,
      )
      activeRuns = reconciled.activeRuns
      endFacts = reconciled.endFacts
      semanticChanged ||= reconciled.changed
      reconciliationChanged ||= reconciled.changed
    }

    // Mirror-only legacy clients predate the execution fragment altogether.
    // They merge-write the user document without touching the unknown write
    // id, so matching ids plus divergent execution content are positive proof
    // of a direct legacy mirror write inside this transaction's read set.
    // Fold it in before this transaction rewrites the mirror; listener-side
    // imports alone are too late when an independent device commits first.
    const mirrorSnapshot = legacyMirrorSnapshotFromUserDoc(userData)
    const fragmentLegacyRun = fragmentSnapshot.active
    const mirrorRun = mirrorSnapshot.active
    const mirrorDuplicatesFragmentOverwrite =
      fragmentLegacyRun == null || mirrorRun == null
        ? fragmentLegacyRun == null && mirrorRun == null
        : sameLegacyExecutionRunIdentity(fragmentLegacyRun, mirrorRun) &&
          sameExecutionMirrorOwnerState(fragmentLegacyRun.owner, mirrorRun.owner)
    const fragmentOverwriteReconciled =
      v2Exists &&
      fragmentExists &&
      fragmentSnapshot.revision !== synchronizedLegacyRevision
    if (
      initial.mirrorWriteId != null &&
      mirrorSnapshot.mirrorWriteId === initial.mirrorWriteId &&
      !(fragmentOverwriteReconciled && mirrorDuplicatesFragmentOverwrite)
    ) {
      const reconciled = reconcileLegacyFragmentState(
        activeRuns,
        endFacts,
        mirrorSnapshot,
      )
      activeRuns = reconciled.activeRuns
      endFacts = reconciled.endFacts
      semanticChanged ||= reconciled.changed
      reconciliationChanged ||= reconciled.changed
    }

    if (transition.type === 'end') {
      const hadFact = endFacts.some((fact) =>
        sameExecutionRun(fact, transition.target),
      )
      if (!hadFact) {
        endFacts = upsertEndFact(endFacts, {
          ...transition.target,
          endedAt: transition.endedAt,
        })
        semanticChanged = true
      }
      if (activeRuns.some((run) => sameExecutionRun(run, transition.target))) {
        activeRuns = activeRuns.filter(
          (run) => !sameExecutionRun(run, transition.target),
        )
        semanticChanged = true
      }
    } else if (transition.type === 'auto-end') {
      const hadFact = endFacts.some((fact) =>
        sameExecutionRun(fact, transition.target),
      )
      const targetActive = activeRuns.some((run) =>
        sameExecutionRun(run, transition.target),
      )
      if (hadFact) {
        if (targetActive) {
          activeRuns = activeRuns.filter(
            (run) => !sameExecutionRun(run, transition.target),
          )
          semanticChanged = true
          cleanup = { groupId: transition.target.groupId, collapseGroup: true }
        }
      } else if (!targetActive) {
        // Remote state wins: the run already ended. This is an idempotent
        // no-op rather than a user-visible conflict.
      } else {
        const validation = validateExecutionAutoEnd(
          userData,
          transition.target,
          Date.now(),
          activeRuns.filter(
            (run) => !sameExecutionRun(run, transition.target),
          ),
        )
        if (!validation.ok) {
          conflict = validation.reason
        } else {
          endFacts = upsertEndFact(endFacts, {
            ...transition.target,
            endedAt: new Date().toISOString(),
          })
          activeRuns = activeRuns.filter(
            (run) => !sameExecutionRun(run, transition.target),
          )
          semanticChanged = true
          cleanup = { groupId: transition.target.groupId, collapseGroup: true }
        }
      }
    } else if (transition.type === 'start') {
      const endTargets: ExecutionRunRef[] = [
        ...(transition.endTarget ? [transition.endTarget] : []),
        ...(transition.endTargets ?? []),
      ]
      const alreadyActive = activeRuns.some((run) =>
        sameExecutionRun(run, transition.run),
      )
      const targetsAllRetired = endTargets.every((target) =>
        endFacts.some((fact) => sameExecutionRun(fact, target)),
      )
      if (endFacts.some((fact) => sameExecutionRun(fact, transition.run))) {
        conflict = 'run-already-ended'
      } else if (alreadyActive && targetsAllRetired) {
        // Idempotent retry of a start that already committed.
      } else if (transition.baseRevision !== initial.revision) {
        conflict = 'execution-revision-conflict'
      } else {
        for (const target of endTargets) {
          endFacts = upsertEndFact(endFacts, {
            ...target,
            endedAt: transition.endedAt ?? new Date().toISOString(),
          })
        }
        activeRuns = [
          ...activeRuns.filter(
            (run) =>
              !endTargets.some((target) => sameExecutionRun(run, target)) &&
              !sameExecutionRun(run, transition.run),
          ),
          transition.run,
        ].sort((a, b) =>
          executionRunSortKey(a) < executionRunSortKey(b) ? -1 : 1,
        )
        semanticChanged = true
      }
    } else if (transition.type === 'transfer-owner') {
      const targetRun = activeRuns.find(
        (run) =>
          sameExecutionRun(run, transition.target) &&
          run.groupId === transition.target.groupId &&
          run.owner.startedAt === transition.target.startedAt,
      )
      if (!targetRun) {
        conflict = 'execution-run-mismatch'
      } else {
        const nextOwner = executionOwnerAfterTransfer(
          targetRun.owner,
          transition.owner,
          transition,
        )
        const baseGeneration = executionOwnerGeneration({
          generation: transition.baseGeneration,
        })
        const currentGeneration = executionOwnerGeneration(targetRun.owner)
        const transferAlreadyApplied =
          targetRun.owner.deviceId === nextOwner.deviceId &&
          targetRun.owner.platform === nextOwner.platform &&
          targetRun.owner.startedAt === nextOwner.startedAt &&
          currentGeneration === baseGeneration + 1
        if (transferAlreadyApplied) {
          // Retried after the commit but possibly after the new owner already
          // published delivery/control state: do not rewind that state.
        } else if (currentGeneration > baseGeneration + 1) {
          // The ownership epoch moved at least two transfers past the one
          // this entry was written against. Either this transfer already
          // applied and the chain moved on (A→B→A), or several competing
          // transfers settled without it — reapplying would rewind newer
          // ownership either way, so the stale entry drops silently.
        } else if (
          currentGeneration !== baseGeneration ||
          targetRun.owner.deviceId !== transition.target.ownerDeviceId
        ) {
          // Exactly one epoch ahead means a single competing transfer won
          // the race this entry lost; matching epoch with a different owner
          // device is defensive (epochs change exactly when ownership does).
          conflict = 'execution-owner-conflict'
        } else {
          activeRuns = activeRuns.map((run) =>
            run === targetRun ? { ...run, owner: nextOwner } : run,
          )
          semanticChanged = true
        }
      }
    } else {
      const patchTarget = activeRuns.find(
        (run) =>
          sameExecutionRun(run, transition.target) &&
          // Owner patches are written by the owner device about itself, inside
          // one ownership epoch. The exact generation match is the fence: a
          // patch delayed past a transfer stays stale even when ownership
          // round-trips back to the same device (A→B→A), because the epoch
          // advanced on every transfer. The device-id check remains as the
          // first line for legacy entries and as cheap short-circuit.
          run.owner.deviceId === transition.target.ownerDeviceId &&
          executionOwnerGeneration(run.owner) ===
            executionOwnerGeneration({ generation: transition.generation }),
      )
      if (patchTarget) {
        const nextOwner = patchExecutionOwner(patchTarget.owner, transition.patch)
        if (JSON.stringify(nextOwner) !== JSON.stringify(patchTarget.owner)) {
          activeRuns = activeRuns.map((run) =>
            run === patchTarget ? { ...run, owner: nextOwner } : run,
          )
          semanticChanged = true
        }
      }
    }

    let next: ExecutionStateSnapshot = {
      exists: true,
      revision: initial.revision + (semanticChanged ? 1 : 0),
      activeRuns,
      active: executionMirrorRun(activeRuns),
      endFacts,
      mirrorWriteId: initial.mirrorWriteId,
      legacyRevision: initial.legacyRevision ?? synchronizedLegacyRevision,
    }

    const fragmentData = fragmentSnap.data() as { activeRuns?: unknown } | undefined
    const fragmentMissingRuns =
      fragmentExists && !Array.isArray(fragmentData?.activeRuns)
    // Conflict only rejects the requested transition. Reconciliation is
    // independent evidence repair and must still commit; otherwise a
    // conflicting local entry could erase the legacy write it was used to
    // detect. Schema/migration repair alone still waits for a clean write.
    const repairNeeded = !fragmentExists || !v2Exists || fragmentMissingRuns
    const writeCommitted = conflict
      ? reconciliationChanged
      : semanticChanged || repairNeeded
    if (writeCommitted) {
      const nextLegacyRevision = fragmentSnapshot.revision + 1
      next = {
        ...next,
        mirrorWriteId: newExecutionRunId(),
        legacyRevision: nextLegacyRevision,
      }
      const updatedAt = new Date().toISOString()
      transaction.set(
        fragmentRef,
        serializeState(next, updatedAt, nextLegacyRevision),
      )
      transaction.set(v2Ref, serializeV2State(next, updatedAt))
      const mirror: Record<string, unknown> = {
        executingGroupId: next.active?.groupId ?? null,
        executionMirrorRevision: next.revision,
        executionMirrorWriteId: next.mirrorWriteId,
        updatedAt,
      }
      if (cleanup && userData && typeof userData === 'object') {
        const cleaned = applyExecutionRunCleanupToPlan(
          (userData as { plan?: unknown }).plan,
          cleanup.groupId,
          { collapseGroup: cleanup.collapseGroup },
        )
        if (cleaned.changed) mirror.plan = cleaned.plan
      }
      if (next.active) {
        mirror.executionOwner = next.active.owner
        mirror.executionRunId = next.active.runId
      } else {
        mirror.executionOwner = deleteField()
        mirror.executionRunId = deleteField()
      }
      transaction.set(userRef, mirror, { merge: true })
    }

    return {
      outcome: conflict
        ? 'conflict'
        : semanticChanged
          ? 'committed'
          : 'noop',
      state: next,
      initialRevision: initial.revision,
      ...(conflict ? { reason: conflict } : {}),
      writeCommitted,
    }
  })
}
