import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@atlaskit/pragmatic-drag-and-drop-auto-scroll/element', () => ({
  autoScrollForElements: () => () => {},
}))
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: () => () => {},
}))

import { defaultBlockLibrary, type BlockGroup } from '../lib/tasks'
import { BlockGroupPanel } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  return {
    id: 'group-1',
    name: 'Morning routine',
    tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
    anchor: {
      kind: 'start',
      at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
    },
    ...overrides,
  }
}

function renderPanel({
  groupValue = group(),
  canStartFuturePlan = true,
  isExecutingPlan = false,
  onExecutePlan = vi.fn(),
}: {
  groupValue?: BlockGroup
  canStartFuturePlan?: boolean
  isExecutingPlan?: boolean
  onExecutePlan?: () => void
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}
  act(() => {
    root.render(
      <BlockGroupPanel
        group={groupValue}
        collapsedLabel="Morning routine"
        canDeleteGroup={true}
        canMoveGroupUp={false}
        canMoveGroupDown={false}
        pushedEvents={[]}
        pushSnapshots={[]}
        editingId={null}
        onEditingIdChange={noop}
        onInsertTask={noop}
        onUpdate={noop}
        onRemove={noop}
        onReorder={noop}
        onAnchorChange={noop}
        onDeleteGroup={noop}
        onDuplicateGroup={noop}
        onArchiveGroup={noop}
        onMoveGroupUp={noop}
        onMoveGroupDown={noop}
        onSaveCheckpoint={noop}
        onRevertToCheckpoint={noop}
        onExecutePlan={onExecutePlan}
        canStartFuturePlan={canStartFuturePlan}
        isExecutingPlan={isExecutingPlan}
        onSetGroupEnabled={noop}
        onOpenCommit={noop}
        onDeleteFromCalendar={noop}
        onTaskEditPreview={noop}
        onRenameGroup={noop}
        onSetGroupColor={noop}
        blockLibrary={defaultBlockLibrary()}
        onAddFromLibrary={noop}
        onAddToLibrary={noop}
      />,
    )
  })
  return {
    container,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function click(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function openPlanMenu(container: HTMLElement) {
  click(container.querySelector('[aria-label="Plan options"]')!)
  return document.body.querySelector<HTMLElement>('[role="menu"]')!
}

describe('BlockGroupPanel future plan start menu item', () => {
  it('puts Start plan at the top of the overflow menu and invokes the start handler', () => {
    const onExecutePlan = vi.fn()
    const view = renderPanel({ onExecutePlan })
    try {
      const menu = openPlanMenu(view.container)
      const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      expect(items[0]?.textContent).toBe('Start plan')

      act(() => {
        items[0]!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      expect(onExecutePlan).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('puts Start plan at the top of a collapsed future plan\'s menu', () => {
    const view = renderPanel({ groupValue: group({ enabled: false }) })
    try {
      const menu = openPlanMenu(view.container)
      const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      expect(items[0]?.textContent).toBe('Start plan')
    } finally {
      view.unmount()
    }
  })

  it('omits Start plan when the plan does not start in the future', () => {
    const view = renderPanel({ canStartFuturePlan: false })
    try {
      const menu = openPlanMenu(view.container)
      const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        (item) => item.textContent,
      )
      expect(labels).not.toContain('Start plan')
    } finally {
      view.unmount()
    }
  })

  it('omits Start plan while this plan is already executing', () => {
    const view = renderPanel({ isExecutingPlan: true })
    try {
      const menu = openPlanMenu(view.container)
      const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        (item) => item.textContent,
      )
      expect(labels).not.toContain('Start plan')
    } finally {
      view.unmount()
    }
  })
})
