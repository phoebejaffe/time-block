import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  BlockLibrary,
  BlockLibraryCategory,
  SavedBlock,
} from '../lib/tasks'
import {
  createSavedBlock,
  formatDurationMinutes,
  groupEventColors,
  isTaskEmpty,
  moveSavedBlock,
  optionalLocation,
  optionalNote,
  touchBlockLibrary,
} from '../lib/tasks'
import { TaskFieldsForm } from './TaskFieldsForm'
import { TaskTitle } from './TaskTitle'
import { AlarmCountBadge, LocationIcon, NoteIcon } from './icons'
import { BlockColorDot } from './ColorSwatchGrid'
import { FixedMenuPortal } from './FixedMenuPortal'
import type { NoticeOptions } from '../lib/notice'
import { undoNoticeOptions } from '../lib/notice'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import {
  attachReorderDragListeners,
  consumeReorderClickSuppression,
} from '../lib/reorderDrag'
import {
  autoScrollForElements,
} from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element'
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import {
  attachClosestEdge,
  extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge'

type BlockLibraryModalProps = {
  library: BlockLibrary
  onChange: (library: BlockLibrary) => void
  onClose: () => void
  onShowNotice?: (text: string, options?: NoticeOptions) => void
  onClearNotice?: () => void
  focusBlockId?: string
  quickUndoSeconds?: number
  majorUndoSeconds?: number
  defaultAlarmSoundId?: string
}

type LibraryDropTarget = {
  type: 'block' | 'category'
  categoryId: string
  blockId?: string
  index?: number
  closestEdge?: 'top' | 'bottom'
}

// Desktop drops carry the edge in pragmatic's symbol slot; the touch path
// sets it as a plain field — read both.
function dropTargetEdge(target: LibraryDropTarget): 'top' | 'bottom' | null {
  const edge = extractClosestEdge(target) ?? target.closestEdge
  return edge === 'top' || edge === 'bottom' ? edge : null
}

export function BlockLibraryModal({
  library,
  onChange,
  onClose,
  onShowNotice,
  onClearNotice,
  focusBlockId,
  quickUndoSeconds = 5,
  majorUndoSeconds = 10,
  defaultAlarmSoundId,
}: BlockLibraryModalProps) {
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [creatingCategory, setCreatingCategory] = useState(false)
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(
    null,
  )
  const [categoryNameInput, setCategoryNameInput] = useState('')
  const [duplicateSource, setDuplicateSource] = useState<{
    categoryId: string
    blockId: string
  } | null>(null)
  const [duplicateTargetCategoryId, setDuplicateTargetCategoryId] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const [highlightBlockId, setHighlightBlockId] = useState<string | null>(null)
  const [draggingBlockId, setDraggingBlockId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<LibraryDropTarget | null>(null)
  const libraryRef = useRef(library)
  libraryRef.current = library
  const moveBlockRef = useRef<
    (blockId: string, target: LibraryDropTarget) => void
  >(() => {})
  const touchDropTargetRef = useRef<LibraryDropTarget | null>(null)
  const suppressClickRef = useRef(false)

  useEffect(() => {
    return monitorForElements({
      onDragStart({ source }) {
        const data = source.data as { type?: string; blockId?: string }
        if (data.type !== 'block' || !data.blockId) return
        setDraggingBlockId(data.blockId)
      },
      onDrag({ location }) {
        const target = location.current.dropTargets[0]
        const data = target?.data as LibraryDropTarget | undefined
        if (!data || (data.type !== 'block' && data.type !== 'category')) {
          setDropTarget(null)
          return
        }
        setDropTarget(data)
      },
      onDrop({ source, location }) {
        const sourceData = source.data as {
          type?: string
          blockId?: string
        }
        const target = location.current.dropTargets[0]
        const targetData = target?.data as LibraryDropTarget | undefined
        if (
          sourceData.type === 'block' &&
          sourceData.blockId &&
          targetData &&
          (targetData.type === 'block' || targetData.type === 'category')
        ) {
          moveBlockRef.current(sourceData.blockId, targetData)
        }
        setDraggingBlockId(null)
        setDropTarget(null)
      },
    })
  }, [])

  useEffect(() => {
    const body = bodyRef.current
    if (!body || window.matchMedia('(pointer: coarse)').matches) return
    return autoScrollForElements({
      element: body,
      canScroll: ({ source }) => source.data.type === 'block',
    })
  }, [])

  useLayoutEffect(() => {
    if (!focusBlockId) return
    const el = bodyRef.current?.querySelector(
      `[data-block-id="${CSS.escape(focusBlockId)}"]`,
    )
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    setHighlightBlockId(focusBlockId)
    const timeout = window.setTimeout(() => {
      setHighlightBlockId((id) => (id === focusBlockId ? null : id))
    }, 6000)
    return () => window.clearTimeout(timeout)
  }, [focusBlockId])

  /**
   * Snapshot of the open block edit session, captured when the editor opens.
   * Evaluation runs in an effect so closes see the library *after* any
   * same-commit applies have landed. On close: a still-blank block is
   * discarded; a changed block earns an undo toast restoring the pre-edit
   * categories.
   */
  const blockEditSnapshotRef = useRef<{
    key: string
    categories: BlockLibraryCategory[]
    block: SavedBlock | null
  } | null>(null)
  const editingKeyPrevRef = useRef<string | null>(null)

  useEffect(() => {
    const prev = editingKeyPrevRef.current
    editingKeyPrevRef.current = editingKey
    if (prev === editingKey) {
      const snap = blockEditSnapshotRef.current
      if (!snap || snap.block != null) return
      const block = findLibraryBlock(snap.key)
      if (block) {
        blockEditSnapshotRef.current = { ...snap, block }
      }
      return
    }
    const snap = blockEditSnapshotRef.current
    blockEditSnapshotRef.current = null
    if (snap && snap.key === prev) {
      const block = findLibraryBlock(snap.key)
      if (block && !block.title.trim()) {
        discardBlock(snap.key.split(':')[0], block.id)
      } else if (
        block &&
        snap.block != null &&
        JSON.stringify(block) !== JSON.stringify(snap.block)
      ) {
        const previousCategories = snap.categories
        onShowNotice?.(
          snap.block.title.trim() ? 'Block updated.' : 'Block added.',
          {
            ...undoNoticeOptions(quickUndoSeconds, () => {
              commitCategories(previousCategories)
              onClearNotice?.()
            }),
          },
        )
      }
    }
    if (editingKey != null) {
      const block = findLibraryBlock(editingKey) ?? null
      // A blank-titled block is a fresh "New block +" placeholder: its
      // undo-restore categories must exclude it so Undo removes it entirely.
      const categories = libraryRef.current.categories
      blockEditSnapshotRef.current = {
        key: editingKey,
        categories:
          block != null && !block.title.trim()
            ? categories.map((c) =>
                c.id === editingKey.split(':')[0]
                  ? {
                      ...c,
                      blocks: c.blocks.filter((b) => b.id !== block.id),
                    }
                  : c,
              )
            : categories,
        block,
      }
    }
    // Local fn/prop closures re-run the effect harmlessly — the transition
    // guard early-returns when nothing changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingKey, library])

  function findLibraryBlock(key: string): SavedBlock | undefined {
    const [categoryId, blockId] = key.split(':')
    return libraryRef.current.categories
      .find((c) => c.id === categoryId)
      ?.blocks.find((b) => b.id === blockId)
  }

  function handleEditingKeyChange(key: string | null) {
    if (key != null && consumeReorderClickSuppression(suppressClickRef)) return
    setEditingKey(key)
  }

  function closeCategoryNameDialog() {
    setCreatingCategory(false)
    setRenamingCategoryId(null)
    setCategoryNameInput('')
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (isAnyMenuOpen()) return
      if (creatingCategory || renamingCategoryId) {
        event.preventDefault()
        closeCategoryNameDialog()
        return
      }
      if (duplicateSource) {
        event.preventDefault()
        setDuplicateSource(null)
        return
      }
      onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [creatingCategory, renamingCategoryId, duplicateSource, onClose])

  function commitCategories(categories: BlockLibraryCategory[]) {
    onChange(touchBlockLibrary(categories))
  }

  function moveBlock(blockId: string, target: LibraryDropTarget) {
    const categories = moveSavedBlock(
      libraryRef.current.categories,
      blockId,
      target.categoryId,
      target.blockId,
      target.closestEdge,
    )
    if (categories !== libraryRef.current.categories) commitCategories(categories)
  }
  moveBlockRef.current = moveBlock

  function touchDropTargetAt(
    clientX: number,
    clientY: number,
  ): LibraryDropTarget | null {
    const element = document.elementFromPoint(clientX, clientY)
    const row = element?.closest<HTMLElement>('[data-block-id]')
    if (row?.dataset.categoryId && row.dataset.blockId) {
      const rect = row.getBoundingClientRect()
      return {
        type: 'block',
        categoryId: row.dataset.categoryId,
        blockId: row.dataset.blockId,
        index: Number(row.dataset.blockIndex),
        closestEdge: clientY < rect.top + rect.height / 2 ? 'top' : 'bottom',
      }
    }
    const list = element?.closest<HTMLElement>('[data-category-id]')
    if (list?.dataset.categoryId) {
      return { type: 'category', categoryId: list.dataset.categoryId }
    }
    return null
  }

  function beginTouchBlockDrag(
    e: React.PointerEvent<HTMLElement>,
    blockId: string,
  ) {
    if (e.pointerType !== 'touch') return
    suppressClickRef.current = false
    const startX = e.clientX
    const startY = e.clientY
    touchDropTargetRef.current = null
    attachReorderDragListeners({
      handle: e.currentTarget,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX,
      startY,
      onActivate: () => {
        setDraggingBlockId(blockId)
        const target = touchDropTargetAt(startX, startY)
        touchDropTargetRef.current = target
        setDropTarget(target)
        document.body.classList.add('is-task-reordering')
      },
      onMove: (event) => {
        const target = touchDropTargetAt(event.clientX, event.clientY)
        touchDropTargetRef.current = target
        setDropTarget(target)
      },
      onEnd: (event, didActivate) => {
        if (didActivate) {
          const target =
            touchDropTargetRef.current ??
            touchDropTargetAt(event.clientX, event.clientY)
          if (target) moveBlockRef.current(blockId, target)
        }
        document.body.classList.remove('is-task-reordering')
        touchDropTargetRef.current = null
        setDraggingBlockId(null)
        setDropTarget(null)
      },
      onSuppressClick: () => {
        suppressClickRef.current = true
      },
      autoScroll: true,
      onAutoScroll: (clientY) => {
        const target = touchDropTargetAt(startX, clientY)
        touchDropTargetRef.current = target
        setDropTarget(target)
      },
    })
  }

  function openDuplicate(categoryId: string, blockId: string) {
    setDuplicateSource({ categoryId, blockId })
    setDuplicateTargetCategoryId(categoryId)
  }

  function duplicateBlock() {
    if (!duplicateSource || !duplicateTargetCategoryId) return
    const sourceCategory = libraryRef.current.categories.find(
      (category) => category.id === duplicateSource.categoryId,
    )
    const sourceBlock = sourceCategory?.blocks.find(
      (block) => block.id === duplicateSource.blockId,
    )
    if (!sourceBlock) return
    const duplicate = createSavedBlock({
      title: sourceBlock.title,
      durationMinutes: sourceBlock.durationMinutes,
      empty: sourceBlock.empty,
      note: sourceBlock.note,
      alarms: sourceBlock.alarms,
      location: sourceBlock.location,
      color: sourceBlock.color,
    })
    const categories = libraryRef.current.categories.map((category) =>
      category.id === duplicateTargetCategoryId
        ? { ...category, blocks: [...category.blocks, duplicate] }
        : category,
    )
    commitCategories(categories)
    setDuplicateSource(null)
    setDuplicateTargetCategoryId('')
  }

  function updateCategory(
    categoryId: string,
    updater: (category: BlockLibraryCategory) => BlockLibraryCategory,
  ) {
    commitCategories(
      library.categories.map((c) => (c.id === categoryId ? updater(c) : c)),
    )
  }

  function addCategory() {
    setRenamingCategoryId(null)
    setCreatingCategory(true)
    setCategoryNameInput('')
  }

  function removeCategory(categoryId: string) {
    const index = library.categories.findIndex((c) => c.id === categoryId)
    const category = index >= 0 ? library.categories[index] : undefined
    if (!category || index < 0) return
    const label = category.name.trim() || 'Untitled'
    if (!window.confirm(`Delete "${label}" and all its blocks?`)) return
    const previousCategories = library.categories
    commitCategories(previousCategories.filter((c) => c.id !== categoryId))
    if (editingKey?.startsWith(`${categoryId}:`)) setEditingKey(null)
    onShowNotice?.(`“${label}” category deleted`, {
      ...undoNoticeOptions(majorUndoSeconds, () => {
        commitCategories(previousCategories)
        onClearNotice?.()
      }),
    })
  }

  function moveCategory(categoryId: string, direction: -1 | 1) {
    const idx = library.categories.findIndex((c) => c.id === categoryId)
    const nextIdx = idx + direction
    if (idx < 0 || nextIdx < 0 || nextIdx >= library.categories.length) return
    const next = [...library.categories]
    const [moved] = next.splice(idx, 1)
    if (!moved) return
    next.splice(nextIdx, 0, moved)
    commitCategories(next)
  }

  function addBlock(categoryId: string) {
    const block = createSavedBlock({ title: '', durationMinutes: 15 })
    updateCategory(categoryId, (c) => ({
      ...c,
      blocks: [...c.blocks, block],
    }))
    setEditingKey(`${categoryId}:${block.id}`)
  }

  function updateBlock(
    categoryId: string,
    blockId: string,
    next: Omit<SavedBlock, 'id'>,
  ) {
    updateCategory(categoryId, (c) => ({
      ...c,
      blocks: c.blocks.map((b) =>
        b.id === blockId
          ? createSavedBlock({
              id: blockId,
              title: next.title,
              durationMinutes: next.durationMinutes,
              empty: next.empty,
              note: next.note,
              alarms: next.alarms,
              location: next.location,
              color: next.color,
            })
          : b,
      ),
    }))
  }

  function discardBlock(categoryId: string, blockId: string) {
    updateCategory(categoryId, (c) => ({
      ...c,
      blocks: c.blocks.filter((b) => b.id !== blockId),
    }))
    if (editingKey === `${categoryId}:${blockId}`) setEditingKey(null)
  }

  function removeBlock(categoryId: string, blockId: string) {
    const category = library.categories.find((c) => c.id === categoryId)
    const index = category?.blocks.findIndex((b) => b.id === blockId) ?? -1
    const block = index >= 0 ? category!.blocks[index] : undefined
    if (!block) return

    updateCategory(categoryId, (c) => ({
      ...c,
      blocks: c.blocks.filter((b) => b.id !== blockId),
    }))
    if (editingKey === `${categoryId}:${blockId}`) setEditingKey(null)

    const label = isTaskEmpty(block)
      ? 'Empty block'
      : `"${block.title.trim() || 'Untitled'}"`
    onShowNotice?.(`${label} deleted`, {
      ...undoNoticeOptions(quickUndoSeconds, () => {
        updateCategory(categoryId, (c) => {
          const blocks = [...c.blocks]
          blocks.splice(index, 0, block)
          return { ...c, blocks }
        })
        onClearNotice?.()
      }),
    })
  }

  function openRenameCategory(categoryId: string) {
    const category = library.categories.find((c) => c.id === categoryId)
    if (!category) return
    setCreatingCategory(false)
    setRenamingCategoryId(categoryId)
    setCategoryNameInput(category.name)
  }

  function handleSubmitCategoryName(e: React.FormEvent) {
    e.preventDefault()
    const name = categoryNameInput.trim() || 'Untitled'
    if (creatingCategory) {
      const category: BlockLibraryCategory = {
        id: crypto.randomUUID(),
        name,
        blocks: [],
      }
      commitCategories([...library.categories, category])
    } else if (renamingCategoryId) {
      updateCategory(renamingCategoryId, (c) => ({ ...c, name }))
    }
    closeCategoryNameDialog()
  }

  const categoryNameDialog = creatingCategory
    ? { title: 'New category', submitLabel: 'Create' }
    : renamingCategoryId
      ? { title: 'Rename category', submitLabel: 'Save' }
      : null

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog modal-dialog-wide block-library-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Block library"
      >
        <div className="modal-header">
          <h2>Block library</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="block-library-body" ref={bodyRef}>
          {library.categories.length === 0 ? (
            <p className="muted block-library-empty">
              No categories yet. Add one to start building your library.
            </p>
          ) : (
            library.categories.map((category, categoryIndex) => (
              <CategorySection
                key={category.id}
                category={category}
                editingKey={editingKey}
                onEditingKeyChange={handleEditingKeyChange}
                canMoveUp={categoryIndex > 0}
                canMoveDown={categoryIndex < library.categories.length - 1}
                onOpenRename={() => openRenameCategory(category.id)}
                onMoveUp={() => moveCategory(category.id, -1)}
                onMoveDown={() => moveCategory(category.id, 1)}
                onDelete={() => removeCategory(category.id)}
                onAddBlock={() => addBlock(category.id)}
                onUpdateBlock={(blockId, next) =>
                  updateBlock(category.id, blockId, next)
                }
                onRemoveBlock={(blockId) => {
                  const block = category.blocks.find((b) => b.id === blockId)
                  // A never-named draft block discards silently (same as
                  // closing its editor blank) instead of toasting.
                  if (block && !block.title.trim()) {
                    discardBlock(category.id, blockId)
                  } else {
                    removeBlock(category.id, blockId)
                  }
                }}
                onDuplicateBlock={(blockId) => openDuplicate(category.id, blockId)}
                onTouchDragStart={beginTouchBlockDrag}
                draggingBlockId={draggingBlockId}
                dropTarget={dropTarget}
                onDropTargetChange={setDropTarget}
                highlightBlockId={highlightBlockId}
                defaultAlarmSoundId={defaultAlarmSoundId}
              />
            ))
          )}

          <button
            type="button"
            className="task-new-trigger block-library-add-category"
            onClick={addCategory}
          >
            New category +
          </button>
        </div>
      </div>

      {categoryNameDialog && (
        <div
          className="modal-backdrop modal-backdrop-nested"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeCategoryNameDialog()
          }}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={categoryNameDialog.title}
          >
            <div className="modal-header">
              <h2>{categoryNameDialog.title}</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close"
                onClick={closeCategoryNameDialog}
              >
                ×
              </button>
            </div>
            <form className="modal-form" onSubmit={handleSubmitCategoryName}>
              <label>
                <span>Name</span>
                <input
                  value={categoryNameInput}
                  onChange={(e) => setCategoryNameInput(e.target.value)}
                  placeholder="Morning"
                  autoFocus
                />
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={closeCategoryNameDialog}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary btn-sm">
                  {categoryNameDialog.submitLabel}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {duplicateSource && (
        <div
          className="modal-backdrop modal-backdrop-nested"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDuplicateSource(null)
          }}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Duplicate block"
          >
            <div className="modal-header">
              <h2>Duplicate block</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close"
                onClick={() => setDuplicateSource(null)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <form
                className="modal-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  duplicateBlock()
                }}
            >
              <label>
                <span>Category</span>
                <select
                  value={duplicateTargetCategoryId}
                  onChange={(event) =>
                    setDuplicateTargetCategoryId(event.target.value)
                  }
                  autoFocus
                >
                  {library.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name.trim() || 'Untitled'}
                    </option>
                  ))}
                </select>
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setDuplicateSource(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!duplicateTargetCategoryId}
                >
                  Duplicate
                </button>
              </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function CategorySection({
  category,
  editingKey,
  onEditingKeyChange,
  canMoveUp,
  canMoveDown,
  onOpenRename,
  onMoveUp,
  onMoveDown,
  onDelete,
  onAddBlock,
  onUpdateBlock,
  onRemoveBlock,
  onDuplicateBlock,
  onTouchDragStart,
  draggingBlockId,
  dropTarget,
  onDropTargetChange,
  highlightBlockId,
  defaultAlarmSoundId,
}: {
  category: BlockLibraryCategory
  editingKey: string | null
  onEditingKeyChange: (key: string | null) => void
  canMoveUp: boolean
  canMoveDown: boolean
  onOpenRename: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onDelete: () => void
  onAddBlock: () => void
  onUpdateBlock: (blockId: string, next: Omit<SavedBlock, 'id'>) => void
  onRemoveBlock: (blockId: string) => void
  onDuplicateBlock: (blockId: string) => void
  onTouchDragStart: (
    event: React.PointerEvent<HTMLElement>,
    blockId: string,
  ) => void
  draggingBlockId: string | null
  dropTarget: LibraryDropTarget | null
  onDropTargetChange: (target: LibraryDropTarget | null) => void
  highlightBlockId: string | null
  defaultAlarmSoundId?: string
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })

  useEffect(() => {
    const list = listRef.current
    if (!list || window.matchMedia('(pointer: coarse)').matches) return
    return dropTargetForElements({
      element: list,
      canDrop: ({ source }) => source.data.type === 'block',
      getData: () => ({ type: 'category', categoryId: category.id }),
    })
  }, [category.id])

  function blockKey(blockId: string) {
    return `${category.id}:${blockId}`
  }

  return (
    <section className="block-library-category">
      <div className="block-library-category-header">
        <h3 className="block-library-category-title">
          {category.name.trim() || 'Untitled'}
        </h3>
        <div className="task-new-menu block-library-category-menu" ref={menuRef}>
          <button
            type="button"
            ref={menu.triggerRef}
            className="btn btn-text btn-icon task-new-menu-btn"
            aria-label="Category options"
            aria-expanded={menuOpen}
            aria-haspopup="true"
            onClick={() => setMenuOpen((open) => !open)}
          >
            ···
          </button>
          <FixedMenuPortal
            open={menuOpen}
            dropdownRef={menu.dropdownRef}
            style={menu.style}
            className="task-new-menu-dropdown is-over-modal"
          >
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onOpenRename()
                }}
              >
                Rename
              </button>
              {(canMoveUp || canMoveDown) && (
                <>
                  <div className="calendar-menu-sep" role="separator" />
                  {canMoveUp && (
                    <button
                      type="button"
                      role="menuitem"
                      className="calendar-menu-item"
                      onClick={() => {
                        setMenuOpen(false)
                        onMoveUp()
                      }}
                    >
                      Move up
                    </button>
                  )}
                  {canMoveDown && (
                    <button
                      type="button"
                      role="menuitem"
                      className="calendar-menu-item"
                      onClick={() => {
                        setMenuOpen(false)
                        onMoveDown()
                      }}
                    >
                      Move down
                    </button>
                  )}
                </>
              )}
              <div className="calendar-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onDelete()
                }}
              >
                Delete category
              </button>
          </FixedMenuPortal>
        </div>
      </div>

      <ul
        className={[
          'task-list',
          'block-library-list',
          dropTarget?.type === 'category' && dropTarget.categoryId === category.id
            ? 'is-drop-target'
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
        ref={listRef}
        data-category-id={category.id}
      >
        {category.blocks.map((block, index) => (
          <LibraryBlockRow
            key={block.id}
            block={block}
            categoryId={category.id}
            index={index}
            editing={editingKey === blockKey(block.id)}
            onEdit={() => onEditingKeyChange(blockKey(block.id))}
            onUpdate={(next) => onUpdateBlock(block.id, next)}
            onCancel={() => onEditingKeyChange(null)}
            onRemove={() => onRemoveBlock(block.id)}
            onDuplicate={() => onDuplicateBlock(block.id)}
            onTouchDragStart={onTouchDragStart}
            dragging={draggingBlockId === block.id}
            dropTarget={dropTarget}
            onDropTargetChange={onDropTargetChange}
            highlight={highlightBlockId === block.id}
            defaultAlarmSoundId={defaultAlarmSoundId}
          />
        ))}
      </ul>

      <button
        type="button"
        className="task-new-trigger block-library-add-block"
        onClick={onAddBlock}
      >
        New block +
      </button>
    </section>
  )
}

function LibraryBlockRow({
  block,
  categoryId,
  index,
  editing,
  onEdit,
  onUpdate,
  onCancel,
  onRemove,
  onDuplicate,
  onTouchDragStart,
  dragging,
  dropTarget,
  onDropTargetChange,
  highlight,
  defaultAlarmSoundId,
}: {
  block: SavedBlock
  categoryId: string
  index: number
  editing: boolean
  onEdit: () => void
  onUpdate: (next: Omit<SavedBlock, 'id'>) => void
  onCancel: () => void
  onRemove: () => void
  onDuplicate: () => void
  onTouchDragStart: (
    event: React.PointerEvent<HTMLElement>,
    blockId: string,
  ) => void
  dragging: boolean
  dropTarget: LibraryDropTarget | null
  onDropTargetChange: (target: LibraryDropTarget | null) => void
  highlight: boolean
  defaultAlarmSoundId?: string
}) {
  const rowRef = useRef<HTMLLIElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })
  const isTarget =
    dropTarget?.type === 'block' && dropTarget.blockId === block.id
  const note = optionalNote(block.note)
  const location = optionalLocation(block.location)

  useEffect(() => {
    const row = rowRef.current
    if (
      !row ||
      editing ||
      window.matchMedia('(pointer: coarse)').matches
    ) {
      return
    }
    return draggable({
      element: row,
      getInitialData: () => ({
        type: 'block',
        blockId: block.id,
        categoryId,
      }),
    })
  }, [block.id, categoryId, editing])

  useEffect(() => {
    const row = rowRef.current
    if (
      !row ||
      editing ||
      window.matchMedia('(pointer: coarse)').matches
    ) {
      return
    }
    return dropTargetForElements({
      element: row,
      canDrop: ({ source }) => source.data.type === 'block',
      getData: ({ input, element }) =>
        attachClosestEdge(
          {
            type: 'block',
            blockId: block.id,
            categoryId,
            index,
          },
          { input, element, allowedEdges: ['top', 'bottom'] },
        ),
      onDragLeave: () => onDropTargetChange(null),
    })
  }, [block.id, categoryId, editing, index, onDropTargetChange])

  return (
    <li
      ref={rowRef}
      data-block-index={index}
      data-block-id={block.id}
      data-category-id={categoryId}
      className={[
        'task-card',
        dragging ? 'is-dragging' : '',
        isTarget && dropTargetEdge(dropTarget) === 'top'
          ? 'drop-line-before'
          : '',
        isTarget && dropTargetEdge(dropTarget) === 'bottom'
          ? 'drop-line-after'
          : '',
        editing ? 'is-editing' : '',
        isTaskEmpty(block) && !editing ? 'task-card-empty' : '',
        highlight ? 'is-just-added' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {editing ? (
        <TaskFieldsForm
          initialTitle={block.title}
          initialDuration={block.durationMinutes}
          initialEmpty={block.empty === true}
          initialNote={block.note ?? ''}
          initialAlarms={block.alarms}
          initialLocation={block.location ?? ''}
          menuOverModal
          defaultSoundId={defaultAlarmSoundId}
          initialColor={block.color}
          colorResetColor={groupEventColors(undefined).backgroundColor}
          colorResetLabel="Inherit plan color"
          onClose={onCancel}
          onApply={onUpdate}
          onDelete={onRemove}
        />
      ) : (
        <>
          <div
            className="task-card-main"
            onPointerDown={(event) => onTouchDragStart(event, block.id)}
          >
            <button
              type="button"
              className="block-library-title-button"
              onClick={onEdit}
            >
              <span className="task-title">
                <span className="task-title-text">
                  <TaskTitle title={block.title} />
                </span>
                <span className="muted task-duration">
                  · {formatDurationMinutes(block.durationMinutes)}
                </span>
                {note && (
                  <span className="task-note-icon" title={note} aria-hidden>
                    <NoteIcon />
                  </span>
                )}
                <AlarmCountBadge count={block.alarms?.length ?? 0} />
                {location && (
                  <span className="task-note-icon" title={location} aria-hidden>
                    <LocationIcon />
                  </span>
                )}
              </span>
            </button>
          </div>
          <div className="task-card-icons" ref={menuRef}>
            <BlockColorDot
              title={block.title}
              color={block.color}
              resetLabel="Inherit plan color"
              overModal
              onPick={(color) => {
                const { id: _id, color: _c, ...rest } = block
                onUpdate(color == null ? rest : { ...rest, color })
              }}
            />
            <button
              type="button"
              ref={menu.triggerRef}
              className="btn btn-text btn-icon task-new-menu-btn"
              aria-label={`Options for ${block.title || 'Untitled'}`}
              aria-expanded={menuOpen}
              aria-haspopup="true"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => setMenuOpen((open) => !open)}
            >
              ···
            </button>
            <FixedMenuPortal
              open={menuOpen}
              dropdownRef={menu.dropdownRef}
              style={menu.style}
              className="task-new-menu-dropdown block-library-block-menu is-over-modal"
            >
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onEdit()
                }}
              >
                Edit
              </button>
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onDuplicate()
                }}
              >
                Duplicate
              </button>
              <div className="calendar-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onRemove()
                }}
              >
                Delete
              </button>
            </FixedMenuPortal>
          </div>
        </>
      )}
    </li>
  )
}
