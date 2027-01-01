import { useMemo, useState } from 'react'
import {
  formatCompactOccurrenceDayLabel,
  formatLocalDate,
  formatOccurrenceDayLabel,
  localDateKey,
  startOfLocalDay,
  type StackAnchor,
} from '../lib/tasks'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { FixedMenuPortal } from './FixedMenuPortal'
import { PinIcon } from './icons'

function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1)
}

function monthGridDays(month: Date): Date[] {
  const first = startOfMonth(month)
  const firstCell = new Date(first)
  firstCell.setDate(first.getDate() - first.getDay())
  return Array.from({ length: 42 }, (_, index) => addDays(firstCell, index))
}

function formatFullOccurrenceDate(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(date)
}

type AnchorDayPickerProps = {
  anchor: StackAnchor
  /** Whether the pin is still current; expired pins render as inference. */
  pinned: boolean
  disabled?: boolean
  /** Whether pinning `day` lands on an already-expired occurrence. */
  isBackDatedDay?: (day: Date) => boolean
  compactWeekday?: boolean
  underlined?: boolean
  onPinDay: (day: Date) => void
  onUnpin: () => void
}

export function AnchorDayPicker({
  anchor,
  pinned,
  disabled = false,
  isBackDatedDay,
  compactWeekday = false,
  underlined = false,
  onPinDay,
  onUnpin,
}: AnchorDayPickerProps) {
  const anchorDate = new Date(anchor.at)
  const anchorDay = startOfLocalDay(anchorDate)
  const validAnchorDay = Number.isNaN(anchorDay.getTime())
    ? startOfLocalDay()
    : anchorDay
  const [open, setOpen] = useState(false)
  const [selectedDay, setSelectedDay] = useState(validAnchorDay)
  const [month, setMonth] = useState(() => startOfMonth(validAnchorDay))
  const menu = useFixedMenu({
    open,
    align: 'start',
    constrainHeight: true,
    minWidth: 264,
    maxWidth: 302,
    onClose: () => setOpen(false),
  })

  const today = startOfLocalDay()
  const tomorrow = addDays(today, 1)
  const todayKey = localDateKey(today)
  const selectedKey = localDateKey(selectedDay)
  const days = useMemo(() => monthGridDays(month), [month])
  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        month: 'long',
        year: 'numeric',
      }).format(month),
    [month],
  )
  const weekdayLabels = useMemo(() => {
    const sunday = new Date(2024, 0, 7)
    const format = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' })
    return Array.from({ length: 7 }, (_, index) =>
      format.format(addDays(sunday, index)),
    )
  }, [])

  const fullDate = formatFullOccurrenceDate(validAnchorDay)
  const chipLabel = compactWeekday
    ? formatCompactOccurrenceDayLabel(validAnchorDay)
    : formatOccurrenceDayLabel(validAnchorDay)
  const backDated = isBackDatedDay?.(selectedDay) === true
  const stateCopy = pinned
    ? `Pinned to ${fullDate}`
    : `Inferred as ${fullDate}`

  function toggleOpen() {
    if (!open) {
      setSelectedDay(validAnchorDay)
      setMonth(startOfMonth(validAnchorDay))
    }
    setOpen((current) => !current)
  }

  function chooseDay(day: Date) {
    const chosen = startOfLocalDay(day)
    setSelectedDay(chosen)
    if (
      chosen.getFullYear() !== month.getFullYear() ||
      chosen.getMonth() !== month.getMonth()
    ) {
      setMonth(startOfMonth(chosen))
    }
  }

  function pinSelection() {
    onPinDay(selectedDay)
    setOpen(false)
  }

  return (
    <>
      <span
        className={[
          'anchor-day-chip',
          pinned ? 'anchor-day-chip-pinned' : 'anchor-day-chip-inferred',
          underlined ? 'anchor-day-chip-underlined' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <button
          ref={menu.triggerRef}
          type="button"
          className="anchor-day-chip-main"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${stateCopy}. Choose occurrence day`}
          title={stateCopy}
          onClick={toggleOpen}
        >
          <span className="anchor-day-chip-value">
            {pinned && <PinIcon />}
            <span className="anchor-day-chip-label">{chipLabel}</span>
          </span>
        </button>
        {pinned && (
          <button
            type="button"
            className="anchor-day-unpin"
            disabled={disabled}
            aria-label={`Unpin from ${fullDate}`}
            title={`Unpin from ${fullDate}`}
            onClick={(event) => {
              event.stopPropagation()
              onUnpin()
            }}
          >
            ×
          </button>
        )}
      </span>
      <FixedMenuPortal
        open={open}
        dropdownRef={menu.dropdownRef}
        style={menu.style}
        className="task-new-menu-dropdown anchor-day-picker"
        role="dialog"
        aria-label="Choose occurrence day"
      >
        <div className="anchor-day-picker-title">Choose occurrence day</div>
        <div className="anchor-day-quick-list">
          <button
            type="button"
            className="anchor-day-quick"
            onClick={() => chooseDay(today)}
          >
            <span>Today</span>
            <span className="anchor-day-quick-date">{formatLocalDate(today)}</span>
          </button>
          <button
            type="button"
            className="anchor-day-quick"
            onClick={() => chooseDay(tomorrow)}
          >
            <span>Tomorrow</span>
            <span className="anchor-day-quick-date">
              {formatLocalDate(tomorrow)}
            </span>
          </button>
        </div>
        <div className="anchor-day-calendar">
          <div className="anchor-day-calendar-head">
            <button
              type="button"
              className="anchor-day-calendar-nav"
              aria-label="Previous month"
              onClick={() => setMonth((current) => addMonths(current, -1))}
            >
              ‹
            </button>
            <span>{monthLabel}</span>
            <button
              type="button"
              className="anchor-day-calendar-nav"
              aria-label="Next month"
              onClick={() => setMonth((current) => addMonths(current, 1))}
            >
              ›
            </button>
          </div>
          <div className="anchor-day-calendar-grid">
            {weekdayLabels.map((weekday, index) => (
              <span className="anchor-day-weekday" key={`${weekday}-${index}`}>
                {weekday}
              </span>
            ))}
            {days.map((day) => {
              const key = localDateKey(day)
              const selected = key === selectedKey
              const isToday = key === todayKey
              const otherMonth =
                day.getFullYear() !== month.getFullYear() ||
                day.getMonth() !== month.getMonth()
              return (
                <button
                  type="button"
                  key={key}
                  className={[
                    'anchor-day-date',
                    otherMonth ? 'is-other-month' : '',
                    selected ? 'is-selected' : '',
                    isToday ? 'is-today' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-pressed={selected}
                  aria-label={formatFullOccurrenceDate(day)}
                  onClick={() => chooseDay(day)}
                >
                  {day.getDate()}
                </button>
              )
            })}
          </div>
        </div>
        {backDated && (
          <div className="anchor-day-picker-warning">
            {formatLocalDate(selectedDay)} has already passed — the plan stays
            pinned to it until you unpin.
          </div>
        )}
        <div className="anchor-day-picker-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setOpen(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={pinSelection}
          >
            Pin {formatLocalDate(selectedDay)}
          </button>
        </div>
      </FixedMenuPortal>
    </>
  )
}
