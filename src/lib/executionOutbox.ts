import type {
  ExecutionActiveRun,
  ExecutionOwnerPatch,
  ExecutionRunRef,
  ExecutionTransferOwner,
  ExecutionTransition,
} from './executionSync'
import { normalizeExecutionOwner } from './userDataSync'

const STORAGE_KEY = 'time-block:execution-outbox:v1'
const MAX_ENTRIES = 20

export type ExecutionOutboxEntry = ExecutionTransition & {
  id: string
  uid: string
  createdAt: string
}

function validRef(raw: unknown): ExecutionRunRef | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionRunRef>
  if (
    typeof value.runId !== 'string' ||
    !value.runId ||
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
    runId: value.runId,
    groupId: value.groupId,
    ownerDeviceId: value.ownerDeviceId,
    startedAt: value.startedAt,
  }
}

function validRun(raw: unknown): ExecutionActiveRun | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { runId?: unknown; groupId?: unknown; owner?: unknown }
  if (
    typeof value.runId !== 'string' ||
    !value.runId ||
    typeof value.groupId !== 'string' ||
    !value.groupId
  ) {
    return null
  }
  const owner = normalizeExecutionOwner(value.owner)
  if (!owner) return null
  return { runId: value.runId, groupId: value.groupId, owner }
}

function validPatch(raw: unknown): ExecutionOwnerPatch | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as ExecutionOwnerPatch
  const patch: ExecutionOwnerPatch = {}
  if (value.alarmDelivery) patch.alarmDelivery = value.alarmDelivery
  if (
    typeof value.deliveryUpdatedAt === 'string' &&
    !Number.isNaN(Date.parse(value.deliveryUpdatedAt))
  ) {
    patch.deliveryUpdatedAt = value.deliveryUpdatedAt
  }
  if (Array.isArray(value.disabledAlarmKeys)) {
    patch.disabledAlarmKeys = value.disabledAlarmKeys.filter(
      (key): key is string => typeof key === 'string' && key.length > 0,
    )
  }
  if (typeof value.muteAllForRun === 'boolean') {
    patch.muteAllForRun = value.muteAllForRun
  }
  return patch
}


function validTransferOwner(raw: unknown): ExecutionTransferOwner | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionTransferOwner>
  if (
    typeof value.deviceId !== 'string' ||
    !value.deviceId ||
    (value.platform !== 'ios' && value.platform !== 'web') ||
    typeof value.label !== 'string' ||
    !value.label
  ) {
    return null
  }
  return {
    deviceId: value.deviceId,
    platform: value.platform,
    label: value.label,
  }
}

function validGeneration(raw: unknown): number | undefined {
  return typeof raw === 'number' &&
    Number.isFinite(raw) &&
    raw >= 0 &&
    Number.isInteger(raw)
    ? raw
    : undefined
}

function validEntry(raw: unknown): ExecutionOutboxEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionOutboxEntry>
  if (
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.uid !== 'string' ||
    !value.uid ||
    typeof value.createdAt !== 'string' ||
    Number.isNaN(Date.parse(value.createdAt))
  ) {
    return null
  }
  const base = {
    id: value.id,
    uid: value.uid,
    createdAt: value.createdAt,
  }
  if (value.type === 'end') {
    const target = validRef((value as { target?: unknown }).target)
    const endedAt = (value as { endedAt?: unknown }).endedAt
    if (
      !target ||
      typeof endedAt !== 'string' ||
      Number.isNaN(Date.parse(endedAt))
    ) {
      return null
    }
    return { ...base, type: 'end', target, endedAt }
  }
  if (value.type === 'auto-end') {
    const target = validRef((value as { target?: unknown }).target)
    const observedAt = (value as { observedAt?: unknown }).observedAt
    if (
      !target ||
      typeof observedAt !== 'string' ||
      Number.isNaN(Date.parse(observedAt))
    ) {
      return null
    }
    return { ...base, type: 'auto-end', target, observedAt }
  }
  if (value.type === 'start') {
    const run = validRun((value as { run?: unknown }).run)
    const endTargetRaw = (value as { endTarget?: unknown }).endTarget
    const endTarget = endTargetRaw ? validRef(endTargetRaw) : undefined
    const endTargetsRaw = (value as { endTargets?: unknown }).endTargets
    const endTargets = Array.isArray(endTargetsRaw)
      ? endTargetsRaw
          .map(validRef)
          .filter((target): target is ExecutionRunRef => target != null)
      : undefined
    const baseRevision = (value as { baseRevision?: unknown }).baseRevision
    if (
      !run ||
      typeof baseRevision !== 'number' ||
      !Number.isFinite(baseRevision) ||
      baseRevision < 0
    ) {
      return null
    }
    return {
      ...base,
      type: 'start',
      run,
      baseRevision,
      ...(endTarget ? { endTarget } : {}),
      ...(endTargets?.length ? { endTargets } : {}),
      ...(typeof (value as { endedAt?: unknown }).endedAt === 'string'
        ? { endedAt: (value as { endedAt?: string }).endedAt }
        : {}),
    }
  }
  if (value.type === 'owner-patch') {
    const target = validRef((value as { target?: unknown }).target)
    const patch = validPatch((value as { patch?: unknown }).patch)
    if (!target || !patch) return null
    const generation = validGeneration(
      (value as { generation?: unknown }).generation,
    )
    return {
      ...base,
      type: 'owner-patch',
      target,
      ...(generation !== undefined ? { generation } : {}),
      patch,
    }
  }
  if (value.type === 'transfer-owner') {
    const target = validRef((value as { target?: unknown }).target)
    const transferOwner = validTransferOwner((value as { owner?: unknown }).owner)
    if (!target || !transferOwner) return null
    const rawDisabledKeys = (value as { disabledAlarmKeys?: unknown })
      .disabledAlarmKeys
    const rawMuteAll = (value as { muteAllForRun?: unknown }).muteAllForRun
    if (
      (rawDisabledKeys !== undefined && !Array.isArray(rawDisabledKeys)) ||
      (rawMuteAll !== undefined && typeof rawMuteAll !== 'boolean')
    ) {
      return null
    }
    const disabledAlarmKeys = Array.isArray(rawDisabledKeys)
      ? rawDisabledKeys.filter(
          (key): key is string => typeof key === 'string' && key.length > 0,
        )
      : undefined
    const baseGeneration = validGeneration(
      (value as { baseGeneration?: unknown }).baseGeneration,
    )
    return {
      ...base,
      type: 'transfer-owner',
      target,
      owner: transferOwner,
      ...(baseGeneration !== undefined ? { baseGeneration } : {}),
      ...(disabledAlarmKeys !== undefined ? { disabledAlarmKeys } : {}),
      ...(rawMuteAll !== undefined ? { muteAllForRun: rawMuteAll } : {}),
    }
  }
  return null
}

export function loadExecutionOutbox(): ExecutionOutboxEntry[] {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(validEntry)
      .filter((entry): entry is ExecutionOutboxEntry => entry != null)
  } catch {
    return []
  }
}

function sameOutboxRef(a: ExecutionRunRef, b: ExecutionRunRef): boolean {
  return (
    a.runId === b.runId &&
    a.groupId === b.groupId &&
    a.ownerDeviceId === b.ownerDeviceId &&
    a.startedAt === b.startedAt
  )
}

function boundedOutboxEntries(entries: ExecutionOutboxEntry[]): ExecutionOutboxEntry[] {
  const bounded = [...entries]
  while (bounded.length > MAX_ENTRIES) {
    // Owner patches are the only routinely repetitive low-stakes entries.
    // Evict them before lifecycle transitions so a control/delivery burst
    // cannot push a start or end out of the durable queue.
    const patchIndex = bounded.findIndex((entry) => entry.type === 'owner-patch')
    if (patchIndex >= 0) bounded.splice(patchIndex, 1)
    else bounded.shift()
  }
  return bounded
}

export function saveExecutionOutbox(entries: ExecutionOutboxEntry[]): void {
  try {
    const bounded = boundedOutboxEntries(entries)
    if (bounded.length === 0) globalThis.localStorage.removeItem(STORAGE_KEY)
    else globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded))
  } catch {}
}

export function addExecutionOutboxEntry(
  entry: ExecutionOutboxEntry,
): ExecutionOutboxEntry[] {
  const loaded = loadExecutionOutbox().filter(
    (candidate) => candidate.id !== entry.id,
  )
  let insertIndex = loaded.length
  if (entry.type === 'owner-patch') {
    const pendingTransferIndex = loaded.findIndex(
      (candidate) =>
        candidate.type === 'transfer-owner' &&
        sameOutboxRef(candidate.target, entry.target) &&
        (candidate.baseGeneration ?? 0) === (entry.generation ?? 0),
    )
    if (pendingTransferIndex >= 0) insertIndex = pendingTransferIndex
  }

  const prior = insertIndex > 0 ? loaded[insertIndex - 1] : undefined
  const mergeWithPrior =
    entry.type === 'owner-patch' &&
    prior?.type === 'owner-patch' &&
    prior.uid === entry.uid &&
    sameOutboxRef(prior.target, entry.target) &&
    (prior.generation ?? 0) === (entry.generation ?? 0)

  let next: ExecutionOutboxEntry[]
  if (entry.type === 'owner-patch' && mergeWithPrior && prior?.type === 'owner-patch') {
    const existing = prior
    const priorPatchIndex = insertIndex - 1
    // Owner patches are declarative field updates. Coalescing only adjacent
    // patches prevents control bursts from filling the bounded queue without
    // moving them across lifecycle or transfer entries. The merged entry
    // keeps the newest id so an in-flight commit of the older id cannot
    // remove fields that were appended after that commit started.
    const merged: ExecutionOutboxEntry = {
      ...entry,
      patch: {
        ...(existing.type === 'owner-patch' ? existing.patch : {}),
        ...entry.patch,
      },
    }
    next = [
      ...loaded.slice(0, priorPatchIndex),
      merged,
      ...loaded.slice(priorPatchIndex + 1),
    ]
  } else {
    next = [
      ...loaded.slice(0, insertIndex),
      entry,
      ...loaded.slice(insertIndex),
    ]
  }
  saveExecutionOutbox(next)
  return next
}

export function removeExecutionOutboxEntry(id: string): ExecutionOutboxEntry[] {
  const next = loadExecutionOutbox().filter((entry) => entry.id !== id)
  saveExecutionOutbox(next)
  return next
}


/**
 * Rebase queued starts that are causally behind a just-committed outbox
 * entry. Persisting the rebase matters when the app closes or the network
 * fails after the first half of a quick start/start sequence has committed.
 */
export function rebaseExecutionOutboxStartsAfter(options: {
  uid: string
  afterEntryId: string
  baseRevision: number
}): void {
  const entries = loadExecutionOutbox()
  const afterIndex = entries.findIndex(
    (entry) => entry.id === options.afterEntryId,
  )
  if (afterIndex < 0) return
  let changed = false
  const next = entries.map((entry, index) => {
    if (
      index <= afterIndex ||
      entry.uid !== options.uid ||
      entry.type !== 'start' ||
      entry.baseRevision === options.baseRevision
    ) {
      return entry
    }
    changed = true
    return { ...entry, baseRevision: options.baseRevision }
  })
  if (changed) saveExecutionOutbox(next)
}

export function executionOutboxForUid(uid: string): ExecutionOutboxEntry[] {
  return loadExecutionOutbox().filter((entry) => entry.uid === uid)
}
