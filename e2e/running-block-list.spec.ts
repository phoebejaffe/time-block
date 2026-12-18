import { expect, test } from '@playwright/test'

import { pauseClockAtCurrentTime } from './clock'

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

test('running schedule separates target controls from status and delay', async ({
  page,
}) => {
  await page.goto('/?e2e=running-block-list')
  await page.getByRole('button', { name: 'Start run' }).click()

  const row = page.locator('.stack-anchor > .stack-anchor-row').first()
  const intendedEnd = row.locator('.execution-intended-end')
  await expect(intendedEnd).toBeVisible()
  await expect(intendedEnd.locator('.execution-intended-label')).toHaveText(
    'Goal:',
  )
  const startTime = row.getByRole('textbox', { name: 'List starts at' })
  const startDay = row.getByRole('button', { name: /Pinned to Thursday/i })
  const goalTime = intendedEnd.getByRole('textbox', {
    name: 'Intended end time',
  })
  await expect(startTime).toBeVisible()
  await expect(goalTime).toBeVisible()
  await expect(startDay).toBeVisible()
  await expect(startDay).toHaveText('Thu')
  await expect(row.locator('.stack-anchor-at')).toHaveCount(0)
  await expect(row.locator('.task-range')).toHaveCount(0)
  const intendedDay = intendedEnd.locator('.anchor-day-derived')
  await expect(intendedDay).toHaveText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/)
  await expect(intendedDay).toHaveCSS('font-style', 'normal')

  const endStatus = page.locator('.execution-end-row-ok')
  await expect(endStatus).toContainText('Ending on time')
  await expect(endStatus.locator('.execution-on-time-check')).toHaveText('✅')
  await expect(endStatus.locator('.execution-ending-copy strong')).toHaveCount(0)
  const delayed = endStatus.getByRole('button', { name: /delayed/i })
  await expect(delayed).toBeVisible()
  await expect(endStatus).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(endStatus).toHaveCSS('padding-top', '0px')

  const rowBox = await row.boundingBox()
  const goalBox = await intendedEnd.boundingBox()
  const statusBox = await endStatus.boundingBox()
  const delayedBox = await delayed.boundingBox()
  expect(rowBox).not.toBeNull()
  expect(goalBox).not.toBeNull()
  expect(statusBox).not.toBeNull()
  expect(delayedBox).not.toBeNull()
  if (!rowBox || !goalBox || !statusBox || !delayedBox) {
    throw new Error('Expected the execution row geometry to be measurable')
  }
  expect(
    Math.abs(goalBox.x + goalBox.width - (rowBox.x + rowBox.width)),
  ).toBeLessThanOrEqual(2)
  expect(delayedBox.x).toBeGreaterThanOrEqual(rowBox.x)
  expect(statusBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height)

  await delayed.click()
  await expect(page.locator('.task-card', { hasText: 'Delay' })).toHaveCount(1)
})

test('current block progress animates with time but jumps after schedule edits', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() })
  await page.goto('/?e2e=running-block-list')
  await pauseClockAtCurrentTime(page)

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
