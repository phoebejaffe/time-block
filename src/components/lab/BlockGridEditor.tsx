import { useRef, useState } from 'react'
import type { Task } from '../../lib/tasks'
import { parseTsv } from '../../lib/blockText'

type GridRow = { title: string; minutes: string }

const BLANK: GridRow = { title: '', minutes: '' }

type BlockGridEditorProps = {
  defaultDurationMinutes?: number
  onAdd: (tasks: Omit<Task, 'id'>[]) => void
}

/** A3: spreadsheet-style draft grid — title + minutes cells, TSV paste. */
export function BlockGridEditor({
  defaultDurationMinutes = 30,
  onAdd,
}: BlockGridEditorProps) {
  const [rows, setRows] = useState<GridRow[]>([{ ...BLANK }])
  const listRef = useRef<HTMLDivElement>(null)

  function update(index: number, patch: Partial<GridRow>) {
    setRows((current) => {
      const next = [...current]
      next[index] = { ...next[index], ...patch }
      const last = next[next.length - 1]
      if (last.title.trim() || last.minutes.trim()) next.push({ ...BLANK })
      return next
    })
  }

  function removeRow(index: number) {
    setRows((current) => {
      const next = current.filter((_, i) => i !== index)
      return next.length ? next : [{ ...BLANK }]
    })
  }

  function insertTasks(index: number, tasks: Omit<Task, 'id'>[]) {
    setRows((current) => {
      const next = [...current]
      next.splice(
        index,
        0,
        ...tasks.map((t) => ({
          title: t.title,
          minutes: String(t.durationMinutes),
        })),
      )
      const last = next[next.length - 1]
      if (last.title.trim() || last.minutes.trim()) next.push({ ...BLANK })
      return next
    })
  }

  function handlePaste(index: number, e: React.ClipboardEvent) {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    const tasks = parseTsv(text, { defaultDurationMinutes })
    if (tasks.length === 0) return
    e.preventDefault()
    insertTasks(index, tasks)
  }

  function handleKeyDown(index: number, e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const inputs =
      listRef.current?.querySelectorAll<HTMLInputElement>(
        '.lab-grid-title',
      ) ?? []
    const next = inputs[index + 1]
    if (next) {
      next.focus()
    } else {
      setRows((current) => [...current, { ...BLANK }])
      requestAnimationFrame(() => {
        listRef.current
          ?.querySelectorAll<HTMLInputElement>('.lab-grid-title')
          [index + 1]?.focus()
      })
    }
  }

  const filled = rows.filter(
    (row) => row.title.trim() || row.minutes.trim(),
  )

  function commit() {
    if (filled.length === 0) return
    onAdd(
      filled.map((row) => ({
        title: row.title.trim() || 'Untitled',
        durationMinutes: Math.max(
          1,
          Math.round(Number(row.minutes) || defaultDurationMinutes),
        ),
      })),
    )
    setRows([{ ...BLANK }])
  }

  return (
    <div className="lab-grid" ref={listRef}>
      <div className="lab-grid-head muted">
        <span>Title</span>
        <span>Minutes</span>
        <span />
      </div>
      {rows.map((row, index) => {
        const last = index === rows.length - 1
        return (
          <div className="lab-grid-row" key={index}>
            <input
              className="lab-grid-title"
              value={row.title}
              placeholder={last ? 'Add a block…' : 'Title'}
              aria-label={`Row ${index + 1} title`}
              onChange={(e) => update(index, { title: e.target.value })}
              onPaste={(e) => handlePaste(index, e)}
              onKeyDown={(e) => handleKeyDown(index, e)}
            />
            <input
              className="lab-grid-minutes"
              type="number"
              inputMode="numeric"
              min={1}
              value={row.minutes}
              placeholder={String(defaultDurationMinutes)}
              aria-label={`Row ${index + 1} minutes`}
              onChange={(e) => update(index, { minutes: e.target.value })}
              onPaste={(e) => handlePaste(index, e)}
              onKeyDown={(e) => handleKeyDown(index, e)}
            />
            <button
              type="button"
              className="btn-icon lab-grid-remove"
              aria-label="Remove row"
              disabled={last}
              onClick={() => removeRow(index)}
            >
              ×
            </button>
          </div>
        )
      })}
      <div className="lab-grid-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={filled.length === 0}
          onClick={commit}
        >
          Add {filled.length} block{filled.length === 1 ? '' : 's'}
        </button>
      </div>
    </div>
  )
}
