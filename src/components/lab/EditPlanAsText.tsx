import { useMemo, useState } from 'react'
import type { Task } from '../../lib/tasks'
import { parseBlockText, tasksToText } from '../../lib/blockText'

type EditPlanAsTextProps = {
  tasks: Task[]
  defaultDurationMinutes?: number
  onApply: (tasks: Omit<Task, 'id'>[]) => void
}

/** D4: the whole task list as an editable document — apply replaces it. */
export function EditPlanAsText({
  tasks,
  defaultDurationMinutes = 30,
  onApply,
}: EditPlanAsTextProps) {
  const [text, setText] = useState(() => tasksToText(tasks))
  const parsed = useMemo(
    () => parseBlockText(text, { defaultDurationMinutes }),
    [text, defaultDurationMinutes],
  )

  return (
    <div className="lab-text-entry">
      <textarea
        className="lab-text-input"
        rows={Math.max(6, text.split('\n').length + 2)}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Plan as text"
      />
      <div className="task-form-actions lab-text-actions">
        <button
          type="button"
          className="btn btn-text"
          onClick={() => setText(tasksToText(tasks))}
        >
          Reset
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={parsed.tasks.length === 0}
          onClick={() => onApply(parsed.tasks)}
        >
          Apply ({parsed.tasks.length} block
          {parsed.tasks.length === 1 ? '' : 's'})
        </button>
      </div>
      <p className="muted lab-d4-note">
        Apply replaces the whole list — notes, alarms, delay flags and
        locations are dropped (mock limitation).
      </p>
    </div>
  )
}
