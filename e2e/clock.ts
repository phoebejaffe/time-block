import type { Page } from '@playwright/test'

export async function pauseClockAtCurrentTime(page: Page) {
  await page.clock.pauseAt(new Date())
}
