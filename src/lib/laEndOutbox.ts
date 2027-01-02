const STORAGE_KEY = 'time-block:la-end-outbox:v1'
const ACTIVE_RUN_KEY = 'time-block:la-active-run:v1'
const MAX_PENDING_ENDS = 20

export type LiveActivityEndTarget = {
  activityId?: string
  runId?: string
  /** Exact predecessor retirement inside a still-active run — never a run end. */
  activityOnly?: boolean
}

export type PendingLiveActivityEnd = LiveActivityEndTarget & {
  /**
   * Account that queued the end. Entries are only replayed while the same
   * account is signed in: after an account switch the server would accept
   * a foreign run end as a no-op (matched=0) and delete the entry, losing
   * the original account's end forever.
   */
  uid: string
  createdAt: string
  attempts?: number
}

export type LiveActivityRunAssociation = {
  runId: string
  activityId?: string
  updatedAt: string
}

function targetKey(target: LiveActivityEndTarget): string {
  if (target.runId) return `run:${target.runId}`
  const scope = target.activityOnly === true ? 'activity-only' : 'activity'
  return `${scope}:${target.activityId ?? ''}`
}

function normalizeTarget(value: unknown): PendingLiveActivityEnd | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  const activityId =
    typeof candidate.activityId === 'string' && candidate.activityId
      ? candidate.activityId
      : undefined
  const runId =
    typeof candidate.runId === 'string' && candidate.runId
      ? candidate.runId
      : undefined
  if (!activityId && !runId) return null
  // Entries without an account stamp can never be replayed safely — there
  // is no way to know which user they belong to.
  if (typeof candidate.uid !== 'string' || !candidate.uid) return null
  return {
    ...(activityId ? { activityId } : {}),
    ...(runId ? { runId } : {}),
    ...(candidate.activityOnly === true ? { activityOnly: true } : {}),
    uid: candidate.uid,
    createdAt:
      typeof candidate.createdAt === 'string' ? candidate.createdAt : '',
    ...(typeof candidate.attempts === 'number' && Number.isFinite(candidate.attempts)
      ? { attempts: Math.max(0, Math.floor(candidate.attempts)) }
      : {}),
  }
}

export function loadPendingLiveActivityEnds(): PendingLiveActivityEnd[] {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const ends = parsed
      .map(normalizeTarget)
      .filter((end): end is PendingLiveActivityEnd => end != null)
    const unique = new Map<string, PendingLiveActivityEnd>()
    for (const end of ends) unique.set(targetKey(end), end)
    return [...unique.values()]
  } catch {
    return []
  }
}

function save(ends: PendingLiveActivityEnd[]): void {
  try {
    const unique = new Map<string, PendingLiveActivityEnd>()
    for (const end of ends) unique.set(targetKey(end), end)
    const bounded = [...unique.values()].slice(-MAX_PENDING_ENDS)
    if (bounded.length === 0) globalThis.localStorage.removeItem(STORAGE_KEY)
    else globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded))
  } catch {}
}

export function addPendingLiveActivityEnd(
  target: LiveActivityEndTarget,
  uid: string,
): void {
  if (!target.activityId && !target.runId) return
  if (!uid) return
  save([
    ...loadPendingLiveActivityEnds(),
    {
      ...(target.activityId ? { activityId: target.activityId } : {}),
      ...(target.runId ? { runId: target.runId } : {}),
      ...(target.activityOnly === true ? { activityOnly: true } : {}),
      uid,
      createdAt: new Date().toISOString(),
    },
  ])
}

/** Ends queued by this account — foreign entries stay dormant until their
 * own account signs back in, so an account switch can never replay (and
 * falsely complete) another user's end. */
export function pendingLiveActivityEndsForUid(
  uid: string | null | undefined,
): PendingLiveActivityEnd[] {
  if (!uid) return []
  return loadPendingLiveActivityEnds().filter((end) => end.uid === uid)
}

export function removePendingLiveActivityEnd(target: LiveActivityEndTarget): void {
  const key = targetKey(target)
  save(loadPendingLiveActivityEnds().filter((end) => targetKey(end) !== key))
}

/** Count one durable non-acceptance; transient network failures stay uncounted. */
export function incrementPendingLiveActivityEndAttempt(
  target: LiveActivityEndTarget,
): number {
  const key = targetKey(target)
  let attempts = 0
  save(
    loadPendingLiveActivityEnds().map((end) => {
      if (targetKey(end) !== key) return end
      attempts = (end.attempts ?? 0) + 1
      return { ...end, attempts }
    }),
  )
  return attempts
}

/** Last run the device handed to the seam-push backend, for relaunch cleanup. */
function normalizeActiveRunAssociation(value: unknown): LiveActivityRunAssociation | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.runId !== 'string' || !candidate.runId) return null
  return {
    runId: candidate.runId,
    ...(typeof candidate.activityId === 'string' && candidate.activityId
      ? { activityId: candidate.activityId }
      : {}),
    updatedAt:
      typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '',
  }
}

function readActiveRunStore(): Record<string, LiveActivityRunAssociation> {
  try {
    const raw = globalThis.localStorage.getItem(ACTIVE_RUN_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const candidate = parsed as Record<string, unknown>
    // v1 stored one association directly. v2 stores a run-id keyed map so
    // concurrent runs each keep their own activity lineage across relaunch.
    if (typeof candidate.runId === 'string') {
      const legacy = normalizeActiveRunAssociation(candidate)
      return legacy ? { [legacy.runId]: legacy } : {}
    }
    const container = candidate.runs
    if (!container || typeof container !== 'object') return {}
    const runs: Record<string, LiveActivityRunAssociation> = {}
    for (const [runId, value] of Object.entries(container)) {
      const association = normalizeActiveRunAssociation(value)
      if (association && association.runId === runId) runs[runId] = association
    }
    return runs
  } catch {
    return {}
  }
}

function writeActiveRunStore(
  runs: Record<string, LiveActivityRunAssociation>,
): void {
  try {
    if (Object.keys(runs).length === 0) {
      globalThis.localStorage.removeItem(ACTIVE_RUN_KEY)
      return
    }
    globalThis.localStorage.setItem(
      ACTIVE_RUN_KEY,
      JSON.stringify({ version: 2, runs }),
    )
  } catch {}
}

export function loadActiveLiveActivityRuns(): Record<string, LiveActivityRunAssociation> {
  return readActiveRunStore()
}

export function saveActiveLiveActivityRun(
  runId: string,
  activityId?: string,
): void {
  if (!runId) return
  const runs = readActiveRunStore()
  const existing = runs[runId]
  // Reinsert at the end: the compatibility no-argument reader uses object
  // order as "most recently written", because same-millisecond ISO stamps
  // cannot reliably order two saves.
  delete runs[runId]
  runs[runId] = {
    runId,
    ...(activityId ?? existing?.activityId
      ? { activityId: activityId ?? existing?.activityId }
      : {}),
    updatedAt: new Date().toISOString(),
  }
  writeActiveRunStore(runs)
}

/**
 * Compatibility reader for single-run callers. Prefer the keyed form during
 * the multi-run migration; without an argument it returns the most recently
 * updated association, matching the old single-slot behavior.
 */
export function loadActiveLiveActivityRun(
  runId?: string,
): LiveActivityRunAssociation | null {
  const runs = readActiveRunStore()
  if (runId) return runs[runId] ?? null
  return Object.values(runs).at(-1) ?? null
}

export function clearActiveLiveActivityRun(runId?: string): void {
  if (!runId) {
    try {
      globalThis.localStorage.removeItem(ACTIVE_RUN_KEY)
    } catch {}
    return
  }
  const runs = readActiveRunStore()
  delete runs[runId]
  writeActiveRunStore(runs)
}
