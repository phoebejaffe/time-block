import { expect, test } from '@playwright/test'

async function swipeArchivedPlan(
  page: import('@playwright/test').Page,
  points: Array<[number, number]>,
) {
  await page.evaluate(async (swipePoints) => {
    const row = document.querySelector('.archived-plan-row')
    if (!row) throw new Error('missing archived plan row')
    const fire = (
      target: EventTarget,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      x: number,
      y: number,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
        }),
      )
    }
    const [first, ...rest] = swipePoints
    fire(row, 'pointerdown', first![0], first![1])
    for (const [x, y] of rest) {
      await new Promise((resolve) => window.setTimeout(resolve, 16))
      fire(document, 'pointermove', x, y)
    }
    const last = swipePoints[swipePoints.length - 1]!
    await new Promise((resolve) => window.setTimeout(resolve, 16))
    fire(document, 'pointerup', last[0], last[1])
  }, points)
}

async function rowSwipeGeometry(page: import('@playwright/test').Page) {
  const before = await page.locator('.archived-plan-row').boundingBox()
  expect(before).not.toBeNull()
  if (!before) throw new Error('missing archived plan row bounds')
  return {
    before,
    startX: before.x + before.width - 24,
    startY: before.y + Math.min(32, before.height / 2),
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=swipe-archive-delete')
  await expect(page.locator('.archived-plan-row')).toBeVisible()
})

test('a short left swipe reveals Delete in the archived plans modal', async ({
  page,
}) => {
  const { startX, startY } = await rowSwipeGeometry(page)

  await swipeArchivedPlan(page, [
    [startX, startY],
    [startX - 30, startY + 2],
    [startX - 68, startY + 3],
  ])

  const action = page.locator('.plan-swipe-action-button')
  await expect(action).toHaveText('Delete')
  await action.click()
  await expect(page.getByTestId('archived-count')).toHaveText('0')
  await expect(page.locator('.archived-plan-row')).toHaveCount(0)
})

test('a full left swipe deletes an archived plan without tapping Delete', async ({
  page,
}) => {
  const { before, startX, startY } = await rowSwipeGeometry(page)

  await swipeArchivedPlan(page, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])

  await expect(page.getByTestId('archived-count')).toHaveText('0')
  await expect(page.locator('.archived-plan-row')).toHaveCount(0)
})
