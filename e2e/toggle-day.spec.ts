import { expect, test } from '@playwright/test'
import { formatCalendarDay, shortWeekday } from '../src/lib/tasks'

/**
 * Toggling Starts ↔ Ends on a midnight-crossing plan moves the calendar view
 * to the new anchor's day while keeping the resolved stack (and its pushed
 * events) on the same calendar days.
 */
test.describe('overnight plan anchor toggle', () => {
  test('view follows the anchor day and pushed events stay tracked', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')

    const today = new Date()
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)

    const title = page.locator('.calendar-title')
    const commit = page.locator('.task-new-commit')
    const toEnds = page.getByRole('button', { name: /tap to anchor from end/ })
    const toStarts = page.getByRole('button', {
      name: /tap to anchor from start/,
    })

    // Starts at 22:00 today — the stack ends 00:30 tomorrow.
    await expect(title).toHaveText(formatCalendarDay(today))
    await expect(commit).toHaveText(/Update calendar/)

    // Ends: the anchor lands on tomorrow, so the view follows — the stack
    // (22:00 → 00:30) and its pushed events stay on the same days.
    await toEnds.click()
    await expect(title).toHaveText(formatCalendarDay(tomorrow))
    await expect(commit).toHaveText(/Update calendar/)

    // Starts again: the anchor lands back on today, and the view follows back.
    await toStarts.click()
    await expect(title).toHaveText(formatCalendarDay(today))
    await expect(commit).toHaveText(/Update calendar/)
  })

  test('a floating occurrence follows the viewed day', async ({ page }) => {
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event')).toHaveCount(2)

    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)
  })

  test('an unpinned end anchor infers tomorrow after today\'s occurrence', async ({
    page,
  }) => {
    const now = new Date()
    now.setHours(23, 0, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=toggle-day')

    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)

    await page.getByRole('button', { name: /tap to anchor from end/ }).click()
    await page.locator('.stack-anchor-row input[type="time"]').fill('08:00')
    await page.getByRole('button', { name: 'Previous' }).click()

    await expect(page.locator('.anchor-day-chip-inferred')).toBeVisible()
    await expect(page.locator('.anchor-day-chip-main')).toHaveText(
      shortWeekday(tomorrow),
    )
  })

  test('a pinned future occurrence does not float on the viewed day', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event').first()).toBeVisible()

    await page.locator('.anchor-day-chip-main').click()
    await expect(page.locator('.anchor-day-picker')).toBeVisible()
    await page
      .locator('.anchor-day-quick')
      .filter({ hasText: 'Tomorrow' })
      .click()
    await page.locator('.anchor-day-picker-actions .btn-primary').click()

    await expect(page.locator('.anchor-day-chip-pinned')).toBeVisible()
    await expect(page.locator('.task-event')).toHaveCount(0)

    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)
  })
})
