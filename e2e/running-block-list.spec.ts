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

test('current block progress animates with time but jumps after schedule edits', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() })
  await page.goto('/?e2e=running-block-list')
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
