import { useEffect, useRef, useState } from 'react'
import type { BlockAlarm, Task } from '../lib/tasks'
import {
  combineDurationMinutes,
  optionalNote,
  splitDurationMinutes,
  stepDurationMinutes,
} from '../lib/tasks'
import { ALARM_SOUNDS } from '../lib/alarmSounds'
import { BellIcon, NoteIcon, TrashIcon } from './icons'
import { SoundPreviewButton } from './SoundPreviewButton'

const MAX_ALARM_OFFSET_MINUTES = 24 * 60

function newAlarmId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `alarm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

function clampAlarmOffset(minutes: number): number {
  if (!Number.isFinite(minutes)) return 0
  return Math.max(
    -MAX_ALARM_OFFSET_MINUTES,
    Math.min(MAX_ALARM_OFFSET_MINUTES, Math.round(minutes)),
  )
}

type AlarmRelation = 'at' | 'before' | 'after'

function alarmRelation(offsetMinutes: number): AlarmRelation {
  if (offsetMinutes < 0) return 'before'
  if (offsetMinutes > 0) return 'after'
  return 'at'
}

const SCRUB_PX = 25
const SCRUB_ACTIVATE_PX = 8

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
  defaultAlarmSoundId,
  autoFocusNote = false,
  autoFocusAlarms = false,
  autoFocusDuration = false,
  submitLabel,
  busy,
  previewGroupId,
  previewTaskId,
  onTaskEditPreview,
  onSubmit,
  onCancel,
  stepMinutes = 5,
}: {
  initialTitle: string
  initialDuration: number
  initialEmpty?: boolean
  initialNote?: string
  initialAlarms?: BlockAlarm[]
  /** Delay spacers omit alarm editing; existing inert rules are preserved unchanged. */
  allowAlarms?: boolean
  /** Synced default sound — "Default sound" rows preview this sound. */
  defaultAlarmSoundId?: string
  autoFocusNote?: boolean
  /** Open the alarms section when the editor mounts (e.g. Alarms menu item). */
  autoFocusAlarms?: boolean
  /** Focus duration minutes when opening the editor (e.g. row tap on an existing block). */
  autoFocusDuration?: boolean
  submitLabel: string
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
  onSubmit: (task: Omit<Task, 'id'>) => void
  onCancel: () => void
  /** Scrub / spinner grid in minutes (1, 2, 5, or 15). */
  stepMinutes?: number
}) {
  const step = Math.max(1, Math.round(stepMinutes) || 5)
  const initialSplit = splitDurationMinutes(initialDuration)
  const [title, setTitle] = useState(initialTitle)
  const [hours, setHours] = useState<number | ''>(initialSplit.hours)
  const [minutes, setMinutes] = useState<number | ''>(initialSplit.minutes)
  const [empty, setEmpty] = useState(initialEmpty)
  const [note, setNote] = useState(initialNote)
  const [noteOpen, setNoteOpen] = useState(
    () => autoFocusNote || Boolean(initialNote.trim()),
  )
  const [alarms, setAlarms] = useState<BlockAlarm[]>(() =>
    (initialAlarms ?? []).map((alarm) => ({ ...alarm })),
  )
  const [alarmsOpen, setAlarmsOpen] = useState(
    () => autoFocusAlarms || (initialAlarms?.length ?? 0) > 0,
  )
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const minutesRef = useRef<HTMLInputElement>(null)

  function resolveTotalMinutes(h: number | '', m: number | ''): number {
    if (h === '' && m === '') return initialDuration
    return combineDurationMinutes(h === '' ? 0 : h, m === '' ? 0 : m)
  }

  useEffect(() => {
    if (!onTaskEditPreview || !previewGroupId || !previewTaskId) return
    onTaskEditPreview({
      groupId: previewGroupId,
      taskId: previewTaskId,
      title: title.trim() || initialTitle,
      durationMinutes: resolveTotalMinutes(hours, minutes),
      ...(empty ? { empty: true } : {}),
    })
  }, [
    title,
    hours,
    minutes,
    empty,
    previewGroupId,
    previewTaskId,
    onTaskEditPreview,
    initialTitle,
    initialDuration,
  ])

  useEffect(() => {
    if (!autoFocusNote) return
    noteRef.current?.focus()
  }, [autoFocusNote])

  useEffect(() => {
    if (autoFocusNote || !autoFocusDuration) return
    minutesRef.current?.focus()
    minutesRef.current?.select()
  }, [autoFocusNote, autoFocusDuration])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  function setTotalDuration(total: number) {
    const split = splitDurationMinutes(total)
    setHours(split.hours)
    setMinutes(split.minutes)
  }

  function commitDurationBlur() {
    if (hours === '' && minutes === '') {
      setTotalDuration(initialDuration)
      return
    }
    const normalized = normalizeDurationFields(hours, minutes)
    setHours(normalized.hours)
    setMinutes(normalized.minutes)
  }

  function handleHoursChange(raw: string) {
    if (raw === '') {
      setHours('')
      return
    }
    const next = Number(raw)
    if (!Number.isFinite(next)) return
    const prev = typeof hours === 'number' ? hours : 0
    const delta = next - prev
    if (Math.abs(delta) === 1) {
      setHours(Math.max(0, prev + delta))
      return
    }
    setHours(Math.max(0, Math.round(next)))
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
    setMinutes(Math.max(0, Math.round(next)))
  }

  function beginHoursScrub(e: React.PointerEvent<HTMLInputElement>) {
    const originHours = typeof hours === 'number' ? hours : 0
    const originMinutes = typeof minutes === 'number' ? minutes : 0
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
    const current = typeof hours === 'number' ? hours : 0
    if (direction === 'up') {
      setHours(current + 1)
      return
    }
    setHours(Math.max(0, current - 1))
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
    const signed =
      relation === 'at'
        ? 0
        : relation === 'before'
          ? -magnitude
          : magnitude
    updateAlarm(id, { offsetMinutes: signed })
  }

  function addAlarm() {
    setAlarms((current) => [
      ...current,
      {
        id: newAlarmId(),
        pin: 'start',
        offsetMinutes: 0,
      },
    ])
    setAlarmsOpen(true)
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    const normalized = normalizeDurationFields(hours, minutes)
    const cleanAlarms = alarms
      .map((alarm) => ({
        ...alarm,
        offsetMinutes: clampAlarmOffset(alarm.offsetMinutes),
      }))
      .filter(
        (alarm) =>
          alarm.pin === 'start' || alarm.pin === 'middle' || alarm.pin === 'end',
      )
    onSubmit({
      title: title.trim(),
      durationMinutes: combineDurationMinutes(
        normalized.hours,
        normalized.minutes,
      ),
      ...(empty ? { empty: true } : {}),
      ...(optionalNote(note) ? { note: optionalNote(note) } : {}),
      ...(cleanAlarms.length > 0 ? { alarms: cleanAlarms } : {}),
    })
  }

  return (
    <form className="task-form" onSubmit={handleSubmit} noValidate>
      <input
        className="task-form-name"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Event Name"
        aria-label="Event name"
        required
        autoFocus={!autoFocusNote && !autoFocusDuration}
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
      {allowAlarms && alarmsOpen && (
        <div className="task-form-alarms">
          {alarms.map((alarm) => {
            const relation = alarmRelation(alarm.offsetMinutes)
            const minutesAbs = Math.abs(alarm.offsetMinutes)
            return (
              <div className="task-form-alarm-row" key={alarm.id}>
                {relation !== 'at' && (
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={MAX_ALARM_OFFSET_MINUTES}
                    value={minutesAbs}
                    aria-label="Alarm offset minutes"
                    onChange={(e) => {
                      const next = Number(e.target.value)
                      if (!Number.isFinite(next)) return
                      setAlarmOffset(alarm.id, relation, next)
                    }}
                  />
                )}
                <select
                  value={relation}
                  aria-label="Alarm timing relative to pin"
                  onChange={(e) => {
                    const next = e.target.value as AlarmRelation
                    // Switching off "at" with zero minutes — default to a
                    // sensible 5 so the alarm actually moves off the pin.
                    const minutes =
                      next !== 'at' && minutesAbs === 0 ? 5 : minutesAbs
                    setAlarmOffset(alarm.id, next, minutes)
                  }}
                >
                  <option value="before">min before</option>
                  <option value="after">min after</option>
                  <option value="at">at</option>
                </select>
                <select
                  value={alarm.pin}
                  aria-label="Alarm pin"
                  onChange={(e) => {
                    const pin = e.target.value
                    if (pin === 'start' || pin === 'middle' || pin === 'end') {
                      updateAlarm(alarm.id, { pin })
                    }
                  }}
                >
                  <option value="start">start</option>
                  <option value="middle">middle</option>
                  <option value="end">end</option>
                </select>
                <span className="task-form-alarm-sound">
                  <select
                    value={alarm.soundId ?? ''}
                    aria-label="Alarm sound"
                    onChange={(e) => {
                      const soundId = e.target.value
                      if (!soundId) {
                        setAlarms((current) =>
                          current.map((a) => {
                            if (a.id !== alarm.id) return a
                            const next = { ...a }
                            delete next.soundId
                            return next
                          }),
                        )
                        return
                      }
                      updateAlarm(alarm.id, { soundId })
                    }}
                  >
                    <option value="">Default sound</option>
                    {ALARM_SOUNDS.map((sound) => (
                      <option key={sound.id} value={sound.id}>
                        {sound.label}
                      </option>
                    ))}
                  </select>
                  <SoundPreviewButton
                    soundId={alarm.soundId ?? defaultAlarmSoundId}
                  />
                </span>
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
          <button
            type="button"
            className="settings-text-link task-form-alarm-add"
            onClick={addAlarm}
          >
            + Add alarm
          </button>
        </div>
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
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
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
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
            aria-label="Duration minutes"
          />
          <span className="muted">m</span>
        </div>
        <div className="task-form-actions">
          <button
            type="button"
            className={[
              'btn',
              'btn-ghost',
              'btn-sm',
              'task-empty-toggle',
              empty ? 'is-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={empty}
            title={
              empty
                ? 'Show on calendar'
                : 'Empty block — hide from calendar, keep time gap'
            }
            onClick={() => setEmpty((current) => !current)}
          >
            ∅
          </button>
          <button
            type="button"
            className={[
              'btn',
              'btn-ghost',
              'btn-sm',
              'task-note-toggle',
              noteOpen || Boolean(note.trim()) ? 'is-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={noteOpen}
            aria-label={note.trim() ? 'Edit note' : 'Add note'}
            title={note.trim() ? 'Edit note' : 'Add note'}
            onClick={() => {
              setNoteOpen((open) => {
                if (open) return false
                queueMicrotask(() => noteRef.current?.focus())
                return true
              })
            }}
          >
            <NoteIcon />
          </button>
          {allowAlarms && (
            <button
              type="button"
              className={[
                'btn',
                'btn-ghost',
                'btn-sm',
                'task-note-toggle',
                'task-alarm-toggle',
                alarmsOpen || alarms.length > 0 ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={alarmsOpen}
              aria-label={alarms.length > 0 ? 'Edit alarms' : 'Add alarm'}
              title={
                alarms.length > 0
                  ? `${alarms.length} alarm${alarms.length === 1 ? '' : 's'}`
                  : 'Add alarm'
              }
              onClick={() => setAlarmsOpen((open) => !open)}
            >
              <BellIcon />
              {alarms.length > 0 && (
                <span className="task-alarm-toggle-count" aria-hidden>
                  {alarms.length}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={busy}
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </form>
  )
}
