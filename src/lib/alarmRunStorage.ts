export type RunAlarmRecord = {
  groupId: string
  /** ISO timestamp copied from the synced execution owner for this run. */
  startedAt: string
  ownerDeviceId: string
  /** Owner display label, for rebuilding synced ownership after it is dropped. */
  ownerLabel?: string
  /** Run-only alarm keys disabled on the owner device. */
  disabledAlarmKeys: string[]
  /** Run-only blanket mute; also covers alarms resolved after it was set. */
  muteAllForRun?: boolean
  /** Permission was already requested for this run; don't reprompt on reload. */
  authorizationRequested?: boolean
}

const STORAGE_KEY = 'time-block:run-alarms:v1'

function storageKey(scope?: string): string {
  return scope ? `${STORAGE_KEY}:${scope}` : STORAGE_KEY
}

export function normalizeRunAlarmRecord(raw: unknown): RunAlarmRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<RunAlarmRecord>
  if (
    typeof value.groupId !== 'string' ||
    !value.groupId ||
    typeof value.startedAt !== 'string' ||
    !value.startedAt ||
    typeof value.ownerDeviceId !== 'string' ||
    !value.ownerDeviceId
  ) {
    return null
  }
  return {
    groupId: value.groupId,
    startedAt: value.startedAt,
    ownerDeviceId: value.ownerDeviceId,
    ...(typeof value.ownerLabel === 'string' && value.ownerLabel
      ? { ownerLabel: value.ownerLabel }
      : {}),
    disabledAlarmKeys: Array.isArray(value.disabledAlarmKeys)
      ? value.disabledAlarmKeys.filter(
          (key): key is string => typeof key === 'string' && key.length > 0,
        )
      : [],
    ...(value.muteAllForRun === true ? { muteAllForRun: true } : {}),
    ...(value.authorizationRequested === true
      ? { authorizationRequested: true }
      : {}),
  }
}

export function loadRunAlarmRecord(scope?: string): RunAlarmRecord | null {
  try {
    const raw = window.localStorage.getItem(storageKey(scope))
    if (!raw) return null
    return normalizeRunAlarmRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

export function saveRunAlarmRecord(
  record: RunAlarmRecord,
  scope?: string,
): void {
  try {
    window.localStorage.setItem(storageKey(scope), JSON.stringify(record))
  } catch {
    // Local run-only controls are best-effort when storage is unavailable.
  }
}

export function clearRunAlarmRecord(scope?: string): void {
  try {
    window.localStorage.removeItem(storageKey(scope))
  } catch {
    // ignore private-mode storage failures
  }
}

/**
 * Ownership storage for one run in a multi-run scheduler pool. The first
 * multi-run build may inherit a pre-multi-run unscoped record, but only when
 * it exactly matches this run identity; unrelated legacy records must not be
 * adopted by every scoped store.
 */
export function createScopedRunAlarmOwnershipStore(options: {
  scope: string
  legacyMatch?: (record: RunAlarmRecord) => boolean
}): {
  load(): RunAlarmRecord | null
  save(record: RunAlarmRecord): void
  clear(): void
} {
  return {
    load() {
      const scoped = loadRunAlarmRecord(options.scope)
      if (scoped) return scoped
      const legacy = loadRunAlarmRecord()
      if (!legacy || options.legacyMatch?.(legacy) !== true) return null
      saveRunAlarmRecord(legacy, options.scope)
      clearRunAlarmRecord()
      return legacy
    },
    save(record) {
      saveRunAlarmRecord(record, options.scope)
    },
    clear() {
      clearRunAlarmRecord(options.scope)
    },
  }
}
