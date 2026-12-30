import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlockAlarm, Task } from '../lib/tasks'
import {
  BLOCK_ALARM_OFFSET_LIMIT_MINUTES,
  combineDurationMinutes,
  optionalLocation,
  optionalNote,
  splitDurationMinutes,
  stepDurationMinutes,
} from '../lib/tasks'
import { DEFAULT_ALARM_SOUND_ID } from '../lib/alarmSounds'
import {
  describeAlarmCollision,
  formatAlarmTimeList,
  type AlarmCollision,
  type AlarmIssue,
} from '../lib/blockAlarms'
import { resolveClockFormat, type ClockFormat } from '../lib/clockFormat'
import { AlarmSoundSelect } from './AlarmSoundSelect'
import { ColorSwatchGrid } from './ColorSwatchGrid'
import { BLOCK_COLOR_PRESETS } from '../lib/colors'
import { BellIcon, DisableBlockIcon, TrashIcon, WarningIcon } from './icons'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { FixedMenuPortal } from './FixedMenuPortal'
import { isAnyMenuOpen } from '../lib/menuDismiss'

function clampAlarmOffset(minutes: number): number {
  if (!Number.isFinite(minutes)) return 0
  return Math.max(
    -BLOCK_ALARM_OFFSET_LIMIT_MINUTES,
    Math.min(BLOCK_ALARM_OFFSET_LIMIT_MINUTES, Math.round(minutes)),
  )
}

function describeAlarmIssue(issue: AlarmIssue): string {
  return issue.kind === 'collision'
    ? describeAlarmCollision(issue.collision)
    : 'This alarm fires after the plan has ended'
}

type AlarmRelation = 'before' | 'after'

type AlarmTimingOption = {
  key: string
  pin: BlockAlarm['pin']
  relation: AlarmRelation | 'at'
  label: string
  /** Rendered outer width in px, so the select hugs the selected label. */
  width: number
}

const ALARM_TIMING_OPTIONS: readonly AlarmTimingOption[] = [
  { key: 'at-start', pin: 'start', relation: 'at', label: '🟢 At the start', width: 112 },
  { key: 'at-middle', pin: 'middle', relation: 'at', label: '🟡 At the middle', width: 124 },
  { key: 'at-end', pin: 'end', relation: 'at', label: '🔴 At the end', width: 107 },
  { key: 'before-start', pin: 'start', relation: 'before', label: '◀︎🟢 before the start', width: 150 },
  { key: 'after-start', pin: 'start', relation: 'after', label: '🟢▶︎ after the start', width: 138 },
  { key: 'before-end', pin: 'end', relation: 'before', label: '◀︎🔴 before the end', width: 145 },
  { key: 'after-end', pin: 'end', relation: 'after', label: '🔴▶︎ after the end', width: 133 },
]

const SCRUB_PX = 25
const SCRUB_ACTIVATE_PX = 8

function ChevronIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 2.2 8.2 6 4 9.8" />
    </svg>
  )
}

function normalizeDurationFields(
  hours: number | '',
  minutes: number | '',
): { hours: number; minutes: number } {
  let hoursVal = hours === '' ? 0 : Math.max(0, Math.round(hours))
  let minutesVal = minutes === '' ? 0 : Math.max(0, Math.round(minutes))
  if (minutesVal >= 60) {
    hoursVal += Math.floor(minutesVal / 60)
    minutesVal = minutesVal % 60
  }
  return { hours: hoursVal, minutes: minutesVal }
}

function beginVerticalScrub(
  e: React.PointerEvent<HTMLInputElement>,
  applyTick: (tick: number) => void,
) {
  if (e.button !== 0) return
  const input = e.currentTarget
  const startY = e.clientY
  const startX = e.clientX
  const pointerId = e.pointerId
  let active = false
  let lastTick = 0

  function onMove(ev: PointerEvent) {
    if (ev.pointerId !== pointerId) return
    const dx = ev.clientX - startX
    const dy = ev.clientY - startY
    if (!active) {
      if (Math.abs(dy) < SCRUB_ACTIVATE_PX) return
      if (Math.abs(dy) < Math.abs(dx)) {
        cleanup(false)
        return
      }
      active = true
      document.body.classList.add('is-datetime-scrubbing')
      input.blur()
      try {
        input.setPointerCapture(pointerId)
      } catch {
        /* ignore */
      }
    }
    ev.preventDefault()
    const tick = Math.trunc(-dy / SCRUB_PX)
    if (tick === lastTick) return
    lastTick = tick
    applyTick(tick)
  }

  function cleanup(focusForTyping: boolean) {
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', onUp)
    document.removeEventListener('pointercancel', onUp)
    document.body.classList.remove('is-datetime-scrubbing')
    try {
      if (input.hasPointerCapture(pointerId)) {
        input.releasePointerCapture(pointerId)
      }
    } catch {
      /* ignore */
    }
    if (focusForTyping) {
      input.focus()
      input.select()
    }
  }

  function onUp(ev: PointerEvent) {
    if (ev.pointerId !== pointerId) return
    cleanup(!active)
  }

  document.addEventListener('pointermove', onMove, { passive: false })
  document.addEventListener('pointerup', onUp)
  document.addEventListener('pointercancel', onUp)
}

export function TaskFieldsForm({
  initialTitle,
  initialDuration,
  initialEmpty = false,
  initialNote = '',
  initialAlarms,
  allowAlarms = true,
  blockStartMs,
  clockFormat,
  initialLocation = '',
  autoFocusNote = false,
  autoFocusLocation = false,
  autoFocusDuration = false,
  menuOverModal = false,
  onTitlePasteMultiline,
  initialColor,
  colorResetColor,
  colorResetLabel = 'Plan color',
  busy,
  previewGroupId,
  previewTaskId,
  onTaskEditPreview,
  alarmIssues,
  onApply,
  onClose,
  onSaveAndAddAnother,
  onDelete,
  stepMinutes = 5,
  defaultSoundId = DEFAULT_ALARM_SOUND_ID,
}: {
  initialTitle: string
  initialDuration: number
  initialEmpty?: boolean
  initialNote?: string
  initialAlarms?: BlockAlarm[]
  /** Delay spacers omit alarm editing; existing inert rules are preserved unchanged. */
  allowAlarms?: boolean
  /** Resolved start (ms) of the block being edited — lets the collapsed
   *  alarm summary list clock times. Omitted where no anchor exists
   *  (block library, unsaved new block). */
  blockStartMs?: number
  /** Clock render style for the collapsed alarm summary. */
  clockFormat?: ClockFormat
  initialLocation?: string
  autoFocusNote?: boolean
  /** Focus the location field when opening the editor (e.g. row menu "Add location"). */
  autoFocusLocation?: boolean
  /** Portal the options menu above a modal (block library editor). */
  menuOverModal?: boolean
  /** Focus duration minutes when opening the editor (e.g. row tap on an existing block). */
  autoFocusDuration?: boolean
  /** Fired when multi-line text is pasted into the title (bulk-add seam). */
  onTitlePasteMultiline?: (text: string) => void
  /** Existing block color when editing. */
  initialColor?: string
  /** Resolved color behind the "Plan color" reset swatch — providing it
   *  renders the inline color row. */
  colorResetColor?: string
  /** Tooltip/label for the reset (inherit) swatch. */
  colorResetLabel?: string
  busy?: boolean
  previewGroupId?: string
  previewTaskId?: string
  onTaskEditPreview?: (preview: {
    groupId: string
    taskId: string
    title: string
    durationMinutes: number
    empty?: boolean
  } | null) => void
  /** Group-aware check for editing-time alarm issues: instant collisions
   * (the resolver arms only one per instant) and rules firing after the
   * plan ends. Absent — e.g. block library — falls back to collisions among
   * this block's own alarms. */
  alarmIssues?: (draft: {
    durationMinutes: number
    alarms: BlockAlarm[]
  }) => ReadonlyMap<string, AlarmIssue[]>
  /** Fired with the normalized draft whenever it changes — edits apply live. */
  onApply: (task: Omit<Task, 'id'>) => void
  /** Close the editor (Escape, Done, Enter on a field). */
  onClose: () => void
  /** Save this draft and open the next blank custom block (Cmd/Ctrl-Return
   *  during a fresh Custom session). */
  onSaveAndAddAnother?: () => void
  /** Delete the block outright — adds a "Delete block" item to the ··· menu. */
  onDelete?: () => void
  /** Scrub / spinner grid in minutes (1, 2, 5, or 15). */
  stepMinutes?: number
  /** Synced default stamped on new alarm rows and soundless legacy rows. */
  defaultSoundId?: string
}) {
  const step = Math.max(1, Math.round(stepMinutes) || 5)
  const initialSplit = splitDurationMinutes(initialDuration)
  const [title, setTitle] = useState(initialTitle)
  const [hours, setHours] = useState<number | ''>(initialSplit.hours)
  const [minutes, setMinutes] = useState<number | ''>(initialSplit.minutes)
  // Per-field last-valid duration: a cleared or invalid field resolves as
  // its previous value rather than collapsing to 0 (and the 1-minute floor).
  const lastValidDurationRef = useRef({
    hours: initialSplit.hours,
    minutes: initialSplit.minutes,
  })
  function setHoursField(v: number | '') {
    setHours(v)
    if (v !== '') lastValidDurationRef.current.hours = v
  }
  function setMinutesField(v: number | '') {
    setMinutes(v)
    if (v !== '') lastValidDurationRef.current.minutes = v
  }

  const resolveTotalMinutes = useCallback(
    (h: number | '', m: number | ''): number =>
      combineDurationMinutes(
        h === '' ? lastValidDurationRef.current.hours : h,
        m === '' ? lastValidDurationRef.current.minutes : m,
      ),
    [],
  )
  const [empty, setEmpty] = useState(initialEmpty)
  const [color, setColor] = useState(initialColor)
  const [note, setNote] = useState(initialNote)
  const [noteOpen, setNoteOpen] = useState(
    () => autoFocusNote || Boolean(initialNote.trim()),
  )
  const [alarms, setAlarms] = useState<BlockAlarm[]>(() =>
    (initialAlarms ?? []).map((alarm) => ({ ...alarm })),
  )
  const [alarmOffsetDraft, setAlarmOffsetDraft] = useState<
    Record<string, string>
  >({})
  const [alarmsCollapsed, setAlarmsCollapsed] = useState(
    () => (initialAlarms?.length ?? 0) >= 2,
  )
  const draftDuration = resolveTotalMinutes(hours, minutes)
  const alarmIssueMap = useMemo(() => {
    if (alarmIssues) {
      return alarmIssues({ durationMinutes: draftDuration, alarms })
    }
    const byOffset = new Map<number, BlockAlarm[]>()
    for (const alarm of alarms) {
      if (alarm.disabled === true) continue
      const base =
        alarm.pin === 'middle'
          ? draftDuration / 2
          : alarm.pin === 'end'
            ? draftDuration
            : 0
      const rel = base + alarm.offsetMinutes
      const bucket = byOffset.get(rel)
      if (bucket) bucket.push(alarm)
      else byOffset.set(rel, [alarm])
    }
    // Same-block alarms share their key prefix once inserted, so the
    // smallest id wins — the same ordering resolveBlockAlarms applies.
    const collisions = new Map<string, AlarmCollision>()
    for (const bucket of byOffset.values()) {
      if (bucket.length < 2) continue
      const ranked = [...bucket].sort((a, b) => a.id.localeCompare(b.id))
      for (const alarm of ranked) {
        collisions.set(alarm.id, {
          fires: alarm === ranked[0],
          others: ranked
            .filter((other) => other !== alarm)
            .map((other) => ({
              taskTitle: '',
              sameTask: true,
              ...(other.name?.trim() ? { name: other.name.trim() } : {}),
              fires: other === ranked[0],
            })),
        })
      }
    }
    const issues = new Map<string, AlarmIssue[]>()
    for (const [alarmId, collision] of collisions) {
      issues.set(alarmId, [{ kind: 'collision', collision }])
    }
    return issues
  }, [alarmIssues, alarms, draftDuration])
  const hasAlarmIssue = alarms.some(
    (alarm) => (alarmIssueMap.get(alarm.id)?.length ?? 0) > 0,
  )
  const alarmIssueSummary = Array.from(
    new Set(
      alarms.flatMap((alarm) =>
        (alarmIssueMap.get(alarm.id) ?? []).map(describeAlarmIssue),
      ),
    ),
  ).join('\n')
  const alarmSummaryTimes = useMemo(() => {
    if (blockStartMs == null || alarms.length < 2) return ''
    const fireAts = alarms
      .map(
        (alarm) =>
          blockStartMs +
          ((alarm.pin === 'middle'
            ? draftDuration / 2
            : alarm.pin === 'end'
              ? draftDuration
              : 0) +
            alarm.offsetMinutes) *
            60_000,
      )
      .sort((a, b) => a - b)
    return formatAlarmTimeList(fireAts, resolveClockFormat(clockFormat), {
      tight: true,
    })
  }, [alarms, blockStartMs, draftDuration, clockFormat])
  const [location, setLocation] = useState(initialLocation)
  const [locationOpen, setLocationOpen] = useState(
    () => autoFocusLocation || Boolean(initialLocation.trim()),
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })
  const formRef = useRef<HTMLFormElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const locationRef = useRef<HTMLInputElement>(null)
  const minutesRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!onTaskEditPreview || !previewGroupId || !previewTaskId) return
    onTaskEditPreview({
      groupId: previewGroupId,
      taskId: previewTaskId,
      title: title.trim() || initialTitle,
      durationMinutes: resolveTotalMinutes(hours, minutes),
      ...(empty ? { empty: true } : {}),
      ...(color ? { color } : {}),
    })
  }, [
    title,
    hours,
    minutes,
    empty,
    color,
    previewGroupId,
    previewTaskId,
    onTaskEditPreview,
    initialTitle,
    resolveTotalMinutes,
  ])

  useEffect(() => {
    if (!autoFocusNote) return
    noteRef.current?.focus()
  }, [autoFocusNote])

  useEffect(() => {
    if (!autoFocusLocation) return
    locationRef.current?.focus()
  }, [autoFocusLocation])

  useEffect(() => {
    if (autoFocusNote || !autoFocusDuration) return
    minutesRef.current?.focus()
    minutesRef.current?.select()
    // Mount-only: autoFocusDuration is derived from live task data (e.g.
    // title non-blank) and can flip mid-session under live apply — it must
    // not steal focus when it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      if (isAnyMenuOpen()) return
      e.preventDefault()
      closeEditor()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose])

  /**
   * Live apply: fires onApply whenever the normalized draft changes after
   * mount. A blank title never applies (the committed value holds the last
   * non-blank one; a fresh draft block is discarded by the caller on close).
   * Valid duration edits apply live too; a blanked-out field resolves as its
   * last valid value until another valid number arrives.
   */
  const lastAppliedRef = useRef<string | null | undefined>(undefined)

  function buildDraft(durationMinutes: number): Omit<Task, 'id'> | null {
    const trimmedTitle = title.trim()
    if (!trimmedTitle) return null
    const cleanAlarms = alarms.map((alarm) => ({
      id: alarm.id,
      pin: alarm.pin,
      offsetMinutes: clampAlarmOffset(alarm.offsetMinutes),
      soundId: alarm.soundId ?? defaultSoundId,
      ...(alarm.name?.trim() ? { name: alarm.name.trim() } : {}),
      ...(alarm.disabled === true ? { disabled: true } : {}),
    }))
    const noteValue = optionalNote(note)
    const locationValue = optionalLocation(location)
    return {
      title: trimmedTitle,
      durationMinutes,
      ...(empty ? { empty: true } : {}),
      ...(color ? { color } : {}),
      ...(noteValue ? { note: noteValue } : {}),
      ...(cleanAlarms.length > 0 ? { alarms: cleanAlarms } : {}),
      ...(locationValue ? { location: locationValue } : {}),
    }
  }

  /** Commit the current draft (incl. a not-yet-blurred duration) if it
   *  differs from the last applied payload — used by programmatic closes
   *  (Escape/Enter/Done) after releasing any focused editor field. */
  function flushDraft() {
    const draft = buildDraft(resolveTotalMinutes(hours, minutes))
    if (!draft) return
    const json = JSON.stringify(draft)
    if (json === lastAppliedRef.current) return
    lastAppliedRef.current = json
    onApply(draft)
  }
  // The document-level Escape listener is registered once; keep the latest
  // closure in a ref so it never flushes stale field values.
  const flushDraftRef = useRef(flushDraft)
  flushDraftRef.current = flushDraft

  function closeEditor() {
    const active = document.activeElement
    if (active instanceof HTMLElement && formRef.current?.contains(active)) {
      active.blur()
    }
    flushDraftRef.current()
    onClose()
  }

  // Unmount paths that skip the close handlers (remote delete, group switch)
  // must not lose an unblurred duration draft; idempotent via lastAppliedRef.
  useEffect(() => () => flushDraftRef.current(), [])

  useEffect(() => {
    const draft = buildDraft(resolveTotalMinutes(hours, minutes))
    const json = draft ? JSON.stringify(draft) : null
    if (lastAppliedRef.current === undefined) {
      lastAppliedRef.current = json
      return
    }
    if (draft == null || json === lastAppliedRef.current) return
    lastAppliedRef.current = json
    onApply(draft)
    // buildDraft is a fresh closure each render; the lastAppliedRef guard
    // keeps redundant runs cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    title,
    hours,
    minutes,
    empty,
    color,
    note,
    location,
    alarms,
    defaultSoundId,
    resolveTotalMinutes,
    onApply,
  ])

  function setTotalDuration(total: number) {
    const split = splitDurationMinutes(total)
    setHoursField(split.hours)
    setMinutesField(split.minutes)
  }

  function commitDurationBlur() {
    const normalized = normalizeDurationFields(
      hours === '' ? lastValidDurationRef.current.hours : hours,
      minutes === '' ? lastValidDurationRef.current.minutes : minutes,
    )
    setHoursField(normalized.hours)
    setMinutesField(normalized.minutes)
  }

  function focusDurationField(e: React.FocusEvent<HTMLInputElement>) {
    e.currentTarget.select()
  }

  function handleHoursChange(raw: string) {
    if (raw === '') {
      setHours('')
      return
    }
    const next = Number(raw)
    if (!Number.isFinite(next)) return
    const prev =
      typeof hours === 'number' ? hours : lastValidDurationRef.current.hours
    const delta = next - prev
    if (Math.abs(delta) === 1) {
      setHoursField(Math.max(0, prev + delta))
      return
    }
    setHoursField(Math.max(0, Math.round(next)))
  }

  function handleMinutesChange(raw: string) {
    if (raw === '') {
      setMinutes('')
      return
    }
    const next = Number(raw)
    if (!Number.isFinite(next)) return
    // Native spinner ticks already land on the step grid; anything else is a
    // typed value and must be kept verbatim.
    setMinutesField(Math.max(0, Math.round(next)))
  }

  function beginHoursScrub(e: React.PointerEvent<HTMLInputElement>) {
    const originHours =
      typeof hours === 'number' ? hours : lastValidDurationRef.current.hours
    const originMinutes =
      typeof minutes === 'number'
        ? minutes
        : lastValidDurationRef.current.minutes
    beginVerticalScrub(e, (tick) => {
      setTotalDuration(
        combineDurationMinutes(Math.max(0, originHours + tick), originMinutes),
      )
    })
  }

  function beginMinutesScrub(e: React.PointerEvent<HTMLInputElement>) {
    const origin = resolveTotalMinutes(hours, minutes)
    beginVerticalScrub(e, (tick) => {
      if (tick === 0) {
        setTotalDuration(origin)
        return
      }
      if (tick > 0) {
        const floor = Math.floor(origin / step) * step
        setTotalDuration(Math.max(1, floor + tick * step))
        return
      }
      const ceil = Math.ceil(origin / step) * step
      setTotalDuration(Math.max(1, ceil + tick * step))
    })
  }

  function nudgeTotalDuration(direction: 'up' | 'down') {
    setTotalDuration(
      stepDurationMinutes(resolveTotalMinutes(hours, minutes), direction, step),
    )
  }

  function nudgeHours(direction: 'up' | 'down') {
    const current =
      typeof hours === 'number' ? hours : lastValidDurationRef.current.hours
    if (direction === 'up') {
      setHoursField(current + 1)
      return
    }
    setHoursField(Math.max(0, current - 1))
  }

  function updateAlarm(id: string, patch: Partial<Omit<BlockAlarm, 'id'>>) {
    setAlarms((current) =>
      current.map((alarm) =>
        alarm.id === id ? { ...alarm, ...patch } : alarm,
      ),
    )
  }

  function setAlarmOffset(id: string, relation: AlarmRelation, minutes: number) {
    const magnitude = clampAlarmOffset(Math.abs(minutes))
    updateAlarm(id, {
      offsetMinutes: relation === 'before' ? -magnitude : magnitude,
    })
  }

  function applyAlarmTiming(alarm: BlockAlarm, key: string) {
    const option = ALARM_TIMING_OPTIONS.find((o) => o.key === key)
    if (!option) return
    const magnitude = Math.abs(alarm.offsetMinutes) || 5
    updateAlarm(alarm.id, {
      pin: option.pin,
      offsetMinutes:
        option.relation === 'at'
          ? 0
          : option.relation === 'before'
            ? -magnitude
            : magnitude,
    })
  }

  function setAlarmDisabled(id: string, disabled: boolean) {
    setAlarms((current) =>
      current.map((alarm) => {
        if (alarm.id !== id) return alarm
        const next = { ...alarm }
        if (disabled) next.disabled = true
        else delete next.disabled
        return next
      }),
    )
  }

  function addAlarm() {
    setAlarmsCollapsed(false)
    setAlarms((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        pin: 'start',
        offsetMinutes: 0,
        soundId: defaultSoundId,
      },
    ])
  }

  function handleFieldEnter(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    closeEditor()
  }

  function handleFormKeyDownCapture(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== 'Enter' || (!e.metaKey && !e.ctrlKey)) return
    if (!onSaveAndAddAnother) return
    e.preventDefault()
    e.stopPropagation()
    if (!title.trim()) return
    flushDraft()
    onSaveAndAddAnother()
  }

  return (
    <form
      ref={formRef}
      className="task-form"
      onKeyDownCapture={handleFormKeyDownCapture}
      onSubmit={(e) => e.preventDefault()}
      noValidate
    >
      <input
        ref={titleRef}
        className="task-form-name"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={handleFieldEnter}
        onPaste={(e) => {
          if (!onTitlePasteMultiline) return
          const pasted = e.clipboardData.getData('text/plain')
          if (!pasted.includes('\n')) return
          e.preventDefault()
          onTitlePasteMultiline(pasted)
        }}
        placeholder="Event Name"
        aria-label="Event name"
        required
        autoFocus={!autoFocusNote && !autoFocusLocation && !autoFocusDuration}
      />
      {noteOpen && (
        <textarea
          ref={noteRef}
          className="task-form-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note"
          aria-label="Note"
          rows={3}
        />
      )}
      {locationOpen && (
        <input
          ref={locationRef}
          className="task-form-location"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          onKeyDown={handleFieldEnter}
          placeholder="Location"
          aria-label="Location"
        />
      )}
      <div className="task-form-row">
        <div className="task-form-duration">
          <input
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={hours}
            onChange={(e) => handleHoursChange(e.target.value)}
            onFocus={focusDurationField}
            onBlur={commitDurationBlur}
            onPointerDown={beginHoursScrub}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                nudgeHours('up')
                return
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                nudgeHours('down')
                return
              }
              handleFieldEnter(e)
            }}
            aria-label="Duration hours"
          />
          <span className="muted">h</span>
          <input
            ref={minutesRef}
            type="number"
            inputMode="numeric"
            min={0}
            step={step}
            className="task-form-duration-mins"
            value={minutes}
            onChange={(e) => handleMinutesChange(e.target.value)}
            onFocus={focusDurationField}
            onBlur={commitDurationBlur}
            onPointerDown={beginMinutesScrub}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                nudgeTotalDuration('up')
                return
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                nudgeTotalDuration('down')
                return
              }
              handleFieldEnter(e)
            }}
            aria-label="Duration minutes"
          />
          <span className="muted">m</span>
        </div>
        {colorResetColor !== undefined && (
          <div className="task-form-colors">
            <ColorSwatchGrid
              presets={BLOCK_COLOR_PRESETS}
              value={color}
              resetColor={colorResetColor}
              resetLabel={colorResetLabel}
              customValue={color ?? colorResetColor}
              disabled={busy}
              onPick={setColor}
              onPreview={setColor}
            />
          </div>
        )}
      </div>
      {allowAlarms && alarms.length > 0 && (
        <div className="task-form-alarms" role="group" aria-label="Alarms">
          {alarms.length >= 2 && (
            <button
              type="button"
              className={[
                'task-form-alarms-toggle',
                hasAlarmIssue ? 'has-issue' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-expanded={!alarmsCollapsed}
              onClick={() => setAlarmsCollapsed((collapsed) => !collapsed)}
            >
              <span className="task-form-alarms-chevron" aria-hidden>
                <ChevronIcon />
              </span>
              {alarmsCollapsed && (
                <span className="task-form-alarms-toggle-icon" aria-hidden>
                  <BellIcon />
                </span>
              )}
              {alarms.length} alarms
              {alarmsCollapsed && hasAlarmIssue && (
                <span
                  className="task-form-alarms-warning"
                  title={alarmIssueSummary}
                  aria-label={alarmIssueSummary}
                  role="img"
                >
                  <WarningIcon />
                </span>
              )}
              {alarmSummaryTimes !== '' && (
                <span className="muted"> ({alarmSummaryTimes})</span>
              )}
            </button>
          )}
          {!alarmsCollapsed && alarms.map((alarm) => {
                const issues = alarmIssueMap.get(alarm.id) ?? []
                const relation = alarm.offsetMinutes > 0 ? 'after' : 'before'
                const minutesAbs = Math.abs(alarm.offsetMinutes)
                const timingKey = `${alarm.offsetMinutes === 0 ? 'at' : relation}-${alarm.pin}`
                const timingOption = ALARM_TIMING_OPTIONS.find(
                  (option) => option.key === timingKey,
                )
                const timingLabel =
                  timingOption?.label ??
                  `${relation} the middle`
                const timingWidth = timingOption?.width ?? 138
                const soundId = alarm.soundId ?? defaultSoundId
                return (
                  <div
                    className={[
                      'task-form-alarm-row',
                      alarm.disabled ? 'is-disabled' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    key={alarm.id}
                  >
                    <div className="task-form-alarm-body">
                      <div className="task-form-alarm-timing">
                        {minutesAbs !== 0 && (
                          <>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={BLOCK_ALARM_OFFSET_LIMIT_MINUTES}
                              value={alarmOffsetDraft[alarm.id] ?? minutesAbs}
                              aria-label="Alarm minutes"
                              onFocus={(e) => {
                                e.currentTarget.select()
                                setAlarmOffsetDraft((d) => ({
                                  ...d,
                                  [alarm.id]: String(minutesAbs),
                                }))
                              }}
                              onChange={(e) => {
                                const raw = e.target.value
                                setAlarmOffsetDraft((d) => ({
                                  ...d,
                                  [alarm.id]: raw,
                                }))
                                if (raw === '') return
                                const next = Number(raw)
                                if (!Number.isFinite(next)) return
                                setAlarmOffset(alarm.id, relation, next)
                              }}
                              onBlur={() =>
                                setAlarmOffsetDraft((d) => {
                                  if (!(alarm.id in d)) return d
                                  const next = { ...d }
                                  delete next[alarm.id]
                                  return next
                                })
                              }
                            />
                            <span>m</span>
                          </>
                        )}
                        <select
                          value={timingKey}
                          aria-label="Alarm timing"
                          style={{ width: timingWidth }}
                          onChange={(e) => applyAlarmTiming(alarm, e.target.value)}
                        >
                          {ALARM_TIMING_OPTIONS.map((option) => (
                            <option key={option.key} value={option.key}>
                              {option.label}
                            </option>
                          ))}
                          {!ALARM_TIMING_OPTIONS.some(
                            (option) => option.key === timingKey,
                          ) && (
                            <option value={timingKey}>{timingLabel}</option>
                          )}
                        </select>
                      </div>
                      <div className="task-form-alarm-controls">
                        <input
                          type="text"
                          className="task-form-alarm-name"
                          value={alarm.name ?? ''}
                          placeholder="Name (optional)"
                          aria-label="Alarm name"
                          maxLength={80}
                          onChange={(e) =>
                            updateAlarm(alarm.id, { name: e.target.value })
                          }
                        />
                        <AlarmSoundSelect
                          value={soundId}
                          menuOverModal={menuOverModal}
                          onChange={(id) => updateAlarm(alarm.id, { soundId: id })}
                        />
                      </div>
                      {issues.map((issue) => {
                        const collision =
                          issue.kind === 'collision' ? issue.collision : null
                        const suppressing = collision?.fires === true
                        return (
                          <div
                            key={issue.kind}
                            className={[
                              'task-form-alarm-collision',
                              suppressing ? 'is-suppressing' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            role="status"
                          >
                            {!suppressing && <span aria-hidden>⚠️ </span>}
                            {describeAlarmIssue(issue)}
                          </div>
                        )
                      })}
                    </div>
                    <button
                      type="button"
                      className={[
                        'icon-btn',
                        'task-form-alarm-disable',
                        alarm.disabled ? 'is-active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-pressed={alarm.disabled === true}
                      aria-label={
                        alarm.disabled ? 'Enable alarm' : 'Disable alarm'
                      }
                      title={
                        alarm.disabled
                          ? 'Enable alarm'
                          : 'Disable alarm without deleting it'
                      }
                      onClick={() =>
                        setAlarmDisabled(alarm.id, alarm.disabled !== true)
                      }
                    >
                      <DisableBlockIcon />
                    </button>
                    <button
                      type="button"
                      className="icon-btn task-form-alarm-delete"
                      aria-label="Delete alarm"
                      title="Delete alarm"
                      onClick={() =>
                        setAlarms((current) =>
                          current.filter((a) => a.id !== alarm.id),
                        )
                      }
                    >
                      <TrashIcon />
                    </button>
                  </div>
                )
              })}
        </div>
      )}
      <div className="task-form-row">
        {allowAlarms && (
          <button
            type="button"
            className="task-form-chip"
            onClick={addAlarm}
          >
            {alarms.length === 0 && <BellIcon />}
            Add alarm
          </button>
        )}
        <div className="task-form-actions">
          <button
            ref={menu.triggerRef}
            type="button"
            className={[
              'btn',
              'btn-ghost',
              'btn-sm',
              'task-form-menu-btn',
              empty || note.trim() || location.trim() ? 'is-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label="Block options"
            aria-expanded={menuOpen}
            aria-haspopup="true"
            title="Block options"
            onClick={() => setMenuOpen((open) => !open)}
          >
            ···
          </button>
          <FixedMenuPortal
            open={menuOpen}
            dropdownRef={menu.dropdownRef}
            style={menu.style}
            className={[
              'task-new-menu-dropdown',
              menuOverModal ? 'is-over-modal' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              onClick={() => {
                setMenuOpen(false)
                if (noteOpen) {
                  setNoteOpen(false)
                  return
                }
                setNoteOpen(true)
                queueMicrotask(() => noteRef.current?.focus())
              }}
            >
              {noteOpen
                ? 'Hide note'
                : optionalNote(note)
                  ? 'Edit note'
                  : 'Add note'}
            </button>
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              onClick={() => {
                setMenuOpen(false)
                if (locationOpen) {
                  setLocationOpen(false)
                  return
                }
                setLocationOpen(true)
                queueMicrotask(() => locationRef.current?.focus())
              }}
            >
              {locationOpen
                ? 'Hide location'
                : optionalLocation(location)
                  ? 'Edit location'
                  : 'Add location'}
            </button>
            <button
              type="button"
              role="menuitem"
              className={[
                'calendar-menu-item',
                empty ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                setMenuOpen(false)
                setEmpty((current) => !current)
              }}
            >
              {empty ? 'Convert to normal block' : 'Convert to empty block'}
            </button>
            {onDelete && (
              <>
                <div className="calendar-menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="calendar-menu-item"
                  onClick={() => {
                    setMenuOpen(false)
                    onDelete()
                  }}
                >
                  Delete block
                </button>
              </>
            )}
          </FixedMenuPortal>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={closeEditor}
          >
            Done
          </button>
        </div>
      </div>
    </form>
  )
}
