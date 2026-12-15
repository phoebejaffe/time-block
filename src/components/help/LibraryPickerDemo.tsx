import { useMemo, useState } from 'react'
import {
  createTask,
  formatDurationMinutes,
  resolveStack,
  type Task,
} from '../../lib/tasks'
import { LibraryIcon } from '../icons'
import { demoIso, demoTime, nextDemoId } from './demoUtils'
import { DemoHint, DemoResetButton } from './demoBits'

type LibraryBlock = {
  id: string
  title: string
  durationMinutes: number
}

type LibraryCategory = {
  id: string
  name: string
  blocks: LibraryBlock[]
}

const DEMO_LIBRARY: LibraryCategory[] = [
  {
    id: 'demo-cat-errands',
    name: 'Errands',
    blocks: [
      { id: 'demo-lib-grocery', title: 'Grocery run', durationMinutes: 45 },
      { id: 'demo-lib-post', title: 'Post office', durationMinutes: 15 },
      { id: 'demo-lib-pharmacy', title: 'Pick up prescription', durationMinutes: 10 },
    ],
  },
  {
    id: 'demo-cat-chores',
    name: 'Chores',
    blocks: [
      { id: 'demo-lib-laundry', title: 'Laundry', durationMinutes: 30 },
      { id: 'demo-lib-dishes', title: 'Dishes', durationMinutes: 20 },
      { id: 'demo-lib-vacuum', title: 'Vacuum', durationMinutes: 25 },
    ],
  },
]

function keyFor(categoryId: string, blockId: string) {
  return `${categoryId}:${blockId}`
}

function initialTasks(): Task[] {
  return [
    createTask({ id: nextDemoId(), title: 'Drive downtown', durationMinutes: 25 }),
  ]
}

/**
 * The library-entry flow in miniature: open the picker, tap blocks in
 * several categories (order badges count your picks), then drop them into
 * the list with their times already worked out.
 */
export function LibraryPickerDemo() {
  const [tasks, setTasks] = useState<Task[]>(initialTasks)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selection, setSelection] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const anchor = useMemo(() => ({ kind: 'start' as const, at: demoIso(13, 0) }), [])
  const resolved = useMemo(() => resolveStack(tasks, anchor), [tasks, anchor])

  function reset() {
    setTasks(initialTasks())
    setPickerOpen(false)
    setSelection([])
    setFilter('')
  }

  const query = filter.trim().toLowerCase()
  const visibleCategories = DEMO_LIBRARY.map((category) => ({
    ...category,
    blocks: query
      ? category.blocks.filter((block) =>
          block.title.toLowerCase().includes(query),
        )
      : category.blocks,
  })).filter((category) => category.blocks.length > 0)

  function toggle(categoryId: string, blockId: string) {
    const key = keyFor(categoryId, blockId)
    setSelection((current) =>
      current.includes(key)
        ? current.filter((k) => k !== key)
        : [...current, key],
    )
  }

  function addSelected() {
    const picked: Task[] = []
    for (const key of selection) {
      const [categoryId, blockId] = key.split(':')
      const block = DEMO_LIBRARY.find((c) => c.id === categoryId)?.blocks.find(
        (b) => b.id === blockId,
      )
      if (block) {
        picked.push(
          createTask({
            id: nextDemoId(),
            title: block.title,
            durationMinutes: block.durationMinutes,
          }),
        )
      }
    }
    if (picked.length === 0) return
    setTasks((current) => [...current, ...picked])
    setSelection([])
    setPickerOpen(false)
    setFilter('')
  }

  return (
    <div
      className={[
        'help-demo',
        'help-demo-library',
        pickerOpen ? 'is-picker-open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <DemoResetButton onReset={reset} />
      <ul className="task-list">
        {tasks.map((task) => {
          const resolvedTask = resolved.find((r) => r.id === task.id)
          return (
            <li key={task.id} className="task-card">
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

      <div className="help-library-demo-body">
        <div className="help-demo-addrow" style={{ padding: 0 }}>
          <button
            type="button"
            className="task-new-trigger"
            aria-expanded={pickerOpen}
            aria-haspopup="listbox"
            onClick={() => setPickerOpen((open) => !open)}
          >
            <LibraryIcon />
            <span className="task-new-trigger-label">Library block</span>
          </button>
        </div>

        {pickerOpen && (
          <div className="help-library-picker" role="listbox" aria-multiselectable>
            <div className="block-library-picker-filter">
              <input
                type="search"
                value={filter}
                placeholder="Filter blocks"
                aria-label="Filter blocks"
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  // Keep Escape local to the demo — don't close the help modal.
                  if (e.key === 'Escape') e.stopPropagation()
                }}
              />
            </div>
            <div className="block-library-picker-list" tabIndex={-1}>
              {visibleCategories.length === 0 ? (
                <p className="muted block-library-picker-empty">
                  No matching blocks.
                </p>
              ) : (
                visibleCategories.map((category) => (
                  <div key={category.id} className="block-library-picker-category">
                    <div className="block-library-picker-category-name">
                      {category.name}
                    </div>
                    {category.blocks.map((block) => {
                      const key = keyFor(category.id, block.id)
                      const order = selection.indexOf(key)
                      const selected = order >= 0
                      return (
                        <button
                          key={block.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          tabIndex={-1}
                          className={[
                            'block-library-picker-item',
                            selected ? 'is-selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => toggle(category.id, block.id)}
                        >
                          {selected && (
                            <span className="block-library-picker-order">
                              {order + 1}
                            </span>
                          )}
                          <span className="block-library-picker-title">
                            {block.title}
                          </span>
                          <span className="block-library-picker-meta">
                            <span className="muted block-library-picker-duration">
                              {formatDurationMinutes(block.durationMinutes)}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ))
              )}
            </div>
            <div className="block-library-picker-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={selection.length === 0}
                onClick={addSelected}
              >
                {selection.length === 1
                  ? 'Add 1 block'
                  : selection.length > 1
                    ? `Add ${selection.length} blocks`
                    : 'Add blocks'}
              </button>
            </div>
          </div>
        )}
      </div>
      <DemoHint>
        Open the picker and tap a few blocks — they land in the list in the
        order you picked them
      </DemoHint>
    </div>
  )
}
