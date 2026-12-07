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


  test('edits compact alarm rows and persists a disabled alarm', async ({ page }) => {
    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByLabel('Event name').fill('Alarm editor regression')
    await form.getByRole('button', { name: '+ Add alarm' }).click()

    const row = form.locator('.task-form-alarm-row')
    await expect(row).toHaveCount(1)
    await expect(row.getByLabel('Alarm minutes')).toHaveValue('0')
    await expect(row.getByLabel('Before or after')).toHaveValue('before')
    await expect(row.getByLabel('Before or after')).toHaveClass(/is-zero/)
    await expect(row.getByLabel('Alarm sound')).toHaveValue('chime')

    await row.getByLabel('Before or after').selectOption('after')
    await row.getByLabel('Alarm minutes').fill('5')
    await row.getByLabel('Alarm pin').selectOption('middle')
    await row.getByLabel('Alarm sound').selectOption('glass')
    await row.getByLabel('Disable alarm').click()
    await form.getByRole('button', { name: 'Save' }).click()

    await page
      .locator('[data-block-id]', { hasText: 'Alarm editor regression' })
      .getByRole('button')
      .first()
      .click()
    const reopened = page.locator('.block-library-dialog .task-form')
    const savedRow = reopened.locator('.task-form-alarm-row')
    await expect(savedRow.getByLabel('Alarm minutes')).toHaveValue('5')
    await expect(savedRow.getByLabel('Before or after')).toHaveValue('after')
    await expect(savedRow.getByLabel('Alarm pin')).toHaveValue('middle')
    await expect(savedRow.getByLabel('Alarm sound')).toHaveValue('glass')
    await expect(savedRow.getByLabel('Enable alarm')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

})
