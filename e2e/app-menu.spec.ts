import { expect, test } from '@playwright/test'

test('opens archived plans from the app menu under Block library', async ({ page }) => {
  await page.goto('/?e2e=mobile-layout')
  await page.getByRole('button', { name: 'Menu' }).click()

  const items = page.getByRole('menuitem')
  await expect(items.nth(0)).toHaveText('Block library')
  await expect(items.nth(1)).toHaveText('Archived plans')

  await items.nth(1).click()
  await expect(page.getByRole('dialog', { name: 'Archived plans' })).toBeVisible()
})
