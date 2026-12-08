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

export function loadRunAlarmRecord(): RunAlarmRecord | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return normalizeRunAlarmRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

export function saveRunAlarmRecord(record: RunAlarmRecord): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record))
  } catch {
    // Local run-only controls are best-effort when storage is unavailable.
  }
}

export function clearRunAlarmRecord(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore private-mode storage failures
  }
}
