import { useRef, useState, useSyncExternalStore } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import {
  formatClockTime,
  parseClockTimeText,
  type ClockFormat,
  type ParsedClockTime,
} from '../lib/clockFormat'
import {
  fromLocalTimeValue,
  stepLocalTime,
  toLocalTimeValue,
  type ClockTimeField,
} from '../lib/tasks'

const SCRUB_PX = 25
const SCRUB_ACTIVATE_PX = 8
const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)'

function subscribeFinePointer(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  const media = window.matchMedia(FINE_POINTER_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

function finePointerSnapshot() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(FINE_POINTER_QUERY).matches
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function applyParsedTime(baseIso: string, time: ParsedClockTime): string {
  return fromLocalTimeValue(`${pad(time.hours)}:${pad(time.minutes)}`, baseIso)
}

function fieldFromSelection(input: HTMLInputElement): ClockTimeField {
  try {
    const start = input.selectionStart
    const end = input.selectionEnd
    if (start == null) return 'minute'
    if (start === 0 && end === input.value.length && end !== 0) return 'minute'
    const colon = input.value.indexOf(':')
    if (colon >= 0 && start <= colon) return 'hour'
  } catch {
    return 'minute'
  }
  return 'minute'
}

let measureContext: CanvasRenderingContext2D | null | undefined

function measureTextWidth(text: string, style: CSSStyleDeclaration): number {
  if (measureContext === undefined) {
    measureContext = document
      .createElement('canvas')
      .getContext('2d')
  }
  if (!measureContext) return 0
  measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  return measureContext.measureText(text).width
}

function fieldFromPoint(
  input: HTMLInputElement,
  clientX: number,
): ClockTimeField | null {
  const colon = input.value.indexOf(':')
  if (colon < 0) return null
  const rect = input.getBoundingClientRect()
  if (rect.width <= 0) return null
  const style = window.getComputedStyle(input)
  const fullWidth = measureTextWidth(input.value, style)
  const hourWidth = measureTextWidth(input.value.slice(0, colon), style)
  if (fullWidth <= 0) return null
  const paddingLeft = parseFloat(style.paddingLeft) || 0
  const paddingRight = parseFloat(style.paddingRight) || 0
  const contentWidth = Math.max(0, rect.width - paddingLeft - paddingRight)
  const textLeft = rect.left + paddingLeft + (contentWidth - fullWidth) / 2
  return clientX <= textLeft + hourWidth ? 'hour' : 'minute'
}

export type PlanTimeChangeSource = 'type' | 'step' | 'scrub'

type PlanTimeInputProps = {
  iso: string
  clockFormat: ClockFormat
  stepMinutes: number
  label: string
  disabled?: boolean
  className?: string
  onIsoChange: (iso: string, source: PlanTimeChangeSource) => void
}

/**
 * The compact anchor time control. Touch devices keep the native time input;
 * desktop focus turns it into a visible text draft whose whole value is
 * selected, so typing a complete replacement time is predictable.
 */
export function PlanTimeInput({
  iso,
  clockFormat,
  stepMinutes,
  label,
  disabled,
  className,
  onIsoChange,
}: PlanTimeInputProps) {
  const directTextEntry = useSyncExternalStore(
    subscribeFinePointer,
    finePointerSnapshot,
    () => false,
  )
  const [draft, setDraft] = useState<string | null>(null)
  const completedDraftRef = useRef(false)
  const discardDraftRef = useRef(false)
  const scrubActiveRef = useRef(false)
  const selectOnClickRef = useRef(false)
  const isoRef = useRef(iso)
  isoRef.current = iso

  const step = Math.max(1, Math.round(stepMinutes) || 5)
  const displayTime = formatClockTime(new Date(iso), clockFormat)

  function commitParsedTime(text: string, lenient: boolean): boolean {
    const parsed = parseClockTimeText(
      text,
      clockFormat,
      new Date(isoRef.current),
      { lenient },
    )
    if (!parsed) return false
    const current = new Date(isoRef.current)
    if (
      current.getHours() === parsed.hours &&
      current.getMinutes() === parsed.minutes
    ) {
      return true
    }
    onIsoChange(applyParsedTime(isoRef.current, parsed), 'type')
    return true
  }

  function beginScrub(e: ReactPointerEvent<HTMLInputElement>) {
    if (e.button !== 0 || disabled) return
    const input = e.currentTarget
    const startY = e.clientY
    const startX = e.clientX
    const pointerId = e.pointerId
    let active = false
    let lastTick = 0
    const pointerField = fieldFromPoint(input, e.clientX)
    let field: ClockTimeField = pointerField ?? 'minute'
    const originIso = isoRef.current
    scrubActiveRef.current = true
    window.getSelection()?.removeAllRanges()

    function isoForTick(tick: number): string {
      return stepLocalTime(originIso, field, tick, step)
    }

    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!active) {
        if (Math.abs(dy) < SCRUB_ACTIVATE_PX) return
        if (Math.abs(dy) < Math.abs(dx)) {
          cleanup()
          return
        }
        active = true
        field = pointerField ?? fieldFromSelection(input)
        selectOnClickRef.current = false
        document.body.classList.add('is-datetime-scrubbing')
        window.getSelection()?.removeAllRanges()
        input.blur()
        try {
          input.setPointerCapture(pointerId)
        } catch {
          /* ignore */
        }
      }
      ev.preventDefault()
      window.getSelection()?.removeAllRanges()
      const tick = Math.trunc(-dy / SCRUB_PX)
      if (tick === lastTick) return
      lastTick = tick
      onIsoChange(isoForTick(tick), 'scrub')
    }

    function cleanup() {
      scrubActiveRef.current = false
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
    }

    function onUp(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      cleanup()
    }

    document.addEventListener('pointermove', onMove, { passive: false })
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onUp)
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    if (
      scrubActiveRef.current ||
      document.body.classList.contains('is-datetime-scrubbing')
    ) {
      return
    }
    if (directTextEntry) {
      const text = e.target.value
      setDraft(text)
      completedDraftRef.current = commitParsedTime(text, false)
      return
    }
    if (!e.target.value) return
    onIsoChange(fromLocalTimeValue(e.target.value, isoRef.current), 'type')
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (directTextEntry && completedDraftRef.current && /^\d$/.test(e.key)) {
      e.currentTarget.select()
      completedDraftRef.current = false
    } else if (
      directTextEntry &&
      ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'Delete'].includes(
        e.key,
      )
    ) {
      completedDraftRef.current = false
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const field = fieldFromSelection(e.currentTarget)
      const steps = e.key === 'ArrowUp' ? 1 : -1
      const nextIso = stepLocalTime(isoRef.current, field, steps, step)
      if (directTextEntry) {
        setDraft(formatClockTime(new Date(nextIso), clockFormat))
      }
      onIsoChange(nextIso, 'step')
      return
    }
    if (!directTextEntry) return
    if (e.key === 'Enter') {
      if (commitParsedTime(e.currentTarget.value, true)) {
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.blur()
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      discardDraftRef.current = true
      e.currentTarget.blur()
    }
  }

  return (
    <label
      className={['stack-anchor-time', className].filter(Boolean).join(' ')}
    >
      <span className="sr-only">{label}</span>
      <span className="stack-anchor-time-display" aria-hidden="true">
        {displayTime}
      </span>
      <input
        type={directTextEntry ? 'text' : 'time'}
        step={directTextEntry ? undefined : step * 60}
        value={directTextEntry ? (draft ?? displayTime) : toLocalTimeValue(iso)}
        disabled={disabled}
        aria-label={label}
        autoCapitalize={directTextEntry ? 'off' : undefined}
        autoCorrect={directTextEntry ? 'off' : undefined}
        spellCheck={directTextEntry ? false : undefined}
        onFocus={(e) => {
          if (!directTextEntry) return
          completedDraftRef.current = false
          discardDraftRef.current = false
          setDraft(displayTime)
          if (selectOnClickRef.current) return
          const input = e.currentTarget
          requestAnimationFrame(() => {
            if (document.activeElement === input) input.select()
          })
        }}
        onBlur={(e) => {
          if (!directTextEntry) return
          if (!discardDraftRef.current) {
            commitParsedTime(e.target.value, true)
          }
          completedDraftRef.current = false
          discardDraftRef.current = false
          selectOnClickRef.current = false
          setDraft(null)
        }}
        onClick={(e) => {
          if (!directTextEntry || !selectOnClickRef.current) return
          selectOnClickRef.current = false
          e.currentTarget.select()
        }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          if (directTextEntry && e.button === 0) {
            if (document.activeElement !== e.currentTarget) {
              selectOnClickRef.current = true
            } else {
              completedDraftRef.current = false
            }
          }
          beginScrub(e)
        }}
      />
    </label>
  )
}
