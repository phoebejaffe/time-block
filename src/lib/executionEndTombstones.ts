import type { ExecutionOwner } from './userDataSync'

const STORAGE_KEY = 'time-block:execution-end-tombstones:v1'
const MAX_TOMBSTONES = 20

export type ExecutionEndTombstone = {
  runId?: string
  groupId: string
  ownerDeviceId: string
  startedAt: string
  endedAt: string
}

function validTombstone(raw: unknown): ExecutionEndTombstone | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ExecutionEndTombstone>
  if (
    typeof value.groupId !== 'string' ||
    !value.groupId ||
    typeof value.ownerDeviceId !== 'string' ||
    !value.ownerDeviceId ||
    typeof value.startedAt !== 'string' ||
    !value.startedAt ||
    Number.isNaN(Date.parse(value.startedAt)) ||
    typeof value.endedAt !== 'string' ||
    !value.endedAt ||
    Number.isNaN(Date.parse(value.endedAt))
  ) {
    return null
  }
  return {
    ...(typeof value.runId === 'string' && value.runId
      ? { runId: value.runId }
      : {}),
    groupId: value.groupId,
    ownerDeviceId: value.ownerDeviceId,
    startedAt: value.startedAt,
    endedAt: value.endedAt,
  }
}

export function loadExecutionEndTombstones(): ExecutionEndTombstone[] {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(validTombstone)
      .filter((entry): entry is ExecutionEndTombstone => entry != null)
  } catch {
    return []
  }
}

export function saveExecutionEndTombstones(entries: ExecutionEndTombstone[]): void {
  try {
    if (entries.length === 0) globalThis.localStorage.removeItem(STORAGE_KEY)
    else globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_TOMBSTONES)))
  } catch {}
}

export function recordExecutionEndTombstone(input: {
  runId?: string
  groupId: string
  ownerDeviceId: string
  startedAt: string
  endedAt?: string
}): ExecutionEndTombstone {
  const entry: ExecutionEndTombstone = {
    ...(input.runId ? { runId: input.runId } : {}),
    groupId: input.groupId,
    ownerDeviceId: input.ownerDeviceId,
    startedAt: input.startedAt,
    endedAt: input.endedAt ?? new Date().toISOString(),
  }
  const existing = loadExecutionEndTombstones().filter(
    (candidate) =>
      !(
        candidate.groupId === entry.groupId &&
        candidate.ownerDeviceId === entry.ownerDeviceId &&
        candidate.startedAt === entry.startedAt
      ),
  )
  saveExecutionEndTombstones([...existing, entry])
  return entry
}

export function executionMatchesEndTombstone(
  tombstone: ExecutionEndTombstone,
  groupId: string | null,
  owner: ExecutionOwner | null,
  runId?: string | null,
): boolean {
  if (!groupId || !owner) return false
  if (tombstone.runId && runId) return tombstone.runId === runId
  return Boolean(
    tombstone.groupId === groupId &&
      tombstone.ownerDeviceId === owner.deviceId &&
      tombstone.startedAt === owner.startedAt,
  )
}
