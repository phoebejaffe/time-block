import { useMemo, useState } from 'react'
import {
  createTask,
  formatDurationMinutes,
  resolveStack,
  type Task,
} from '../../lib/tasks'
import { demoIso, demoTime, nextDemoId } from './demoUtils'
import { CalendarIcon, DemoHint, DemoResetButton, DriftedCalendar, SyncedCheck } from './demoBits'

function initialTasks(): Task[] {
  return [
    createTask({ id: nextDemoId(), title: 'Cook dinner', durationMinutes: 30 }),
    createTask({ id: nextDemoId(), title: 'Eat', durationMinutes: 20 }),
    createTask({ id: nextDemoId(), title: 'Clean up', durationMinutes: 15 }),
  ]
}

type Snapshot = Record<string, { title: string; durationMinutes: number }>

function snapshotOf(tasks: Task[]): Snapshot {
  return Object.fromEntries(
    tasks.map((t) => [
      t.id,
      { title: t.title, durationMinutes: t.durationMinutes },
    ]),
  )
}

/**
 * The push/sync story in miniature: Add writes the blocks to Google
 * Calendar, edits afterwards show the drift icon, and Update syncs again.
 */
export function PushDemo() {
  const [tasks, setTasks] = useState<Task[]>(initialTasks)
  const [pushed, setPushed] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const anchor = useMemo(() => ({ kind: 'start' as const, at: demoIso(18, 0) }), [])
  const resolved = useMemo(() => resolveStack(tasks, anchor), [tasks, anchor])

  const dirty =
    pushed != null &&
    tasks.some((t) => {
      const snap = pushed[t.id]
      return !snap || snap.durationMinutes !== t.durationMinutes
    })

  function reset() {
    setTasks(initialTasks())
    setPushed(null)
    setBusy(false)
  }

  function push() {
    setBusy(true)
    window.setTimeout(() => {
      setPushed(snapshotOf(tasks))
      setBusy(false)
    }, 550)
  }

  function adjust(taskId: string, delta: number) {
    setTasks((current) =>
      current.map((t) =>
        t.id === taskId
          ? { ...t, durationMinutes: Math.max(5, t.durationMinutes + delta) }
          : t,
      ),
    )
  }

  return (
    <div className="help-demo">
      <DemoResetButton onReset={reset} />
      <ul className="task-list">
        {tasks.map((task) => {
          const resolvedTask = resolved.find((r) => r.id === task.id)
          const snap = pushed?.[task.id]
          const synced = snap != null && snap.durationMinutes === task.durationMinutes
          const drifted = snap != null && !synced
          return (
            <li key={task.id} className="task-card">
              <div className="task-card-main">
                <span className="task-title">
                  <span className="task-title-text">{task.title}</span>
                  <span className="muted task-duration">
                    · {formatDurationMinutes(task.durationMinutes)}
                  </span>
                  {synced && <SyncedCheck title="Matches Google Calendar" />}
                  {drifted && (
                    <DriftedCalendar title="On Google Calendar — tap Update to sync changes" />
                  )}
                </span>
              </div>
              <span className="help-demo-stepper">
                <button
                  type="button"
                  aria-label={`Make ${task.title} shorter`}
                  onClick={() => adjust(task.id, -5)}
                >
                  −
                </button>
                <button
                  type="button"
                  aria-label={`Make ${task.title} longer`}
                  onClick={() => adjust(task.id, 5)}
                >
                  +
                </button>
              </span>
              {resolvedTask && (
                <span className="muted task-time">
                  {demoTime(resolvedTask.start)}
                </span>
              )}
            </li>
          )
        })}
      </ul>
      <div className="help-push-footer">
        <button
          type="button"
          className={[
            'btn btn-sm task-new-commit',
            pushed != null && dirty ? 'btn-primary' : 'btn-ghost',
            pushed != null && !dirty ? 'is-appearance-disabled' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          disabled={busy || (pushed != null && !dirty)}
          onClick={push}
        >
          {busy
            ? 'Working…'
            : pushed == null
              ? 'Add to calendar'
              : 'Update calendar'}
          {!busy && <CalendarIcon />}
        </button>
      </div>
      <DemoHint>
        {pushed == null
          ? 'Add the blocks to Google Calendar'
          : dirty
            ? 'Something drifted — Update syncs it'
            : 'Synced! Now nudge a duration with − or +'}
      </DemoHint>
    </div>
  )
}
