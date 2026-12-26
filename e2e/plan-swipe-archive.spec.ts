import { expect, test } from '@playwright/test'

async function swipe(
  page: import('@playwright/test').Page,
  points: Array<[number, number]>,
) {
  await page.evaluate(async (swipePoints) => {
    const panel = document.querySelector('.block-group')
    if (!panel) throw new Error('missing plan panel')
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
    fire(panel, 'pointerdown', first![0], first![1])
    for (const [x, y] of rest) {
      await new Promise((resolve) => window.setTimeout(resolve, 16))
      fire(document, 'pointermove', x, y)
    }
    const last = swipePoints[swipePoints.length - 1]!
    await new Promise((resolve) => window.setTimeout(resolve, 16))
    fire(document, 'pointerup', last[0], last[1])
  }, points)
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=swipe-archive')
  await expect(page.locator('.block-group')).toBeVisible()
})

test('a short left swipe reveals an Archive action in the exposed trailing edge', async ({
  page,
}) => {
  const before = await page.locator('.block-group').boundingBox()
  expect(before).not.toBeNull()
  if (!before) return
  const startX = before.x + before.width - 24
  const startY = before.y + 32
  const hitTest = async () =>
    page.evaluate(() => {
      const action = document.querySelector('.plan-swipe-action')
      if (!action) return 'missing'
      const rect = action.getBoundingClientRect()
      return document
        .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        ?.closest('.plan-swipe-action-button')
        ? 'archive-button'
        : 'covered'
    })
  expect(await hitTest()).toBe('covered')

  await swipe(page, [
    [startX, startY],
    [startX - 30, startY + 2],
    [startX - 68, startY + 3],
  ])
  await page.waitForFunction(
    (expectedLeft) => {
      const panel = document.querySelector('.block-group')
      return panel
        ? Math.abs(panel.getBoundingClientRect().left - expectedLeft) < 0.25
        : false
    },
    before.x - 92,
    { timeout: 2_000 },
  )

  const geometry = await page.evaluate(() => {
    const panel = document.querySelector('.block-group')
    const action = document.querySelector('.plan-swipe-action')
    if (!panel || !action) return null
    const panelRect = panel.getBoundingClientRect()
    const actionRect = action.getBoundingClientRect()
    return {
      panelLeft: panelRect.left,
      actionLeft: actionRect.left,
      actionRight: actionRect.right,
      actionWidth: actionRect.width,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  expect(geometry.panelLeft).toBeCloseTo(before.x - 92, 0)
  expect(geometry.actionRight).toBeCloseTo(before.x + before.width, 0)
  expect(geometry.actionWidth).toBeCloseTo(92, 0)
  expect(await hitTest()).toBe('archive-button')

  await page.locator('.plan-swipe-action-button').click()
  await expect(page.getByTestId('archive-count')).toHaveText('1')
  await expect(page.locator('.block-group')).toHaveCount(0)
})

test('an expanded plan does not swipe to archive', async ({ page }) => {
  await page.locator('.block-group-header').click()
  await expect(page.locator('.block-group-header')).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(page.locator('.plan-swipe-action')).toHaveCount(0)

  const before = await page.locator('.block-group').boundingBox()
  expect(before).not.toBeNull()
  if (!before) return
  const startX = before.x + before.width - 24
  const startY = before.y + 32

  await swipe(page, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])

  await expect(page.getByTestId('archive-count')).toHaveText('0')
  await expect(page.locator('.block-group')).toHaveCount(1)
})

test('a full left swipe archives the plan without tapping the action', async ({
  page,
}) => {
  const before = await page.locator('.block-group').boundingBox()
  expect(before).not.toBeNull()
  if (!before) return
  const startX = before.x + before.width - 24
  const startY = before.y + 32

  await swipe(page, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])

  await expect(page.getByTestId('archive-count')).toHaveText('1')
  await expect(page.locator('.block-group')).toHaveCount(0)
})
