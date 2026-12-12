import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Task } from '../../lib/tasks'
import { formatDurationMinutes } from '../../lib/tasks'
import { parseBlockText, type ParsedBlockLine } from '../../lib/blockText'
import { isAnyMenuOpen } from '../../lib/menuDismiss'

const PLACEHOLDER = [
  'One block per line:',
  '30 Pack lunch',
  'Gym — 1h',
].join('\n')

function PreviewRow({ line }: { line: ParsedBlockLine }) {
  if (!line.task) {
    return <li className="lab-preview-row lab-preview-skip">{line.raw}</li>
  }
  const { task } = line
  return (
    <li className="lab-preview-row">
      <span className="lab-preview-duration">
        {formatDurationMinutes(task.durationMinutes)}
      </span>
      <span
        className={`lab-preview-title${line.untitled ? ' is-untitled' : ''}`}
      >
        {task.title}
      </span>
      {task.empty && <span className="lab-badge">empty</span>}
      {task.disabled && <span className="lab-badge">off</span>}
      {line.kind === 'fallback' && (
        <span className="lab-badge lab-badge-warn">default</span>
      )}
    </li>
  )
}

type BlockTextEntryProps = {
  initialText?: string
  defaultDurationMinutes?: number
  submitLabel?: string
  autoFocus?: boolean
  onSubmit: (tasks: Omit<Task, 'id'>[]) => void
  onCancel?: () => void
}

/** Textarea + live parsed preview + confirm — the shared B/D2/D3 surface. */
export function BlockTextEntry({
  initialText = '',
  defaultDurationMinutes = 30,
  submitLabel,
  autoFocus = true,
  onSubmit,
  onCancel,
}: BlockTextEntryProps) {
  const [text, setText] = useState(initialText)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const parsed = useMemo(
    () => parseBlockText(text, { defaultDurationMinutes }),
    [text, defaultDurationMinutes],
  )
  const count = parsed.tasks.length
  const label =
    submitLabel ?? `Add ${count} block${count === 1 ? '' : 's'}`

  // Grow with content; empty falls back to `rows` (placeholder would
  // otherwise inflate scrollHeight past the 3-row floor).
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    if (!text) {
      el.style.height = ''
      return
    }
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isAnyMenuOpen()) onCancel?.()
    }
    if (!onCancel) return
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  return (
    <div className="lab-text-entry">
      <textarea
        ref={textareaRef}
        className="lab-text-input"
        rows={3}
        value={text}
        autoFocus={autoFocus}
        placeholder={PLACEHOLDER}
        onChange={(e) => setText(e.target.value)}
        aria-label="Blocks as text"
      />
      {text.trim() && (
        <ul className="lab-preview" aria-label="Parsed blocks preview">
          {parsed.lines.map((line, index) => (
            <PreviewRow key={index} line={line} />
          ))}
        </ul>
      )}
      <div className="task-form-actions lab-text-actions">
        {onCancel && (
          <button type="button" className="btn btn-text" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={count === 0}
          onClick={() => onSubmit(parsed.tasks)}
        >
          {label}
        </button>
      </div>
    </div>
  )
}
