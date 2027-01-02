import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  formatDurationMinutes,
  isTaskDelay,
  isTaskEmpty,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
} from '../lib/tasks'
import {
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'
import { formatAlarmTime } from '../lib/blockAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { BellIcon, DisableBlockIcon } from './icons'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
} from '../hooks/useRunSnapshot'
import { RunTrayRing, RunTraySegments } from './RunTray'
import { TaskTitle } from './TaskTitle'
import { taskTitleLabel } from '../lib/taskTitle'
import './RunSheet.css'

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

/** Run picker centered in the sheet header when several plans are live. */
export function RunSheetRunTabs({
  runs,
  selectedRunId,
  onSelect,
}: {
  runs: Array<{ runId: string; label: string; color?: string }>
  selectedRunId: string
  onSelect: (runId: string) => void
}) {
  if (runs.length < 2) return null
  return (
    <div className="run-sheet-run-tabs" role="tablist" aria-label="Running plans">
      {runs.map((run) => (
        <button
          key={run.runId}
          type="button"
          role="tab"
          aria-selected={run.runId === selectedRunId}
          className={[
            'run-sheet-run-tab',
            run.runId === selectedRunId ? 'is-selected' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={(event) => {
            event.stopPropagation()
            onSelect(run.runId)
          }}
        >
          <span
            className="run-sheet-run-tab-dot"
            style={run.color ? { background: run.color } : undefined}
            aria-hidden
          />
          <span>{run.label}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * The expanded face of the run tray — rendered INSIDE the tray card when
 * it grows into the expanded run sheet, so tray and sheet are literally
 * the same element. Both form factors lead with the same compact
 * Live-Activity-style status: ring, neighboring agenda rows, and the
 * segmented whole-plan bar. Desktop scales that status up and uses its
 * extra room for a larger glanceable surface rather than a second
 * block-list editor.
 */
export function RunSheetContent({
  group,
  clockFormat,
  alarms = [],
  disabledAlarmKeys = [],
  autoEndSuppressedAlarmKeys = [],
  alarmControls,
  alarmNotice = null,
  moveAlarms = null,
  runSwitcher = null,
  onClose,
  onEnd,
  onGotDelayed,
  summary = false,
}: {
  group: BlockGroup
  clockFormat?: ClockFormat
  /** Compact phone treatment: wrapped header and smaller type. */
  summary?: boolean
  /** Upcoming alarms for this run (empty when the run can't fire any). */
  alarms?: RunAlarmView[]
  /** Alarm keys muted for this run on the owner device. */
  disabledAlarmKeys?: string[]
  /** Alarm keys never armed because they are after the auto-end deadline. */
  autoEndSuppressedAlarmKeys?: string[]
  /** Owner-device run alarm controls; omitted on read-only devices. */
  alarmControls?: {
    onSetAlarmDisabled: (key: string, disabled: boolean) => void
    onSetAllAlarmsMuted: (muted: boolean) => void
  }
  /** Cross-device ownership status line for non-owner viewers. */
  alarmNotice?: string | null
  /**
   * Ownership-transfer action, present only when this open native device
   * is not the current owner and the run has an owner to transfer from.
   */
  moveAlarms?: {
    label: string
    busy: boolean
    run: () => void
  } | null
  /** Centered run picker for multi-run sheets; null for one run. */
  runSwitcher?: ReactNode
  onClose: () => void
  onEnd: () => void
  onGotDelayed: () => void
}) {
  const nowMs = useNowMs()
  const run = useRunSnapshot(group, nowMs)
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  const clockFmt = resolveClockFormat(clockFormat)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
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
  const firstStart = run.active[0]?.start ?? null
  const lastEnd = run.active.at(-1)?.end ?? null

  const planStartPending =
    !run.live &&
    !run.finished &&
    current != null &&
    run.active[0]?.id === current.id
  const heroTitle = run.finished
    ? summary
      ? 'Plan complete'
      : 'Your plan is complete!'
    : planStartPending
      ? (
          <>
            Plan starting in{' '}
            <span className="run-sheet-start-countdown">
              {fmtLeft(run.msLeft)}
            </span>
          </>
        )
      : current
        ? <TaskTitle title={current.title} />
        : 'No active blocks'
  const planMeta = `${resolved.length} block${resolved.length === 1 ? '' : 's'}${
    firstStart && lastEnd
      ? ` · ${formatClockTime(firstStart, clockFmt)}–${formatClockTime(lastEnd, clockFmt)}`
      : ''
  }`
  const currentIndex = current ? run.active.indexOf(current) : -1
  const previousCount = 2
  const upcomingCount = 4
  const previousBlocks =
    currentIndex > 0
      ? run.active.slice(Math.max(0, currentIndex - previousCount), currentIndex)
      : run.finished
        ? run.active.slice(-previousCount)
        : []
  const upcomingBlocks =
    currentIndex >= 0
      ? planStartPending
        ? run.active.slice(0, upcomingCount)
        : run.active.slice(currentIndex + 1, currentIndex + 1 + upcomingCount)
      : []
  const isAutoEndSuppressed = (alarm: RunAlarmView) =>
    alarm.suppressedReason === 'after-auto-end' ||
    autoEndSuppressedAlarmKeys.includes(alarm.key)
  const armableAlarms = alarms.filter((alarm) => !isAutoEndSuppressed(alarm))
  const enabledAlarmCount = armableAlarms.filter(
    (alarm) => !disabledAlarmKeys.includes(alarm.key),
  ).length
  const allAlarmsMuted = armableAlarms.length > 0 && enabledAlarmCount === 0
  const showAlarmHeading = !alarmNotice?.startsWith('Alarms are armed')
  const showAlarmMuteAll = Boolean(alarmControls) && armableAlarms.length > 0
  const hasRunSwitcher = runSwitcher != null

  return (
    <div
      ref={rootRef}
      className={summary ? 'run-sheet-content is-summary' : 'run-sheet-content'}
      role="dialog"
      aria-modal="true"
      aria-label={`Running ${label}`}
      tabIndex={-1}
    >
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
              {!hasRunSwitcher && <h3 className="run-sheet-plan-name">{label}</h3>}
            </div>
            {runSwitcher}
            <span className="run-sheet-plan-meta">{planMeta}</span>
          </div>
        ) : (
          <>
            <span className="run-sheet-kicker">
              <span className="run-sheet-live-dot" aria-hidden="true" />
              Running
            </span>
            {!hasRunSwitcher && <h3 className="run-sheet-plan-name">{label}</h3>}
            {runSwitcher}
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

      {alarms.length > 0 && (
        <section className="run-sheet-alarms" aria-label="Upcoming alarms">
          {alarmNotice && (
            <p className="run-sheet-alarm-notice">
              <BellIcon />
              <span>{alarmNotice}</span>
            </p>
          )}
          {moveAlarms && (
            <p className="run-sheet-alarm-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={moveAlarms.busy}
                onClick={() => moveAlarms.run()}
              >
                {moveAlarms.busy ? 'Moving alarms…' : moveAlarms.label}
              </button>
            </p>
          )}
          {(showAlarmHeading || showAlarmMuteAll) && (
          <div className="run-sheet-alarms-head-row">
            {showAlarmHeading && <h3 className="run-sheet-alarms-head">Alarms</h3>}
            {showAlarmMuteAll && alarmControls && (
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
          )}
          {alarms.length > 0 && (
          <ul className="run-sheet-alarms-list">
            {alarms.map((alarm) => {
              const autoEndSuppressed = isAutoEndSuppressed(alarm)
              const muted = disabledAlarmKeys.includes(alarm.key)
              const alarmTitle = alarm.name || taskTitleLabel(alarm.taskTitle)
              return (
                <li
                  key={alarm.key}
                  className={
                    muted || autoEndSuppressed
                      ? 'run-sheet-alarm is-muted'
                      : 'run-sheet-alarm'
                  }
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
                    {autoEndSuppressed ? ' · Won’t ring — auto-end first' : null}
                  </span>
                  {alarmControls && (
                    <button
                      type="button"
                      className="run-sheet-alarm-mute"
                      aria-pressed={muted}
                      aria-label={
                        autoEndSuppressed
                          ? `${alarmTitle} alarm unavailable because auto-end happens first`
                          : muted
                            ? `Unmute ${alarmTitle} alarm for this run`
                            : `Mute ${alarmTitle} alarm for this run`
                      }
                      title={
                        autoEndSuppressed
                          ? 'Won’t ring — auto-end happens first'
                          : muted
                            ? `Unmute ${alarmTitle} alarm for this run`
                            : `Mute ${alarmTitle} alarm for this run`
                      }
                      disabled={autoEndSuppressed}
                      onClick={() =>
                        alarmControls.onSetAlarmDisabled(alarm.key, !muted)
                      }
                    >
                      <DisableBlockIcon crossedOut={muted || autoEndSuppressed} />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
          )}
        </section>
      )}

      <section
        className="run-sheet-hero"
        aria-label="Current run status"
      >
        <span className="run-sheet-ring-wrap">
          <RunTrayRing group={group} run={run} nowMs={nowMs} />
        </span>
        <div className="run-sheet-hero-copy">
          <div className="run-sheet-summary-agenda">
            {previousBlocks.map((task, index) => (
              <div
                className={`run-sheet-summary-row is-previous is-distance-${
                  previousBlocks.length - index
                }`}
                key={task.id}
              >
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
            <div className="run-sheet-summary-current">
              {current && !planStartPending ? (
                <span className="run-sheet-summary-time">
                  {formatClockTime(current.start, clockFmt)}
                </span>
              ) : (
                <span className="run-sheet-summary-time" aria-hidden="true" />
              )}
              <h3 className="run-sheet-hero-title">{heroTitle}</h3>
            </div>
            {upcomingBlocks.map((task, index) => (
              <div
                className={`run-sheet-summary-row is-distance-${index + 1}`}
                key={task.id}
              >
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
