import type { CSSProperties } from 'react'
import {
  DEFAULT_GROUP_COLOR,
  type BlockGroup,
} from '../lib/tasks'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
} from '../hooks/useRunSnapshot'
import { RunTraySegments } from './RunTray'
import { TaskTitle } from './TaskTitle'
import { taskTitleLabel } from '../lib/taskTitle'
import './MobileRunBar.css'

/**
 * Compact mobile run readout: the plan and current block on one text row,
 * then current-block progress over the segmented whole-plan bar. Tapping it
 * opens the expanded run sheet.
 */
export function MobileRunBar({
  group,
  onOpen,
}: {
  group: BlockGroup
  onOpen: () => void
}) {
  const nowMs = useNowMs()
  const run = useRunSnapshot(group, nowMs)
  const current = run.current
  const planLabel = group.name?.trim() || 'Untitled plan'
  const blockProgress = run.finished ? 1 : run.live ? run.progress : 0

  const currentTitleLabel = current ? taskTitleLabel(current.title) : ''
  const titleText = run.finished
    ? 'Plan complete'
    : run.live && current
      ? currentTitleLabel
      : current
        ? `Up next: ${currentTitleLabel}`
        : 'No active blocks'
  const title = run.finished
    ? 'Plan complete'
    : run.live && current
      ? <TaskTitle title={current.title} />
      : current
        ? (
            <>
              Up next: <TaskTitle title={current.title} />
            </>
          )
        : 'No active blocks'
  const meta = run.finished
    ? ''
    : run.live && current
      ? `${fmtLeft(run.msLeft)} left`
      : current
        ? `in ${fmtLeft(run.msLeft)}`
        : ''
  const openLabel = [
    'Open running plan details',
    `${planLabel}. ${titleText}`,
    meta,
  ]
    .filter(Boolean)
    .join('. ')

  return (
    <div
      className="mobile-run-bar"
      style={
        {
          '--mobile-run-accent':
            (run.live ? current?.color : undefined) ??
            current?.color ??
            group.color ??
            DEFAULT_GROUP_COLOR,
          '--mobile-run-block-progress': blockProgress,
        } as CSSProperties
      }
    >
      <button
        type="button"
        className="mobile-run-bar-open-hit"
        aria-label={openLabel}
        onClick={onOpen}
      />
      <span className="mobile-run-bar-line">
        <span className="mobile-run-bar-plan">
          <span className="mobile-run-bar-live-dot" aria-hidden />
          <span className="mobile-run-bar-plan-name">{planLabel}</span>
        </span>
        <span className="mobile-run-bar-title">{title}</span>
        <span className="mobile-run-bar-meta">{meta}</span>
      </span>
      <span
        className="mobile-run-bar-track mobile-run-bar-track-block"
        role="progressbar"
        aria-label="Current block progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(blockProgress * 100)}
      >
        <span className="mobile-run-bar-fill mobile-run-bar-fill-block" />
      </span>
      {run.active.length > 0 && (
        <span className="mobile-run-bar-plan-progress">
          <RunTraySegments
            group={group}
            run={run}
            nowMs={nowMs}
            ariaLabel="Whole plan progress"
          />
        </span>
      )}
    </div>
  )
}
