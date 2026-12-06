import { expect, test } from '@playwright/test'

test.describe('block library', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Open block library' }).click()
  })

  test('saves a newly created block', async ({ page }) => {
    const rows = page.locator('[data-block-id]')
    const initialCount = await rows.count()

    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByLabel('Event name').fill('Library save regression')
    await form.getByRole('button', { name: 'Save' }).click()

    await expect(rows).toHaveCount(initialCount + 1)
    await expect(rows.filter({ hasText: 'Library save regression' })).toHaveCount(1)
  })

  test('still discards a blank new block on cancel', async ({ page }) => {
    const rows = page.locator('[data-block-id]')
    const initialCount = await rows.count()

    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByRole('button', { name: 'Cancel' }).click()

    await expect(rows).toHaveCount(initialCount)
  })
})
