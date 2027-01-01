import { expect, test, type Page } from '@playwright/test'

async function openHarness(page: Page) {
  await page.goto('/?e2e=web-run-alarms')
  await expect(page.getByRole('button', { name: 'Start web alarm run' })).toBeVisible()
}

async function foregroundAlertCount(page: Page): Promise<number> {
  return page.locator('.foreground-alarm-card').count()
}

test('recovers web run-alarm ownership after reload and wires foreground Stop/Delay', async ({
  page,
}) => {
  await openHarness(page)
  await page.getByRole('button', { name: 'Start web alarm run' }).click()
  await expect(page.getByTestId('web-alarm-owner')).toHaveText('true')
  await expect(page.getByTestId('web-alarm-leader')).toHaveText('true')
  await expect(page.getByTestId('web-alarm-upcoming-count')).toHaveText('1')
  const startedAt = await page.getByTestId('web-alarm-started-at').textContent()
  expect(startedAt).toBeTruthy()

  await page.reload()
  await expect(page.getByTestId('web-alarm-started-at')).toHaveText(startedAt!)
  await expect(page.getByTestId('web-alarm-owner')).toHaveText('true')
  await expect(page.getByTestId('web-alarm-leader')).toHaveText('true')
  await expect(page.getByTestId('web-alarm-upcoming-count')).toHaveText('1')

  await page.getByRole('button', { name: 'Make alarm due soon' }).click()
  await expect(page.locator('.foreground-alarm-card')).toBeVisible({ timeout: 5_000 })
  await expect(page.locator('.foreground-alarm-card')).toContainText('Deep work')
  await page.getByRole('button', { name: 'Delay 5 min' }).click()
  await expect(page.locator('.foreground-alarm-card')).toHaveCount(0)
  await expect(page.getByTestId('web-alarm-block-duration')).toHaveText('7')

  await page.getByRole('button', { name: 'Make alarm due soon' }).click()
  await expect(page.locator('.foreground-alarm-card')).toBeVisible({ timeout: 5_000 })
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.locator('.foreground-alarm-card')).toHaveCount(0)
  await expect(page.getByTestId('web-alarm-block-duration')).toHaveText('7')
})

test('only the leader tab rings and leadership moves when that tab closes', async ({
  context,
}) => {
  const first = await context.newPage()
  await openHarness(first)
  await first.getByRole('button', { name: 'Start web alarm run' }).click()
  await expect(first.getByTestId('web-alarm-owner')).toHaveText('true')

  const second = await context.newPage()
  await openHarness(second)
  await expect(second.getByTestId('web-alarm-owner')).toHaveText('true')

  await expect
    .poll(async () => {
      const leaders = await Promise.all([
        first.getByTestId('web-alarm-leader').textContent(),
        second.getByTestId('web-alarm-leader').textContent(),
      ])
      return leaders.filter((value) => value === 'true').length
    })
    .toBe(1)

  const firstIsLeader =
    (await first.getByTestId('web-alarm-leader').textContent()) === 'true'
  const leader = firstIsLeader ? first : second
  const follower = firstIsLeader ? second : first
  await leader.bringToFront()
  await leader.getByRole('button', { name: 'Make alarm due soon' }).click()

  await expect
    .poll(
      async () =>
        (await foregroundAlertCount(first)) + (await foregroundAlertCount(second)),
      { timeout: 5_000 },
    )
    .toBe(1)
  await expect(follower.locator('.foreground-alarm-card')).toHaveCount(0)

  await leader.close()
  await expect(follower.getByTestId('web-alarm-leader')).toHaveText('true', {
    timeout: 7_000,
  })
  // The new leader picks up the still-recently-due occurrence rather than
  // dropping it with the closed tab. Stop it so the harness leaves no modal behind.
  await expect(follower.locator('.foreground-alarm-card')).toHaveCount(1, {
    timeout: 5_000,
  })
  await follower.getByRole('button', { name: 'Stop' }).click()
  await expect(follower.locator('.foreground-alarm-card')).toHaveCount(0)
})
