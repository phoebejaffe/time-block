import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachReorderDragListeners,
  getReorderAutoScrollDelta,
} from './reorderDrag'
import { isPlanSwipeHorizontalMove } from './planSwipe'

describe('getReorderAutoScrollDelta', () => {
  it('does not scroll away from the container edges', () => {
    expect(getReorderAutoScrollDelta(300, 100, 700)).toBe(0)
  })

  it('scrolls upward with increasing speed near the top edge', () => {
    expect(getReorderAutoScrollDelta(172, 100, 700)).toBe(0)
    expect(getReorderAutoScrollDelta(136, 100, 700)).toBe(-4)
    expect(getReorderAutoScrollDelta(0, 100, 700)).toBe(-8)
  })

  it('scrolls downward with increasing speed near the bottom edge', () => {
    expect(getReorderAutoScrollDelta(628, 100, 700)).toBe(0)
    expect(getReorderAutoScrollDelta(664, 100, 700)).toBe(4)
    expect(getReorderAutoScrollDelta(900, 100, 700)).toBe(8)
  })
})

function pointerMove(x: number, y: number): PointerEvent {
  const event = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    clientX: { value: x },
    clientY: { value: y },
  })
  return event
}

describe('attachReorderDragListeners directional activation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function startDrag({
    shouldAbortMove,
    shouldActivateMove,
  }: {
    shouldAbortMove?: (dx: number, dy: number) => boolean
    shouldActivateMove?: (dx: number, dy: number) => boolean
  }) {
    const handle = document.createElement('div')
    document.body.appendChild(handle)
    const onActivate = vi.fn()
    const cleanup = attachReorderDragListeners({
      handle,
      pointerId: 1,
      pointerType: 'touch',
      startX: 100,
      startY: 100,
      shouldAbortMove,
      shouldActivateMove,
      onActivate,
      onMove: () => {},
      onEnd: () => {},
    })
    vi.advanceTimersByTime(160)
    return {
      handle,
      onActivate,
      cleanup() {
        cleanup()
        handle.remove()
      },
    }
  }

  it('aborts a decisive horizontal swipe before activating reorder', () => {
    const drag = startDrag({
      shouldAbortMove: isPlanSwipeHorizontalMove,
      shouldActivateMove: (dx, dy) => Math.abs(dy) >= Math.abs(dx),
    })
    try {
      document.dispatchEvent(pointerMove(87, 102))
      document.dispatchEvent(pointerMove(70, 104))
      expect(drag.onActivate).not.toHaveBeenCalled()
    } finally {
      drag.cleanup()
    }
  })

  it('still activates for a diagonal drag when vertical movement dominates', () => {
    const drag = startDrag({
      shouldAbortMove: isPlanSwipeHorizontalMove,
      shouldActivateMove: (dx, dy) => Math.abs(dy) >= Math.abs(dx),
    })
    try {
      document.dispatchEvent(pointerMove(96, 106))
      expect(drag.onActivate).toHaveBeenCalledTimes(1)
    } finally {
      drag.cleanup()
    }
  })

  it('waits through ambiguous movement instead of activating sideways', () => {
    const drag = startDrag({
      shouldActivateMove: (dx, dy) => Math.abs(dy) >= Math.abs(dx),
    })
    try {
      document.dispatchEvent(pointerMove(105, 100))
      expect(drag.onActivate).not.toHaveBeenCalled()
      document.dispatchEvent(pointerMove(105, 107))
      expect(drag.onActivate).toHaveBeenCalledTimes(1)
    } finally {
      drag.cleanup()
    }
  })
})
