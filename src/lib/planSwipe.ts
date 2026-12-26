export const PLAN_SWIPE_ACTION_WIDTH_PX = 92
export const PLAN_SWIPE_ACTIVATE_PX = 12
export const PLAN_SWIPE_EXIT_MS = 380
export const PLAN_SWIPE_EXIT_EXTRA_PX = 32

export function isPlanSwipeHorizontalMove(dx: number, dy: number): boolean {
  return (
    Math.abs(dx) >= PLAN_SWIPE_ACTIVATE_PX &&
    Math.abs(dx) > Math.abs(dy) * 1.25
  )
}

export function shouldEngagePlanSwipe(
  dx: number,
  dy: number,
  startOffset: number,
): boolean {
  if (!isPlanSwipeHorizontalMove(dx, dy)) return false
  return dx < 0 || startOffset > 0
}

export function shouldCancelPlanSwipe(dx: number, dy: number): boolean {
  return Math.abs(dy) >= 10 && Math.abs(dy) > Math.abs(dx) * 1.1
}

export function planSwipeCommitThreshold(width: number): number {
  return Math.max(PLAN_SWIPE_ACTION_WIDTH_PX * 1.4, width * 0.55)
}

export function planSwipeMaxOffset(width: number): number {
  return Math.max(
    PLAN_SWIPE_ACTION_WIDTH_PX,
    Math.min(width, planSwipeCommitThreshold(width) + 72),
  )
}

export function clampPlanSwipeOffset(offset: number, width: number): number {
  return Math.min(Math.max(offset, 0), planSwipeMaxOffset(width))
}

export function resolvePlanSwipeRelease({
  offset,
  width,
  velocityX,
  cancelled = false,
}: {
  offset: number
  width: number
  velocityX: number
  cancelled?: boolean
}): 'commit' | 'open' | 'close' {
  if (cancelled) return 'close'
  const crossedFullSwipe =
    offset >= planSwipeCommitThreshold(width) && velocityX < 0.35
  const flickedLeft =
    velocityX <= -0.55 && offset >= PLAN_SWIPE_ACTION_WIDTH_PX * 0.9
  if (crossedFullSwipe || flickedLeft) return 'commit'
  if (velocityX >= 0.55) return 'close'
  return offset >= PLAN_SWIPE_ACTION_WIDTH_PX * 0.45 ? 'open' : 'close'
}
