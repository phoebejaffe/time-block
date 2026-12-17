import { expect, test } from '@playwright/test'

test('only the current block shows progress and checked-off blocks recede', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/?e2e=running-block-list')
  await page.getByRole('button', { name: 'Start run' }).click()

  await expect(page.locator('.task-card-current')).toHaveCount(1)
  await expect(
    page.locator('.task-card-current > .task-card-progress'),
  ).toHaveCount(1)
  await expect(
    page.locator('[data-task-id]:not(.task-card-current) > .task-card-progress'),
  ).toHaveCount(0)
  await expect(
    page.locator('.task-card-current .task-title-text'),
  ).toHaveCSS(
    'color',
    /^color\(srgb 0\.05058\d* 0\.37098\d* 0\.29003\d*\)$/,
  )

  const first = page.locator('[data-task-id]').first()
  await first.locator('.task-done-btn').click()
  await expect(first).toHaveClass(/task-card-done/)

  for (const selector of [
    '.task-done-btn',
    '.task-title-text',
    '.task-duration',
    '.task-time',
    '.task-color-dot-btn',
    '.task-card-icons > .icon-btn',
  ]) {
    await expect(first.locator(selector).first()).toHaveCSS('opacity', '0.45')
  }
})

test('the delayed action shares a row with the intended end', async ({
  page,
}) => {
  await page.goto('/?e2e=running-block-list')
  await page.getByRole('button', { name: 'Start run' }).click()

  const row = page.locator('.execution-intended-row')
  const delayed = row.getByRole('button', { name: /delayed/i })
  const intendedEnd = row.locator('.execution-intended-end')
  await expect(delayed).toBeVisible()
  await expect(intendedEnd).toBeVisible()
  await expect(intendedEnd).toContainText('Intended End')
  const intendedDay = intendedEnd.locator('.anchor-day-derived')
  await expect(intendedDay).toHaveText(
    /^on (Sun|Mon|Tues|Wed|Thurs|Fri|Sat)$/,
  )
  await expect(intendedDay).toHaveCSS('font-style', 'normal')

  const endStatus = page.locator('.execution-end-row-ok')
  await expect(endStatus).toContainText('Ending on time at')
  await expect(endStatus.locator('.execution-on-time-check')).toHaveText('✅')

  const rowBox = await row.boundingBox()
  const delayedBox = await delayed.boundingBox()
  const intendedEndBox = await intendedEnd.boundingBox()
  expect(rowBox).not.toBeNull()
  expect(delayedBox).not.toBeNull()
  expect(intendedEndBox).not.toBeNull()
  if (!rowBox || !delayedBox || !intendedEndBox) {
    throw new Error('Expected the execution row geometry to be measurable')
  }
  expect(intendedEndBox.x).toBeLessThan(delayedBox.x)
  expect(Math.abs(delayedBox.y - intendedEndBox.y)).toBeLessThan(4)
  expect(
    Math.abs(delayedBox.x + delayedBox.width - (rowBox.x + rowBox.width)),
  ).toBeLessThan(2)

  await delayed.click()
  await expect(page.locator('.task-card', { hasText: 'Delay' })).toHaveCount(1)
})

test('current block progress animates with time but jumps after schedule edits', async ({
  page,
}) => {
  await page.goto('/?e2e=running-block-list')
  // Pause only after the harness mounts — pausing fake timers mid-boot
  // stalls the lazy harness import and the page never renders.
  await expect(page.locator('.e2e-harness')).toHaveCount(1)
  await page.clock.install({ time: await page.evaluate(() => Date.now()) })
  await page.clock.pauseAt(await page.evaluate(() => Date.now()))

  await page.evaluate(() => {
    const testWindow = window as Window & { progressTransitions?: number }
    testWindow.progressTransitions = 0
    document.addEventListener(
      'transitionstart',
      (event) => {
        if (
          event.propertyName === 'transform' &&
          event.target instanceof Element &&
          event.target.matches('.task-card-progress-fill')
        ) {
          testWindow.progressTransitions =
            (testWindow.progressTransitions ?? 0) + 1
        }
      },
      true,
    )
  })

  const transitionCount = () =>
    page.evaluate(
      () =>
        (window as Window & { progressTransitions?: number })
          .progressTransitions ?? 0,
    )

  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.locator('.task-card-progress-fill')).toHaveCount(1)
  await page.waitForTimeout(500)
  expect(await transitionCount()).toBe(0)

  await page.getByRole('button', { name: 'Extend first block' }).click()
  await page.waitForTimeout(500)
  expect(await transitionCount()).toBe(0)

  await page.clock.runFor(2_000)
  await expect.poll(transitionCount).toBe(1)
})
