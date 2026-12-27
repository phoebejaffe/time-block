import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react'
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
import { BellIcon, DisableBlockIcon, FinishedCheckIcon, PendingIcon } from './icons'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
} from '../hooks/useRunSnapshot'
import { RunTrayRing, RunTraySegments } from './RunTray'
import { TaskTitle } from './TaskTitle'
import { taskTitleLabel } from '../lib/taskTitle'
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

function summaryTaskLabel(task: ResolvedTask): ReactNode {
  const duration = formatDurationMinutes(task.durationMinutes)
  const title = <TaskTitle title={task.title} />
  return isTaskDelay(task) ? (
    <>
      {title} ({duration})
    </>
  ) : (
    <>
      {title} · {duration}
    </>
  )
}

/**
 * The expanded face of the run tray — rendered INSIDE the tray card when
 * it grows into the expanded run sheet, so tray and sheet are literally
 * the same element. Desktop layout: the scrollable full block list fills
 * the middle, the run's upcoming alarms sit below it, and the current/
 * up-next hero stays pinned at the bottom above the delay/end actions.
 * Rows can toggle done; tapping a row collapses the sheet and hands off
 * to the real inline editor in the plan sidebar so this surface doesn't
 * grow a second editing implementation. The phone summary instead keeps
 * only the neighboring agenda rows around that hero.
 */
export function RunSheetContent({
  group,
  clockFormat,
  alarms = [],
  disabledAlarmKeys = [],
  alarmControls,
  onClose,
  onEnd,
  onGotDelayed,
  onUpdateTask,
  onEditTask,
  scrollToCurrentOnMount = true,
  summary = false,
}: {
  group: BlockGroup
  clockFormat?: ClockFormat
  /** Disable the initial row scroll when embedded in another scroll surface. */
  scrollToCurrentOnMount?: boolean
  /** Phone-sized agenda summary instead of the full editable block list. */
  summary?: boolean
  /** Upcoming alarms for this run (empty when the run can't fire any). */
  alarms?: RunAlarmView[]
  /** Alarm keys muted for this run on the owner device. */
  disabledAlarmKeys?: string[]
  /** Owner-device run alarm controls; omitted on read-only devices. */
  alarmControls?: {
    onSetAlarmDisabled: (key: string, disabled: boolean) => void
    onSetAllAlarmsMuted: (muted: boolean) => void
  }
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
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLOListElement>(null)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
    if (!scrollToCurrentOnMount) return
    const row =
      listRef.current?.querySelector('.is-current') ??
      listRef.current?.querySelector('.is-upcoming')
    row?.scrollIntoView({ block: 'center' })
  }, [scrollToCurrentOnMount])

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
    ? 'Your plan is complete!'
    : run.live
      ? 'Now'
      : current
        ? 'Up next'
        : 'Run'
  const heroTitle = run.finished
    ? 'All blocks complete'
    : current
      ? <TaskTitle title={current.title} />
      : 'No active blocks'
  const heroMeta = run.finished
    ? lastEnd
      ? `Ended ${formatClockTime(lastEnd, clockFmt)}`
      : 'Nothing left in this run'
    : run.live && current
      ? `${fmtLeft(run.msLeft)} left · ends ${formatClockTime(current.end, clockFmt)}`
      : current
        ? `Starts ${formatClockTime(current.start, clockFmt)} · in ${fmtLeft(run.msLeft)}`
        : 'Nothing scheduled'
  const planMeta = `${resolved.length} block${resolved.length === 1 ? '' : 's'}${
    firstStart && lastEnd
      ? ` · ${formatClockTime(firstStart, clockFmt)}–${formatClockTime(lastEnd, clockFmt)}`
      : ''
  }`
  const currentIndex = current ? run.active.indexOf(current) : -1
  const previousBlock =
    currentIndex > 0
      ? run.active[currentIndex - 1]
      : run.finished
        ? (run.active.at(-1) ?? null)
        : null
  const upcomingBlocks =
    currentIndex >= 0 ? run.active.slice(currentIndex + 1, currentIndex + 3) : []
  const enabledAlarmCount = alarms.filter(
    (alarm) => !disabledAlarmKeys.includes(alarm.key),
  ).length
  const allAlarmsMuted = alarms.length > 0 && enabledAlarmCount === 0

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
      ref={rootRef}
      className={summary ? 'run-sheet-content is-summary' : 'run-sheet-content'}
      role="dialog"
      aria-modal="true"
      aria-label={`Running ${label}`}
      tabIndex={-1}
    >
      <div className="run-sheet-scroll">
        <div
          className={
            summary
              ? 'run-sheet-list-head run-sheet-summary-head'
              : 'run-sheet-list-head'
          }
        >
          <button
            type="button"
            className="run-sheet-collapse-hit"
            aria-label="Collapse run details"
            onClick={onClose}
          />
          {summary ? (
            <div className="run-sheet-summary-head-copy">
              <div className="run-sheet-summary-title-row">
                <span className="run-sheet-kicker">
                  <span className="run-sheet-live-dot" aria-hidden="true" />
                  Running
                </span>
                <h3 className="run-sheet-plan-name">{label}</h3>
              </div>
              <span className="run-sheet-plan-meta">{planMeta}</span>
            </div>
          ) : (
            <>
              <span className="run-sheet-kicker">
                <span className="run-sheet-live-dot" aria-hidden="true" />
                Running
              </span>
              <h3 className="run-sheet-plan-name">{label}</h3>
              <span className="run-sheet-plan-meta">{planMeta}</span>
            </>
          )}
          <button
            type="button"
            className="run-sheet-close"
            aria-label="Close run details"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {!summary && (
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
                    onClick={() => {
                      onClose()
                      onEditTask(task.id)
                    }}
                    title="Edit this block in the plan"
                  >
                    <span className="run-sheet-row-title-line">
                      <span className="run-sheet-row-title">
                        <TaskTitle title={task.title} />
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
        )}
      </div>

      {alarms.length > 0 && (
        <section className="run-sheet-alarms" aria-label="Upcoming alarms">
          <div className="run-sheet-alarms-head-row">
            <h3 className="run-sheet-alarms-head">Alarms</h3>
            {alarmControls && (
              <button
                type="button"
                className="run-sheet-mute-all"
                aria-pressed={allAlarmsMuted}
                aria-label={
                  allAlarmsMuted
                    ? 'Unmute all alarms for this run'
                    : 'Mute all alarms for this run'
                }
                title={
                  allAlarmsMuted
                    ? 'Unmute all alarms for this run'
                    : 'Mute all alarms for this run'
                }
                onClick={() =>
                  alarmControls.onSetAllAlarmsMuted(!allAlarmsMuted)
                }
              >
                <DisableBlockIcon crossedOut={allAlarmsMuted} />
                <span>{allAlarmsMuted ? 'Unmute all' : 'Mute all'}</span>
              </button>
            )}
          </div>
          <ul className="run-sheet-alarms-list">
            {alarms.map((alarm) => {
              const muted = disabledAlarmKeys.includes(alarm.key)
              const alarmTitle = alarm.name || taskTitleLabel(alarm.taskTitle)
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
                    {alarm.name ? alarm.name : <TaskTitle title={alarm.taskTitle} />}
                  </span>
                  <span className="run-sheet-alarm-meta">
                    {alarm.timingLabel.replace(/^(\d+) min/, '$1m')}
                    {alarm.name ? (
                      <>
                        {' · '}
                        <TaskTitle title={alarm.taskTitle} />
                      </>
                    ) : null}
                  </span>
                  {alarmControls && (
                    <button
                      type="button"
                      className="run-sheet-alarm-mute"
                      aria-pressed={muted}
                      aria-label={
                        muted
                          ? `Unmute ${alarmTitle} alarm for this run`
                          : `Mute ${alarmTitle} alarm for this run`
                      }
                      title={
                        muted
                          ? `Unmute ${alarmTitle} alarm for this run`
                          : `Mute ${alarmTitle} alarm for this run`
                      }
                      onClick={() =>
                        alarmControls.onSetAlarmDisabled(alarm.key, !muted)
                      }
                    >
                      <DisableBlockIcon crossedOut={muted} />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section
        className={summary ? 'run-sheet-hero is-summary' : 'run-sheet-hero'}
        aria-label="Current run status"
      >
        <span className="run-sheet-ring-wrap">
          <RunTrayRing group={group} run={run} nowMs={nowMs} />
        </span>
        <div className="run-sheet-hero-copy">
          {summary ? (
            <div className="run-sheet-summary-agenda">
              {previousBlock && (
                <div className="run-sheet-summary-row is-previous">
                  <span className="run-sheet-summary-time">
                    {formatClockTime(previousBlock.start, clockFmt)}
                  </span>
                  <span
                    className={
                      isTaskEmpty(previousBlock)
                        ? 'run-sheet-summary-label is-empty'
                        : 'run-sheet-summary-label'
                    }
                  >
                    {summaryTaskLabel(previousBlock)}
                  </span>
                </div>
              )}
              <div className="run-sheet-summary-current">
                {current ? (
                  <span className="run-sheet-summary-time">
                    {formatClockTime(current.start, clockFmt)}
                  </span>
                ) : (
                  <span className="run-sheet-summary-time" aria-hidden="true" />
                )}
                <h3 className="run-sheet-hero-title">{heroTitle}</h3>
              </div>
              {upcomingBlocks.map((task) => (
                <div className="run-sheet-summary-row" key={task.id}>
                  <span className="run-sheet-summary-time">
                    {formatClockTime(task.start, clockFmt)}
                  </span>
                  <span
                    className={
                      isTaskEmpty(task)
                        ? 'run-sheet-summary-label is-empty'
                        : 'run-sheet-summary-label'
                    }
                  >
                    {summaryTaskLabel(task)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <>
              <span className="run-sheet-eyebrow">{heroEyebrow}</span>
              <h3 className="run-sheet-hero-title">{heroTitle}</h3>
              <p className="run-sheet-hero-meta">{heroMeta}</p>
              {firstStart && lastEnd && (
                <p className="run-sheet-hero-range">
                  {run.doneCount} of {run.active.length} complete
                </p>
              )}
            </>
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
    </div>
  )
}
