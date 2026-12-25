import { describe, expect, it } from 'vitest'
import {
  PLAN_SWIPE_ACTION_WIDTH_PX,
  clampPlanSwipeOffset,
  planSwipeCommitThreshold,
  resolvePlanSwipeRelease,
  shouldCancelPlanSwipe,
  shouldEngagePlanSwipe,
} from './planSwipe'

describe('plan swipe gesture math', () => {
  it('engages for a horizontal left swipe, but not a mostly vertical scroll', () => {
    expect(shouldEngagePlanSwipe(-14, 4, 0)).toBe(true)
    expect(shouldEngagePlanSwipe(-14, 12, 0)).toBe(false)
    expect(shouldEngagePlanSwipe(14, 2, 0)).toBe(false)
    expect(shouldEngagePlanSwipe(14, 2, PLAN_SWIPE_ACTION_WIDTH_PX)).toBe(true)
    expect(shouldCancelPlanSwipe(-4, 12)).toBe(true)
  })

  it('opens on a short deliberate swipe and closes a small one', () => {
    expect(
      resolvePlanSwipeRelease({
        offset: PLAN_SWIPE_ACTION_WIDTH_PX * 0.6,
        width: 320,
        velocityX: -0.1,
      }),
    ).toBe('open')
    expect(
      resolvePlanSwipeRelease({
        offset: PLAN_SWIPE_ACTION_WIDTH_PX * 0.2,
        width: 320,
        velocityX: -0.1,
      }),
    ).toBe('close')
  })

  it('archives after a full-width swipe or a fast left flick', () => {
    const width = 320
    expect(
      resolvePlanSwipeRelease({
        offset: planSwipeCommitThreshold(width),
        width,
        velocityX: -0.1,
      }),
    ).toBe('archive')
    expect(
      resolvePlanSwipeRelease({
        offset: PLAN_SWIPE_ACTION_WIDTH_PX,
        width,
        velocityX: -0.7,
      }),
    ).toBe('archive')
  })

  it('never archives from a cancelled gesture', () => {
    expect(
      resolvePlanSwipeRelease({
        offset: planSwipeCommitThreshold(320) + 20,
        width: 320,
        velocityX: -1,
        cancelled: true,
      }),
    ).toBe('close')
  })

  it('clamps travel inside the full-swipe range', () => {
    expect(clampPlanSwipeOffset(-10, 320)).toBe(0)
    expect(clampPlanSwipeOffset(1000, 320)).toBeLessThanOrEqual(320)
    expect(clampPlanSwipeOffset(80, 320)).toBe(80)
    expect(clampPlanSwipeOffset(1000, 160)).toBeGreaterThanOrEqual(
      planSwipeCommitThreshold(160),
    )
  })
})
