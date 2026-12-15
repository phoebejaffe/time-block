import { expect, test } from '@playwright/test'

test('help tour prioritizes library blocks and marks shifted calendar events dirty', async ({
  page,
}) => {
  await page.goto('/?e2e=help-tour')

  const dialog = page.getByRole('dialog', { name: 'How Time Block works' })
  await expect(dialog.getByRole('heading', { name: 'Start with your block library' })).toBeVisible()

  await dialog.getByRole('button', { name: 'Library block' }).first().click()
  await page.getByRole('option', { name: /Grocery run/ }).click()
  await page.getByRole('option', { name: /Post office/ }).click()
  await page.getByRole('button', { name: 'Add 2 blocks' }).click()

  const builder = dialog.locator('.help-plan-build')
  await expect(builder.getByText('Grocery run', { exact: true })).toBeVisible()
  await expect(builder.getByText('Post office', { exact: true })).toBeVisible()

  await builder
    .getByRole('button', { name: 'Grocery run block color, follows plan' })
    .click()
  await page.getByRole('button', { name: 'Blue' }).click()
  const groceryEvent = dialog
    .locator('.help-calendar-demo .fc-event[data-task-id]')
    .filter({ hasText: 'Grocery run' })
  await expect(groceryEvent).toHaveCSS(
    'background-color',
    'rgb(77, 134, 217)',
  )

  const pushDemo = dialog.locator('.help-demo').nth(3)
  await pushDemo.getByRole('button', { name: 'Add to calendar' }).click()
  await expect(
    pushDemo.locator('[title="Matches Google Calendar"]'),
  ).toHaveCount(3)

  await pushDemo.getByText('Cook dinner', { exact: true }).click()
  const duration = pushDemo.getByLabel('Duration minutes')
  await duration.fill('35')
  await pushDemo.getByRole('button', { name: 'Done' }).click()
  await expect(
    pushDemo.locator(
      '[title="On Google Calendar — tap Update to sync changes"]',
    ),
  ).toHaveCount(3)
  await expect(
    pushDemo.getByRole('button', { name: 'Update calendar' }),
  ).toBeEnabled()
})

test('advanced help sections reveal concrete examples', async ({ page }) => {
  await page.goto('/?e2e=help-tour')

  const appendix = page
    .getByRole('dialog', { name: 'How Time Block works' })
    .locator('.help-appendix')
  const sections = appendix.locator('details')
  await expect(sections).toHaveCount(9)
  await expect(appendix.locator('.help-example')).toHaveCount(9)

  const firstSection = sections.first()
  await firstSection.locator('summary').click()
  await expect(firstSection.locator('.help-example')).toBeVisible()
})
