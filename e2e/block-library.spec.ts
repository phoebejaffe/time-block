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
    await form.getByRole('button', { name: 'Add alarm' }).click()

    const row = form.locator('.task-form-alarm-row')
    await expect(row).toHaveCount(1)
    await expect(row.getByLabel('Alarm timing')).toHaveValue('at-start')
    await expect(row.getByLabel('Alarm sound')).toHaveText('Chime')

    await row.getByLabel('Alarm timing').selectOption('after-end')
    await expect(row.getByLabel('Alarm minutes')).toHaveValue('5')
    await row.getByLabel('Alarm sound').click()
    await page.getByRole('menuitemradio', { name: 'Glass' }).click()
    await row.getByLabel('Disable alarm').click()
    await form.getByRole('button', { name: 'Save' }).click()

    await page
      .locator('[data-block-id]', { hasText: 'Alarm editor regression' })
      .getByRole('button')
      .first()
      .click()
    const reopened = page.locator('.block-library-dialog .task-form')
    const savedRow = reopened.locator('.task-form-alarm-row')
    await expect(savedRow.getByLabel('Alarm timing')).toHaveValue('after-end')
    await expect(savedRow.getByLabel('Alarm minutes')).toHaveValue('5')
    await expect(savedRow.getByLabel('Alarm sound')).toHaveText('Glass')
    await expect(savedRow.getByLabel('Enable alarm')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  test('wraps alarm sound controls only when space is tight', async ({ page }) => {
    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByLabel('Event name').fill('Alarm layout regression')
    await form.getByRole('button', { name: 'Add alarm' }).click()
    const row = form.locator('.task-form-alarm-row')
    await row.getByLabel('Alarm timing').selectOption('after-end')

    async function positions() {
      const [timing, sound, disable, rowBox] = await Promise.all([
        row.locator('.task-form-alarm-timing').boundingBox(),
        row.locator('.task-form-alarm-controls').boundingBox(),
        row.getByLabel('Disable alarm').boundingBox(),
        row.boundingBox(),
      ])
      if (!timing || !sound || !disable || !rowBox) {
        throw new Error('Missing alarm layout element')
      }
      return {
        sameLine: Math.abs(sound.y - timing.y) < 2,
        soundY: sound.y,
        timingY: timing.y,
        timingBottom: timing.y + timing.height,
        disableBottom: disable.y + disable.height,
        disableRightGap: rowBox.x + rowBox.width - (disable.x + disable.width),
        soundDisableGap: disable.x - (sound.x + sound.width),
      }
    }

    await page.setViewportSize({ width: 760, height: 800 })
    await expect.poll(async () => (await positions()).sameLine).toBe(true)
    let layout = await positions()
    expect(layout.disableRightGap).toBeLessThan(12)
    expect(layout.soundDisableGap).toBeGreaterThanOrEqual(0)
    expect(layout.soundDisableGap).toBeLessThan(10)

    await page.setViewportSize({ width: 340, height: 800 })
    await expect.poll(async () => (await positions()).sameLine).toBe(false)
    layout = await positions()
    expect(layout.soundY).toBeGreaterThan(layout.timingY + 10)
    expect(layout.disableBottom).toBeLessThanOrEqual(layout.timingBottom + 1)
    expect(layout.disableRightGap).toBeLessThan(12)
    expect(layout.soundDisableGap).toBeGreaterThanOrEqual(0)
    expect(layout.soundDisableGap).toBeLessThan(10)
  })

})
