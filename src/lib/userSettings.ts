import { DEFAULT_ALARM_SOUND_ID } from './alarmSounds'
import { CLOCK_FORMAT_OPTIONS, type ClockFormat } from './clockFormat'
import type { StackAnchor } from './tasks'

/** Allowed scrub / spinner / time-input grids (minutes). */
export const TIME_STEP_MINUTES_OPTIONS = [1, 2, 5, 15] as const
export type TimeStepMinutes = (typeof TIME_STEP_MINUTES_OPTIONS)[number]

/** Allowed app-wide text scale factors (middle = default 1). */
export const FONT_SCALE_OPTIONS = [0.85, 0.92, 1, 1.08, 1.15] as const
export type FontScale = (typeof FONT_SCALE_OPTIONS)[number]

/** Synced user preferences (Firestore `users/{uid}.settings`). */
export type UserSettings = {
  /** New plan Starts vs Ends. */
  defaultAnchorKind: 'start' | 'end'
  /** Local wall-clock time for new plans (`HH:mm`). */
  defaultAnchorTime: string
  /** Default duration when adding a Custom block. */
  defaultBlockMinutes: number
  /** Scrub / spinner / time-input grid (minutes). */
  timeStepMinutes: TimeStepMinutes
  /**
   * Everyday undo window in seconds (block delete, delay, archive, …).
   * `0` hides Undo on those toasts.
   */
  quickUndoSeconds: number
  /**
   * Major undo window in seconds (plan delete, checkpoints, folders, …).
   * `0` hides Undo on those toasts.
   */
  majorUndoSeconds: number
  /** Hours after the last active block before a run auto-ends. */
  executionAutoEndHours: number
  /** Bundled/default alarm sound id; unknown future ids are preserved opaquely. */
  defaultAlarmSoundId: string
  /**
   * Saved display order for the Settings alarms list — bundled and
   * `custom-` sound ids intermingled. `undefined` = catalog order.
   */
  alarmSoundOrder?: string[]
  /** Whether iOS shows the execution Live Activity while a plan runs. */
  executionLiveActivityEnabled: boolean
  /** App-wide text scale; one of the slider stops (1 = default). */
  fontScale: FontScale
  /** Clock render style; `undefined` = follow the device locale. */
  clockFormat?: ClockFormat
  /** Google calendar ids omitted from calendars picker + commit modal. */
  hiddenCalendarIds: string[]
  /** Whether first-time calendar Adds begin with per-plan auto-sync enabled. */
  calendarAutoSyncDefaultEnabled: boolean
  /**
   * Overlay picker checks, synced across devices.
   * `undefined` = not chosen yet (seed from Google selected/primary).
   * `[]` = none shown.
   */
  visibleCalendarIds?: string[]
}

export function defaultUserSettings(): UserSettings {
  return {
    defaultAnchorKind: 'end',
    defaultAnchorTime: '09:00',
    defaultBlockMinutes: 30,
    timeStepMinutes: 5,
    quickUndoSeconds: 5,
    majorUndoSeconds: 10,
    executionAutoEndHours: 2,
    defaultAlarmSoundId: DEFAULT_ALARM_SOUND_ID,
    executionLiveActivityEnabled: true,
    fontScale: 1,
    hiddenCalendarIds: [],
    calendarAutoSyncDefaultEnabled: false,
  }
}

function clampInt(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeFontScale(raw: unknown): FontScale {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1
  let best: FontScale = 1
  for (const option of FONT_SCALE_OPTIONS) {
    if (Math.abs(option - raw) < Math.abs(best - raw)) best = option
  }
  return best
}

function normalizeTimeHHmm(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  if (!m) return fallback
  const h = Number(m[1])
  const min = Number(m[2])
  if (!Number.isFinite(h) || !Number.isFinite(min)) return fallback
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

export function normalizeUserSettings(raw: unknown): UserSettings {
  const d = defaultUserSettings()
  if (!raw || typeof raw !== 'object') return d
  const s = raw as Partial<UserSettings>

  const kind =
    s.defaultAnchorKind === 'start' || s.defaultAnchorKind === 'end'
      ? s.defaultAnchorKind
      : d.defaultAnchorKind

  const step = TIME_STEP_MINUTES_OPTIONS.includes(
    s.timeStepMinutes as TimeStepMinutes,
  )
    ? (s.timeStepMinutes as TimeStepMinutes)
    : d.timeStepMinutes

  const hidden = normalizeIdList(s.hiddenCalendarIds) ?? d.hiddenCalendarIds
  const visible = normalizeIdList(s.visibleCalendarIds)
  const soundOrder = normalizeIdList(s.alarmSoundOrder)
  const clockFormat = CLOCK_FORMAT_OPTIONS.includes(s.clockFormat as ClockFormat)
    ? (s.clockFormat as ClockFormat)
    : undefined

  return {
    defaultAnchorKind: kind,
    defaultAnchorTime: normalizeTimeHHmm(s.defaultAnchorTime, d.defaultAnchorTime),
    defaultBlockMinutes: clampInt(
      typeof s.defaultBlockMinutes === 'number' ? s.defaultBlockMinutes : d.defaultBlockMinutes,
      1,
      24 * 60,
      d.defaultBlockMinutes,
    ),
    timeStepMinutes: step,
    quickUndoSeconds: clampInt(
      typeof s.quickUndoSeconds === 'number' ? s.quickUndoSeconds : d.quickUndoSeconds,
      0,
      120,
      d.quickUndoSeconds,
    ),
    majorUndoSeconds: clampInt(
      typeof s.majorUndoSeconds === 'number' ? s.majorUndoSeconds : d.majorUndoSeconds,
      0,
      300,
      d.majorUndoSeconds,
    ),
    executionAutoEndHours: clampInt(
      typeof s.executionAutoEndHours === 'number'
        ? s.executionAutoEndHours
        : d.executionAutoEndHours,
      1,
      24,
      d.executionAutoEndHours,
    ),
    defaultAlarmSoundId:
      typeof s.defaultAlarmSoundId === 'string' && s.defaultAlarmSoundId.trim()
        ? s.defaultAlarmSoundId
        : d.defaultAlarmSoundId,
    executionLiveActivityEnabled:
      typeof s.executionLiveActivityEnabled === 'boolean'
        ? s.executionLiveActivityEnabled
        : d.executionLiveActivityEnabled,
    fontScale: normalizeFontScale(s.fontScale),
    hiddenCalendarIds: hidden,
    calendarAutoSyncDefaultEnabled:
      typeof s.calendarAutoSyncDefaultEnabled === 'boolean'
        ? s.calendarAutoSyncDefaultEnabled
        : d.calendarAutoSyncDefaultEnabled,
    ...(clockFormat !== undefined ? { clockFormat } : {}),
    ...(visible !== undefined ? { visibleCalendarIds: visible } : {}),
    ...(soundOrder !== undefined ? { alarmSoundOrder: soundOrder } : {}),
  }
}

function normalizeIdList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return [
    ...new Set(
      raw.filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
}

export function googleDefaultVisibleCalendarIds(
  list: { id: string; selected?: boolean; primary?: boolean }[],
): string[] {
  const initial = list.filter((c) => c.selected || c.primary).map((c) => c.id)
  if (initial.length === 0 && list[0]) return [list[0].id]
  return initial
}

export function pruneVisibleCalendarIds(
  stored: string[] | undefined,
  availableIds: Iterable<string>,
): string[] | undefined {
  if (!stored) return undefined
  const available = new Set(availableIds)
  return stored.filter((id) => available.has(id))
}

export function sameCalendarIdSet(
  a: Iterable<string>,
  b: Iterable<string>,
): boolean {
  const left = [...a]
  const right = [...b]
  if (left.length !== right.length) return false
  const set = new Set(left)
  return right.every((id) => set.has(id))
}

/** Build today's default stack anchor from settings. */
export function defaultAnchorFromSettings(settings: UserSettings): StackAnchor {
  const [hRaw, mRaw] = settings.defaultAnchorTime.split(':')
  const hours = Number(hRaw)
  const minutes = Number(mRaw)
  const now = new Date()
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Number.isFinite(hours) ? hours : 9,
    Number.isFinite(minutes) ? minutes : 0,
    0,
    0,
  )
  return { kind: settings.defaultAnchorKind, at: at.toISOString() }
}

export function executionAutoEndAfterMs(settings: UserSettings): number {
  return settings.executionAutoEndHours * 60 * 60 * 1000
}

export function hiddenCalendarIdSet(settings: UserSettings): Set<string> {
  return new Set(settings.hiddenCalendarIds)
}
