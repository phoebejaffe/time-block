import { expect, test } from '@playwright/test'

test('account deletion requires the exact typed confirmation and explains Calendar retention', async ({
  page,
}) => {
  await page.goto('/?e2e=settings')
  await page.getByRole('button', { name: 'App', exact: true }).click()
  await page.getByRole('button', { name: /Delete account/ }).click()

  await expect(
    page.getByText(/Google Calendar events created by Time Block will remain/),
  ).toBeVisible()
  await expect(
    page.getByText(/offline device may stay visible until/),
  ).toBeVisible()

  const checkButton = page.getByRole('button', { name: 'Check availability' })
  await expect(checkButton).toBeEnabled()
  await expect(
    page.getByRole('textbox', {
      name: 'Type DELETE to confirm account deletion',
    }),
  ).toHaveCount(0)
  await checkButton.click()

  const confirmation = page.getByRole('textbox', {
    name: 'Type DELETE to confirm account deletion',
  })
  const continueButton = page.getByRole('button', {
    name: 'Continue with Google verification',
  })
  await expect(confirmation).toBeVisible()
  await expect(continueButton).toBeDisabled()

  await confirmation.fill('delete')
  await expect(continueButton).toBeDisabled()

  await confirmation.fill('DELETE')
  await expect(continueButton).toBeEnabled()

  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(
    page.getByRole('button', { name: /Delete account/ }),
  ).toBeVisible()
})
