import type { Page } from '@playwright/test'

export async function pauseClockAtCurrentTime(page: Page) {
  // Let mount-time clock effects settle before freezing timer-driven views.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000))
}
