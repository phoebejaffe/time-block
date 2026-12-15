import { useMemo, useRef, useState } from 'react'
import {
  createTask,
  formatDurationMinutes,
  fromLocalTimeValue,
  isTaskDisabled,
  resolveStack,
  stackDurationMinutes,
  toLocalTimeValue,
  toggleAnchorPreservingStack,
  type StackAnchor,
  type Task,
} from '../../lib/tasks'
import { TimeScrubInput } from '../TimeScrubInput'
import { demoIso, demoTime, nextDemoId } from './demoUtils'
import { DemoHint, DemoResetButton } from './demoBits'

function initialTasks(): Task[] {
  return [
    createTask({ id: nextDemoId(), title: 'Wake up & stretch', durationMinutes: 10 }),
    createTask({ id: nextDemoId(), title: 'Shower', durationMinutes: 15 }),
    createTask({ id: nextDemoId(), title: 'Breakfast', durationMinutes: 20 }),
    createTask({ id: nextDemoId(), title: 'Pack bag', durationMinutes: 10 }),
  ]
}

function initialAnchor(): StackAnchor {
  return { kind: 'end', at: demoIso(8, 15) }
}

type DragState = {
  index: number
  pointerId: number
  startY: number
  dy: number
  targetIndex: number
  active: boolean
  rowTops: number[]
  rowHeight: number
}

/**
 * The full mini-planner: Starts/Ends anchoring, scrub-able anchor time,
 * drag-to-reorder, tap-to-edit, and custom adds — the sidebar in miniature.
 */
export function MiniPlannerDemo() {
  const [tasks, setTasks] = useState<Task[]>(initialTasks)
  const [anchor, setAnchor] = useState<StackAnchor>(initialAnchor)
  const [editingId, setEditingId] = useState<string | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropLineIndex, setDropLineIndex] = useState<number | null>(null)
  const [dragDy, setDragDy] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const suppressClickRef = useRef(false)

  const resolved = useMemo(() => resolveStack(tasks, anchor), [tasks, anchor])
  const active = resolved.filter((t) => !isTaskDisabled(t))
  const range =
    active.length > 0
      ? `${demoTime(active[0]!.start)} – ${demoTime(active[active.length - 1]!.end)}`
      : null

  function reset() {
    setTasks(initialTasks())
    setAnchor(initialAnchor())
    setEditingId(null)
    cancelDrag()
  }

  function cancelDrag() {
    dragRef.current = null
    setDragIndex(null)
    setDropLineIndex(null)
    setDragDy(0)
  }

  function toggleAnchor() {
    setAnchor((current) =>
      toggleAnchorPreservingStack(current, stackDurationMinutes(tasks)),
    )
  }

  function reorder(from: number, insertAt: number) {
    setTasks((current) => {
      const next = [...current]
      const [moved] = next.splice(from, 1)
      if (!moved) return current
      let to = insertAt
      if (to > from) to -= 1
      next.splice(to, 0, moved)
      return next
    })
  }

  function beginRowDrag(e: React.PointerEvent, index: number) {
    if (e.button !== 0 || editingId) return
    const list = listRef.current
    if (!list) return
    const rows = Array.from(
      list.querySelectorAll<HTMLElement>('[data-demo-row]'),
    )
    if (rows.length === 0) return
    const rowTops = rows.map((row) => row.getBoundingClientRect().top)
    const rowHeight = rows[0]?.getBoundingClientRect().height ?? 0
    dragRef.current = {
      index,
      pointerId: e.pointerId,
      startY: e.clientY,
      dy: 0,
      targetIndex: index,
      active: false,
      rowTops,
      rowHeight,
    }

    function onMove(ev: PointerEvent) {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      const dy = ev.clientY - drag.startY
      if (!drag.active) {
        if (Math.abs(dy) < 6) return
        drag.active = true
        setDragIndex(drag.index)
      }
      ev.preventDefault()
      drag.dy = dy
      setDragDy(dy)
      const centerY =
        drag.rowTops[drag.index]! + dy + drag.rowHeight / 2
      let target = drag.rowTops.length
      for (let i = 0; i < drag.rowTops.length; i += 1) {
        if (centerY < drag.rowTops[i]! + drag.rowHeight / 2) {
          target = i
          break
        }
      }
      if (target !== drag.targetIndex) {
        drag.targetIndex = target
        setDropLineIndex(target)
      }
    }

    function onUp(ev: PointerEvent) {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (drag.active) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
        if (
          drag.targetIndex !== drag.index &&
          drag.targetIndex !== drag.index + 1
        ) {
          reorder(drag.index, drag.targetIndex)
        }
      }
      cancelDrag()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  function addCustomBlock() {
    const task = {
      // createTask() forces a fallback title; a brand-new block should open
      // with an empty field instead of "Untitled" pre-filled.
      ...createTask({
        id: nextDemoId(),
        title: '',
        durationMinutes: 15,
      }),
      title: '',
    }
    setTasks((current) => [...current, task])
    setEditingId(task.id)
  }

  return (
    <div className="help-demo">
      <DemoResetButton onReset={reset} />
      <div className="help-demo-anchor">
        <div className="segmented segmented-sm segmented-single">
          <button
            type="button"
            className="active"
            aria-pressed={anchor.kind === 'end'}
            onClick={toggleAnchor}
          >
            {anchor.kind === 'start' ? 'Starts' : 'Ends'}
          </button>
        </div>
        <span className="muted stack-anchor-at" aria-hidden="true">
          at
        </span>
        <label className="stack-anchor-time">
          <span className="sr-only">
            {anchor.kind === 'start' ? 'List starts at' : 'List ends at'}
          </span>
          <TimeScrubInput
            value={toLocalTimeValue(anchor.at)}
            onChange={(hhmm) =>
              setAnchor((current) => ({
                ...current,
                at: fromLocalTimeValue(hhmm, current.at),
              }))
            }
            aria-label={
              anchor.kind === 'start' ? 'List starts at' : 'List ends at'
            }
          />
        </label>
        {range && <span className="muted help-demo-range">{range}</span>}
      </div>

      <ul className="task-list" ref={listRef}>
        {tasks.map((task, index) => {
          const resolvedTask = resolved.find((r) => r.id === task.id)
          const editing = editingId === task.id
          const dragging = dragIndex === index
          return (
            <li
              key={task.id}
              data-demo-row
              className={[
                'task-card',
                editing ? 'is-editing' : '',
                dragging ? 'is-demo-dragging' : '',
                dropLineIndex === index && dragIndex !== null
                  ? 'drop-line-before'
                  : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={
                dragging
                  ? { transform: `translateY(${dragDy}px)` }
                  : undefined
              }
            >
              {editing ? (
                <MiniEditor
                  task={task}
                  onChange={(next) => {
                    setTasks((current) =>
                      current.map((t) => (t.id === task.id ? next : t)),
                    )
                  }}
                  onDelete={() => {
                    setTasks((current) =>
                      current.filter((t) => t.id !== task.id),
                    )
                    setEditingId(null)
                  }}
                  onClose={() => setEditingId(null)}
                />
              ) : (
                <>
                  <div
                    className="task-card-main"
                    onPointerDown={(e) => beginRowDrag(e, index)}
                    onClick={() => {
                      if (suppressClickRef.current) return
                      setEditingId(task.id)
                    }}
                  >
                    <span className="task-title">
                      <span className="task-title-text">
                        {task.title || 'Untitled'}
                      </span>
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
                </>
              )}
            </li>
          )
        })}
        {dropLineIndex === tasks.length && dragIndex !== null && (
          <li className="task-card drop-line-before" aria-hidden />
        )}
        <li className="task-card task-card-new">
          <div className="task-new-row">
            <div className="task-new-triggers">
              <button
                type="button"
                className="task-new-trigger task-new-trigger-secondary"
                onClick={addCustomBlock}
              >
                <span className="task-new-trigger-label">+ Custom block</span>
              </button>
            </div>
          </div>
        </li>
      </ul>
      <DemoHint>
        Flip Starts/Ends · drag the time up or down · drag a block to reorder ·
        tap a block to edit
      </DemoHint>
    </div>
  )
}

function MiniEditor({
  task,
  onChange,
  onDelete,
  onClose,
}: {
  task: Task
  /** Live-update the task without closing the editor. */
  onChange: (next: Task) => void
  onDelete: () => void
  onClose: () => void
}) {
  const [title, setTitle] = useState(task.title)

  function applyTitle(nextTitle: string) {
    setTitle(nextTitle)
    onChange({
      ...task,
      title: nextTitle.trim() || 'Untitled',
    })
  }

  function applyMinutes(nextMinutes: number) {
    onChange({
      ...task,
      title: title.trim() || 'Untitled',
      durationMinutes: Math.max(5, nextMinutes),
    })
  }

  return (
    <div className="help-demo-editor">
      <input
        type="text"
        value={title}
        placeholder="Block title"
        autoFocus
        onChange={(e) => applyTitle(e.target.value)}
        onKeyDown={(e) => {
          // Stop Escape/Enter from bubbling to the modal's own close handler —
          // inside the demo they mean "close the editor", not "close help".
          e.stopPropagation()
          if (e.key === 'Enter' || e.key === 'Escape') onClose()
        }}
        onBlur={onClose}
      />
      <span className="help-demo-stepper">
        <button
          type="button"
          aria-label="Shorter"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => applyMinutes(task.durationMinutes - 5)}
        >
          −
        </button>
        <span>{formatDurationMinutes(task.durationMinutes)}</span>
        <button
          type="button"
          aria-label="Longer"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => applyMinutes(task.durationMinutes + 5)}
        >
          +
        </button>
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onPointerDown={(e) => e.preventDefault()}
        onClick={onDelete}
      >
        Delete
      </button>
    </div>
  )
}
