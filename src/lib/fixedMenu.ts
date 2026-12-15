export const FIXED_MENU_GAP = 6 /* matches --menu-gap */
export const FIXED_MENU_PAD = 8

export type FixedMenuAlign = 'start' | 'end'

export type FixedMenuBox = {
  top: number
  bottom: number
  left: number
  right: number
  width: number
}

export type FixedMenuSize = {
  width: number
  height: number
}

export type FixedMenuViewport = {
  width: number
  height: number
  /** Visible bounds in layout-viewport coordinates; width/height are the fallback. */
  top?: number
  bottom?: number
  left?: number
  right?: number
}

export type FixedMenuBottomObstacle = {
  top: number
  left: number
  right: number
}

export type FixedMenuInput = {
  trigger: FixedMenuBox
  dropdown: FixedMenuSize
  viewport: FixedMenuViewport
  align?: FixedMenuAlign
  /** Cap height and open toward the side with more room (tall pickers). */
  constrainHeight?: boolean
  minWidth?: number
  maxWidth?: number
  matchTriggerWidth?: boolean
  /** A bottom-anchored rect (the run dock) the menu must not overlap. */
  bottomObstacle?: FixedMenuBottomObstacle
}

export type FixedMenuLayout = {
  top: number
  left: number
  width?: number
  maxHeight?: number
}

type FixedMenuBounds = {
  top: number
  bottom: number
  left: number
  right: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function boundsFor(viewport: FixedMenuViewport): FixedMenuBounds {
  return {
    top: viewport.top ?? 0,
    bottom: viewport.bottom ?? viewport.height,
    left: viewport.left ?? 0,
    right: viewport.right ?? viewport.width,
  }
}

function resolvedWidth(input: FixedMenuInput, bounds: FixedMenuBounds): number {
  const { trigger, dropdown, minWidth, maxWidth, matchTriggerWidth } = input
  let width = matchTriggerWidth ? trigger.width : dropdown.width
  if (minWidth != null) width = Math.max(width, minWidth)
  if (maxWidth != null) width = Math.min(width, maxWidth)
  const available = bounds.right - bounds.left - FIXED_MENU_PAD * 2
  return Math.min(width, Math.max(0, available))
}

function alignedLeft(
  trigger: FixedMenuBox,
  width: number,
  bounds: FixedMenuBounds,
  align: FixedMenuAlign,
): number {
  const left = align === 'end' ? trigger.right - width : trigger.left
  return clamp(
    left,
    bounds.left + FIXED_MENU_PAD,
    bounds.right - width - FIXED_MENU_PAD,
  )
}

function bottomBoundFor(
  input: FixedMenuInput,
  bounds: FixedMenuBounds,
  menuLeft: number,
  menuWidth: number,
): number {
  const obstacle = input.bottomObstacle
  if (!obstacle) return bounds.bottom
  const overlapsHorizontally =
    menuLeft < obstacle.right && menuLeft + menuWidth > obstacle.left
  return overlapsHorizontally
    ? Math.min(bounds.bottom, obstacle.top)
    : bounds.bottom
}

/**
 * Viewport-fixed coordinates for a portaled dropdown, flipping above/below
 * the trigger and clamping so the panel stays in the visible viewport.
 */
export function layoutFixedMenu(input: FixedMenuInput): FixedMenuLayout {
  const gap = FIXED_MENU_GAP
  const pad = FIXED_MENU_PAD
  const align = input.align ?? 'end'
  const { trigger, dropdown } = input
  const bounds = boundsFor(input.viewport)
  const setsWidth =
    input.matchTriggerWidth ||
    input.minWidth != null ||
    input.maxWidth != null
  const width = resolvedWidth(input, bounds)
  const left = alignedLeft(trigger, width, bounds, align)
  const bottomBound = bottomBoundFor(input, bounds, left, width)
  const spaceBelow = bottomBound - trigger.bottom - pad
  const spaceAbove = trigger.top - bounds.top - pad

  if (input.constrainHeight) {
    const openDown = spaceBelow >= spaceAbove
    const available = (openDown ? spaceBelow : spaceAbove) - gap
    const viewportCap = (bottomBound - bounds.top) * 0.75 - pad * 2
    const maxHeight = Math.max(0, Math.min(available, viewportCap))
    const height = Math.min(dropdown.height, maxHeight)
    let top = openDown ? trigger.bottom + gap : trigger.top - height - gap
    top = clamp(top, bounds.top + pad, bottomBound - pad - height)
    return {
      top,
      left,
      ...(setsWidth ? { width } : {}),
      maxHeight,
    }
  }

  const height = dropdown.height
  const openUp =
    spaceAbove >= height + gap &&
    (spaceAbove >= spaceBelow || spaceBelow < height + gap)
  let top = openUp ? trigger.top - height - gap : trigger.bottom + gap
  top = clamp(top, bounds.top + pad, bottomBound - pad - height)
  return {
    top,
    left,
    ...(setsWidth ? { width } : {}),
  }
}
