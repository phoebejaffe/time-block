import { useMemo, useState } from 'react'
import {
  applyGotDelayed,
  createTask,
  formatDurationMinutes,
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
} from '../../lib/tasks'
import { FinishedCheckIcon, PendingIcon } from '../icons'
import { demoTime, nextDemoId, useNow } from './demoUtils'
import { DemoHint, DemoResetButton } from './demoBits'

function initialGroup(): BlockGroup {
  // Anchor the run a few minutes in the past so the first block is already
  // underway and its progress fill is live.
  const startedAt = new Date(Date.now() - 3 * 60_000)
  return {
    id: 'demo-run-group',
    anchor: { kind: 'start', at: startedAt.toISOString(), pinned: true },
    tasks: [
      createTask({ id: nextDemoId(), title: 'Put phone away', durationMinutes: 5 }),
      createTask({ id: nextDemoId(), title: 'Brush teeth', durationMinutes: 5 }),
      createTask({ id: nextDemoId(), title: 'Read in bed', durationMinutes: 15 }),
    ],
  }
}

function intendedEndOf(group: BlockGroup): number {
  const resolved = resolveStack(group.tasks, group.anchor)
  const active = resolved.filter((t) => !isTaskDisabled(t))
  return (active.at(-1) ?? resolved.at(-1))!.end.getTime()
}

/**
 * Execution mode in miniature, on the real clock: the current block fills
 * as time passes, done checks toggle, and "I'm delayed" inserts a delay
 * block sized to how long the current one has overrun.
 */
export function RunDemo() {
  const [group, setGroup] = useState<BlockGroup>(() => {
    const g = initialGroup()
    return { ...g, intendedEndAt: new Date(intendedEndOf(g)).toISOString() }
  })
  const now = useNow()

  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group.tasks, group.anchor],
  )
  const active = resolved.filter((t) => !isTaskDisabled(t))
  const currentTask = active.find(
    (t) => t.start.getTime() <= now && now < t.end.getTime(),
  )
  const stackEnd = (active.at(-1) ?? resolved.at(-1))?.end.getTime() ?? now
  const intendedEnd = group.intendedEndAt
    ? new Date(group.intendedEndAt).getTime()
    : stackEnd
  const lateMinutes = Math.round((stackEnd - intendedEnd) / 60_000)

  function reset() {
    const g = initialGroup()
    setGroup({ ...g, intendedEndAt: new Date(intendedEndOf(g)).toISOString() })
  }

  function toggleDone(taskId: string) {
    setGroup((current) => ({
      ...current,
      tasks: current.tasks.map((t) => {
        if (t.id !== taskId || isTaskDelay(t)) return t
        if (t.done) {
          const { done: _d, ...rest } = t
          return rest
        }
        return { ...t, done: true }
      }),
    }))
  }

  function gotDelayed() {
    setGroup((current) => applyGotDelayed(current, new Date(), true))
  }

  return (
    <div className="help-demo">
      <DemoResetButton onReset={reset} />
      <div
        className={[
          'help-run-strip',
          lateMinutes > 0 ? 'is-late' : 'is-on-time',
        ]
          .filter(Boolean)
          .join(' ')}
        role="status"
      >
        {lateMinutes > 0 ? (
          <>
            Ending late at <strong>{demoTime(new Date(stackEnd))}</strong> (
            {formatDurationMinutes(lateMinutes)} late)
          </>
        ) : (
          <>
            Ending on time at <strong>{demoTime(new Date(stackEnd))}</strong>
          </>
        )}
      </div>

      <ul className="task-list block-group-running">
        {group.tasks.map((task) => {
          const resolvedTask = resolved.find((r) => r.id === task.id)
          const isCurrent = currentTask?.id === task.id
          const progress =
            isCurrent && resolvedTask
              ? Math.min(
                  1,
                  Math.max(
                    0,
                    (now - resolvedTask.start.getTime()) /
                      (resolvedTask.end.getTime() - resolvedTask.start.getTime()),
                  ),
                )
              : null
          return (
            <li
              key={task.id}
              className={[
                'task-card',
                isTaskDelay(task) ? 'task-card-empty' : '',
                isCurrent ? 'task-card-current' : '',
                task.done ? 'task-card-done' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {isCurrent && progress != null && (
                <span className="task-card-progress" aria-hidden>
                  <span
                    className="task-card-progress-fill"
                    style={{ transform: `scaleX(${progress})` }}
                  />
                </span>
              )}
              {isTaskDelay(task) ? (
                <span className="task-done-btn-spacer" aria-hidden />
              ) : (
                <button
                  type="button"
                  className={['task-done-btn', task.done ? 'is-done' : '']
                    .filter(Boolean)
                    .join(' ')}
                  aria-label={
                    task.done
                      ? `Mark ${task.title} not finished`
                      : `Mark ${task.title} finished`
                  }
                  aria-pressed={task.done === true}
                  title={task.done ? 'Finished' : 'Pending'}
                  onClick={() => toggleDone(task.id)}
                >
                  {task.done ? <FinishedCheckIcon /> : <PendingIcon />}
                </button>
              )}
              <div className="task-card-main">
                <span className="task-title">
                  <span className="task-title-text">{task.title}</span>
                  <span className="muted task-duration">
                    · {formatDurationMinutes(task.durationMinutes)}
                  </span>
                </span>
              </div>
              {resolvedTask && (
                <span className="muted task-time">
                  {demoTime(resolvedTask.start)}
                </span>
              )}
            </li>
          )
        })}
      </ul>

      <div className="help-run-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={gotDelayed}>
          I&apos;m delayed
        </button>
      </div>
      <DemoHint>
        This run is live — watch the current block fill, check blocks off, and
        tap I&apos;m delayed to see the plan absorb it
      </DemoHint>
    </div>
  )
}
