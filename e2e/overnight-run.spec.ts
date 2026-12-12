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
    const sheet = page.getByRole('dialog', { name: /Running/ })
    await expect(sheet).toBeVisible()

    // The plan was already pushed under yesterday's day key, so the commit CTA
    // must offer to update those events — not add a duplicate set on today.
    await expect(sheet.locator('.task-new-commit')).toHaveText(
      /Update calendar/,
    )
  })
})
