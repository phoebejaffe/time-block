import type { CSSProperties } from 'react'
import {
  DEFAULT_GROUP_COLOR,
  type BlockGroup,
  type ResolvedTask,
} from '../lib/tasks'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
} from '../hooks/useRunSnapshot'
import './MobileRunBar.css'

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/** Elapsed fraction across the whole run's scheduled time span. */
function planRunProgress(
  active: ResolvedTask[],
  nowMs: number,
): number {
  const first = active[0]
  const last = active.at(-1)
  if (!first || !last) return 0
  const startMs = first.start.getTime()
  const endMs = last.end.getTime()
  if (endMs <= startMs) return nowMs >= endMs ? 1 : 0
  return clamp01((nowMs - startMs) / (endMs - startMs))
}

/**
 * Compact mobile run readout: one text row over two hairline progress
 * tracks. The first track is the current block; the lower track is the
 * whole plan. Tapping it opens the expanded run sheet.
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
  const wholePlanProgress = planRunProgress(run.active, nowMs)

  const title = run.finished
    ? 'Plan complete'
    : run.live && current
      ? current.title || 'Untitled block'
      : current
        ? `Up next: ${current.title || 'Untitled block'}`
        : 'No active blocks'
  const meta = run.finished
    ? planLabel
    : run.live && current
      ? `${fmtLeft(run.msLeft)} left · ${planLabel}`
      : current
        ? `in ${fmtLeft(run.msLeft)} · ${planLabel}`
        : planLabel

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
          '--mobile-run-plan-progress': wholePlanProgress,
        } as CSSProperties
      }
    >
      <button
        type="button"
        className="mobile-run-bar-open-hit"
        aria-label={`Open running plan details. ${title}. ${meta}.`}
        onClick={onOpen}
      />
      <span className="mobile-run-bar-line">
        <span className="mobile-run-bar-live-dot" aria-hidden />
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
      <span
        className="mobile-run-bar-track mobile-run-bar-track-plan"
        role="progressbar"
        aria-label="Whole plan progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(wholePlanProgress * 100)}
      >
        <span className="mobile-run-bar-fill mobile-run-bar-fill-plan" />
      </span>
    </div>
  )
}
