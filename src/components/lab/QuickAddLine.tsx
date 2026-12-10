import { useMemo, useState } from 'react'
import type { Task } from '../../lib/tasks'
import { formatDurationMinutes } from '../../lib/tasks'
import { parseBlockLine } from '../../lib/blockText'

type QuickAddLineProps = {
  defaultDurationMinutes?: number
  onAdd: (tasks: Omit<Task, 'id'>[]) => void
  onPasteMultiline?: (text: string) => void
}

/** A2: persistent single-line entry — type, Enter, block lands, repeat. */
export function QuickAddLine({
  defaultDurationMinutes = 30,
  onAdd,
  onPasteMultiline,
}: QuickAddLineProps) {
  const [value, setValue] = useState('')
  const [addedCount, setAddedCount] = useState(0)
  const parsed = useMemo(
    () =>
      value.trim()
        ? parseBlockLine(value, { defaultDurationMinutes })
        : null,
    [value, defaultDurationMinutes],
  )

  function commit() {
    if (!parsed?.task) return
    onAdd([parsed.task])
    setValue('')
    setAddedCount((n) => n + 1)
  }

  return (
    <div className="lab-quick-add">
      <input
        className="lab-quick-add-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onPaste={(e) => {
          if (!onPasteMultiline) return
          const pasted = e.clipboardData.getData('text/plain')
          if (!pasted.includes('\n')) return
          e.preventDefault()
          setValue('')
          onPasteMultiline(pasted)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          }
        }}
        placeholder="Type a block — e.g. 25 Pack lunch — then Enter"
        aria-label="Quick add block"
      />
      {parsed?.task && (
        <div className="lab-quick-add-preview muted" aria-live="polite">
          → {formatDurationMinutes(parsed.task.durationMinutes)} ·{' '}
          {parsed.task.title}
          {parsed.task.empty ? ' (empty)' : ''}
          {parsed.task.disabled ? ' (off)' : ''}
          {parsed.kind === 'fallback'
            ? ` · default ${formatDurationMinutes(parsed.task.durationMinutes)}`
            : ''}
        </div>
      )}
      {addedCount > 0 && !parsed?.task && (
        <div className="lab-quick-add-preview muted" aria-live="polite">
          {addedCount} block{addedCount === 1 ? '' : 's'} added — keep going
        </div>
      )}
    </div>
  )
}
