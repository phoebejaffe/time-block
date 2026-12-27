import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=panel')
  await expect(page.locator('.plan-name-edit-trigger')).toBeVisible()
})

test('rename pencil is compact and hugs the end of the plan title', async ({
  page,
}) => {
  const geometry = await page.evaluate(() => {
    const title = document
      .querySelector('.stack-anchor-name')
      ?.getBoundingClientRect()
    const edit = document
      .querySelector('.plan-name-edit-trigger')
      ?.getBoundingClientRect()
    if (!title || !edit) return null
    return {
      gap: edit.left - title.right,
      width: edit.width,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return

  expect(geometry.gap).toBeLessThan(5)
  expect(geometry.width).toBeLessThanOrEqual(24)
})

test('save-plan check uses the primary-button ink before hover', async ({
  page,
}) => {
  await page.locator('.plan-name-edit-trigger').click()
  const save = page.locator('.plan-name-save')
  await expect(save).toHaveCSS('color', 'rgb(247, 255, 249)')
  await expect(save.locator('svg')).toHaveCSS('stroke', 'rgb(247, 255, 249)')
})
