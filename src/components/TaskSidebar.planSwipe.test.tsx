import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@atlaskit/pragmatic-drag-and-drop-auto-scroll/element', () => ({
  autoScrollForElements: () => () => {},
}))
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: () => () => {},
}))

import { PLAN_SWIPE_EXIT_MS } from '../lib/planSwipe'
import { defaultBlockLibrary, type BlockGroup } from '../lib/tasks'
import { BlockGroupPanel } from './TaskSidebar'

function group(overrides: Partial<BlockGroup> = {}): BlockGroup {
  const anchor = new Date()
  anchor.setHours(9, 0, 0, 0)
  return {
    id: 'group-1',
    tasks: [{ id: 'task-1', title: 'Write spec', durationMinutes: 30 }],
    anchor: { kind: 'start', at: anchor.toISOString() },
    ...overrides,
  }
}

function renderPanel({
  groupValue = group({ enabled: false }),
  canDeleteGroup = true,
  isExecutingPlan = false,
}: {
  groupValue?: BlockGroup
  canDeleteGroup?: boolean
  isExecutingPlan?: boolean
} = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const noop = () => {}
  const onArchiveGroup = vi.fn()
  act(() => {
    root.render(
      <BlockGroupPanel
        group={groupValue}
        collapsedLabel="Morning routine"
        canDeleteGroup={canDeleteGroup}
        canMoveGroupUp={false}
        canMoveGroupDown={false}
        pushedEvents={[]}
        pushSnapshots={[]}
        editingId={null}
        isExecutingPlan={isExecutingPlan}
        onEditingIdChange={noop}
        onInsertTask={noop}
        onUpdate={noop}
        onRemove={noop}
        onReorder={noop}
        onAnchorChange={noop}
        onDeleteGroup={noop}
        onDuplicateGroup={noop}
        onArchiveGroup={onArchiveGroup}
        onMoveGroupUp={noop}
        onMoveGroupDown={noop}
        onSaveCheckpoint={noop}
        onRevertToCheckpoint={noop}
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
    onArchiveGroup,
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function pointerEvent(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'touch' },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    clientX: { value: x },
    clientY: { value: y },
  })
  return event
}

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
) {
  act(() => {
    target.dispatchEvent(pointerEvent(type, x, y))
  })
}

function swipe(target: Element, points: Array<[number, number]>) {
  const [first, ...rest] = points
  dispatchPointer(target, 'pointerdown', first![0], first![1])
  for (const [x, y] of rest) {
    dispatchPointer(document, 'pointermove', x, y)
  }
  const last = points[points.length - 1]!
  dispatchPointer(document, 'pointerup', last[0], last[1])
}

describe('BlockGroupPanel swipe to archive', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function flushSwipeExit() {
    act(() => {
      vi.advanceTimersByTime(PLAN_SWIPE_EXIT_MS)
    })
  }

  it('reveals Archive after a short horizontal swipe and archives when tapped', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      const header = view.container.querySelector('.block-group-header')!
      swipe(header, [[300, 100], [260, 102], [230, 103]])

      expect(panel.getAttribute('style')).toContain('translate3d(-92px')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()

      const action = view.container.querySelector<HTMLButtonElement>(
        '.plan-swipe-action-button',
      )!
      dispatchPointer(action, 'pointerdown', 300, 100)
      act(() => {
        action.click()
      })
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
      flushSwipeExit()
      expect(view.onArchiveGroup).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('springs closed after a small horizontal swipe', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [280, 101]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d(-92px')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })


  it('closes an open action when touching outside the plan', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [260, 102], [230, 103]])
      expect(panel.getAttribute('style')).toContain('translate3d(-92px')

      dispatchPointer(document.body, 'pointerdown', 10, 10)

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d(-92px')
    } finally {
      view.unmount()
    }
  })

  it('closes an open action when vertical scrolling takes over', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [260, 102], [230, 103]])
      expect(panel.getAttribute('style')).toContain('translate3d(-92px')

      swipe(panel, [[230, 100], [228, 130], [226, 170]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d(-92px')
    } finally {
      view.unmount()
    }
  })


  it('closes an open action with a right swipe', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [260, 102], [230, 103]])
      expect(panel.getAttribute('style')).toContain('translate3d(-92px')

      swipe(panel, [[230, 100], [260, 101], [290, 102]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d(-92px')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })

  it('slides out and collapses before committing a full swipe', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector<HTMLElement>('.block-group')!
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 320,
        bottom: 80,
        width: 320,
        height: 80,
        toJSON: () => ({}),
      } as DOMRect)
      panel.style.padding = '12px 14px 16px 18px'
      panel.style.margin = '3px 4px 5px 6px'
      view.container.style.display = 'flex'
      view.container.style.flexDirection = 'column'
      view.container.style.rowGap = '11px'
      swipe(panel, [[300, 100], [190, 102], [80, 103]])

      expect(panel.getAttribute('style')).toContain('translate3d(-352px')
      expect(panel.style.height).toBe('80px')
      expect(panel.style.paddingTop).toBe('12px')
      expect(panel.style.marginTop).toBe('3px')
      expect(panel.style.marginBottom).toBe('5px')
      expect(panel.className).toContain('plan-swipe-is-committing')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()

      act(() => {
        vi.advanceTimersByTime(40)
      })
      expect(panel.style.height).toBe('0px')
      expect(panel.style.paddingTop).toBe('0px')
      expect(panel.style.paddingRight).toBe('0px')
      expect(panel.style.paddingBottom).toBe('0px')
      expect(panel.style.paddingLeft).toBe('0px')
      expect(panel.style.marginTop).toBe('0px')
      expect(panel.style.marginRight).toBe('0px')
      expect(panel.style.marginBottom).toBe('-6px')
      expect(panel.style.marginLeft).toBe('0px')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()

      flushSwipeExit()
      expect(view.onArchiveGroup).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('archives directly after a full swipe', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [190, 102], [80, 103]])

      expect(view.onArchiveGroup).not.toHaveBeenCalled()
      flushSwipeExit()
      expect(view.onArchiveGroup).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('leaves vertical scrolling alone', () => {
    const view = renderPanel()
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [296, 130], [295, 170]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })

  it('works on a collapsed plan row', () => {
    const view = renderPanel({ groupValue: group({ enabled: false }) })
    try {
      const row = view.container.querySelector('.block-group-header')!
      swipe(row, [[300, 24], [190, 25], [80, 26]])

      flushSwipeExit()
      expect(view.onArchiveGroup).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
    }
  })

  it('does not swipe an expanded plan', () => {
    const view = renderPanel({ groupValue: group({ enabled: true }) })
    try {
      const panel = view.container.querySelector('.block-group')!
      expect(view.container.querySelector('.plan-swipe-action')).toBeNull()
      swipe(panel, [[300, 100], [190, 102], [80, 103]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })

  it('does not swipe when archive is unavailable', () => {
    const view = renderPanel({ canDeleteGroup: false })
    try {
      const panel = view.container.querySelector('.block-group')!
      swipe(panel, [[300, 100], [145, 103]])

      expect(panel.getAttribute('style') ?? '').not.toContain('translate3d')
      expect(view.onArchiveGroup).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  })
})
