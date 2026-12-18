import { expect, test } from '@playwright/test'

test.describe('overnight run started just after midnight', () => {
  test('keeps the in-progress occurrence on the day it started', async ({
    page,
  }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=overnight-run')

    await page.getByRole('button', { name: 'Start overnight run' }).click()
    const runningCard = page.locator('.block-group-running')
    await expect(runningCard).toBeVisible()

    // The plan was already pushed under yesterday's day key, so the commit CTA
    // must offer to update those events — not add a duplicate set on today.
    await expect(runningCard.locator('.task-new-commit')).toHaveText(
      /Update calendar/,
    )
    await expect(runningCard.locator('.anchor-day-chip-pinned')).toBeVisible()
  })

  test('locks the anchor toggle and shows separate start and goal days', async ({
    page,
  }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=overnight-run')

    await page.getByRole('button', { name: 'Start overnight run' }).click()
    const runningCard = page.locator('.block-group-running')
    await expect(runningCard).toBeVisible()

    // Starts anchoring stays locked for the whole run.
    await expect(
      runningCard.getByRole('button', { name: /anchoring is locked/ }),
    ).toBeDisabled()

    // The run started yesterday evening and its goal is this morning.
    const startDay = runningCard.locator('.anchor-day-chip-main')
    const goalDay = runningCard.locator(
      '.execution-intended-end .anchor-day-derived',
    )
    await expect(startDay).toBeVisible()
    await expect(goalDay).toBeVisible()
    await expect(startDay).toHaveText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/)
    await expect(goalDay).toHaveText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/)
    expect(await startDay.innerText()).not.toBe(await goalDay.innerText())
  })

  test('keeps the pinned day across end and restart', async ({ page }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=overnight-run')

    await page.getByRole('button', { name: 'Start overnight run' }).click()
    let runningCard = page.locator('.block-group-running')
    await expect(runningCard).toBeVisible()
    const pinnedDay = await runningCard
      .locator('.anchor-day-chip-main')
      .innerText()

    await runningCard.getByRole('button', { name: 'End plan' }).click()
    await expect(runningCard).toBeHidden()

    await page.getByRole('button', { name: 'Start overnight run' }).click()
    runningCard = page.locator('.block-group-running')
    await expect(runningCard).toBeVisible()
    await expect(runningCard.locator('.anchor-day-chip-pinned')).toBeVisible()
    await expect(runningCard.locator('.anchor-day-chip-main')).toHaveText(
      pinnedDay,
    )
    await expect(runningCard.locator('.task-new-commit')).toHaveText(
      /Update calendar/,
    )
  })

  test('unpins and repins the occurrence day from the chip picker', async ({
    page,
  }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=overnight-run')

    await page.getByRole('button', { name: 'Start overnight run' }).click()
    const runningCard = page.locator('.block-group-running')
    await expect(runningCard.locator('.anchor-day-chip-pinned')).toBeVisible()

    await runningCard.locator('.anchor-day-unpin').click()
    await expect(runningCard.locator('.anchor-day-chip-inferred')).toBeVisible()
    await expect(runningCard.locator('.anchor-day-unpin')).toHaveCount(0)

    await runningCard.locator('.anchor-day-chip-main').click()
    await expect(page.locator('.anchor-day-picker')).toBeVisible()
    await page
      .locator('.anchor-day-quick')
      .filter({ hasText: 'Tomorrow' })
      .click()
    await page.locator('.anchor-day-picker-actions .btn-primary').click()

    await expect(runningCard.locator('.anchor-day-chip-pinned')).toBeVisible()
    await expect(runningCard.locator('.anchor-day-unpin')).toBeVisible()
  })
})
