import { expect, test } from '@playwright/test'

test('help guide prioritizes library blocks and marks shifted calendar events dirty', async ({
  page,
}) => {
  await page.goto('/?e2e=help-tour')

  const dialog = page.getByRole('dialog', { name: 'How Time Block works' })
  await expect(dialog.getByRole('heading', { name: 'Build a plan from blocks' })).toBeVisible()
  await expect(
    dialog.getByText(/Time Block schedules the rest back-to-back/),
  ).toBeVisible()
  await expect(dialog.locator('.help-demo-run')).toHaveCSS('padding', '0px')
  const builder = dialog.locator('.help-plan-build')
  await expect(builder.getByRole('button', { name: /Ends at/ })).toBeVisible()
  await expect(builder.locator('.stack-anchor-time-display')).toHaveText(
    '1:15 PM',
  )

  await dialog.getByRole('button', { name: 'Library block' }).first().click()
  await page.getByRole('option', { name: /Pack my bag/ }).click()
  await page.getByRole('option', { name: /Fill water bottle/ }).click()
  await page.getByRole('button', { name: 'Add 2 blocks' }).click()

  await expect(builder.getByText('Pack my bag', { exact: true })).toBeVisible()
  await expect(builder.getByText('Fill water bottle', { exact: true })).toBeVisible()

  await builder
    .getByRole('button', { name: 'Pack my bag block color, follows plan' })
    .click()
  const packEvent = dialog
    .locator('.help-calendar-demo .task-event[data-task-id]')
    .filter({ hasText: 'Pack my bag' })
  const initialBorderColor = await packEvent.evaluate(
    (el) => getComputedStyle(el).borderColor,
  )
  await page.getByRole('button', { name: 'Blue' }).click()
  await expect(packEvent).toHaveCSS(
    'background-color',
    'rgb(77, 134, 217)',
  )
  await expect(packEvent).not.toHaveCSS('border-color', initialBorderColor)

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
  await expect(sections).toHaveCount(10)
  await expect(appendix.locator('.help-example')).toHaveCount(10)

  const firstSection = sections.first()
  await firstSection.locator('summary').click()
  await expect(firstSection.locator('.help-example')).toBeVisible()
  await expect(firstSection.locator('.help-plan-advanced')).toBeVisible()

  const emptySection = sections.nth(1)
  await emptySection.locator('summary').click()
  await expect(emptySection.getByText('Lunch break', { exact: true })).toBeVisible()
  await expect(emptySection.getByText('Laundry', { exact: true })).toBeVisible()

  const checkpointSection = sections.nth(2)
  await checkpointSection.locator('summary').click()
  await expect(
    checkpointSection.getByRole('button', { name: 'Revert' }),
  ).toBeVisible()

  const iphoneSection = sections.nth(8)
  await iphoneSection.locator('summary').click()
  await expect(
    iphoneSection.getByLabel(
      'Example Time Block Lock Screen Live Activity with an upcoming alarm marker',
    ),
  ).toBeVisible()
})
