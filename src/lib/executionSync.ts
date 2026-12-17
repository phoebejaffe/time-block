import {
  deleteField,
  doc,
  onSnapshot,
  runTransaction,
  type Unsubscribe,
} from 'firebase/firestore'
import { getFirestoreDb } from './firebase'
import {
  normalizeExecutionOwner,
  type ExecutionOwner,
} from './userDataSync'

const EXECUTION_FRAGMENT = 'execution'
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
  active: ExecutionActiveRun | null
  endFacts: ExecutionEndFact[]
}

export type ExecutionOwnerPatch = {
  alarmDelivery?: ExecutionOwner['alarmDelivery']
  disabledAlarmKeys?: string[]
  muteAllForRun?: boolean
}

export type ExecutionTransition =
  | {
      type: 'start'
      run: ExecutionActiveRun
      baseRevision: number
      endTarget?: ExecutionRunRef
      endedAt?: string
    }
  | {
      type: 'end'
      target: ExecutionRunRef
      endedAt: string
    }
  | {
      type: 'owner-patch'
      target: ExecutionRunRef
      patch: ExecutionOwnerPatch
    }

export type ExecutionTransitionResult = {
  outcome: 'committed' | 'noop' | 'conflict'
  state: ExecutionStateSnapshot
  reason?: string
}

function executionDocRef(uid: string) {
  return doc(getFirestoreDb(), 'users', uid, 'fragments', EXECUTION_FRAGMENT)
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

function normalizeSnapshot(raw: unknown, exists: boolean): ExecutionStateSnapshot {
  if (!exists || !raw || typeof raw !== 'object') {
    return { exists, revision: 0, active: null, endFacts: [] }
  }
  const value = raw as {
    revision?: unknown
    active?: unknown
    endFacts?: unknown
  }
  return {
    exists,
    revision:
      typeof value.revision === 'number' && Number.isFinite(value.revision)
        ? Math.max(0, Math.floor(value.revision))
        : 0,
    active: normalizeActiveRun(value.active),
    endFacts: Array.isArray(value.endFacts)
      ? value.endFacts
          .map(normalizeEndFact)
          .filter((fact): fact is ExecutionEndFact => fact != null)
      : [],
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

export function subscribeExecutionState(
  uid: string,
  onData: (snapshot: ExecutionStateSnapshot) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    executionDocRef(uid),
    (snap) => onData(normalizeSnapshot(snap.data(), snap.exists())),
    (err) => onError(err instanceof Error ? err : new Error(String(err))),
  )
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

export function patchExecutionOwner(
  owner: ExecutionOwner,
  patch: ExecutionOwnerPatch,
): ExecutionOwner {
  const next: ExecutionOwner = { ...owner }
  if (patch.alarmDelivery) next.alarmDelivery = patch.alarmDelivery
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

function ownerPatchChanges(
  owner: ExecutionOwner,
  patch: ExecutionOwnerPatch,
): boolean {
  return JSON.stringify(patchExecutionOwner(owner, patch)) !== JSON.stringify(owner)
}

function serializeState(state: ExecutionStateSnapshot, updatedAt: string) {
  return {
    schemaVersion: 1,
    revision: state.revision,
    active: state.active,
    endFacts: state.endFacts,
    updatedAt,
  }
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
    const userRef = userDocRef(uid)
    const fragmentSnap = await transaction.get(fragmentRef)
    const userSnap = await transaction.get(userRef)
    const fragmentExists = fragmentSnap.exists()
    const initial: ExecutionStateSnapshot = fragmentExists
      ? normalizeSnapshot(fragmentSnap.data(), true)
      : {
          exists: false,
          revision: 0,
          active: legacyExecutionFromUserDoc(
            userSnap.exists() ? userSnap.data() : null,
          ),
          endFacts: [],
        }

    let active = initial.active
    let endFacts = initial.endFacts
    let semanticChanged = false
    let conflict: string | null = null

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
      if (active && sameExecutionRun(active, transition.target)) {
        active = null
        semanticChanged = true
      }
    } else if (transition.type === 'start') {
      const alreadyActive = active && sameExecutionRun(active, transition.run)
      const targetEndFactExists = transition.endTarget
        ? endFacts.some((fact) => sameExecutionRun(fact, transition.endTarget))
        : true
      if (endFacts.some((fact) => sameExecutionRun(fact, transition.run))) {
        conflict = 'run-already-ended'
      } else if (
        alreadyActive &&
        (!transition.endTarget || targetEndFactExists)
      ) {
        // Idempotent retry of a start that already committed.
      } else if (transition.baseRevision !== initial.revision) {
        conflict = 'execution-revision-conflict'
      } else {
        if (transition.endTarget) {
          endFacts = upsertEndFact(endFacts, {
            ...transition.endTarget,
            endedAt: transition.endedAt ?? new Date().toISOString(),
          })
        }
        active = transition.run
        semanticChanged = true
      }
    } else {
      if (active && sameExecutionRun(active, transition.target)) {
        const nextOwner = patchExecutionOwner(active.owner, transition.patch)
        if (ownerPatchChanges(active.owner, transition.patch)) {
          active = { ...active, owner: nextOwner }
          semanticChanged = true
        }
      }
    }

    const next: ExecutionStateSnapshot = {
      exists: true,
      revision: initial.revision + (semanticChanged ? 1 : 0),
      active,
      endFacts,
    }

    if (!conflict && (semanticChanged || !fragmentExists)) {
      const updatedAt = new Date().toISOString()
      transaction.set(fragmentRef, serializeState(next, updatedAt))
      const mirror: Record<string, unknown> = {
        executingGroupId: next.active?.groupId ?? null,
        executionMirrorRevision: next.revision,
        updatedAt,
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
      ...(conflict ? { reason: conflict } : {}),
    }
  })
}
