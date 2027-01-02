import {
  cloneCalendarGuests,
  normalizeCalendarGuests,
  type CalendarGuest,
} from './savedCalendarUsers'

export type { CalendarGuest }

export type StackAnchor = {
  kind: 'start' | 'end'
  at: string // ISO datetime
  /**
   * When true, the date portion of `at` identifies one concrete occurrence.
   * When absent, `at` is a reusable wall-clock template and its date portion
   * is ignored outside the view that projected it onto a day.
   */
  pinned?: boolean
  /**
   * ISO timestamp of when the pin was placed. A pin set after its occurrence
   * already expired is deliberate (e.g. pinning a past day to update it), so
   * it stays current until unpinned instead of expiring on arrival.
   */
  pinnedAt?: string
}

/**
 * Sidebar anchor edits. `followAnchorDay` asks the calendar to move its view
 * day to the new anchor's local day — used by the Starts/Ends toggle so a
 * midnight-crossing stack keeps its displayed occurrence (and push day key).
 */
export type PlanContentEditPace = 'text' | 'number' | 'instant' | 'none'

export type AnchorChangeOptions = {
  followAnchorDay?: boolean
  editPace?: PlanContentEditPace
}

export type BlockAlarmPin = 'start' | 'middle' | 'end'
export type BlockAlarm = {
  id: string
  pin: BlockAlarmPin
  offsetMinutes: number
  soundId?: string
  /** Optional label shown in the fired alert in place of the block title. */
  name?: string
  /** Kept with the rule but suppressed until re-enabled. */
  disabled?: boolean
}

export type Task = {
  id: string
  title: string
  durationMinutes: number
  /** Optional alarms pinned to this block's start, midpoint, or end. */
  alarms?: BlockAlarm[]
  /** When true, the block consumes time but is hidden in the UI and skipped on calendar sync. */
  empty?: boolean
  /** "I got delayed" spacer. Always empty; never pushed to Google Calendar. */
  delay?: boolean
  /**
   * When true, the block is crossed out in the sidebar and omitted from
   * stack layout / calendar / push — as if it weren't in the group.
   * Included in checkpoints.
   */
  disabled?: boolean
  /** Finished during execution. Not part of checkpoints; cleared when execution ends. */
  done?: boolean
  /** Optional note; pushed as the Google Calendar event description. */
  note?: string
  /** Optional location; pushed as the Google Calendar event location. */
  location?: string
  /** Optional per-block overlay color (hex); inherits the group color when unset. In-app only — never pushed to Google. */
  color?: string
}

/**
 * A snapshot of a group's blocks, saved as the "default" version the user
 * can always get back to after making one-off adjustments.
 */
export type BlockGroupCheckpoint = {
  tasks: Array<{
    title: string
    durationMinutes: number
    empty?: boolean
    delay?: boolean
    disabled?: boolean
    note?: string
    alarms?: BlockAlarm[]
    location?: string
    color?: string
  }>
  savedAt: string
  /** Anchor at save time; older checkpoints may omit this. */
  anchor?: StackAnchor
}

/** One independent stack of blocks with its own start/end anchor. */
export type BlockGroup = {
  id: string
  tasks: Task[]
  anchor: StackAnchor
  /** Optional label shown when the group is collapsed. */
  name?: string
  /** Overlay color for in-app calendar blocks (hex or CSS color). */
  color?: string
  /** When false, the group is collapsed in the sidebar and omitted from the calendar. */
  enabled?: boolean
  /** Saved "default" block list this group can be reverted to. */
  checkpoint?: BlockGroupCheckpoint
  /**
   * Intended stack end while this group is being executed. Set on enter
   * execution; cleared when execution ends. Not part of checkpoints.
   */
  intendedEndAt?: string
  /**
   * Last invited guests per Google calendar id. Not part of checkpoints.
   */
  calendarGuests?: Record<string, CalendarGuest[]>
}

export const DEFAULT_GROUP_COLOR = '#0f6e56'
export const DEFAULT_GROUP_BORDER = '#0b5341'

/** Trimmed note, or undefined when blank. */
export function optionalNote(note: string | undefined | null): string | undefined {
  const trimmed = note?.trim()
  return trimmed ? trimmed : undefined
}

/** Trimmed location, or undefined when blank. */
export function optionalLocation(location: string | undefined | null): string | undefined {
  const trimmed = location?.trim()
  return trimmed ? trimmed : undefined
}

/** Trimmed color, or undefined when blank. */
export function optionalColor(color: string | undefined | null): string | undefined {
  const trimmed = color?.trim()
  return trimmed ? trimmed : undefined
}

function darkenHex(hex: string, amount = 0.28): string {
  const raw = hex.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return hex
  const channel = (i: number) => {
    const n = parseInt(raw.slice(i, i + 2), 16)
    return Math.max(0, Math.round(n * (1 - amount)))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${channel(0)}${channel(2)}${channel(4)}`
}

function hexToRgb(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return null
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const channel = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

/** Scale each channel's distance from grey — <1 desaturates, >1 saturates. */
function saturateHex(hex: string, saturation = 0.5): string {
  const rgb = hexToRgb(hex)
  if (!rgb) return hex
  const [r, g, b] = rgb
  const gray = 0.299 * r + 0.587 * g + 0.114 * b
  return rgbToHex(
    gray + (r - gray) * saturation,
    gray + (g - gray) * saturation,
    gray + (b - gray) * saturation,
  )
}

/** Mute overlay colors for empty blocks on the in-app calendar. */
export function desaturateEventColors(
  colors: { backgroundColor: string; borderColor: string },
  saturation = 0.5,
): { backgroundColor: string; borderColor: string } {
  return {
    backgroundColor: saturateHex(colors.backgroundColor, saturation),
    borderColor: saturateHex(colors.borderColor, saturation),
  }
}

/** Colors for in-app task stack events (not passed to Google Calendar). */
export function groupEventColors(color?: string): {
  backgroundColor: string
  borderColor: string
} {
  const trimmed = color?.trim()
  if (!trimmed) {
    return {
      backgroundColor: DEFAULT_GROUP_COLOR,
      borderColor: DEFAULT_GROUP_BORDER,
    }
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return { backgroundColor: trimmed, borderColor: darkenHex(trimmed) }
  }
  return { backgroundColor: trimmed, borderColor: trimmed }
}

/** Calendar render colors: the chosen color saturated and darkened a touch
 * for display (pickers/sidebar/iOS keep the true color). */
export function calendarEventColors(color?: string): {
  backgroundColor: string
  borderColor: string
} {
  const trimmed = color?.trim()
  if (trimmed && /^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return groupEventColors(darkenHex(saturateHex(trimmed, 1.2), 0.15))
  }
  return groupEventColors(color)
}

/** Relative luminance 0–1 (WCAG) for contrast checks. */
function hexLuminance(hex: string): number | null {
  const rgb = hexToRgb(hex)
  if (!rgb) return null
  const channel = (n: number) => {
    const s = n / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = rgb.map(channel) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio between two hex colors (1–21). */
function contrastRatio(a: string, b: string): number | null {
  const la = hexLuminance(a)
  const lb = hexLuminance(b)
  if (la == null || lb == null) return null
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

function mixHex(a: string, b: string, amountA = 0.75): string {
  const rgbA = hexToRgb(a)
  const rgbB = hexToRgb(b)
  if (!rgbA || !rgbB) return a
  const t = Math.max(0, Math.min(1, amountA))
  return rgbToHex(
    rgbA[0] * t + rgbB[0] * (1 - t),
    rgbA[1] * t + rgbB[1] * (1 - t),
    rgbA[2] * t + rgbB[2] * (1 - t),
  )
}

/** Black or white text against a hex fill (WCAG luminance split at 0.45). */
export function contrastingTextColor(hex: string): '#000000' | '#ffffff' {
  const luminance = hexLuminance(hex)
  return luminance != null && luminance > 0.45 ? '#000000' : '#ffffff'
}

/** Minimum contrast vs white for a thin sidebar accent (WCAG UI/graphic). */
const SIDEBAR_ACCENT_MIN_CONTRAST_VS_WHITE = 3

/**
 * Sidebar left-edge accent: calendar fill when it already reads on white;
 * otherwise a 75/25 mix toward the darker calendar border.
 */
export function groupSidebarAccentColor(color?: string): string {
  const { backgroundColor, borderColor } = groupEventColors(color)
  const vsWhite = contrastRatio(backgroundColor, '#ffffff')
  if (vsWhite == null || vsWhite >= SIDEBAR_ACCENT_MIN_CONTRAST_VS_WHITE) {
    return backgroundColor
  }
  return mixHex(backgroundColor, borderColor, 0.75)
}

export type Plan = {
  groups: BlockGroup[]
}

export type ResolvedTask = Task & {
  start: Date
  end: Date
}

export type TaskEditPreview = {
  groupId: string
  taskId: string
  title: string
  durationMinutes: number
  empty?: boolean
  color?: string
}

export function isTaskEmpty(task: Pick<Task, 'empty'>): boolean {
  return task.empty === true
}

export function isTaskDelay(task: Pick<Task, 'delay'>): boolean {
  return task.delay === true
}

export function isTaskDisabled(task: Pick<Task, 'disabled'>): boolean {
  return task.disabled === true
}

/** Sum of durations for blocks that still participate in the stack layout. */
export function stackDurationMinutes(
  tasks: Array<Pick<Task, 'durationMinutes' | 'disabled'>>,
): number {
  return tasks.reduce(
    (sum, task) =>
      isTaskDisabled(task) ? sum : sum + task.durationMinutes,
    0,
  )
}

/** Format a duration in minutes as "Xh Ym" / "Xh" / "Xm" for compact display. */
export function formatDurationMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  if (hours === 0) return `${mins}m`
  if (mins === 0) return `${hours}h`
  return `${hours}h ${mins}m`
}

export function splitDurationMinutes(totalMinutes: number): {
  hours: number
  minutes: number
} {
  const total = Math.max(0, Math.round(totalMinutes))
  return { hours: Math.floor(total / 60), minutes: total % 60 }
}

export function combineDurationMinutes(
  hours: number,
  minutes: number,
): number {
  const h = Math.max(0, Math.round(hours))
  const m = Math.max(0, Math.round(minutes))
  return Math.max(1, h * 60 + m)
}

/** Step total duration by `stepMinutes` (spinner / arrow keys). */
export function stepDurationMinutes(
  totalMinutes: number,
  direction: 'up' | 'down',
  stepMinutes = 5,
): number {
  const step = Math.max(1, Math.round(stepMinutes) || 5)
  const value = Math.max(1, Math.round(totalMinutes))
  if (direction === 'up') {
    if (value % step === 0) return value + step
    return Math.ceil(value / step) * step
  }
  if (value % step === 0) return Math.max(1, value - step)
  return Math.max(1, Math.floor(value / step) * step)
}

/** Overlay in-progress sidebar edits onto groups for live calendar preview. */
export function applyTaskEditPreview(
  groups: BlockGroup[],
  preview: TaskEditPreview | null,
): BlockGroup[] {
  if (!preview) return groups
  return groups.map((group) => {
    if (group.id !== preview.groupId) return group
    const nextTasks = group.tasks.map((task) => {
      if (task.id !== preview.taskId) return task
      const { empty: _e, delay: _d, color: _c, ...rest } = cloneTask(task)
      const keepDelay = isTaskDelay(task) && preview.empty === true
      return {
        ...rest,
        title: preview.title,
        durationMinutes: preview.durationMinutes,
        ...(preview.empty || keepDelay ? { empty: true } : {}),
        ...(keepDelay ? { delay: true } : {}),
        ...(preview.color ? { color: preview.color } : {}),
      }
    })
    return { ...group, tasks: nextTasks }
  })
}

function newId(): string {
  return crypto.randomUUID()
}

export const BLOCK_ALARM_OFFSET_LIMIT_MINUTES = 24 * 60

function isBlockAlarmPin(pin: unknown): pin is BlockAlarmPin {
  return pin === 'start' || pin === 'middle' || pin === 'end'
}

/** Normalize alarm rules, preserving unknown sound ids for forward compatibility. */
export function normalizeBlockAlarms(raw: unknown): BlockAlarm[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const alarms: BlockAlarm[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as Partial<BlockAlarm>
    if (!isBlockAlarmPin(candidate.pin)) continue
    if (
      typeof candidate.offsetMinutes !== 'number' ||
      !Number.isFinite(candidate.offsetMinutes)
    ) {
      continue
    }
    let id =
      typeof candidate.id === 'string' && candidate.id.trim()
        ? candidate.id.trim()
        : newId()
    while (seen.has(id)) id = newId()
    seen.add(id)
    const soundId =
      typeof candidate.soundId === 'string' && candidate.soundId.trim()
        ? candidate.soundId
        : undefined
    const name =
      typeof candidate.name === 'string' && candidate.name.trim()
        ? candidate.name.trim()
        : undefined
    alarms.push({
      id,
      pin: candidate.pin,
      offsetMinutes: Math.min(
        BLOCK_ALARM_OFFSET_LIMIT_MINUTES,
        Math.max(
          -BLOCK_ALARM_OFFSET_LIMIT_MINUTES,
          Math.round(candidate.offsetMinutes),
        ),
      ),
      ...(soundId ? { soundId } : {}),
      ...(name ? { name } : {}),
      ...(candidate.disabled === true ? { disabled: true } : {}),
    })
  }
  return alarms.length > 0 ? alarms : undefined
}

/** Deep-copy alarm rules, omitting empty arrays like other optional task fields. */
export function cloneBlockAlarms(
  alarms: readonly BlockAlarm[] | undefined,
): BlockAlarm[] | undefined {
  if (!alarms?.length) return undefined
  return alarms.map((alarm) => ({
    id: alarm.id,
    pin: alarm.pin,
    offsetMinutes: alarm.offsetMinutes,
    ...(alarm.soundId ? { soundId: alarm.soundId } : {}),
    ...(alarm.name ? { name: alarm.name } : {}),
    ...(alarm.disabled === true ? { disabled: true } : {}),
  }))
}

function blockAlarmsMatch(
  a: readonly BlockAlarm[] | undefined,
  b: readonly BlockAlarm[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  return left.every((alarm, index) => {
    const other = right[index]!
    return (
      alarm.pin === other.pin &&
      alarm.offsetMinutes === other.offsetMinutes &&
      (alarm.soundId ?? '') === (other.soundId ?? '') &&
      (alarm.name ?? '') === (other.name ?? '') &&
      (alarm.disabled === true) === (other.disabled === true)
    )
  })
}

/**
 * Planning fields carried by checkpoints, archived plans, and library
 * copies — ids and resolved timing excluded.
 */
export function snapshotTaskFields(
  task: Pick<
    Task,
    | 'title'
    | 'durationMinutes'
    | 'empty'
    | 'delay'
    | 'disabled'
    | 'note'
    | 'alarms'
    | 'location'
    | 'color'
  >,
): BlockGroupCheckpoint['tasks'][number] {
  const alarms = cloneBlockAlarms(task.alarms)
  return {
    title: task.title,
    durationMinutes: task.durationMinutes,
    ...(task.empty || task.delay ? { empty: true } : {}),
    ...(task.delay ? { delay: true } : {}),
    ...(task.disabled ? { disabled: true } : {}),
    ...(optionalNote(task.note) ? { note: optionalNote(task.note) } : {}),
    ...(alarms ? { alarms } : {}),
    ...(optionalLocation(task.location)
      ? { location: optionalLocation(task.location) }
      : {}),
    ...(optionalColor(task.color) ? { color: optionalColor(task.color) } : {}),
  }
}

function cloneTask(task: Task): Task {
  const { alarms: _alarms, ...rest } = task
  const alarms = cloneBlockAlarms(task.alarms)
  return {
    ...rest,
    ...(alarms ? { alarms } : {}),
  }
}

export function createBlockGroup(
  input?: Partial<
    Pick<
      BlockGroup,
      | 'tasks'
      | 'anchor'
      | 'name'
      | 'color'
      | 'enabled'
      | 'calendarGuests'
      | 'checkpoint'
    >
  > & {
    id?: string
  },
): BlockGroup {
  const calendarGuests = cloneCalendarGuests(input?.calendarGuests)
  return {
    id: input?.id ?? newId(),
    tasks: input?.tasks ?? [],
    anchor: input?.anchor ?? defaultAnchor(),
    ...(input?.name?.trim() ? { name: input.name.trim() } : {}),
    ...(input?.color?.trim() ? { color: input.color.trim() } : {}),
    ...(input?.enabled === false ? { enabled: false } : {}),
    ...(calendarGuests ? { calendarGuests } : {}),
    ...(input?.checkpoint
      ? { checkpoint: cloneCheckpoint(input.checkpoint) }
      : {}),
  }
}

/** False only when `enabled` is explicitly false. */
export function isGroupEnabled(group: BlockGroup): boolean {
  return group.enabled !== false
}

/** Reorder a group one slot toward the start (`up`) or end (`down`). */
export function moveGroupInList(
  groups: BlockGroup[],
  groupId: string,
  direction: 'up' | 'down',
): BlockGroup[] {
  const index = groups.findIndex((g) => g.id === groupId)
  if (index < 0) return groups
  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= groups.length) return groups
  const next = [...groups]
  const [moved] = next.splice(index, 1)
  if (!moved) return groups
  next.splice(target, 0, moved)
  return next
}

/** Snapshot the group's current blocks + anchor as a revertible default. */
export function createCheckpoint(
  tasks: Task[],
  anchor: StackAnchor,
): BlockGroupCheckpoint {
  return {
    tasks: tasks.map(snapshotTaskFields),
    savedAt: new Date().toISOString(),
    anchor: { kind: anchor.kind, at: anchor.at },
  }
}

/** Deep-copy a checkpoint so copies can't share task/anchor objects. */
export function cloneCheckpoint(
  checkpoint: BlockGroupCheckpoint,
): BlockGroupCheckpoint {
  return {
    tasks: checkpoint.tasks.map(snapshotTaskFields),
    savedAt: checkpoint.savedAt,
    ...(checkpoint.anchor
      ? { anchor: { kind: checkpoint.anchor.kind, at: checkpoint.anchor.at } }
      : {}),
  }
}

/** Rebuild a fresh task list (new ids) from a saved checkpoint. */
export function tasksFromCheckpoint(checkpoint: BlockGroupCheckpoint): Task[] {
  return checkpoint.tasks.map((t) => createTask(t))
}

/**
 * True when the group's current blocks match its checkpoint — compares
 * title, duration, order, empty-state, delay, disabled, note, alarm rules,
 * and location (not task/alarm ids or timing).
 */
export function tasksMatchCheckpoint(
  tasks: Task[],
  checkpoint: BlockGroupCheckpoint,
): boolean {
  if (tasks.length !== checkpoint.tasks.length) return false
  return tasks.every((task, i) => {
    const saved = checkpoint.tasks[i]!
    return (
      task.title === saved.title &&
      task.durationMinutes === saved.durationMinutes &&
      isTaskEmpty(task) === (saved.empty === true || saved.delay === true) &&
      isTaskDelay(task) === (saved.delay === true) &&
      isTaskDisabled(task) === (saved.disabled === true) &&
      (optionalNote(task.note) ?? '') === (optionalNote(saved.note) ?? '') &&
      blockAlarmsMatch(task.alarms, saved.alarms) &&
      (optionalLocation(task.location) ?? '') ===
        (optionalLocation(saved.location) ?? '') &&
      (optionalColor(task.color) ?? '') === (optionalColor(saved.color) ?? '')
    )
  })
}

/**
 * True when the group matches its saved default — tasks plus anchor kind and
 * local clock time. Legacy checkpoints without `anchor` only compare tasks.
 */
export function groupMatchesCheckpoint(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
  checkpoint: BlockGroupCheckpoint,
): boolean {
  if (!tasksMatchCheckpoint(group.tasks, checkpoint)) return false
  if (!checkpoint.anchor) return true
  return (
    group.anchor.kind === checkpoint.anchor.kind &&
    toLocalTimeValue(group.anchor.at) ===
      toLocalTimeValue(checkpoint.anchor.at)
  )
}

/**
 * Flip start↔end while shifting `at` by the stack's total duration so the
 * resolved blocks stay on the same calendar times.
 */
export function toggleAnchorPreservingStack(
  anchor: StackAnchor,
  totalDurationMinutes: number,
): StackAnchor {
  const nextKind = anchor.kind === 'start' ? 'end' : 'start'
  const minutes = Math.max(0, Math.round(totalDurationMinutes))
  if (minutes === 0) return { ...anchor, kind: nextKind }
  const at = new Date(anchor.at)
  if (Number.isNaN(at.getTime())) return { ...anchor, kind: nextKind }
  if (anchor.kind === 'start') {
    at.setMinutes(at.getMinutes() + minutes)
  } else {
    at.setMinutes(at.getMinutes() - minutes)
  }
  return { ...anchor, kind: nextKind, at: at.toISOString() }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Default: ends today at 9:00 local time. */
export function defaultAnchor(): StackAnchor {
  const now = new Date()
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    9,
    0,
    0,
    0,
  )
  return { kind: 'end', at: at.toISOString() }
}

export function defaultPlan(): Plan {
  return { groups: [createBlockGroup()] }
}

export function normalizeTasks(raw: unknown): Task[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (t): t is Task =>
        Boolean(t) &&
        typeof t === 'object' &&
        typeof (t as Task).id === 'string' &&
        typeof (t as Task).title === 'string' &&
        typeof (t as Task).durationMinutes === 'number',
    )
    .map((t) => {
      const delay = t.delay === true
      const note = optionalNote(t.note)
      const alarms = normalizeBlockAlarms(t.alarms)
      const location = optionalLocation(t.location)
      const color = optionalColor(t.color)
      return {
        id: t.id,
        title: t.title,
        durationMinutes: Math.max(1, Math.round(t.durationMinutes) || 1),
        ...(t.empty === true || delay ? { empty: true } : {}),
        ...(delay ? { delay: true } : {}),
        ...(t.disabled === true ? { disabled: true } : {}),
        ...(t.done === true ? { done: true } : {}),
        ...(note ? { note } : {}),
        ...(alarms ? { alarms } : {}),
        ...(location ? { location } : {}),
        ...(color ? { color } : {}),
      }
    })
}

export function normalizeAnchor(raw: unknown): StackAnchor {
  if (
    raw &&
    typeof raw === 'object' &&
    ((raw as StackAnchor).kind === 'start' ||
      (raw as StackAnchor).kind === 'end') &&
    typeof (raw as StackAnchor).at === 'string'
  ) {
    return {
      kind: (raw as StackAnchor).kind,
      at: (raw as StackAnchor).at,
      ...((raw as StackAnchor).pinned === true
        ? {
            pinned: true,
            ...(typeof (raw as StackAnchor).pinnedAt === 'string'
              ? { pinnedAt: (raw as StackAnchor).pinnedAt }
              : {}),
          }
        : {}),
    }
  }
  return defaultAnchor()
}

function normalizeCheckpoint(raw: unknown): BlockGroupCheckpoint | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const c = raw as Partial<BlockGroupCheckpoint>
  if (!Array.isArray(c.tasks)) return undefined
  const tasks = c.tasks
    .filter(
      (
        t,
      ): t is {
        title: string
        durationMinutes: number
        empty?: boolean
        delay?: boolean
        disabled?: boolean
        note?: string
        alarms?: BlockAlarm[]
        location?: string
        color?: string
      } =>
        Boolean(t) &&
        typeof t === 'object' &&
        typeof (t as { title?: unknown }).title === 'string' &&
        typeof (t as { durationMinutes?: unknown }).durationMinutes ===
          'number',
    )
    .map((t) => {
      const delay = t.delay === true
      const note = optionalNote(
        typeof t.note === 'string' ? t.note : undefined,
      )
      const alarms = normalizeBlockAlarms(t.alarms)
      const location = optionalLocation(
        typeof t.location === 'string' ? t.location : undefined,
      )
      const color = optionalColor(
        typeof t.color === 'string' ? t.color : undefined,
      )
      return {
        title: t.title,
        durationMinutes: Math.max(1, Math.round(t.durationMinutes) || 1),
        ...(t.empty === true || delay ? { empty: true } : {}),
        ...(delay ? { delay: true } : {}),
        ...(t.disabled === true ? { disabled: true } : {}),
        ...(note ? { note } : {}),
        ...(alarms ? { alarms } : {}),
        ...(location ? { location } : {}),
        ...(color ? { color } : {}),
      }
    })
  const anchor =
    c.anchor &&
    typeof c.anchor === 'object' &&
    ((c.anchor as StackAnchor).kind === 'start' ||
      (c.anchor as StackAnchor).kind === 'end') &&
    typeof (c.anchor as StackAnchor).at === 'string'
      ? {
          kind: (c.anchor as StackAnchor).kind,
          at: (c.anchor as StackAnchor).at,
        }
      : undefined
  return {
    tasks,
    savedAt:
      typeof c.savedAt === 'string' ? c.savedAt : new Date().toISOString(),
    ...(anchor ? { anchor } : {}),
  }
}

function normalizeGroup(raw: unknown): BlockGroup | null {
  if (!raw || typeof raw !== 'object') return null
  const g = raw as Partial<BlockGroup>
  if (typeof g.id !== 'string' || !g.id) return null
  const name =
    typeof g.name === 'string' && g.name.trim() ? g.name.trim() : undefined
  const color =
    typeof g.color === 'string' && g.color.trim() ? g.color.trim() : undefined
  const legacyHidden = (g as { hidden?: boolean }).hidden === true
  const enabled =
    g.enabled === false || (legacyHidden && g.enabled !== true)
      ? false
      : undefined
  const checkpoint = normalizeCheckpoint(g.checkpoint)
  const intendedEndAt =
    typeof g.intendedEndAt === 'string' && g.intendedEndAt
      ? g.intendedEndAt
      : undefined
  const calendarGuests = normalizeCalendarGuests(g.calendarGuests)
  return {
    id: g.id,
    tasks: normalizeTasks(g.tasks),
    anchor: normalizeAnchor(g.anchor),
    ...(name ? { name } : {}),
    ...(color ? { color } : {}),
    ...(enabled === false ? { enabled: false } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    ...(intendedEndAt ? { intendedEndAt } : {}),
    ...(calendarGuests ? { calendarGuests } : {}),
  }
}

export function toLocalInputValue(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function fromLocalInputValue(value: string): string {
  return new Date(value).toISOString()
}

/** HH:mm for `<input type="time">`. */
export function toLocalTimeValue(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Apply HH:mm onto the date portion of `baseIso`. */
export function fromLocalTimeValue(value: string, baseIso: string): string {
  const base = new Date(baseIso)
  if (Number.isNaN(base.getTime())) return baseIso
  const match = /^(\d{1,2}):(\d{2})/.exec(value)
  if (!match) return baseIso
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return baseIso
  }
  base.setHours(hours, minutes, 0, 0)
  return base.toISOString()
}

export type ClockTimeField = 'hour' | 'minute'

/**
 * Step a local wall-clock time by whole hours or `stepMinutes` ticks.
 * Minute steps snap to the step grid in the step direction, then move
 * by `steps * stepMinutes` minutes — rolling the hour/day when crossing :00.
 */
export function stepLocalTime(
  iso: string,
  field: ClockTimeField,
  steps: number,
  stepMinutes = 5,
): string {
  if (steps === 0) return iso
  const step = Math.max(1, Math.round(stepMinutes) || 5)
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (field === 'hour') {
    d.setHours(d.getHours() + steps)
    return d.toISOString()
  }
  const m = d.getMinutes()
  const snapped =
    steps > 0 ? Math.floor(m / step) * step : Math.ceil(m / step) * step
  d.setMinutes(snapped, 0, 0)
  d.setTime(d.getTime() + steps * step * 60_000)
  return d.toISOString()
}

/** Normalize stored plan shapes (groups + legacy single stack / Task[]). */
export function migratePlan(raw: unknown): Plan | null {
  if (!raw || typeof raw !== 'object') return null

  // Current shape: { groups: BlockGroup[] }
  if ('groups' in raw && Array.isArray((raw as Plan).groups)) {
    const groups = (raw as Plan).groups
      .map((g) => normalizeGroup(g))
      .filter((g): g is BlockGroup => g != null)
    return { groups: groups.length > 0 ? groups : [createBlockGroup()] }
  }

  // Previous shape: { tasks, anchor } → one group
  if ('tasks' in raw && Array.isArray((raw as { tasks: unknown }).tasks)) {
    const legacy = raw as { tasks: unknown; anchor?: unknown }
    return {
      groups: [
        createBlockGroup({
          tasks: normalizeTasks(legacy.tasks),
          anchor: normalizeAnchor(legacy.anchor),
        }),
      ],
    }
  }

  // Oldest shape: Task[] with optional per-task anchors
  if (Array.isArray(raw)) {
    const tasks: Task[] = []
    let anchor = defaultAnchor()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const t = item as {
        id?: string
        title?: string
        durationMinutes?: number
        anchor?: StackAnchor
      }
      if (!t.id || !t.title || typeof t.durationMinutes !== 'number') continue
      const alarms = normalizeBlockAlarms(
        (t as { alarms?: unknown }).alarms,
      )
      tasks.push({
        id: t.id,
        title: t.title,
        durationMinutes: Math.max(1, Math.round(t.durationMinutes) || 1),
        ...(alarms ? { alarms } : {}),
      })
      if (t.anchor?.kind && t.anchor?.at) {
        anchor = t.anchor
      }
    }
    return { groups: [createBlockGroup({ tasks, anchor })] }
  }

  return null
}

export function createTask(
  input: Omit<Task, 'id'> & { id?: string },
): Task {
  const delay = input.delay === true
  const note = optionalNote(input.note)
  const alarms = normalizeBlockAlarms(input.alarms)
  const location = optionalLocation(input.location)
  const color = optionalColor(input.color)
  return {
    id: input.id ?? newId(),
    title: input.title.trim() || 'Untitled',
    durationMinutes: Math.max(1, Math.round(input.durationMinutes) || 1),
    ...(input.empty || delay ? { empty: true } : {}),
    ...(delay ? { delay: true } : {}),
    ...(input.disabled === true ? { disabled: true } : {}),
    ...(input.done === true ? { done: true } : {}),
    ...(note ? { note } : {}),
    ...(alarms ? { alarms } : {}),
    ...(location ? { location } : {}),
    ...(color ? { color } : {}),
  }
}

/** Insert fresh tasks at an ordered-list boundary, clamping the boundary. */
export function insertTasksAt(
  tasks: Task[],
  inputs: Omit<Task, 'id'>[],
  index: number,
): Task[] {
  const next = [...tasks]
  const at = Math.max(0, Math.min(index, next.length))
  next.splice(at, 0, ...inputs.map((input) => createTask(input)))
  return next
}

/**
 * Lay out the ordered task list from a shared start or end anchor.
 * - start: first task begins at `at`, subsequent tasks follow
 * - end: last task finishes at `at`, previous tasks stack backward
 * - disabled tasks keep their place in the array but consume no time
 *   (start === end at the current cursor)
 */
export function resolveStack(
  tasks: Task[],
  anchor: StackAnchor,
): ResolvedTask[] {
  if (tasks.length === 0) return []
  const at = new Date(anchor.at)
  if (Number.isNaN(at.getTime())) return []

  if (anchor.kind === 'start') {
    let cursor = at.getTime()
    return tasks.map((task) => {
      if (isTaskDisabled(task)) {
        const instant = new Date(cursor)
        return { ...cloneTask(task), start: instant, end: instant }
      }
      const start = new Date(cursor)
      const end = new Date(cursor + task.durationMinutes * 60_000)
      cursor = end.getTime()
      return { ...cloneTask(task), start, end }
    })
  }

  let cursor = at.getTime()
  const resolved: ResolvedTask[] = new Array(tasks.length)
  for (let i = tasks.length - 1; i >= 0; i -= 1) {
    const task = tasks[i]!
    if (isTaskDisabled(task)) {
      const instant = new Date(cursor)
      resolved[i] = { ...cloneTask(task), start: instant, end: instant }
      continue
    }
    const end = new Date(cursor)
    const start = new Date(cursor - task.durationMinutes * 60_000)
    cursor = start.getTime()
    resolved[i] = { ...cloneTask(task), start, end }
  }
  return resolved
}

/** How long before or after a resolved occurrence it remains current. */
export const OCCURRENCE_WINDOW_GRACE_MS = 60 * 60_000

/** Remove occurrence pinning, returning the reusable clock-time template. */
export function unpinAnchor(anchor: StackAnchor): StackAnchor {
  if (anchor.pinned !== true) return { kind: anchor.kind, at: anchor.at }
  const { pinned: _pinned, pinnedAt: _pinnedAt, ...template } = anchor
  return template
}

/** Move the anchor's clock time onto `day` and mark that occurrence explicit. */
export function pinAnchorOnDay(
  anchor: StackAnchor,
  day: Date,
  now: Date = new Date(),
): StackAnchor {
  return {
    ...anchorOnDay(anchor, day),
    pinned: true,
    pinnedAt: now.toISOString(),
  }
}

function activeStackBounds(
  tasks: Task[],
  anchor: StackAnchor,
): { startMs: number; endMs: number } | null {
  const active = resolveStack(tasks, anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  if (active.length === 0) return null
  return {
    startMs: active[0]!.start.getTime(),
    endMs: active[active.length - 1]!.end.getTime(),
  }
}

function addLocalDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/**
 * Whether the anchor's pin still represents the relevant occurrence. Future
 * pins stay valid until their occurrence would have ended plus the restart
 * grace; a live run stays pinned for as long as it carries `intendedEndAt`.
 * A pin placed after its occurrence had already expired — a back-dated pin
 * for updating a past plan — stays current until it is manually unpinned.
 */
export function isAnchorPinCurrent(
  group: Pick<BlockGroup, 'tasks' | 'anchor'> & {
    intendedEndAt?: string
  },
  now: Date = new Date(),
): boolean {
  if (group.anchor.pinned !== true) return false
  if (group.intendedEndAt) return true
  const bounds = activeStackBounds(group.tasks, group.anchor)
  // Empty groups have no end to expire against yet; keep the explicit date
  // so pinning before adding blocks is not silently discarded.
  if (!bounds) return true
  const expiryMs = bounds.endMs + OCCURRENCE_WINDOW_GRACE_MS
  if (now.getTime() <= expiryMs) return true
  const pinnedAtMs = Date.parse(group.anchor.pinnedAt ?? '')
  return Number.isFinite(pinnedAtMs) && pinnedAtMs > expiryMs
}

/**
 * Whether pinning `day` now would land on an occurrence whose expiry already
 * passed — i.e. create a back-dated pin that stays until unpinned. Drives
 * the picker's past-day warning.
 */
export function isBackDatedPinDay(
  tasks: Task[],
  anchor: StackAnchor,
  day: Date,
  now: Date = new Date(),
): boolean {
  const bounds = activeStackBounds(
    tasks,
    anchorOnDay(unpinAnchor(anchor), day),
  )
  return (
    bounds !== null &&
    now.getTime() > bounds.endMs + OCCURRENCE_WINDOW_GRACE_MS
  )
}

/**
 * Infer which nearby daily occurrence of a reusable clock-time template `now`
 * refers to. Candidates are built on local calendar days rather than trusting
 * the stored date, so a stale concrete date cannot pull a floating plan with
 * it. Active, imminent, and recently ended occurrences win within their grace
 * window; otherwise the next upcoming occurrence is the useful inference.
 * Long stacks include enough surrounding days to cover their duration.
 */
function inferOccurrenceAnchorForNow(
  tasks: Task[],
  anchor: StackAnchor,
  now: Date,
): StackAnchor {
  const template = unpinAnchor(anchor)
  const durationDays = Math.max(
    1,
    Math.ceil(stackDurationMinutes(tasks) / (24 * 60)),
  )
  const nowMs = now.getTime()
  let best: {
    anchor: StackAnchor
    intervalDistance: number
    startDistance: number
    dayDistance: number
  } | null = null
  let upcoming: {
    anchor: StackAnchor
    startMs: number
    dayDistance: number
  } | null = null

  for (let dayOffset = -durationDays; dayOffset <= durationDays; dayOffset++) {
    const candidate = anchorOnDay(template, addLocalDays(now, dayOffset))
    const bounds = activeStackBounds(tasks, candidate)
    if (!bounds) continue
    if (
      nowMs >= bounds.startMs - OCCURRENCE_WINDOW_GRACE_MS &&
      nowMs <= bounds.endMs + OCCURRENCE_WINDOW_GRACE_MS
    ) {
      const intervalDistance =
        nowMs < bounds.startMs
          ? bounds.startMs - nowMs
          : nowMs > bounds.endMs
            ? nowMs - bounds.endMs
            : 0
      const startDistance = Math.abs(nowMs - bounds.startMs)
      const next = {
        anchor: candidate,
        intervalDistance,
        startDistance,
        dayDistance: Math.abs(dayOffset),
      }
      if (
        !best ||
        next.intervalDistance < best.intervalDistance ||
        (next.intervalDistance === best.intervalDistance &&
          next.startDistance < best.startDistance) ||
        (next.intervalDistance === best.intervalDistance &&
          next.startDistance === best.startDistance &&
          next.dayDistance < best.dayDistance)
      ) {
        best = next
      }
    }
    if (bounds.startMs > nowMs) {
      const next = {
        anchor: candidate,
        startMs: bounds.startMs,
        dayDistance: Math.abs(dayOffset),
      }
      if (
        !upcoming ||
        next.startMs < upcoming.startMs ||
        (next.startMs === upcoming.startMs &&
          next.dayDistance < upcoming.dayDistance)
      ) {
        upcoming = next
      }
    }
  }

  return best?.anchor ?? upcoming?.anchor ?? anchorOnDay(template, now)
}

/**
 * Resolve the occurrence execution should use right now. A current pin is
 * authoritative; otherwise infer from the reusable clock time and `now`.
 */
export function occurrenceAnchorForNow(
  tasks: Task[],
  anchor: StackAnchor,
  now: Date,
  intendedEndAt?: string,
): StackAnchor {
  if (
    anchor.pinned === true &&
    isAnchorPinCurrent({ tasks, anchor, intendedEndAt }, now)
  ) {
    return anchor
  }
  return inferOccurrenceAnchorForNow(tasks, anchor, now)
}

/**
 * Resolve the occurrence rendering and planning actions use right now. A
 * current pin is authoritative, an active run stays concrete even for legacy
 * unpinned data, and floating templates use the same now-based inference as
 * execution.
 */
export type ExecutingGroupSelection =
  | string
  | readonly string[]
  | null
  | undefined

function executingGroupSelectionHas(
  selection: ExecutingGroupSelection,
  groupId: string,
): boolean {
  return Array.isArray(selection)
    ? selection.includes(groupId)
    : selection === groupId
}

export function resolveCurrentOccurrenceAnchor(
  group: BlockGroup,
  now: Date = new Date(),
  executingGroupId?: ExecutingGroupSelection,
): StackAnchor {
  if (executingGroupSelectionHas(executingGroupId, group.id)) return group.anchor
  return occurrenceAnchorForNow(
    group.tasks,
    group.anchor,
    now,
    group.intendedEndAt,
  )
}

export function projectGroupsForCurrentOccurrence(
  groups: BlockGroup[],
  now: Date = new Date(),
  executingGroupId?: ExecutingGroupSelection,
): BlockGroup[] {
  return groups.map((group) => {
    const anchor = resolveCurrentOccurrenceAnchor(
      group,
      now,
      executingGroupId,
    )
    if (anchor === group.anchor) return group
    return { ...group, anchor }
  })
}

/** Occurrence target shared by Google Calendar writes and deletes. */
export function resolveCalendarActionTarget(
  group: BlockGroup,
  now: Date = new Date(),
  executingGroupId?: ExecutingGroupSelection,
): { anchor: StackAnchor; dayKey: string } {
  const anchor = resolveCurrentOccurrenceAnchor(group, now, executingGroupId)
  return { anchor, dayKey: stackDayKey(group.tasks, anchor) }
}

export function shiftAnchor(anchor: StackAnchor, deltaMs: number): StackAnchor {
  return {
    ...anchor,
    at: new Date(new Date(anchor.at).getTime() + deltaMs).toISOString(),
  }
}

/** Round a minute count to the nearest multiple of 5 (0, 5, 10, …). */
export function roundMinutesToNearestFive(minutes: number): number {
  return roundMinutesToStep(minutes, 5)
}

/** Round a minute count to the nearest multiple of `step` (0, step, …). */
export function roundMinutesToStep(minutes: number, step = 5): number {
  if (!Number.isFinite(minutes)) return 0
  const s = Math.max(1, Math.round(step) || 5)
  return Math.max(0, Math.round(minutes / s) * s)
}

export type GotDelayedPlan = {
  ok: true
  /** Index in `tasks` to insert the delay block before (length = append). */
  index: number
  delayMinutes: number
}

/**
 * Plan an "I got delayed" insertion. Always succeeds with at least 5 minutes.
 *
 * When `now` is inside a block: insert before that block (or the previous
 * active block when still within 5 minutes of the current block's start),
 * sized from that block's start to now (nearest 5 minutes, minimum 5).
 *
 * When `now` is outside the stack: append at the end. After the stack ends,
 * size from stack end to now; otherwise use 5 minutes. Execution passes
 * `concreteOccurrence` so an active run is never remapped at midnight.
 */
export function planGotDelayed(
  tasks: Task[],
  anchor: StackAnchor,
  now: Date = new Date(),
  concreteOccurrence = false,
): GotDelayedPlan {
  if (tasks.length === 0) {
    return { ok: true, index: 0, delayMinutes: 5 }
  }
  const resolved = resolveStack(
    tasks,
    concreteOccurrence
      ? anchor
      : occurrenceAnchorForNow(tasks, anchor, now),
  )
  const t = now.getTime()
  const currentIndex = resolved.findIndex(
    (task) =>
      !isTaskDisabled(task) &&
      task.start.getTime() <= t &&
      t < task.end.getTime(),
  )

  if (currentIndex >= 0) {
    const current = resolved[currentIndex]!
    const elapsedMinutes = (t - current.start.getTime()) / 60_000
    let insertIndex = currentIndex
    if (elapsedMinutes < 5) {
      for (let i = currentIndex - 1; i >= 0; i -= 1) {
        if (!isTaskDisabled(resolved[i]!)) {
          insertIndex = i
          break
        }
      }
    }
    const from = resolved[insertIndex]!
    const delayMinutes = Math.max(
      5,
      roundMinutesToNearestFive((t - from.start.getTime()) / 60_000),
    )
    return { ok: true, index: insertIndex, delayMinutes }
  }

  const active = resolved.filter((task) => !isTaskDisabled(task))
  const stackEnd = (active.at(-1) ?? resolved.at(-1))!.end.getTime()
  const delayMinutes =
    t > stackEnd
      ? Math.max(5, roundMinutesToNearestFive((t - stackEnd) / 60_000))
      : 5
  return { ok: true, index: tasks.length, delayMinutes }
}

/** Insert the delay block before the interrupted block (or append). */
export function applyGotDelayed(
  group: BlockGroup,
  now: Date = new Date(),
  concreteOccurrence = false,
): BlockGroup {
  const planned = planGotDelayed(
    group.tasks,
    group.anchor,
    now,
    concreteOccurrence,
  )
  const delay = createTask({
    title: 'Delay',
    durationMinutes: planned.delayMinutes,
    delay: true,
  })
  const tasks = [...group.tasks]
  tasks.splice(planned.index, 0, delay)
  return {
    ...group,
    tasks,
  }
}

/**
 * True when wall-clock `now` belongs to this group's current occurrence —
 * from an hour before start through an hour after end. A current pin is
 * authoritative; otherwise execution infers the nearby occurrence from the
 * clock template.
 */
export function isGroupExecutableNow(
  group: Pick<BlockGroup, 'tasks' | 'anchor' | 'enabled'> & {
    intendedEndAt?: string
  },
  now: Date = new Date(),
): boolean {
  if (group.enabled === false || group.tasks.length === 0) return false
  const resolved = resolveStack(
    group.tasks,
    occurrenceAnchorForNow(
      group.tasks,
      group.anchor,
      now,
      group.intendedEndAt,
    ),
  ).filter(
    (task) => !isTaskDisabled(task),
  )
  if (resolved.length === 0) return false
  const t = now.getTime()
  const stackStart = resolved[0]!.start.getTime()
  const stackEnd = resolved[resolved.length - 1]!.end.getTime()
  return (
    t >= stackStart - OCCURRENCE_WINDOW_GRACE_MS &&
    t <= stackEnd + OCCURRENCE_WINDOW_GRACE_MS
  )
}

/**
 * True when execution would pin an occurrence whose first active block is
 * still ahead. An expired past pin stays excluded rather than silently
 * floating the plan onto a future day.
 */
export function isGroupStartableInFuture(
  group: Pick<BlockGroup, 'tasks' | 'anchor'> & {
    intendedEndAt?: string
  },
  now: Date = new Date(),
): boolean {
  if (group.tasks.length === 0) return false
  if (group.anchor.pinned === true) {
    const pinnedBounds = activeStackBounds(group.tasks, group.anchor)
    if (
      !pinnedBounds ||
      pinnedBounds.endMs + OCCURRENCE_WINDOW_GRACE_MS < now.getTime()
    ) {
      return false
    }
  }
  const resolved = resolveStack(
    group.tasks,
    occurrenceAnchorForNow(
      group.tasks,
      group.anchor,
      now,
      group.intendedEndAt,
    ),
  ).filter(
    (task) => !isTaskDisabled(task),
  )
  if (resolved.length === 0) return false
  return resolved[0]!.start.getTime() > now.getTime()
}

/** How long after the last active block a forgotten run is ended (default). */
export const EXECUTION_AUTO_END_AFTER_MS = 2 * 60 * 60 * 1000

/** First-start/last-end span of the non-disabled resolved blocks. */
export function executionActiveSpan(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
): { startMs: number; endMs: number } | null {
  const resolved = resolveStack(group.tasks, group.anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  if (resolved.length === 0) return null
  const startMs = resolved[0]!.start.getTime()
  const endMs = resolved[resolved.length - 1]!.end.getTime()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null
  }
  return { startMs, endMs }
}

/** Strict interval intersection; touching endpoints do not overlap. */
export function executionSpansOverlap(
  a: { startMs: number; endMs: number },
  b: { startMs: number; endMs: number },
): boolean {
  return a.startMs < b.endMs && a.endMs > b.startMs
}

/** Whether two plans' non-disabled resolved block spans overlap. */
export function executionGroupsOverlap(
  a: Pick<BlockGroup, 'tasks' | 'anchor'>,
  b: Pick<BlockGroup, 'tasks' | 'anchor'>,
): boolean {
  const aSpan = executionActiveSpan(a)
  const bSpan = executionActiveSpan(b)
  return Boolean(aSpan && bSpan && executionSpansOverlap(aSpan, bSpan))
}

/**
 * Instant at which a run should auto-end: `afterMs` after the last
 * non-disabled resolved block (stored anchor, not remapped onto today).
 * `null` when the stack has no active blocks.
 */
export function executionAutoEndAt(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
  afterMs: number = EXECUTION_AUTO_END_AFTER_MS,
): number | null {
  const resolved = resolveStack(group.tasks, group.anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  const last = resolved.at(-1)
  if (!last) return null
  return last.end.getTime() + afterMs
}

/**
 * Whether an alarm fire time is suppressed by the run auto-end deadline.
 * The deadline itself remains armable; only a fire time strictly after it is
 * suppressed. (`shouldAutoEndExecution` still ends the run at the deadline.)
 */
export function executionAutoEndSuppressesFireAt(
  fireAtMs: number,
  autoEndAtMs: number | null,
): boolean {
  return autoEndAtMs != null && fireAtMs > autoEndAtMs
}

export function shouldAutoEndExecution(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
  now: Date = new Date(),
  afterMs: number = EXECUTION_AUTO_END_AFTER_MS,
): boolean {
  const at = executionAutoEndAt(group, afterMs)
  return at != null && now.getTime() >= at
}

/**
 * The confirmation message for ending a run, or null when ending cannot
 * interrupt alarms. The owner warns only while enabled alarms still lie
 * ahead; any other device warns when ending could kill alarms scheduled
 * on the iOS owner (or on an unknown owner device). Web-owned runs warn
 * with the honest constraint that browser alarms exist only while that
 * browser remains open.
 */
export function endRunAlarmNotice(options: {
  isOwner: boolean
  ownerPlatform: string | undefined
  ownerLabel?: string
  /** Owner's enabled alarms that will still fire (run-mutes applied). */
  enabledUpcomingCount: number
  /**
   * Upcoming armable alarm rules — the conservative count for non-owners,
   * who warn on raw rules since synced run-mutes can lag a publish behind.
   * Alarms suppressed because auto-end happens first are excluded by the caller.
   */
  upcomingCount: number
}): string | null {
  if (options.isOwner) {
    return options.enabledUpcomingCount > 0
      ? 'End this run? Alarms for this run will turn off.'
      : null
  }
  if (options.upcomingCount <= 0) return null
  if (options.ownerPlatform === 'ios') {
    const device =
      options.ownerLabel?.trim() || 'the device that started this run'
    return `End this run? Alarms may still be scheduled on ${device}.`
  }
  if (options.ownerPlatform === 'web') {
    const device = options.ownerLabel?.trim() || 'the browser that started this run'
    return `End this run? Alarms may still ring in ${device} while it remains open.`
  }
  if (options.ownerPlatform == null) {
    return 'End this run? Alarms may still be scheduled on the device that started this run.'
  }
  return null
}

/**
 * Compare resolved stack end to `intendedEndAt`: late, early, or on time.
 * Prefer the stored concrete occurrence when it best matches the intended end;
 * otherwise use the group's clock time remapped onto `day`.
 */
export type StackEndStatus =
  | {
      kind: 'late'
      delayedMinutes: number
      actualEnd: Date
      intendedEnd: Date
    }
  | {
      kind: 'early'
      earlyMinutes: number
      actualEnd: Date
      intendedEnd: Date
    }
  | {
      kind: 'on-time'
      actualEnd: Date
      intendedEnd: Date
    }

export function getStackEndStatus(
  group: Pick<BlockGroup, 'tasks' | 'anchor' | 'intendedEndAt'>,
  day: Date = new Date(),
): StackEndStatus | null {
  if (!group.intendedEndAt) return null
  const intendedEnd = new Date(group.intendedEndAt)
  if (Number.isNaN(intendedEnd.getTime())) return null
  const storedResolved = resolveStack(group.tasks, group.anchor)
  const remappedResolved = resolveStack(group.tasks, anchorOnDay(group.anchor, day))
  const intendedMs = intendedEnd.getTime()
  const endDistance = (resolved: ResolvedTask[]) => {
    const end = resolved.at(-1)?.end.getTime()
    return end == null ? Infinity : Math.abs(end - intendedMs)
  }
  const resolved =
    endDistance(storedResolved) <= endDistance(remappedResolved)
      ? storedResolved
      : remappedResolved
  const actualEnd = resolved.at(-1)?.end
  if (!actualEnd) return null
  const deltaMinutes = Math.round(
    (actualEnd.getTime() - intendedEnd.getTime()) / 60_000,
  )
  if (deltaMinutes > 0) {
    return {
      kind: 'late',
      delayedMinutes: deltaMinutes,
      actualEnd,
      intendedEnd,
    }
  }
  if (deltaMinutes < 0) {
    return {
      kind: 'early',
      earlyMinutes: -deltaMinutes,
      actualEnd,
      intendedEnd,
    }
  }
  return { kind: 'on-time', actualEnd, intendedEnd }
}

/**
 * When the resolved stack end is after `intendedEndAt`, return how late we are.
 */
export function getStackDelayOverrun(
  group: Pick<BlockGroup, 'tasks' | 'anchor' | 'intendedEndAt'>,
  day: Date = new Date(),
): {
  delayedMinutes: number
  actualEnd: Date
  intendedEnd: Date
} | null {
  const status = getStackEndStatus(group, day)
  if (!status || status.kind !== 'late') return null
  return {
    delayedMinutes: status.delayedMinutes,
    actualEnd: status.actualEnd,
    intendedEnd: status.intendedEnd,
  }
}

/**
 * Flip a group to start-anchored (preserving stack position), pin it to the
 * occurrence `now` belongs to, and capture `intendedEndAt` from the resolved
 * end when not already set. The explicit pin is what keeps a stop → restart
 * after midnight attached to the same overnight occurrence.
 */
export function prepareGroupForExecution(
  group: BlockGroup,
  now: Date = new Date(),
): BlockGroup {
  const totalMinutes = stackDurationMinutes(group.tasks)
  // Resolve the occurrence first. Flipping an early Ends anchor after
  // remapping would otherwise move its previous-day start onto tomorrow.
  const occurrenceAnchor = occurrenceAnchorForNow(
    group.tasks,
    group.anchor,
    now,
    group.intendedEndAt,
  )
  const occurrenceStartAnchor =
    occurrenceAnchor.kind === 'start'
      ? occurrenceAnchor
      : toggleAnchorPreservingStack(occurrenceAnchor, totalMinutes)
  const anchor = { ...occurrenceStartAnchor, pinned: true }
  if (group.intendedEndAt) {
    return group.anchor.kind === 'start' &&
      group.anchor.at === anchor.at &&
      group.anchor.pinned === true
      ? group
      : { ...group, anchor }
  }
  const resolved = resolveStack(group.tasks, anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  const end = resolved[resolved.length - 1]?.end
  return {
    ...group,
    anchor,
    ...(end && !Number.isNaN(end.getTime())
      ? { intendedEndAt: end.toISOString() }
      : {}),
  }
}

/** Local midnight for the given calendar day (defaults to today). */
export function startOfLocalDay(date: Date = new Date()): Date {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * Whole-local-day offsets of the active stack's first start and last end
 * relative to a reference day (usually today): 0 means the time falls on the
 * reference day itself, +1 the day after it, -1 the day before it, and so on.
 * Null when the stack has no active tasks.
 */
export function stackBoundaryDayOffsets(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
  referenceDay: Date,
): { start: number; end: number } | null {
  const active = resolveStack(group.tasks, group.anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  if (active.length === 0) return null
  const ref = startOfLocalDay(referenceDay)
  return {
    start: utcDayNumber(startOfLocalDay(active[0]!.start)) - utcDayNumber(ref),
    end:
      utcDayNumber(startOfLocalDay(active[active.length - 1]!.end)) -
      utcDayNumber(ref),
  }
}

/**
 * Inclusive first/last local calendar days occupied by a group's resolved
 * stack (using the stored anchor, not remapped onto a view day). Empty when
 * there are no tasks or the stack cannot be resolved.
 */
export function stackOccupiedLocalDays(
  group: Pick<BlockGroup, 'tasks' | 'anchor'>,
): { first: Date; last: Date } | null {
  const resolved = resolveStack(group.tasks, group.anchor).filter(
    (task) => !isTaskDisabled(task),
  )
  if (resolved.length === 0) return null
  const first = startOfLocalDay(resolved[0]!.start)
  // Exactly-midnight ends belong to the previous day.
  const last = startOfLocalDay(
    new Date(resolved[resolved.length - 1]!.end.getTime() - 1),
  )
  if (last.getTime() < first.getTime()) return { first, last: first }
  return { first, last }
}

/**
 * Local day the resolved stack starts on — the day pushed-event history is
 * scoped by. Unlike the anchor's own day, this stays the same whether the
 * stack is anchored from its start or its end, so toggling Starts/Ends on a
 * midnight-crossing stack can't orphan its push records.
 */
export function stackDayKey(tasks: Task[], anchor: StackAnchor): string {
  const days = stackOccupiedLocalDays({ tasks, anchor })
  return days ? localDateKey(days.first) : localDateKey(anchor.at)
}

/**
 * Pick the day blocks should attach to for a FullCalendar visible range.
 * Prefer `preferred` when set and inside the range (e.g. the anchor day after
 * a Starts/Ends toggle), then today; otherwise the range start.
 */
export function pickViewDate(
  rangeStart: Date,
  rangeEnd: Date,
  now: Date = new Date(),
  preferred?: Date | null,
): Date {
  if (
    preferred &&
    !Number.isNaN(preferred.getTime()) &&
    preferred >= rangeStart &&
    preferred < rangeEnd
  ) {
    return startOfLocalDay(preferred)
  }
  if (now >= rangeStart && now < rangeEnd) {
    return startOfLocalDay(now)
  }
  return startOfLocalDay(rangeStart)
}

/** Keep the anchor's clock time; place it on the given local calendar day. */
export function anchorOnDay(anchor: StackAnchor, day: Date): StackAnchor {
  const at = new Date(anchor.at)
  if (Number.isNaN(at.getTime())) return anchor
  const next = startOfLocalDay(day)
  next.setHours(
    at.getHours(),
    at.getMinutes(),
    at.getSeconds(),
    at.getMilliseconds(),
  )
  return { ...anchor, at: next.toISOString() }
}

/** True when the local calendar day of `isoOrDate` is today or tomorrow. */
export function isTodayOrTomorrow(isoOrDate: string | Date): boolean {
  const target =
    typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  if (Number.isNaN(target.getTime())) return true
  const today = startOfLocalDay()
  const tomorrow = startOfLocalDay()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const day = startOfLocalDay(target).getTime()
  return day === today.getTime() || day === tomorrow.getTime()
}

export function localDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tues', 'Wed', 'Thurs', 'Fri', 'Sat'] as const
const LONG_WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

export function shortWeekday(date: Date): string {
  return SHORT_WEEKDAYS[date.getDay()]!
}

export function longWeekday(date: Date): string {
  return LONG_WEEKDAYS[date.getDay()]!
}

function utcDayNumber(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) /
    (24 * 60 * 60_000)
}

/** Whole local-calendar-day offset from `from` to `to`, independent of DST. */
export function localDayOffset(from: Date, to: Date): number {
  return utcDayNumber(to) - utcDayNumber(from)
}

/** Compact occurrence-day chip label: weekday near now, otherwise month/day. */
export function formatOccurrenceDayLabel(
  date: Date,
  now: Date = new Date(),
): string {
  const day = startOfLocalDay(date)
  const diff = utcDayNumber(day) - utcDayNumber(startOfLocalDay(now))
  if (Math.abs(diff) <= 6) return shortWeekday(day)
  const month = new Intl.DateTimeFormat(undefined, { month: 'short' }).format(day)
  return `${month} ${day.getDate()}`
}

export function formatCompactOccurrenceDayLabel(
  date: Date,
  now: Date = new Date(),
): string {
  const label = formatOccurrenceDayLabel(date, now)
  if (label === 'Tues') return 'Tue'
  if (label === 'Thurs') return 'Thu'
  return label
}

export function formatLocalDate(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  const month = new Intl.DateTimeFormat(undefined, { month: 'short' }).format(d)
  return `${shortWeekday(d)}, ${month} ${d.getDate()}`
}

export function formatCalendarDay(date: Date): string {
  const month = new Intl.DateTimeFormat(undefined, { month: 'long' }).format(date)
  return `${shortWeekday(date)}, ${month} ${date.getDate()}`
}

export function formatCalendarRange(
  start: Date,
  endExclusive: Date,
  viewType: 'timeGridDay' | 'timeGridThreeDay' | 'timeGridWeek',
): string {
  const last = new Date(endExclusive.getTime() - 1)
  if (viewType === 'timeGridDay') {
    return formatCalendarDay(start)
  }

  const sameMonth =
    start.getFullYear() === last.getFullYear() &&
    start.getMonth() === last.getMonth()

  if (sameMonth) {
    const month = new Intl.DateTimeFormat(undefined, { month: 'long' }).format(start)
    return `${shortWeekday(start)}, ${month} ${start.getDate()} – ${shortWeekday(last)}, ${month} ${last.getDate()}`
  }

  return `${formatCalendarDay(start)} – ${formatCalendarDay(last)}`
}

const COMMITTED_DAYS_KEY = 'time-blocking.committed-days'

export function loadCommittedDays(): string[] {
  try {
    const raw = localStorage.getItem(COMMITTED_DAYS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((d): d is string => typeof d === 'string')
      : []
  } catch {
    return []
  }
}

export function hasCommittedOnDay(dateKey: string): boolean {
  return loadCommittedDays().includes(dateKey)
}

export function markCommittedDay(dateKey: string): void {
  if (!dateKey) return
  const days = new Set(loadCommittedDays())
  days.add(dateKey)
  localStorage.setItem(COMMITTED_DAYS_KEY, JSON.stringify([...days]))
}

export type SavedBlock = {
  id: string
  title: string
  durationMinutes: number
  empty?: boolean
  note?: string
  alarms?: BlockAlarm[]
  location?: string
  color?: string
}

export type BlockLibraryCategory = {
  id: string
  name: string
  blocks: SavedBlock[]
}

export type BlockLibrary = {
  categories: BlockLibraryCategory[]
  updatedAt: string
}

export function createSavedBlock(
  input: Omit<SavedBlock, 'id'> & { id?: string },
): SavedBlock {
  const note = optionalNote(input.note)
  const alarms = normalizeBlockAlarms(input.alarms)
  const location = optionalLocation(input.location)
  const color = optionalColor(input.color)
  return {
    id: input.id ?? newId(),
    title: input.title.trim(),
    durationMinutes: Math.max(1, Math.round(input.durationMinutes) || 1),
    ...(input.empty ? { empty: true } : {}),
    ...(note ? { note } : {}),
    ...(alarms ? { alarms } : {}),
    ...(location ? { location } : {}),
    ...(color ? { color } : {}),
  }
}

function normalizeSavedBlock(raw: unknown): SavedBlock | null {
  if (!raw || typeof raw !== 'object') return null
  const b = raw as Partial<SavedBlock>
  if (typeof b.id !== 'string' || !b.id) return null
  if (typeof b.title !== 'string') return null
  if (typeof b.durationMinutes !== 'number') return null
  return createSavedBlock({
    id: b.id,
    title: b.title,
    durationMinutes: b.durationMinutes,
    empty: b.empty === true,
    note: typeof b.note === 'string' ? b.note : undefined,
    alarms: Array.isArray(b.alarms) ? b.alarms : undefined,
    location: typeof b.location === 'string' ? b.location : undefined,
    color: typeof b.color === 'string' ? b.color : undefined,
  })
}

function normalizeBlockLibraryCategory(raw: unknown): BlockLibraryCategory | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Partial<BlockLibraryCategory>
  if (typeof c.id !== 'string' || !c.id) return null
  if (typeof c.name !== 'string') return null
  if (!Array.isArray(c.blocks)) return null
  const blocks = c.blocks
    .map(normalizeSavedBlock)
    .filter((b): b is SavedBlock => b != null)
  return {
    id: c.id,
    name: c.name.trim() || 'Untitled',
    blocks,
  }
}

export function normalizeBlockLibrary(raw: unknown): BlockLibrary {
  if (!raw || typeof raw !== 'object') {
    return { categories: [], updatedAt: new Date().toISOString() }
  }
  const data = raw as Partial<BlockLibrary>
  if (!Array.isArray(data.categories)) {
    return { categories: [], updatedAt: new Date().toISOString() }
  }
  const categories = data.categories
    .map(normalizeBlockLibraryCategory)
    .filter((c): c is BlockLibraryCategory => c != null)
  return {
    categories,
    updatedAt:
      typeof data.updatedAt === 'string'
        ? data.updatedAt
        : new Date().toISOString(),
  }
}

export function defaultBlockLibrary(): BlockLibrary {
  const block = (id: string, title: string, durationMinutes: number) =>
    createSavedBlock({ id, title, durationMinutes })
  return {
    categories: [
      {
        id: 'default-morning',
        name: 'Morning',
        blocks: [
          block('default-morning-wake', 'Wake', 15),
          block('default-morning-slow-wake', 'Slow wake', 30),
          block('default-morning-hygiene', 'Morning hygiene', 10),
          block('default-morning-work-out', 'Work out', 30),
          block('default-morning-shower', 'Shower', 15),
          block('default-morning-long-shower', 'Long shower', 25),
          block('default-morning-post-shower', 'Post-shower', 10),
          block('default-morning-get-dressed', 'Get dressed', 10),
          block('default-morning-make-breakfast', 'Make breakfast', 15),
          block('default-morning-eat-breakfast', 'Eat breakfast', 15),
          block(
            'default-morning-time-block-day',
            'Time block for the day',
            10,
          ),
          block('default-morning-drive-to-work', 'Drive to work', 25),
          block('default-morning-carpool', 'Carpool', 35),
        ],
      },
      {
        id: 'default-work',
        name: 'Work',
        blocks: [
          block('default-work-email-messages', 'Email & messages', 20),
          block('default-work-meeting-30m', 'Meeting (30m)', 30),
          block('default-work-meeting-60m', 'Meeting (60m)', 60),
          block('default-work-quick-task', 'Quick task', 15),
          block('default-work-deep-work', 'Deep work', 60),
          block('default-work-focus-work', 'Focus work', 45),
          block('default-work-lunch', 'Lunch', 30),
          block('default-work-break', 'Break', 15),
          block('default-work-wrap-up', 'Wrap up', 15),
          block('default-work-walk-to-car', 'Walk to car', 5),
        ],
      },
      {
        id: 'default-evening',
        name: 'Evening',
        blocks: [
          block('default-evening-drive-home', 'Drive home', 30),
          block('default-evening-carpool', 'Carpool', 40),
          block('default-evening-walk', 'Evening walk', 20),
          block('default-evening-make-dinner', 'Make dinner', 30),
          block('default-evening-eat-dinner', 'Eat dinner', 20),
          block('default-evening-clean-up-dinner', 'Clean up dinner', 15),
          block('default-evening-chores', 'Chores', 20),
          block('default-evening-family-time', 'Family time', 45),
          block('default-evening-personal-project', 'Personal project', 30),
          block('default-evening-dregs-teeth', 'Dregs and teeth', 15),
          block('default-evening-tidy', 'Evening tidy', 15),
          block('default-evening-wind-down', 'Wind down', 30),
          block('default-evening-read', 'Read', 30),
          block(
            'default-evening-time-block-tomorrow',
            'Time block for tomorrow',
            10,
          ),
          block('default-evening-sleep-7h', 'Sleep (7h)', 420),
          block('default-evening-sleep-8h', 'Sleep (8h)', 480),
        ],
      },
    ],
    updatedAt: new Date().toISOString(),
  }
}

export function blockLibraryKey(categoryId: string, blockId: string): string {
  return `${categoryId}:${blockId}`
}

export function parseBlockLibraryKey(
  key: string,
): { categoryId: string; blockId: string } | null {
  const idx = key.indexOf(':')
  if (idx <= 0) return null
  return { categoryId: key.slice(0, idx), blockId: key.slice(idx + 1) }
}

export function resolveSavedBlocksFromKeys(
  library: BlockLibrary,
  keys: string[],
): SavedBlock[] {
  const result: SavedBlock[] = []
  for (const key of keys) {
    const parsed = parseBlockLibraryKey(key)
    if (!parsed) continue
    const category = library.categories.find((c) => c.id === parsed.categoryId)
    const block = category?.blocks.find((b) => b.id === parsed.blockId)
    if (block) result.push(block)
  }
  return result
}

export function tasksFromSavedBlocks(blocks: SavedBlock[]): Task[] {
  // SavedBlock carries its own id — drop it so repeat inserts get fresh ones.
  return blocks.map(({ id: _id, ...rest }) => createTask(rest))
}

/** True if any library block matches title/duration/empty/note/alarms/location/color (ids ignored). */
export function isTaskInBlockLibrary(
  library: BlockLibrary,
  task: Pick<
    Task,
    | 'title'
    | 'durationMinutes'
    | 'empty'
    | 'note'
    | 'alarms'
    | 'location'
    | 'color'
  >,
): boolean {
  const title = task.title.trim()
  const empty = task.empty === true
  const note = optionalNote(task.note) ?? ''
  const location = optionalLocation(task.location) ?? ''
  const color = optionalColor(task.color) ?? ''
  for (const category of library.categories) {
    for (const block of category.blocks) {
      if (
        block.title.trim() === title &&
        block.durationMinutes === task.durationMinutes &&
        (block.empty === true) === empty &&
        (optionalNote(block.note) ?? '') === note &&
        blockAlarmsMatch(block.alarms, task.alarms) &&
        (optionalLocation(block.location) ?? '') === location &&
        (optionalColor(block.color) ?? '') === color
      ) {
        return true
      }
    }
  }
  return false
}

export function touchBlockLibrary(
  categories: BlockLibraryCategory[],
): BlockLibrary {
  return {
    categories,
    updatedAt: new Date().toISOString(),
  }
}

export function insertSavedBlock(
  categories: BlockLibraryCategory[],
  categoryId: string,
  block: SavedBlock,
  index: number,
): BlockLibraryCategory[] {
  let found = false
  const next = categories.map((category) => {
    if (category.id !== categoryId) return category
    found = true
    const blocks = [...category.blocks]
    const insertAt = Math.max(0, Math.min(Math.round(index), blocks.length))
    blocks.splice(insertAt, 0, block)
    return { ...category, blocks }
  })
  return found ? next : categories
}

export function moveSavedBlock(
  categories: BlockLibraryCategory[],
  blockId: string,
  targetCategoryId: string,
  targetBlockId?: string,
  edge: 'top' | 'bottom' = 'top',
): BlockLibraryCategory[] {
  const next = categories.map((category) => ({
    ...category,
    blocks: [...category.blocks],
  }))
  const sourceCategory = next.find((category) =>
    category.blocks.some((block) => block.id === blockId),
  )
  const targetCategory = next.find(
    (category) => category.id === targetCategoryId,
  )
  if (!sourceCategory || !targetCategory) return categories

  const sourceIndex = sourceCategory.blocks.findIndex(
    (block) => block.id === blockId,
  )
  let insertAt = targetBlockId
    ? targetCategory.blocks.findIndex((block) => block.id === targetBlockId)
    : targetCategory.blocks.length
  if (insertAt < 0) insertAt = targetCategory.blocks.length
  if (edge === 'bottom' && targetBlockId) insertAt += 1
  if (sourceCategory === targetCategory) {
    if (insertAt === sourceIndex || insertAt === sourceIndex + 1) return categories
    if (sourceIndex < insertAt) insertAt -= 1
  }

  const [block] = sourceCategory.blocks.splice(sourceIndex, 1)
  if (!block) return categories
  insertAt = Math.max(0, Math.min(insertAt, targetCategory.blocks.length))
  targetCategory.blocks.splice(insertAt, 0, block)
  return next
}
