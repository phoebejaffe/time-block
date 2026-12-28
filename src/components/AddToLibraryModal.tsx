import { Fragment, useEffect, useRef, useState } from 'react'
import type {
  BlockLibrary,
  BlockLibraryCategory,
  SavedBlock,
  Task,
} from '../lib/tasks'
import {
  createSavedBlock,
  formatDurationMinutes,
  insertSavedBlock,
  isTaskEmpty,
  optionalLocation,
  optionalNote,
  touchBlockLibrary,
} from '../lib/tasks'
import { AlarmCountBadge, LocationIcon, NoteIcon } from './icons'
import { TaskTitle } from './TaskTitle'

type AddToLibraryModalProps = {
  task: Task
  library: BlockLibrary
  onChange: (library: BlockLibrary) => void
  onClose: () => void
  onShowNotice?: (text: string) => void
}

type InsertionPoint = {
  categoryId: string
  index: number
}

function sameInsertionPoint(
  first: InsertionPoint | null,
  second: InsertionPoint | null,
): boolean {
  if (!first || !second) return false
  return first.categoryId === second.categoryId && first.index === second.index
}

export function AddToLibraryModal({
  task,
  library,
  onChange,
  onClose,
  onShowNotice,
}: AddToLibraryModalProps) {
  const [collapsedCategoryIds, setCollapsedCategoryIds] = useState<
    Record<string, boolean>
  >({})
  const [creatingCategory, setCreatingCategory] = useState(
    library.categories.length === 0,
  )
  const [categoryNameInput, setCategoryNameInput] = useState('')
  const [hoveredInsertion, setHoveredInsertion] =
    useState<InsertionPoint | null>(null)
  const [activeInsertion, setActiveInsertion] = useState<InsertionPoint | null>(
    null,
  )
  const pressRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const taskLabel = task.title.trim() || 'Untitled'

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function clearInsertionForCategory(categoryId: string) {
    setHoveredInsertion((point) =>
      point?.categoryId === categoryId ? null : point,
    )
    setActiveInsertion((point) =>
      point?.categoryId === categoryId ? null : point,
    )
  }

  function toggleCategory(categoryId: string) {
    setCollapsedCategoryIds((current) => ({
      ...current,
      [categoryId]: !current[categoryId],
    }))
    clearInsertionForCategory(categoryId)
  }

  function createCategory(event: React.FormEvent) {
    event.preventDefault()
    const category: BlockLibraryCategory = {
      id: crypto.randomUUID(),
      name: categoryNameInput.trim() || 'Untitled',
      blocks: [],
    }
    onChange(touchBlockLibrary([...library.categories, category]))
    setCategoryNameInput('')
    setCreatingCategory(false)
    setCollapsedCategoryIds((current) => ({
      ...current,
      [category.id]: false,
    }))
  }

  function closestInsertionIndex(list: HTMLElement, clientY: number): number {
    const lines = [
      ...list.querySelectorAll<HTMLElement>('[data-insertion-index]'),
    ]
    let best = 0
    let bestDistance = Number.POSITIVE_INFINITY
    for (const line of lines) {
      const index = Number(line.dataset.insertionIndex)
      const rect = line.getBoundingClientRect()
      const center = rect.top + rect.height / 2
      const distance = Math.abs(clientY - center)
      if (distance < bestDistance) {
        bestDistance = distance
        best = index
      }
    }
    return best
  }

  function insertionIndexFromTarget(
    list: HTMLElement,
    target: EventTarget | null,
    clientY: number,
  ): number {
    if (target instanceof Element) {
      const line = target.closest<HTMLElement>('[data-insertion-index]')
      if (line && list.contains(line) && line.dataset.insertionIndex != null) {
        return Number(line.dataset.insertionIndex)
      }
    }
    return closestInsertionIndex(list, clientY)
  }

  function updateHoveredInsertion(
    event: React.PointerEvent<HTMLDivElement>,
    categoryId: string,
  ): InsertionPoint {
    const point = {
      categoryId,
      index: insertionIndexFromTarget(
        event.currentTarget,
        event.target,
        event.clientY,
      ),
    }
    setHoveredInsertion(point)
    return point
  }

  function handlePlacementPointerDown(
    event: React.PointerEvent<HTMLDivElement>,
    categoryId: string,
  ) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pressRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    setActiveInsertion(updateHoveredInsertion(event, categoryId))
  }

  function handlePlacementPointerMove(
    event: React.PointerEvent<HTMLDivElement>,
    categoryId: string,
  ) {
    const point = updateHoveredInsertion(event, categoryId)
    const press = pressRef.current
    if (!press || press.pointerId !== event.pointerId) return
    if (
      Math.abs(event.clientX - press.startX) > 10 ||
      Math.abs(event.clientY - press.startY) > 10
    ) {
      press.moved = true
    }
    setActiveInsertion(point)
  }

  function endPlacementPress(event: React.PointerEvent<HTMLDivElement>) {
    const press = pressRef.current
    if (!press || press.pointerId !== event.pointerId) return
    if (press.moved) {
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }
    pressRef.current = null
    setActiveInsertion(null)
  }

  function cancelPlacementPress(event: React.PointerEvent<HTMLDivElement>) {
    if (pressRef.current && pressRef.current.pointerId !== event.pointerId) {
      return
    }
    pressRef.current = null
    setActiveInsertion(null)
    setHoveredInsertion(null)
  }

  function handlePlacementClick(
    event: React.MouseEvent<HTMLDivElement>,
    categoryId: string,
  ) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    insertAt(
      categoryId,
      insertionIndexFromTarget(
        event.currentTarget,
        event.target,
        event.clientY,
      ),
    )
  }

  function insertAt(categoryId: string, index: number) {
    const category = library.categories.find(
      (candidate) => candidate.id === categoryId,
    )
    if (!category) return
    const block = createSavedBlock({
      title: task.title,
      durationMinutes: task.durationMinutes,
      empty: isTaskEmpty(task) || undefined,
      note: optionalNote(task.note),
      alarms: task.alarms,
      location: optionalLocation(task.location),
      color: task.color,
    })
    const categories = insertSavedBlock(
      library.categories,
      category.id,
      block,
      index,
    )
    if (categories === library.categories) return
    onChange(touchBlockLibrary(categories))
    onShowNotice?.('Added to block library.')
    onClose()
  }

  function insertionLabel(
    category: BlockLibraryCategory,
    index: number,
  ): string {
    const blocks = category.blocks
    const categoryName = category.name.trim() || 'Untitled'
    const title = (block: SavedBlock | undefined) =>
      block ? block.title.trim() || 'Untitled' : 'Untitled'
    if (blocks.length === 0) {
      return `Insert ${taskLabel} in ${categoryName}`
    }
    if (index <= 0) {
      return `Insert ${taskLabel} before ${title(blocks[0])} in ${categoryName}`
    }
    if (index >= blocks.length) {
      return `Insert ${taskLabel} after ${title(
        blocks[blocks.length - 1],
      )} in ${categoryName}`
    }
    return `Insert ${taskLabel} between ${title(blocks[index - 1])} and ${title(
      blocks[index],
    )} in ${categoryName}`
  }

  function renderInsertionLine(
    category: BlockLibraryCategory,
    index: number,
  ) {
    const point = { categoryId: category.id, index }
    const hovered = sameInsertionPoint(hoveredInsertion, point)
    const active = sameInsertionPoint(activeInsertion, point)
    return (
      <button
        key={`insertion-${index}`}
        type="button"
        className={`add-library-insert-line${hovered ? ' is-hovered' : ''}${
          active ? ' is-active' : ''
        }`}
        data-insertion-index={index}
        data-insertion-category-id={category.id}
        aria-label={insertionLabel(category, index)}
      >
        <span className="add-library-insert-line-visual" aria-hidden />
      </button>
    )
  }

  function renderCategory(category: BlockLibraryCategory) {
    const collapsed = collapsedCategoryIds[category.id] === true
    const categoryName = category.name.trim() || 'Untitled'
    return (
      <section
        key={category.id}
        className={`add-library-category${collapsed ? ' is-collapsed' : ''}`}
      >
        <button
          type="button"
          className="add-library-category-toggle"
          aria-expanded={!collapsed}
          onClick={() => toggleCategory(category.id)}
        >
          <span className="add-library-category-chevron" aria-hidden>
            <ChevronIcon />
          </span>
          <span className="add-library-category-name">{categoryName}</span>
          <span className="muted add-library-category-count">
            {category.blocks.length}{' '}
            {category.blocks.length === 1 ? 'block' : 'blocks'}
          </span>
        </button>
        {!collapsed && (
          <div
            className="add-library-placement-list"
            data-category-id={category.id}
            onPointerDown={(event) =>
              handlePlacementPointerDown(event, category.id)
            }
            onPointerMove={(event) =>
              handlePlacementPointerMove(event, category.id)
            }
            onPointerEnter={(event) =>
              handlePlacementPointerMove(event, category.id)
            }
            onPointerUp={endPlacementPress}
            onPointerCancel={cancelPlacementPress}
            onPointerLeave={cancelPlacementPress}
            onClick={(event) => handlePlacementClick(event, category.id)}
          >
            {renderInsertionLine(category, 0)}
            {category.blocks.map((block, index) => (
              <Fragment key={block.id}>
                <div
                  className={`add-library-placement-row${
                    isTaskEmpty(block) ? ' is-empty' : ''
                  }`}
                >
                  <div className="task-card-main">
                    <span className="task-title">
                      <span className="task-title-text">
                        <TaskTitle title={block.title} />
                      </span>
                      <span className="muted task-duration">
                        · {formatDurationMinutes(block.durationMinutes)}
                      </span>
                      {optionalNote(block.note) && (
                        <span
                          className="task-note-icon"
                          title={optionalNote(block.note)}
                          aria-hidden
                        >
                          <NoteIcon />
                        </span>
                      )}
                      <AlarmCountBadge count={block.alarms?.length ?? 0} />
                      {optionalLocation(block.location) && (
                        <span
                          className="task-note-icon"
                          title={optionalLocation(block.location)}
                          aria-hidden
                        >
                          <LocationIcon />
                        </span>
                      )}
                    </span>
                  </div>
                </div>
                {renderInsertionLine(category, index + 1)}
              </Fragment>
            ))}
            {category.blocks.length === 0 && (
              <div className="muted add-library-placement-empty">
                Empty folder — the blue line is the insertion spot.
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog modal-dialog-wide add-library-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Add to block library"
      >
        <div className="modal-header">
          <h2>Add to block library</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body add-library-modal-body">
          <p className="muted add-library-intro">
            Choose where{' '}
            <strong className="add-library-task-label">{taskLabel}</strong>{' '}
            belongs. Click the blue line to place the block in the list.
          </p>
          {library.categories.length > 0 && (
            <div className="add-library-tree">
              {library.categories.map(renderCategory)}
            </div>
          )}
          {creatingCategory ? (
            <form
              className="modal-form add-library-new-folder"
              onSubmit={createCategory}
            >
              <label>
                <span>Folder name</span>
                <input
                  value={categoryNameInput}
                  onChange={(event) => setCategoryNameInput(event.target.value)}
                  placeholder="Morning"
                  autoFocus
                />
              </label>
              <div className="modal-actions">
                {library.categories.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCreatingCategory(false)}
                  >
                    Cancel new folder
                  </button>
                )}
                <button type="submit" className="btn btn-primary btn-sm">
                  Create folder
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="task-new-trigger add-library-new-folder-button"
              onClick={() => setCreatingCategory(true)}
            >
              New folder +
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function ChevronIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 2.2 8.2 6 4 9.8" />
    </svg>
  )
}
