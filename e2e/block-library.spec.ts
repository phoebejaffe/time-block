import { expect, test } from '@playwright/test'

test.describe('block library', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Open block library' }).click()
  })

  test('adds a plan block at the chosen library position', async ({ page }) => {
    await page.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: 'Task 1 options' }).click()
    await page.getByRole('menuitem', { name: 'Add to block library' }).click()

    const dialog = page.getByRole('dialog', { name: 'Add to block library' })
    await expect(dialog).toBeVisible()
    await dialog
      .getByRole('button', { name: /between Library 1 and Library 2/ })
      .click()
    await expect(dialog).toBeHidden()

    await page.getByRole('button', { name: 'Open block library' }).click()
    const rows = page.locator('.block-library-dialog [data-block-id]')
    await expect(rows.nth(0)).toContainText('Library 1')
    await expect(rows.nth(1)).toContainText('Task 1')
    await expect(rows.nth(2)).toContainText('Library 2')
  })

  test('highlights insertion lines from the block list and collapses folders', async ({ page }) => {
    await page.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: 'Task 1 options' }).click()
    await page.getByRole('menuitem', { name: 'Add to block library' }).click()

    const dialog = page.getByRole('dialog', { name: 'Add to block library' })
    const list = dialog.locator('[data-category-id="morning"]')
    const line = list.locator('[data-insertion-index="1"]')
    const visual = line.locator('.add-library-insert-line-visual')
    await expect(line).not.toHaveClass(/is-hovered/)
    expect(
      Number(
        await visual.evaluate((element) => getComputedStyle(element).opacity),
      ),
    ).toBeLessThan(0.5)

    const firstRow = list.locator('.add-library-placement-row').first()
    const rowBox = await firstRow.boundingBox()
    if (!rowBox) throw new Error('Missing library row')
    await page.mouse.move(
      rowBox.x + rowBox.width / 2,
      rowBox.y + rowBox.height - 1,
    )
    await expect(line).toHaveClass(/is-hovered/)
    await expect
      .poll(async () =>
        Number(
          await visual.evaluate((element) => getComputedStyle(element).opacity),
        ),
      )
      .toBeGreaterThan(0.8)

    await page.mouse.down()
    await expect(line).toHaveClass(/is-active/)
    await page.mouse.move(
      rowBox.x + rowBox.width / 2,
      rowBox.y + rowBox.height + 30,
    )
    await page.mouse.up()
    await expect(dialog).toBeVisible()

    const folderToggle = dialog.locator('.add-library-category-toggle', {
      hasText: 'Morning',
    })
    await folderToggle.click()
    await expect(folderToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(list).toHaveCount(0)
    await folderToggle.click()
    await expect(folderToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(list).toBeVisible()
  })

  test('saves a newly created block', async ({ page }) => {
    const rows = page.locator('[data-block-id]')
    const initialCount = await rows.count()

    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByLabel('Event name').fill('Library save regression')
    await form.getByRole('button', { name: 'Done' }).click()

    await expect(rows).toHaveCount(initialCount + 1)
    await expect(rows.filter({ hasText: 'Library save regression' })).toHaveCount(1)
  })

  test('still discards a blank new block on close', async ({ page }) => {
    const rows = page.locator('[data-block-id]')
    const initialCount = await rows.count()

    await page.getByRole('button', { name: 'New block +' }).click()
    const form = page.locator('.block-library-dialog .task-form')
    await form.getByRole('button', { name: 'Done' }).click()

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
    await page.getByRole('menuitemradio', { name: 'Temple' }).click()
    await row.getByLabel('Disable alarm').click()
    await form.getByRole('button', { name: 'Done' }).click()

    await page
      .locator('[data-block-id]', { hasText: 'Alarm editor regression' })
      .getByRole('button')
      .first()
      .click()
    const reopened = page.locator('.block-library-dialog .task-form')
    const savedRow = reopened.locator('.task-form-alarm-row')
    await expect(savedRow.getByLabel('Alarm timing')).toHaveValue('after-end')
    await expect(savedRow.getByLabel('Alarm minutes')).toHaveValue('5')
    await expect(savedRow.getByLabel('Alarm sound')).toHaveText('Temple')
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
      const [timing, sound, disable, deleteButton, rowBox] = await Promise.all([
        row.locator('.task-form-alarm-timing').boundingBox(),
        row.locator('.task-form-alarm-controls').boundingBox(),
        row.getByLabel('Disable alarm').boundingBox(),
        row.getByLabel('Delete alarm').boundingBox(),
        row.boundingBox(),
      ])
      if (!timing || !sound || !disable || !deleteButton || !rowBox) {
        throw new Error('Missing alarm layout element')
      }
      return {
        sameLine: Math.abs(sound.y - timing.y) < 2,
        soundY: sound.y,
        timingY: timing.y,
        timingBottom: timing.y + timing.height,
        disableBottom: disable.y + disable.height,
        deleteRightGap:
          rowBox.x + rowBox.width - (deleteButton.x + deleteButton.width),
        disableBeforeDelete: disable.x + disable.width <= deleteButton.x + 1,
      }
    }

    await page.setViewportSize({ width: 760, height: 800 })
    await expect.poll(async () => (await positions()).sameLine).toBe(true)
    let layout = await positions()
    expect(layout.deleteRightGap).toBeLessThan(12)
    expect(layout.disableBeforeDelete).toBe(true)

    await page.setViewportSize({ width: 340, height: 800 })
    await expect.poll(async () => (await positions()).sameLine).toBe(false)
    layout = await positions()
    expect(layout.soundY).toBeGreaterThan(layout.timingY + 10)
    expect(layout.disableBottom).toBeLessThanOrEqual(layout.timingBottom + 1)
    expect(layout.deleteRightGap).toBeLessThan(12)
    expect(layout.disableBeforeDelete).toBe(true)
  })

})
