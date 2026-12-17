import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=mobile-layout')
  await expect(page.locator('.mobile-run-bar')).toBeVisible()
})

test('mobile layout stacks the run strip, plan pane, splitter, and calendar', async ({
  page,
}) => {
  const runBar = await page.locator('.mobile-run-bar').boundingBox()
  const sidebar = await page.locator('.task-sidebar').boundingBox()
  const split = await page.locator('.mobile-split').boundingBox()
  const main = await page.locator('.main-panel').boundingBox()
  expect(runBar).not.toBeNull()
  expect(sidebar).not.toBeNull()
  expect(split).not.toBeNull()
  expect(main).not.toBeNull()
  if (!runBar || !sidebar || !split || !main) return

  expect(runBar.y).toBeLessThan(sidebar.y)
  expect(sidebar.y + sidebar.height).toBeCloseTo(split.y, 0)
  expect(split.y + split.height).toBeCloseTo(main.y, 0)

  const metrics = await page.evaluate(() => {
    const lane = document.querySelector('.block-groups')
    const group = document.querySelector('[data-group-id="e2e-mobile-running"]')
    const list = document.querySelector(
      '[data-group-id="e2e-mobile-running"] .task-list',
    )
    if (!lane || !group || !list) return null
    return {
      laneClientHeight: lane.clientHeight,
      laneScrollHeight: lane.scrollHeight,
      groupHeight: group.getBoundingClientRect().height,
      listOverflowY: getComputedStyle(list).overflowY,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return

  // A tall plan is capped inside the visible plan lane, with its own blocks
  // scrolling internally; the lane still scrolls to reveal additional plans.
  expect(metrics.groupHeight).toBeLessThan(metrics.laneClientHeight)
  expect(metrics.listScrollHeight).toBeGreaterThan(metrics.listClientHeight)
  expect(metrics.listOverflowY).toBe('auto')
  expect(metrics.laneScrollHeight).toBeGreaterThan(metrics.laneClientHeight)
})

test('compact run bar exposes current-block and whole-plan progress', async ({
  page,
}) => {
  const blockProgress = page.getByRole('progressbar', {
    name: 'Current block progress',
  })
  const planProgress = page.getByRole('progressbar', {
    name: 'Whole plan progress',
  })
  await expect(blockProgress).toBeVisible()
  await expect(planProgress).toBeVisible()

  const blockNow = Number(await blockProgress.getAttribute('aria-valuenow'))
  const planNow = Number(await planProgress.getAttribute('aria-valuenow'))
  expect(blockNow).toBeGreaterThan(35)
  expect(blockNow).toBeLessThan(75)
  expect(planNow).toBeGreaterThan(0)
  expect(planNow).toBeLessThan(12)
})

test('splitter drag resizes the calendar share and press feedback does not move layout', async ({
  page,
}) => {
  const split = page.locator('.mobile-split')
  const sidebar = page.locator('.task-sidebar')
  const main = page.locator('.main-panel')
  const before = Number(await split.getAttribute('aria-valuenow'))
  const box = await split.boundingBox()
  const sidebarBefore = await sidebar.boundingBox()
  const mainBefore = await main.boundingBox()
  expect(box).not.toBeNull()
  expect(sidebarBefore).not.toBeNull()
  expect(mainBefore).not.toBeNull()
  if (!box || !sidebarBefore || !mainBefore) return

  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(page.locator('body')).toHaveClass(/is-split-dragging/)
  const pressed = await split.evaluate((el) => ({
    layoutHeight: el.offsetHeight,
    transform: getComputedStyle(el).transform,
  }))
  expect(pressed.layoutHeight).toBeCloseTo(box.height, 1)
  expect(pressed.transform).not.toBe('none')
  await page.mouse.move(x, y - 100, { steps: 6 })
  await page.mouse.up()

  await expect
    .poll(async () => Number(await split.getAttribute('aria-valuenow')))
    .toBeGreaterThan(before)
  await expect
    .poll(async () => (await main.boundingBox())?.height ?? 0)
    .toBeGreaterThan(mainBefore.height + 40)
  await expect
    .poll(
      async () => (await sidebar.boundingBox())?.height ?? sidebarBefore.height,
    )
    .toBeLessThan(sidebarBefore.height - 40)
})

test('tapping the compact bar opens the run sheet as a top overlay', async ({
  page,
}) => {
  await page.locator('.mobile-run-bar').click()
  const dock = page.locator('.mobile-run-sheet-dock')
  await expect(dock).toBeVisible()
  await expect(dock).toContainText('Launch block 1')

  const geometry = await dock.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      top: rect.top,
      height: rect.height,
      zIndex: Number(getComputedStyle(el).zIndex),
    }
  })
  expect(geometry.top).toBeLessThanOrEqual(1)
  expect(geometry.height).toBeGreaterThan(500)
  expect(geometry.zIndex).toBeGreaterThanOrEqual(60)

  await page.keyboard.press('Escape')
  await expect(dock).toHaveCount(0)

  await page.locator('.mobile-run-bar').click()
  await expect(dock).toBeVisible()
  const viewport = page.viewportSize()
  await page.mouse.click(10, (viewport?.height ?? 800) - 4)
  await expect(dock).toHaveCount(0)
})

test('starting a plan centers it in the mobile plan lane', async ({ page }) => {
  await page.goto('/?e2e=mobile-centering')
  const target = page.locator('.block-group[data-group-id="e2e-mobile-collapsed"]')
  await expect(target).toBeVisible()

  await target.scrollIntoViewIfNeeded()
  await target.getByRole('button', { name: 'Start plan' }).click()
  await expect(target.getByRole('button', { name: 'End plan' })).toBeVisible()
  await page.waitForTimeout(900)

  const metrics = await page.evaluate(() => {
    const lane = document.querySelector('.block-groups')
    const target = document.querySelector('.block-group[data-group-id="e2e-mobile-collapsed"]')
    if (!lane || !target) return null
    const laneRect = lane.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    return {
      laneCenter: laneRect.top + laneRect.height / 2,
      targetCenter: targetRect.top + targetRect.height / 2,
      laneHeight: laneRect.height,
      targetHeight: targetRect.height,
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return
  expect(Math.abs(metrics.targetCenter - metrics.laneCenter)).toBeLessThan(36)
})

test('calendar toggle hides the bottom pane and splitter on mobile', async ({
  page,
}) => {
  const toggle = page.getByRole('button', { name: /Calendar/ }).first()
  await expect(page.locator('.mobile-split')).toBeVisible()
  await expect(page.locator('.main-panel')).toBeVisible()

  await toggle.click()
  await expect(page.locator('.mobile-split')).toHaveCount(0)
  await expect(page.locator('.main-panel')).toBeHidden()

  const viewportHeight = await page.evaluate(() => window.innerHeight)
  const sidebarBox = await page.locator('.task-sidebar').boundingBox()
  expect(sidebarBox).not.toBeNull()
  if (!sidebarBox) return
  expect(sidebarBox.y + sidebarBox.height).toBeCloseTo(viewportHeight, 0)

  await toggle.click()
  await expect(page.locator('.mobile-split')).toBeVisible()
  await expect(page.locator('.main-panel')).toBeVisible()
})
