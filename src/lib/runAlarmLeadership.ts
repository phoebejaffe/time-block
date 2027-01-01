/**
 * Browser-local delivery leadership. This is deliberately not synced run
 * ownership: every tab in one browser/profile shares that ownership, but only
 * one tab may create alarm timers, in-page alerts, or Notifications. Web
 * Locks provide the strong path; the localStorage heartbeat fallback elects
 * the lowest live tab id deterministically and fails closed while a new
 * leader is confirming.
 */
export type RunAlarmDeliveryLeadership = {
  isLeader(): boolean
  subscribe(listener: () => void): () => void
  stop(): void
}

type LockManagerLike = {
  request(name: string, callback: () => Promise<void>): Promise<unknown>
}

export type WebAlarmLeadershipOptions = {
  lockName?: string
  storage?: Storage
  tabId?: string
  now?: () => number
  heartbeatMs?: number
  staleAfterMs?: number
  confirmMs?: number
  /** Test seam for the navigation type used to reuse identity across reload. */
  navigationType?: string
}

const HEARTBEAT_KEY_PREFIX = 'time-block:run-alarm-leader:v1'
const SESSION_TAB_ID_KEY = 'time-block:run-alarm-tab-id:v1'
const DEFAULT_HEARTBEAT_MS = 1_000
// Hidden-tab timers may be throttled well beyond the one-second heartbeat.
// Normal close still moves leadership promptly through pagehide cleanup; this
// longer expiry is only the crash/suspension recovery path and intentionally
// prefers a slow takeover over duplicate alarm delivery.
const DEFAULT_STALE_AFTER_MS = 30_000
const DEFAULT_CONFIRM_MS = 500

function randomTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function lockManager(): LockManagerLike | null {
  const locks = (
    globalThis.navigator as Navigator & { locks?: LockManagerLike } | undefined
  )?.locks
  return locks && typeof locks.request === 'function' ? locks : null
}

function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function currentNavigationType(): string | null {
  try {
    const entry = globalThis.performance?.getEntriesByType?.('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    return entry?.type ?? null
  } catch {
    return null
  }
}

/**
 * sessionStorage is per-tab and survives reload, but duplicated tabs can copy
 * it. Reuse the stored tab identity only for an actual reload navigation; a
 * new, duplicated, or restored tab must mint its own identity. Every live
 * leadership instance also appends a per-instance id to its heartbeat key, so
 * even a copied/restored session identity cannot make two live contenders
 * overwrite one another.
 */
function readOrCreateSessionTabId(navigationType: string | null): string {
  try {
    const storage = globalThis.sessionStorage
    const existing = storage?.getItem(SESSION_TAB_ID_KEY)
    if (existing && navigationType === 'reload') return existing
    const created = randomTabId()
    storage?.setItem(SESSION_TAB_ID_KEY, created)
    return created
  } catch {
    return randomTabId()
  }
}

export function createWebAlarmLeadership(
  deviceId: string,
  options: WebAlarmLeadershipOptions = {},
): RunAlarmDeliveryLeadership {
  const listeners = new Set<() => void>()
  const now = options.now ?? (() => Date.now())
  const lockName = options.lockName ?? `time-block-run-alarms:${deviceId}`
  let leader = false
  let stopped = false
  let releaseLock: (() => void) | null = null
  let fallbackStarted = false
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null

  const emit = () => {
    for (const listener of listeners) listener()
  }
  const setLeader = (next: boolean) => {
    if (leader === next) return
    leader = next
    emit()
  }

  const storage = options.storage ?? defaultStorage()
  const tabId =
    options.tabId ??
    readOrCreateSessionTabId(options.navigationType ?? currentNavigationType())
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS
  const confirmMs = options.confirmMs ?? DEFAULT_CONFIRM_MS
  const keyPrefix = `${HEARTBEAT_KEY_PREFIX}:${deviceId}:`
  const instanceId = randomTabId()
  const ownContenderId = `${tabId}:${instanceId}`
  const ownKey = `${keyPrefix}${ownContenderId}`
  let selfLeaderSince: number | null = null

  const heartbeatKeys = (): Array<{ contenderId: string; key: string; updatedAt: number }> => {
    if (!storage) return []
    const entries: Array<{ contenderId: string; key: string; updatedAt: number }> = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (!key?.startsWith(keyPrefix)) continue
      try {
        const raw = JSON.parse(storage.getItem(key) ?? '') as { updatedAt?: unknown }
        if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) {
          entries.push({ contenderId: key.slice(keyPrefix.length), key, updatedAt: raw.updatedAt })
        } else {
          storage.removeItem(key)
        }
      } catch {
        storage.removeItem(key)
      }
    }
    return entries
  }

  const evaluateFallback = () => {
    if (stopped || !storage) return
    const currentTime = now()
    const live = heartbeatKeys().filter((entry) => {
      const fresh = currentTime - entry.updatedAt <= staleAfterMs
      if (!fresh && entry.key !== ownKey) storage.removeItem(entry.key)
      return fresh
    })
    const elected = live.map((entry) => entry.contenderId).sort()[0] === ownContenderId
    if (!elected) {
      selfLeaderSince = null
      setLeader(false)
      return
    }
    selfLeaderSince ??= currentTime
    setLeader(currentTime - selfLeaderSince >= confirmMs)
  }

  const writeHeartbeat = () => {
    if (stopped || !storage) return
    try {
      storage.setItem(ownKey, JSON.stringify({ updatedAt: now() }))
    } catch {
      // Without shared storage there is no safe cross-tab fallback; remain non-leader.
      return
    }
    evaluateFallback()
  }

  const removeHeartbeat = () => {
    try {
      storage?.removeItem(ownKey)
    } catch {
      // best-effort cleanup only
    }
  }

  const startFallback = () => {
    if (fallbackStarted || stopped) return
    fallbackStarted = true
    writeHeartbeat()
    heartbeatInterval = setInterval(writeHeartbeat, heartbeatMs)
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', evaluateFallback)
      window.addEventListener('pagehide', removeHeartbeat)
      window.addEventListener('beforeunload', removeHeartbeat)
    }
  }

  const locks = lockManager()
  if (locks) {
    void locks
      .request(lockName, async () => {
        if (stopped) return
        setLeader(true)
        await new Promise<void>((resolve) => {
          releaseLock = resolve
        })
        releaseLock = null
        setLeader(false)
      })
      .catch(() => {
        startFallback()
      })
  } else {
    startFallback()
  }

  return {
    isLeader: () => leader,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      if (stopped) return
      stopped = true
      releaseLock?.()
      if (heartbeatInterval) clearInterval(heartbeatInterval)
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', evaluateFallback)
        window.removeEventListener('pagehide', removeHeartbeat)
        window.removeEventListener('beforeunload', removeHeartbeat)
      }
      removeHeartbeat()
      setLeader(false)
      listeners.clear()
    },
  }
}
