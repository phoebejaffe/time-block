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

export function AddToLibraryModal({
  task,
  library,
  onChange,
  onClose,
  onShowNotice,
}: AddToLibraryModalProps) {
  const [step, setStep] = useState<'folder' | 'position'>('folder')
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    null,
  )
  const [creatingCategory, setCreatingCategory] = useState(
    library.categories.length === 0,
  )
  const [categoryNameInput, setCategoryNameInput] = useState('')
  const [activeInsertionIndex, setActiveInsertionIndex] = useState<
    number | null
  >(null)
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([])
  const pressRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const selectedCategory = library.categories.find(
    (category) => category.id === selectedCategoryId,
  )
  const taskLabel = task.title.trim() || 'Untitled'

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function chooseCategory(categoryId: string) {
    setSelectedCategoryId(categoryId)
    setActiveInsertionIndex(null)
    pressRef.current = null
    setStep('position')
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
    chooseCategory(category.id)
  }

  function closestInsertionIndex(clientY: number, fallback = 0): number {
    const count = selectedCategory?.blocks.length ?? 0
    let best = Math.max(0, Math.min(fallback, count))
    let bestDistance = Number.POSITIVE_INFINITY
    for (let index = 0; index <= count; index += 1) {
      const line = lineRefs.current[index]
      if (!line) continue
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
    target: EventTarget | null,
    clientY: number,
  ): number {
    if (target instanceof Element) {
      const line = target.closest<HTMLElement>('[data-insertion-index]')
      if (line?.dataset.insertionIndex != null) {
        return Number(line.dataset.insertionIndex)
      }
    }
    return closestInsertionIndex(clientY)
  }

  function handlePlacementPointerDown(
    event: React.PointerEvent<HTMLDivElement>,
  ) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pressRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    setActiveInsertionIndex(
      insertionIndexFromTarget(event.target, event.clientY),
    )
  }

  function handlePlacementPointerMove(
    event: React.PointerEvent<HTMLDivElement>,
  ) {
    const press = pressRef.current
    if (!press || press.pointerId !== event.pointerId) return
    if (
      Math.abs(event.clientX - press.startX) > 10 ||
      Math.abs(event.clientY - press.startY) > 10
    ) {
      press.moved = true
    }
    setActiveInsertionIndex(
      insertionIndexFromTarget(event.target, event.clientY),
    )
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
    setActiveInsertionIndex(null)
  }

  function cancelPlacementPress(event: React.PointerEvent<HTMLDivElement>) {
    if (
      pressRef.current &&
      pressRef.current.pointerId !== event.pointerId
    ) {
      return
    }
    pressRef.current = null
    setActiveInsertionIndex(null)
  }

  function handlePlacementClick(event: React.MouseEvent<HTMLDivElement>) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    insertAt(insertionIndexFromTarget(event.target, event.clientY))
  }

  function insertAt(index: number) {
    if (!selectedCategory) return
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
      selectedCategory.id,
      block,
      index,
    )
    if (categories === library.categories) return
    onChange(touchBlockLibrary(categories))
    onShowNotice?.('Added to block library.')
    onClose()
  }

  function insertionLabel(index: number): string {
    if (!selectedCategory) return 'Insert block'
    const blocks = selectedCategory.blocks
    const title = (block: SavedBlock | undefined) =>
      block ? block.title.trim() || 'Untitled' : 'Untitled'
    if (blocks.length === 0) return `Insert ${taskLabel}`
    if (index <= 0) return `Insert before ${title(blocks[0])}`
    if (index >= blocks.length) {
      return `Insert after ${title(blocks[blocks.length - 1])}`
    }
    return `Insert between ${title(blocks[index - 1])} and ${title(
      blocks[index],
    )}`
  }

  function renderInsertionLine(index: number) {
    return (
      <button
        key={`insertion-${index}`}
        ref={(element) => {
          lineRefs.current[index] = element
        }}
        type="button"
        className={`add-library-insert-line${
          activeInsertionIndex === index ? ' is-active' : ''
        }`}
        data-insertion-index={index}
        aria-label={insertionLabel(index)}
      >
        <span className="add-library-insert-line-visual" aria-hidden />
      </button>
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
          {step === 'folder' ? (
            <>
              <p className="muted add-library-intro">
                Choose a folder for <strong>{taskLabel}</strong>.
              </p>
              {library.categories.length > 0 && (
                <div className="add-library-folder-list">
                  {library.categories.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      className="add-library-folder-option"
                      onClick={() => chooseCategory(category.id)}
                    >
                      <span className="add-library-folder-name">
                        {category.name.trim() || 'Untitled'}
                      </span>
                      <span className="muted add-library-folder-count">
                        {category.blocks.length}{' '}
                        {category.blocks.length === 1 ? 'block' : 'blocks'}
                      </span>
                    </button>
                  ))}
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
                      onChange={(event) =>
                        setCategoryNameInput(event.target.value)
                      }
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
            </>
          ) : selectedCategory ? (
            <>
              <div className="add-library-position-header">
                <button
                  type="button"
                  className="btn btn-text btn-sm add-library-back"
                  onClick={() => setStep('folder')}
                >
                  ‹ Folders
                </button>
                <p className="muted add-library-intro">
                  Click the blue line in{' '}
                  <strong>{selectedCategory.name.trim() || 'Untitled'}</strong>{' '}
                  where <strong>{taskLabel}</strong> belongs.
                </p>
              </div>
              {selectedCategory.blocks.length === 0 && (
                <p className="muted add-library-empty-folder">
                  This folder is empty. Click the blue line to add the block.
                </p>
              )}
              <div
                className="add-library-placement-list"
                onPointerDown={handlePlacementPointerDown}
                onPointerMove={handlePlacementPointerMove}
                onPointerUp={endPlacementPress}
                onPointerCancel={cancelPlacementPress}
                onPointerLeave={cancelPlacementPress}
                onClick={handlePlacementClick}
              >
                {renderInsertionLine(0)}
                {selectedCategory.blocks.map((block, index) => (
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
                    {renderInsertionLine(index + 1)}
                  </Fragment>
                ))}
              </div>
            </>
          ) : (
            <p className="muted add-library-intro">
              That folder is no longer available.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
