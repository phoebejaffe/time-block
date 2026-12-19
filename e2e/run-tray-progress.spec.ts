import { expect, test } from '@playwright/test'

import { pauseClockAtCurrentTime } from './clock'

test('run-tray progress animates with time but jumps after schedule edits', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() })
  await page.goto('/?e2e=run-tray-progress')
  // Install/pause only after the harness mounts — pausing fake timers
  // mid-boot stalls the lazy harness import and the page never renders.
  await expect(page.locator('.e2e-harness')).toHaveCount(1)
  await page.clock.install({ time: await page.evaluate(() => Date.now()) })
  await pauseClockAtCurrentTime(page)

  const upcomingRows = page.locator('.run-tray-queue .run-tray-queue-row')
  await expect(upcomingRows).toHaveCount(1)
  await expect(upcomingRows.first()).toContainText('Next block')
  await expect(page.locator('.run-tray')).not.toContainText('Later block')
  await expect(
    page.locator('.run-tray').getByRole('button', { name: /delayed/i }),
  ).toHaveCount(0)

  await page.evaluate(() => {
    const testWindow = window as Window & { progressTransitions?: number }
    testWindow.progressTransitions = 0
    document.addEventListener(
      'transitionstart',
      (event) => {
        if (
          event.propertyName === 'transform' &&
          event.target instanceof Element &&
          event.target.matches('.run-tray-seg-fill')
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

  await page.getByRole('button', { name: 'Extend focus block' }).click()
  await page.waitForTimeout(500)
  expect(await transitionCount()).toBe(0)

  await page.clock.runFor(2_000)
  await expect.poll(transitionCount).toBe(1)
})
