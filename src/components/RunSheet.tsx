import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import {
  DEFAULT_GROUP_COLOR,
  formatDurationMinutes,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../lib/tasks'
import {
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'
import { formatAlarmTime } from '../lib/blockAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { BellIcon, FinishedCheckIcon, PendingIcon } from './icons'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
} from '../hooks/useRunSnapshot'
import { RunTrayRing, RunTraySegments } from './RunTray'
import './RunSheet.css'

function stripResolved({ start: _start, end: _end, ...task }: ResolvedTask): Task {
  return task
}

function rowStatus({
  task,
  nowMs,
  currentId,
}: {
  task: ResolvedTask
  nowMs: number
  currentId: string | null
}): 'current' | 'past' | 'upcoming' | 'done' | 'skipped' {
  if (isTaskDisabled(task)) return 'skipped'
  if (task.done) return 'done'
  if (task.id === currentId) return 'current'
  if (task.end.getTime() <= nowMs) return 'past'
  return 'upcoming'
}

/**
 * Expanded run surface opened from the ambient tray. A bottom sheet in the
 * tray's dark costume: the scrollable full block list fills the middle
 * (plan name + run time range as its heading), the run's upcoming alarms
 * sit below it, and the current/up-next hero stays pinned at the bottom
 * above the delay/end actions. Rows can toggle done; tapping a row hands
 * off to the real inline editor in the plan sidebar so this sheet doesn't
 * grow a second editing implementation.
 */
export function RunSheet({
  group,
  clockFormat,
  alarms = [],
  disabledAlarmKeys = [],
  onClose,
  onEnd,
  onGotDelayed,
  onUpdateTask,
  onEditTask,
}: {
  group: BlockGroup
  clockFormat?: ClockFormat
  /** Upcoming alarms for this run (empty when the run can't fire any). */
  alarms?: RunAlarmView[]
  /** Alarm keys muted for this run on the owner device. */
  disabledAlarmKeys?: string[]
  onClose: () => void
  onEnd: () => void
  onGotDelayed: () => void
  onUpdateTask: (task: Task) => void
  onEditTask: (taskId: string) => void
}) {
  const nowMs = useNowMs()
  const run = useRunSnapshot(group, nowMs)
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  const clockFmt = resolveClockFormat(clockFormat)
  const closeRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLOListElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const row =
      listRef.current?.querySelector('.is-current') ??
      listRef.current?.querySelector('.is-upcoming')
    row?.scrollIntoView({ block: 'center' })
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const label = group.name?.trim() || 'Untitled plan'
  const current = run.current
  const currentId = run.live ? (current?.id ?? null) : null
  const firstStart = run.active[0]?.start ?? null
  const lastEnd = run.active.at(-1)?.end ?? null

  const heroEyebrow = run.finished
    ? 'Wrap up'
    : run.live
      ? 'Now'
      : current
        ? 'Up next'
        : 'Run'
  const heroTitle = run.finished
    ? 'All blocks complete'
    : (current?.title ?? 'No active blocks')
  const heroMeta = run.finished
    ? lastEnd
      ? `Ended ${formatClockTime(lastEnd, clockFmt)}`
      : 'Nothing left in this run'
    : run.live && current
      ? `${fmtLeft(run.msLeft)} left · ends ${formatClockTime(current.end, clockFmt)}`
      : current
        ? `Starts ${formatClockTime(current.start, clockFmt)} · in ${fmtLeft(run.msLeft)}`
        : 'Nothing scheduled'

  function toggleDone(task: ResolvedTask) {
    if (isTaskDelay(task) || isTaskDisabled(task)) return
    const base = stripResolved(task)
    if (base.done) {
      const { done: _done, ...rest } = base
      onUpdateTask(rest)
    } else {
      onUpdateTask({ ...base, done: true })
    }
  }

  return (
    <div
      className="run-sheet-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="run-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Running ${label}`}
      >
        <header className="run-sheet-header">
          <span className="run-sheet-grab" aria-hidden="true" />
          <span className="run-sheet-kicker">
            <span className="run-sheet-live-dot" aria-hidden="true" />
            Running
          </span>
          <button
            ref={closeRef}
            type="button"
            className="run-sheet-icon-btn"
            aria-label="Close run details"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="run-sheet-scroll">
          <div className="run-sheet-list-head">
            <h3 className="run-sheet-plan-name">{label}</h3>
            <span className="run-sheet-plan-meta">
              {resolved.length} block{resolved.length === 1 ? '' : 's'}
              {firstStart && lastEnd && (
                <>
                  {' · '}
                  {formatClockTime(firstStart, clockFmt)}–
                  {formatClockTime(lastEnd, clockFmt)}
                </>
              )}
            </span>
          </div>
          <ol className="run-sheet-list" ref={listRef}>
            {resolved.map((task) => {
              const status = rowStatus({ task, nowMs, currentId })
              const disabled = isTaskDisabled(task)
              const delay = isTaskDelay(task)
              const empty = isTaskEmpty(task)
              const startMs = task.start.getTime()
              const endMs = task.end.getTime()
              const span = Math.max(1, endMs - startMs)
              const progress = disabled
                ? 0
                : status === 'current'
                  ? Math.max(0, Math.min(1, (nowMs - startMs) / span))
                  : status === 'past' || status === 'done'
                    ? 1
                    : 0
              const timeText = disabled
                ? 'Skipped'
                : `${formatClockTime(task.start, clockFmt)}–${formatClockTime(task.end, clockFmt)}`
              return (
                <li
                  key={task.id}
                  className={[
                    'run-sheet-row',
                    `is-${status}`,
                    delay ? 'is-delay' : '',
                    empty ? 'is-empty' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={
                    {
                      '--run-sheet-row-progress': progress,
                      '--run-sheet-row-accent':
                        task.color ?? group.color ?? DEFAULT_GROUP_COLOR,
                    } as CSSProperties
                  }
                >
                  {delay || disabled ? (
                    <span className="run-sheet-done-spacer" aria-hidden="true">
                      {disabled ? '×' : '⏱'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={`run-sheet-done${task.done ? ' is-done' : ''}`}
                      aria-label={
                        task.done
                          ? `Mark ${task.title} not finished`
                          : `Mark ${task.title} finished`
                      }
                      aria-pressed={task.done === true}
                      onClick={() => toggleDone(task)}
                    >
                      {task.done ? <FinishedCheckIcon /> : <PendingIcon />}
                    </button>
                  )}
                  <button
                    type="button"
                    className="run-sheet-row-main"
                    onClick={() => onEditTask(task.id)}
                    title="Edit this block in the plan"
                  >
                    <span className="run-sheet-row-title-line">
                      <span className="run-sheet-row-title">
                        {task.title || 'Untitled block'}
                      </span>
                      <span className="run-sheet-row-duration">
                        {formatDurationMinutes(task.durationMinutes)}
                      </span>
                    </span>
                    <span className="run-sheet-row-meta">
                      <span>{timeText}</span>
                      {delay && <span>delay</span>}
                      {empty && !delay && <span>empty block</span>}
                      {task.alarms && task.alarms.length > 0 && (
                        <span>
                          {task.alarms.length} alarm
                          {task.alarms.length === 1 ? '' : 's'}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </div>

        {alarms.length > 0 && (
          <section className="run-sheet-alarms" aria-label="Upcoming alarms">
            <h3 className="run-sheet-alarms-head">Alarms</h3>
            <ul className="run-sheet-alarms-list">
              {alarms.map((alarm) => {
                const muted = disabledAlarmKeys.includes(alarm.key)
                return (
                  <li
                    key={alarm.key}
                    className={muted ? 'run-sheet-alarm is-muted' : 'run-sheet-alarm'}
                  >
                    <span className="run-sheet-alarm-bell" aria-hidden="true">
                      <BellIcon />
                    </span>
                    <span className="run-sheet-alarm-time">
                      {formatAlarmTime(alarm.fireAt, clockFmt)}
                    </span>
                    <span className="run-sheet-alarm-title">
                      {alarm.name || alarm.taskTitle || 'Untitled block'}
                    </span>
                    <span className="run-sheet-alarm-meta">
                      {alarm.timingLabel.replace(/^(\d+) min/, '$1m')}
                      {alarm.name
                        ? ` · ${alarm.taskTitle || 'Untitled block'}`
                        : ''}
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        <section className="run-sheet-hero" aria-label="Current run status">
          <span className="run-sheet-ring-wrap">
            <RunTrayRing group={group} run={run} nowMs={nowMs} />
          </span>
          <div className="run-sheet-hero-copy">
            <span className="run-sheet-eyebrow">{heroEyebrow}</span>
            <h3 className="run-sheet-hero-title">{heroTitle}</h3>
            <p className="run-sheet-hero-meta">{heroMeta}</p>
            {firstStart && lastEnd && (
              <p className="run-sheet-hero-range">
                {run.doneCount} of {run.active.length} complete
              </p>
            )}
          </div>
          <div className="run-sheet-hero-bar">
            <RunTraySegments group={group} run={run} nowMs={nowMs} />
          </div>
        </section>

        <footer className="run-sheet-footer">
          <button
            type="button"
            className="run-sheet-action run-sheet-action-primary"
            onClick={onGotDelayed}
          >
            I’m delayed
          </button>
          <button
            type="button"
            className="run-sheet-action run-sheet-action-danger"
            onClick={onEnd}
          >
            End run
          </button>
        </footer>
      </section>
    </div>
  )
}
